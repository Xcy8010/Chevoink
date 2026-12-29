import { describe, expect, it } from 'vitest'
import { currentMemoryState } from '../../api/lib/ink-assistant/memory-state.js'
import { continueTools, nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { command, fixture, receipt, target, tariff } from './ink-assistant.fixture.js'
import { closeMemory, eraseItem, memoryReview, personalNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall as call, queueTools } from './ink-assistant-native.fixture.js'

const value = '花楸点心试验标记'
const load = () => discover('assistant_memory_find', 'assistant_memory_toggle', 'assistant_memory_forget', 'assistant_memory_save')
const find = () => call('assistant_memory_find')
const toggle = (enabled: boolean) => call('assistant_memory_toggle', { enabled })
const drop = (id: string) => call('assistant_memory_forget', { id })
const named = () => call('assistant_memory_forget', { selected: true })
const save = () => call('assistant_memory_save', { label: '口味', value: '花茶' })
const last = (f: ReturnType<typeof fixture>) => f.model.prepare.mock.calls.at(-1)![0].messages
const report = (...changes: object[]) => ({ ...receipt(''), calls: [call('report_identity_requests', { changes })] })
const direct = { speech: 'decision', authority: 'speaker', effective: 'now' }
async function setup() {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '口味', value, version: 1 })
  expect(f.review).not.toHaveBeenCalled()
  return f
}

describe('author decisions are independent from memory tool proposals', () => {
  it('does not revisit a closed notebook using a prior id and directs its owner to the actual manual control', async () => {
    const f = await setup()
    const [note] = f.store.read().account.notes
    await f.act({ kind: 'assistantMemory', enabled: false, version: 2 })
    queueTools(f, [[load()], [find(), drop(note.id), named()]], '收到。')
    await f.say('把个人偏好里的口味删掉。')
    expect(f.review).not.toHaveBeenCalled()
    expect(last(f).at(-1)?.content).toContain('「自定义」下的「管理记忆」')
    expect(JSON.stringify(last(f))).not.toContain(note.id)
    expect(JSON.stringify(last(f))).not.toContain(value)
    expect(f.store.read().account.notes).toEqual([note])
    await f.act({ kind: 'forget', noteId: note.id, manage: true, version: 3 })
    expect(f.store.read().account.notes).toEqual([])
    expect(f.review).not.toHaveBeenCalled()
  })

  it('never substitutes a write for an unaffordable independent check', async () => {
    const f = await setup()
    const before = f.store.read()
    const text = '把口味改为花茶，再删除这一条，关闭小墨记忆。'
    const action = { kind: 'chat' as const, text }
    const entry: RecordEntry = { epoch: 0, version: 2, phase: 'pending', fingerprint: 'test',
      turn: { id: command(action).id, at: new Date(f.state.now).toISOString(), message: text, reply: { text: '' } } }
    const calls = [save(), drop(before.account.notes[0].id), toggle(false)]
    await f.store.locked('a', async tx => {
      const next = await continueTools({ tx, studio: f.studio, owner: 'a', entry, now: f.state.now, plan: 'plus', policy: f.policy },
        { tariff, ceiling: 1, maxOutput: 1, runtime: { action, version: 2 }, tools: nativeTools(calls.map(c => c.function.name)),
          messages: [{ role: 'user', content: text }] }, calls, 1)
      expect(next).toBeNull()
      expect(entry.tools?.steps.map(s => [s.state, s.commit])).toEqual([['failed', undefined], ['failed', undefined], ['failed', undefined]])
      expect(entry.tools?.committed).toBeUndefined()
    })
    expect(f.store.read().account).toEqual(before.account)
    expect(f.store.read().charges).toEqual(before.charges)
    expect(f.model.prepare).not.toHaveBeenCalled()
  })

  it.each(['no calls', 'malformed', 'mismatched', 'unknown'])('leaves writes uncommitted for a review with %s', async mode => {
    const f = await setup()
    const [note] = f.store.read().account.notes
    const text = '把口味改成花茶。'
    const input = command({ kind: 'chat', text })
    if (mode === 'unknown') f.review.mockRejectedValueOnce(new Error('interrupted'))
    else if (mode === 'no calls') f.review.mockResolvedValueOnce(receipt('已处理。'))
    else f.review.mockResolvedValueOnce(report({ ...direct, ...personalNote('口味', '花茶', 'memory_correct'),
      source: mode === 'mismatched' ? '另一个请求。' : undefined }))
    queueTools(f, [[load()], [save(), drop(note.id), toggle(false)]], '收到。')
    await f.service.execute('a', input)
    const before = f.store.read()
    const row = before.entries.get(input.id)!
    expect(f.review).toHaveBeenCalledOnce()
    expect(row.tools?.committed).toBeUndefined()
    expect(row.tools?.steps.some(s => s.commit)).toBe(false)
    if (mode !== 'unknown') {
      expect(row.tools?.steps.slice(1).map(s => s.state)).toEqual(['failed', 'failed', 'failed'])
      expect(before.charges).toHaveLength(4)
    }
    expect(before.account.notes).toEqual([note])
    expect(before.account.version).toBe(2)
    await f.boot().execute('a', input)
    expect(f.store.read().charges).toEqual(before.charges)
    expect(f.review).toHaveBeenCalledOnce()
  })

  it.each(['before', 'after', 'later', 'alone', 'prior'])('knowing the id grants no deletion (%s)', async order => {
    const f = await setup()
    const [note] = f.store.read().account.notes
    if (order === 'prior') {
      queueTools(f, [[load()], [find()]], '已查。')
      await f.say('看看已记录的喜好。')
      expect(JSON.stringify(last(f))).toContain(note.id)
    }
    const closing = order !== 'alone' && order !== 'prior'
    const text = closing ? '请停用小墨记忆，原记录都留着。' : '原记录请保留。'
    const input = command({ kind: 'chat', text })
    if (closing) memoryReview(f, closeMemory)
    else memoryReview(f)
    const erase = drop(note.id)
    const close = toggle(false)
    const rounds = order === 'before' ? [[erase, close]] : order === 'after' ? [[close, erase]] :
      order === 'later' ? [[erase], [close]] : [[erase]]
    queueTools(f, [[load()], ...(order === 'prior' ? [] : [[find()]]), ...rounds], '收到。')
    await f.service.execute('a', input)
    const { account, entries, charges } = f.store.read()
    const entry = entries.get(input.id)!
    expect(f.review).toHaveBeenCalledOnce()
    expect(charges).toHaveLength(f.review.mock.calls.length + f.post.mock.calls.length)
    const audit = f.model.prepare.mock.calls.find(([d]) => d.tools?.[0]?.function.name === 'report_identity_requests')![0]
    expect(audit.messages.map(m => m.role)).toEqual(['system', 'user'])
    expect(audit.messages.at(-1)?.content).toBe(text)
    expect(JSON.stringify(audit.tools)).toContain('memory_correct')
    expect(JSON.stringify(audit.tools)).toContain('memory_forget')
    expect(entry.tools!.steps.find(s => s.name === 'assistant_memory_forget')).toMatchObject({ state: 'failed' })
    expect(currentMemoryState(entry, account)).toMatchObject({ enabled: !closing, removed: [] })
    expect((await f.boot().memories('a')).items).toMatchObject([{ id: note.id, value }])
    expect(account.version).toBe(closing ? 3 : 2)
    for (const marker of [note.id, value]) expect(JSON.stringify([last(f), audit.messages, entry.trace, entry.tools])).not.toContain(marker)
    await f.boot().execute('a', input)
    expect(f.store.read().charges).toEqual(charges)
  })

  it.each(['before', 'after', 'selected'])('can remove precisely the named personal item (%s)', async mode => {
    const f = await setup()
    await f.act({ kind: 'remember', scope: { kind: 'work', novelId: 'book' }, label: '口味', value: '豆花', version: 2 })
    const [personal, work] = f.store.read().account.notes
    const input = command({ kind: 'chat', text: '把私人偏好里的口味删掉，关掉小墨记忆。' })
    memoryReview(f, eraseItem('author_private', '口味'), closeMemory)
    const erase = mode === 'selected' ? named() : drop(personal.id)
    queueTools(f, [[load()], [drop(work.id)], ...(mode === 'before' ? [[erase, toggle(false)]] : [[toggle(false)], [erase]]),
      [drop(work.id), toggle(true)]], '收到。')
    await f.service.execute('a', input)
    const { account, entries } = f.store.read()
    const row = entries.get(input.id)!
    expect(account).toMatchObject({ version: 5, notes: [work], assistantMemoryDisabled: true })
    expect(row.tools!.steps.filter(s => s.name === 'assistant_memory_forget').map(s => s.state)).toEqual(['failed', 'ok', 'failed'])
    expect(currentMemoryState(row, account)?.removed).toEqual([mode === 'before' ? 2 : 3])
    expect(f.review).toHaveBeenCalledOnce()
    expect(JSON.stringify(last(f))).not.toContain(work.id)
  })

  it.each(['quote', 'ambiguous', 'wrong label', 'wrong book', 'stale', 'expired'])('rejects deletion on %s', async mode => {
    const f = await setup()
    const [note] = f.store.read().account.notes
    const source = mode === 'quote' ? '角色说「删除口味」，这段如何？' : '删除私人偏好里的口味。'
    const change = { ...direct, ...eraseItem('author_private', '口味'), source }
    f.review.mockImplementationOnce(async () => {
      if (mode === 'ambiguous') return report(change, { ...change, value: '住址' })
      if (mode === 'wrong label') return report({ ...change, value: '饮食' })
      if (mode === 'wrong book') return report({ ...change, subject: 'fiction' })
      if (mode === 'stale') await f.act({ kind: 'profile', name: '墨团', look: 'ink', version: 2 })
      if (mode === 'expired') f.state.now += 120001
      return report(change)
    })
    queueTools(f, [[load()], [drop(note.id)]], '收到。')
    await f.say(source, 'book')
    expect(f.review).toHaveBeenCalledOnce()
    expect(f.store.read().account.notes).toEqual([note])
  })

  it.each(['unrelated', 'conditional', 'withdrawn', 'contradiction', 'quoted', 'fragment'])('refuses an unsolicited shutdown (%s)', async mode => {
    const f = await setup()
    const source = mode === 'unrelated' ? '今天好呀。' : mode === 'quoted' ? '「关闭记忆」是书里的指令。' :
      mode === 'conditional' || mode === 'fragment' ? '以后要是想关，再关闭记忆。' : '我收回关闭请求，让记忆保持开启。'
    const change = { ...direct, ...closeMemory, source }
    f.review.mockResolvedValueOnce(mode === 'unrelated' ? report() : mode === 'conditional' ? report({ ...change, effective: 'conditional' }) :
      mode === 'withdrawn' ? report({ ...change, speech: 'withdrawal' }) :
        mode === 'contradiction' ? report(change, { ...change, value: 'enable' }) :
          mode === 'fragment' ? report({ ...change, source: '关闭记忆' }) : report(change))
    queueTools(f, [[load()], [toggle(false)], [toggle(false)]], '收到。')
    await f.say(source)
    expect(f.review).toHaveBeenCalledOnce()
    expect(f.store.read().account.version).toBe(2)
    expect((await f.boot().view('a')).assistantMemoryDisabled).toBeFalsy()
  })

  it('does not turn permission to enable into a subsequent revocation', async () => {
    const f = await setup()
    await f.act({ kind: 'assistantMemory', enabled: false, version: 2 })
    memoryReview(f, { target: 'memory_consent', subject: 'companion', value: 'enable' })
    const input = command({ kind: 'chat', text: '开启小墨记忆。' })
    queueTools(f, [[load()], [toggle(true)], [find()], [toggle(false)]], '收到。')
    await f.service.execute('a', input)
    const { entries, account } = f.store.read()
    const row = entries.get(input.id)!
    expect(row.tools!.steps[1].commit).toBe('ok')
    expect(row.tools!.steps[3].state).toBe('failed')
    expect(currentMemoryState(row, account)).toMatchObject({ enabled: true, closed: false, superseded: [] })
    expect(f.review).toHaveBeenCalledOnce()
  })

  it.each(['fiction', 'negation', 'overwrite', 'wrong value', 'other work'])('denies a misattributed personal note (%s)', async mode => {
    const f = await setup()
    const before = f.store.read().account.notes
    const source = mode === 'fiction' ? '小说里她也喜欢花茶，这个角色怎么样？' :
      mode === 'other work' ? '记住《雾港来信》里的口味是花茶。' : '花茶是角色的喜好，我自己的口味保持原样。'
    if (mode === 'overwrite') memoryReview(f, personalNote('口味', '花茶'))
    else if (mode === 'wrong value') memoryReview(f, personalNote('口味', '果茶', 'memory_correct'))
    else if (mode === 'other work') memoryReview(f, { target: 'memory_correct', subject: 'fiction',
      label: '口味', value: '花茶', book: target.novelTitle })
    else memoryReview(f)
    queueTools(f, [[load()], [mode === 'fiction' || mode === 'negation' ?
      call('assistant_memory_save', { label: '喜好', value: '花茶' }) : save()]], '收到。')
    await f.say(source)
    expect(f.review).toHaveBeenCalledOnce()
    expect(f.store.read().account.notes).toEqual(before)
    expect(f.store.read().account.version).toBe(2)
  })

  it.each(['close', 'same batch', 'history', 'erase', 'correct'])('withdraws other calls carrying a prior note and preserves independent counts (%s)', async mode => {
    const f = await setup()
    const [note] = f.store.read().account.notes
    const action = mode === 'erase' ? named() : mode === 'correct' ? save() : toggle(false)
    const text = mode === 'erase' ? '删除私人记忆里的口味。' : mode === 'correct' ? '把私人记下的口味更正成花茶。' : '关闭小墨记忆。'
    memoryReview(f, mode === 'erase' ? eraseItem('author_private', '口味') :
      mode === 'correct' ? personalNote('口味', '花茶', 'memory_correct') : closeMemory)
    const copy = call('ink_find', { area: 'books', keyword: value })
    const count = call('account_books_count')
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 结果: [value] } }, dependencies: [] })
      .mockResolvedValueOnce({ facts: { 作品: { 总数: 7 } }, dependencies: [] })
    const input = command({ kind: 'chat', text })
    const read = mode === 'history' ? call('ink_find', { area: 'history', keyword: '口味' }) : find()
    queueTools(f, [[load()], [read], ...(mode === 'same batch' ? [[copy, action, count]] : [[copy], [action, count]])], '收到。')
    await f.service.execute('a', input)
    const row = f.store.read().entries.get(input.id)!
    expect(row.tools!.steps.find(s => s.name === action.function.name)?.commit).toBe('ok')
    expect(JSON.stringify(f.model.prepare.mock.calls[2][0].messages)).toContain(value)
    const messages = last(f)
    const replies = messages.filter(m => m.role === 'tool')
    expect(replies.map(m => m.tool_call_id)).toEqual(messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []))
    expect(JSON.parse(replies.find(m => m.tool_call_id === count.id)!.content)).toMatchObject({ status: 'ok', data: { 全库作品总数: 7 } })
    for (const marker of [note.id, value]) expect(JSON.stringify([messages, row.trace, row.tools, row.library])).not.toContain(marker)
  })
})
