import { memoryReview, closeMemory, eraseItem, erasePrevious, personalNote } from './ink-assistant-memory.fixture.js'
import { describe, expect, it } from 'vitest'
import { currentMemoryState, withdrawMemory } from '../../api/lib/ink-assistant/memory-state.js'
import type { Message } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const toggle = (enabled: boolean) => nativeCall('assistant_memory_toggle', { enabled })
const previous = () => nativeCall('assistant_memory_forget', { previous: true })
const find = () => nativeCall('assistant_memory_find')
const load = () => discover('assistant_memory_find', 'assistant_memory_toggle', 'assistant_memory_forget', 'assistant_memory_save')
const proposal = (source: string, target = 'memory_consent', value = 'enable') => ({
  source, target, value, speech: 'decision', subject: 'companion', effective: 'now', authority: 'speaker',
})
const report = (...changes: object[]) => ({ ...receipt(''), calls: [nativeCall('report_identity_requests', { changes })] })
async function setup() {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '口味', value: '杨梅冰粉', version: 1 })
  return f
}
type Fixture = Awaited<ReturnType<typeof setup>>
const messages = (f: Fixture) => f.model.prepare.mock.calls.at(-1)![0].messages
const results = (f: Fixture) => messages(f).filter(m => m.role === 'tool').map(m => JSON.parse(m.content))

// Synthetic proposals only. The service runs the actual account tools under
// its journal lock, including the independent, metered review protocol.
describe('assistant memory revocation and one-item erasure', () => {
  it('withdraws a history read performed after a save if a later batch closes memory', () => {
    const save = nativeCall('assistant_memory_save', { label: '食物', value: '点心' })
    const history = nativeCall('ink_find', { area: 'history', keyword: '点心' })
    const close = toggle(false)
    const messages: Message[] = [
      { role: 'assistant', content: '', tool_calls: [save, history] },
      { role: 'tool', tool_call_id: history.id, content: JSON.stringify({ status: 'ok',
        data: { 之前的对话: [{ 作者: '玫瑰酥', 助理: '雪花饼' }], 助理原文: '另一段原文' } }) },
    ]
    withdrawMemory(messages, { steps: [] }, undefined, false, save.id)
    expect(JSON.stringify(messages)).toContain('玫瑰酥')
    const echo = nativeCall('ink_find', { area: 'books', keyword: '玫瑰酥' })
    messages.push({ role: 'assistant', content: '', tool_calls: [echo, close] },
      { role: 'tool', tool_call_id: echo.id, content: JSON.stringify({ status: 'ok', data: { keyword: '玫瑰酥' } }) })
    const copied = withdrawMemory(messages, { steps: [] }, undefined, true, close.id)
    expect(JSON.stringify(messages)).not.toMatch(/玫瑰酥|雪花饼|另一段原文/u)
    expect(copied(['雪花饼', '其他内容'])).toBe(true)
    expect(copied({ excerpt: '另一段原文' })).toBe(true)
  })

  it.each(['forget', 'disable', 'correct'])('never commits a late memory write after %s on a second worker', async action => {
    const f = await setup()
    const note = f.store.read().account.notes[0]
    const cmd = command({ kind: 'chat', text: '请记住我喜欢杨梅冰粉。' })
    memoryReview(f, personalNote('口味', '杨梅冰粉'))
    f.post.mockImplementationOnce(async () => {
      const worker = f.boot()
      await worker.execute('a', command(action === 'forget' ? { kind: 'forget', noteId: note.id, version: 2, manage: true }
        : action === 'disable' ? { kind: 'assistantMemory', enabled: false, version: 2 }
          : { kind: 'remember', noteId: note.id, scope: note.scope, label: note.label, value: '奶茶', version: 2 }))
      return { ...receipt(''), calls: [nativeCall('assistant_memory_save', { label: '口味', value: '杨梅冰粉' })] }
    })
    await f.service.execute('a', cmd)
    const expected = action === 'forget' ? [] : [action === 'correct' ? '奶茶' : '杨梅冰粉']
    expect(f.store.read().account.notes.map(n => n.value)).toEqual(expected)
    expect(f.store.read().account.version).toBe(3)
    expect(f.review).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.store.read().charges.filter(row => row.request === cmd.id)).toHaveLength(1)
  })

  it('does not fall back to a same-label personal note when work access is revoked', async () => {
    const f = await setup()
    await f.act({ kind: 'remember', scope: { kind: 'work', novelId: 'book' }, label: '口味', value: '桂花蜜', version: 2 })
    const before = f.store.read().account.notes
    f.state.allowed = false
    memoryReview(f, eraseItem('fiction', '口味'))
    queueTools(f, [[load()], [nativeCall('assistant_memory_forget', { id: before[1].id })]], '收到。')
    await f.say('删除作品里的那条设定。')
    expect(results(f).at(-1).status).toBe('failed')
    expect(f.store.read().account.notes).toEqual(before)
    expect(JSON.stringify(messages(f))).not.toContain('桂花蜜')
  })

  it('keeps an earlier commit for audit while withdrawing its authority and provider context', async () => {
    const f = await setup()
    const text = '先叫我阿夏，再关闭小墨记忆。'
    memoryReview(f, { target: 'user_address', subject: 'author_private', value: '阿夏' }, closeMemory)
    const input = command({ kind: 'chat', text })
    queueTools(f, [[load()], [nativeCall('user_address_preference_update', { name: '阿夏' })],
      [find()], [toggle(false)], [toggle(true)]], '收到。')
    await f.service.execute('a', input)
    const { account, entries } = f.store.read()
    const entry = entries.get(input.id)!
    expect(entry.tools!.steps[1].commit).toBe('ok')
    expect(currentMemoryState(entry, account)).toMatchObject({ enabled: false, closed: true, superseded: [1] })
    expect(results(f)[1].commit).toBe('superseded')
    expect(results(f).at(-1).status).toBe('failed')
    expect(f.review).toHaveBeenCalledOnce()
    expect(JSON.stringify(messages(f))).not.toContain('杨梅冰粉')
  })

  it('rejects a reverse toggle before or after shutdown, scrubs old results and preserves an independent lookup', async () => {
    const f = await setup()
    const id = f.store.read().account.notes[0].id
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 7 } }, dependencies: [] })
    const input = command({ kind: 'chat', text: '停用长期记忆，再查作品数量。' })
    memoryReview(f, closeMemory)
    queueTools(f, [[load()], [find()], [toggle(true), toggle(false), find(), toggle(true)],
      [nativeCall('ink_find', { area: 'history', keyword: '口味' }),
        nativeCall('assistant_memory_save', { label: '测试', value: '作品数量' }), nativeCall('account_books_count')],
      [toggle(false)]], '收到。')
    await f.service.execute('a', input)
    const before = f.store.read()
    const entry = before.entries.get(input.id)!
    const steps = entry.tools!.steps
    expect(steps.map(s => s.state)).toEqual(['ok', 'ok', 'failed', 'ok', 'failed', 'failed', 'failed', 'failed', 'ok', 'ok'])
    expect(steps[3].commit).toBe('ok')
    expect(steps[9]).toMatchObject({ readOnly: true })
    expect(steps[9].commit).toBeUndefined()
    expect(results(f).at(-1)).toMatchObject({ commit: 'unchanged', data: { enabled: false } })
    expect(results(f).at(-2).data).toMatchObject({ 全库作品总数: 7 })
    expect(f.review).toHaveBeenCalledOnce()
    expect(before.account).toMatchObject({ version: 3, assistantMemoryDisabled: true, notes: [{ id }] })
    expect(JSON.stringify(f.model.prepare.mock.calls[2][0].messages)).toContain('杨梅冰粉')
    for (const [draft] of f.model.prepare.mock.calls.slice(3)) {
      expect(JSON.stringify(draft.messages)).not.toContain(id)
      expect(JSON.stringify(draft.messages)).not.toContain('杨梅冰粉')
    }
    expect(currentMemoryState(entry, before.account)).toMatchObject({ closed: true, enabled: false, removed: [] })
    await f.boot().execute('a', input)
    expect(f.store.read().charges).toEqual(before.charges)
    expect((await f.boot().memories('a')).items).toMatchObject([{ id }])
  })

  it.each(['same batch', 'next batch'])('deletes the one verified previous note without reopening (%s)', async mode => {
    const f = await setup()
    f.state.now++
    memoryReview(f, personalNote('喜好', '旧钟楼'))
    queueTools(f, [[load()], [nativeCall('assistant_memory_save', { label: '喜好', value: '旧钟楼' })]], '收到。')
    await f.say('请记住我喜欢旧钟楼。')
    const [other, target] = f.store.read().account.notes
    const text = '别再留新偏好了，刚保存的那一项也请删了。'
    const input = command({ kind: 'chat', text })
    f.review.mockResolvedValueOnce(report(proposal(text, 'memory_erasure', 'previous'), proposal(text, 'memory_consent', 'disable')))
    queueTools(f, [[load()], ...(mode === 'same batch' ? [[toggle(false), previous()]] : [[toggle(false)], [previous()]]),
      [previous(), toggle(false), toggle(true)]], '收到。')
    await f.service.execute('a', input)
    const { account, entries } = f.store.read()
    const entry = entries.get(input.id)!
    expect(f.review).toHaveBeenCalledTimes(2)
    expect(account).toMatchObject({ version: 5, assistantMemoryDisabled: true, notes: [other] })
    expect(entry.tools!.steps[2]).toMatchObject({ name: 'assistant_memory_forget', state: 'ok', commit: 'ok' })
    expect(currentMemoryState(entry, account)).toMatchObject({ version: 5, closed: true, enabled: false, removed: [2] })
    expect(currentMemoryState(entry, { ...account, epoch: 1 })).toBeUndefined()
    expect(currentMemoryState(entry, { ...account, version: 6 })).toBeUndefined()
    expect(currentMemoryState(entry, { ...account, assistantMemoryDisabled: false })).toBeUndefined()
    expect(currentMemoryState(entry, { ...account, syncReceipt: undefined })).toBeUndefined()
    expect(currentMemoryState({ ...entry, phase: 'unknown' }, account)).toBeUndefined()
    const exposed = JSON.stringify([messages(f), entry.trace, entry.tools])
    for (const value of [other.id, target.id, other.value, target.value]) expect(exposed).not.toContain(value)
    expect((await f.boot().memories('a')).items.map(n => n.id)).toEqual([other.id])
    expect((await f.boot().view('a')).assistantMemoryDisabled).toBe(true)
    expect(results(f).at(-3)).toMatchObject({ commit: 'unchanged', data: { alreadyRemoved: true } })
    expect(results(f).at(-2)).toMatchObject({ commit: 'unchanged', data: { enabled: false } })
  })

  it.each(['missing', 'wrong account', 'stale version', 'two notes', 'work note', 'unverified'])(
    'does not guess a recent item or accept a substituted id for %s', async mode => {
      const f = await setup()
      await f.adopt('b')
      await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '口味', value: '红糖糍粑', version: 1 }, 0, 'b')
      if (mode === 'missing') await f.store.locked('a', async tx => { delete tx.account.syncReceipt })
      if (mode === 'stale version') await f.act({ kind: 'profile', version: 2, name: '小墨', look: 'fish' })
      if (mode === 'two notes') await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '颜色', value: '深蓝', version: 2 })
      if (mode === 'work note') await f.act({ kind: 'remember', scope: { kind: 'work', novelId: 'book' }, label: '口味', value: '豆花', version: 2 })
      const before = f.store.read().account.notes
      const b = f.store.read('b').account
      const text = mode === 'unverified' ? '关闭记忆。' : '关闭记忆，也删掉刚刚保存的那条个人偏好。'
      if (mode === 'unverified') memoryReview(f, closeMemory)
      else memoryReview(f, closeMemory, erasePrevious)
      const untrusted = nativeCall('assistant_memory_forget', { id: b.notes[0].id })
      queueTools(f, [[load()], [toggle(false)], [mode === 'wrong account' ? untrusted : previous()]], '收到。')
      await f.say(text)
      expect(results(f).at(-1)).toMatchObject({ status: 'failed' })
      expect(f.review).toHaveBeenCalledOnce()
      expect(f.store.read().account).toMatchObject({ assistantMemoryDisabled: true, notes: before })
      expect(f.store.read('b').account).toEqual(b)
      expect(JSON.stringify(messages(f))).not.toContain(b.notes[0].id)
    })

  it.each(['enable', 'withdrawn', 'quote', 'not author', 'expired', 'concurrent', 'unknown', 'empty', 'duplicate'])(
    'requires independent evidence from a fresh request to enable memory (%s)', async mode => {
      const f = await setup()
      await f.act({ kind: 'assistantMemory', enabled: false, version: 2 })
      const text = mode === 'quote' ? '「重新开启记忆」' : '重新开启小墨长期记忆。'
      const change = proposal(text)
      f.review.mockImplementationOnce(async () => {
        if (mode === 'unknown') throw Error('interrupted')
        if (mode === 'empty') return receipt('')
        if (mode === 'duplicate') return report(change, change)
        if (mode === 'withdrawn') return report({ ...change, speech: 'withdrawal' })
        if (mode === 'not author') return report({ ...change, authority: 'reported' })
        if (mode === 'expired') f.state.now += 120001
        if (mode === 'concurrent') await f.act({ kind: 'profile', version: 3, name: '小墨', look: 'fish' })
        return report(change)
      })
      const input = command({ kind: 'chat', text })
      queueTools(f, [[load()], [toggle(true)], [toggle(true), find()]], '收到。')
      await f.service.execute('a', input)
      const before = f.store.read()
      expect(f.review).toHaveBeenCalledOnce()
      expect(before.account.assistantMemoryDisabled).toBe(mode !== 'enable')
      expect(before.account.version).toBe(['enable', 'concurrent'].includes(mode) ? 4 : 3)
      if (mode === 'enable') expect(JSON.stringify(messages(f))).toContain('杨梅冰粉')
      else expect(JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages))).not.toContain('杨梅冰粉')
      await f.boot().execute('a', input)
      expect(f.store.read().charges).toEqual(before.charges)
      expect(f.review).toHaveBeenCalledOnce()
    })
})
