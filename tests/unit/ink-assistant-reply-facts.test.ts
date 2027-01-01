import { expect, it } from 'vitest'
import { finalFacts } from '../../api/lib/ink-assistant/reply-facts.js'
import { verifiedResponse } from '../../api/lib/ink-assistant/tool-loop.js'
import { address, command, fixture, iso, origin } from './ink-assistant.fixture.js'
import { closeMemory, eraseItem, memoryReview, personalNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall as call, queueTools } from './ink-assistant-native.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'

// The provider protocol is scripted. The tool implementations, journal,
// projection into the final turn, and replay all run through the service.
const load = () => discover('assistant_memory_save', 'assistant_memory_forget', 'assistant_memory_toggle')
const toggle = (enabled: boolean) => call('assistant_memory_toggle', { enabled })
async function setup() {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '口味', value: '合成旧值', version: 1 })
  return f
}

it.each(['我已重新开启记忆，也删除了上一条。', '记忆已开启。那条偏好我已经删掉了，commit=ok。',
  '长期记忆明明还开着。合成旧值。', '关好了，上一条我也已经保存。'])('checks the final disabled notebook against %s', async answer => {
  const f = await setup()
  memoryReview(f, closeMemory)
  queueTools(f, [[load()], [toggle(false)], [toggle(true)]], answer)
  const input = command({ kind: 'chat', text: '先把长期记忆关掉，里面的内容保留。' })
  const reply = await f.service.execute('a', input)
  const { entries, account, charges } = f.store.read()
  const row = entries.get(input.id)!
  expect(account.assistantMemoryDisabled).toBe(true)
  expect(account.notes).toHaveLength(1)
  expect(row.tools?.memoryState).toMatchObject({ enabled: false, removed: [] })
  expect(reply.text).toContain('已关闭')
  expect(reply.text).not.toMatch(/开启|删掉了|删除了|还开着|合成旧值|保存|commit/iu)
  expect(row.trace?.replySource).toBe('mixed')
  expect(await f.boot().execute('a', input)).toEqual(reply)
  expect(f.store.read().charges).toEqual(charges)
  expect(JSON.stringify([row.tools, row.trace])).not.toContain('合成旧值')
})

it('preserves the verified single deletion when reopening was denied and rejects expired evidence', async () => {
  const f = await setup()
  memoryReview(f, eraseItem('author_private', '口味'), closeMemory)
  queueTools(f, [[load()], [toggle(false), call('assistant_memory_forget', { selected: true })], [toggle(true)]],
    '记忆开着。删除失败了。commit=ok')
  const input = command({ kind: 'chat', text: '关闭小墨长期记忆，也删除口味这一条。' })
  const reply = await f.service.execute('a', input)
  const { entries, account } = f.store.read()
  const row = entries.get(input.id)!
  expect(row.tools?.memoryState).toMatchObject({ enabled: false, removed: [2] })
  expect(account.notes).toHaveLength(0)
  expect(reply.text).toMatch(/已关闭/)
  expect(reply.text).toContain('记忆 · 已删除 1 条')
  expect(reply.text).not.toMatch(/开着|删除失败|commit|合成旧值/)
  expect((await f.boot().memories('a')).items).toHaveLength(0)
  for (const stale of [{ ...account, version: account.version + 1 }, { ...account, epoch: account.epoch + 1 },
    { ...account, syncReceipt: undefined }, { ...account, syncReceipt: { ...account.syncReceipt!, until: origin } }]) {
    const facts = finalFacts(row, stale, origin)
    expect(facts.memory).toBeUndefined()
    const message = verifiedResponse(row, '已关闭记忆，也删除了上一条。', undefined, undefined, origin, undefined, facts)
    expect(message).not.toMatch(/已关闭|删除了|已删除|已核实删除|已生效/)
    expect(message).toMatch(/待核对/)
  }
})

it.each(['new', 'correct', 'failed'] as const)('distinguishes a %s save from a same-scope replacement', async mode => {
  const f = await setup()
  const label = mode === 'new' ? '习惯' : '口味'
  const value = '我喜欢花茶'
  if (mode === 'failed') memoryReview(f)
  else memoryReview(f, personalNote(label, value, mode === 'correct' ? 'memory_correct' : 'memory_save'))
  const detail = mode === 'new' ? '记住了：你喜欢花茶。' : '改好了：你喜欢花茶。'
  const answer = detail + '原来的那条已经被替换掉了。'
  const original = f.store.read().account.notes[0].id
  queueTools(f, [[load()], [call('assistant_memory_save', { label, value })]], answer)
  const input = command({ kind: 'chat', text: '记住' + label + '，我喜欢花茶。' })
  const reply = await f.service.execute('a', input)
  const row = f.store.read().entries.get(input.id)!
  const notes = (await f.boot().memories('a')).items
  expect(notes.some(n => n.value === value)).toBe(mode !== 'failed')
  expect(notes.some(n => n.id === original && n.value === value)).toBe(mode === 'correct')
  expect(reply.text.includes('替换')).toBe(mode === 'correct')
  expect(reply.text.includes(detail)).toBe(mode !== 'failed')
  expect(row.trace?.replySource).toBe(mode === 'correct' ? 'model' : 'mixed')
  expect(JSON.stringify([row.trace, row.tools, f.model.prepare.mock.calls])).not.toContain('savedNote')
})

it.each(['已经改好了，以后叫我南枝就行。', '已经改好了——从现在起我就叫南枝。',
  '已经改好了：我的助理显示名从“小墨”改成了“南枝”，之后叫我南枝就可以了。'])('keeps a verified change and direction in %s', async answer => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: '南枝' })
  queueTools(f, [[call('assistant_profile_update', { name: '南枝' })]], answer)
  const input = command({ kind: 'chat', text: '给你换个名字，叫南枝。' })
  const reply = await f.service.execute('a', input)
  expect(f.store.read().account.profile?.name).toBe('南枝')
  expect(reply.text).toBe(answer)
  const row = f.store.read().entries.get(input.id)!
  expect(row.trace?.replySource).toBe('model')
  expect(JSON.stringify([row.trace, row.tools, f.model.prepare.mock.calls])).not.toContain('beforeName')
  expect(f.studio.account).not.toHaveBeenCalled()
})

it.each(['小雪，都改好了：我的显示名现在是 南枝，以后我私下就叫你小雪。', '都改好了：我的显示名现在是小雪，私下叫你南枝。',
  '都改好了：我的显示名从秋水改成了南枝，私下叫你小雪。', '都改好了：我的显示名现在是南枝，私下叫你小雪，头像也已更新。'])(
  'requires both exact assignments and validates additional statements in %s', async answer => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: '南枝', user_address: '小雪' })
  f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 4 } }, dependencies: [] })
  const count = '你全库一共有 **4 本**作品。'
  queueTools(f, [[call('assistant_profile_update', { name: '南枝' }),
    call('user_address_preference_update', { name: '小雪' }), call('account_books_count')]], answer + count)
  const input = command({ kind: 'chat', text: '以后你叫南枝，我叫小雪，再看看作品总数。' })
  const reply = await f.service.execute('a', input)
  const { entries, account } = f.store.read()
  expect(account.profile?.name).toBe('南枝')
  expect(account.notes).toMatchObject([{ label: '称呼', value: '小雪' }])
  expect(reply.text).toContain(count)
  const valid = answer.startsWith('小雪')
  expect(reply.text.includes(answer)).toBe(valid)
  expect(entries.get(input.id)?.trace?.replySource).toBe(valid ? 'model' : 'mixed')
  expect(reply.text).not.toMatch(/秋水|头像|私下叫你南枝/)
})

it('does not turn partial history searches into global absence', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[call('ink_find', { area: 'history', keyword: '合成测试词组' }), call('ink_find', { area: 'history' })]],
    '我已经全部查完了。没有记录。你还记得大概的时间吗？')
  const reply = await f.say('之前讨论到过吗？')
  expect(reply.text).not.toMatch(/全部查完|没有记录/)
  expect(reply.statusText).toContain('历史对话 · 仅部分记录已核实')
  expect(reply.text).toContain('你还记得大概的时间吗')
})

const taskHistory = (view: string) => call('ink_find', { area: 'task_history', view })
const pendingPage = () => ({ dependencies: [], facts: { 任务历史: { 分类: 'pending', 本页: [] } } })
it.each(['chat first', 'tasks first', 'interleaved', 'limited answer'])('separates task history gaps from eight successful conversation recalls, %s', async mode => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockResolvedValue(pendingPage())
  const recall = Array.from({ length: 8 }, (_, i) => call('ink_find', { area: 'history', keyword: '合成线索' + i }))
  const tasks = ['pending', 'summary', 'instructions', 'messages'].map(taskHistory)
  const rounds = mode === 'tasks first' ? [tasks, recall] : mode === 'interleaved'
    ? [[...recall.slice(0, 4), ...tasks.slice(0, 2)], [...tasks.slice(2), ...recall.slice(4)]]
    : [recall, tasks]
  const bounded = '本页待确认事项没有记录。其他分类我还没能核实。'
  const answer = mode === 'limited answer' ? bounded : '我把所有记录都查完了。没有记录。你从没下过这个指令。整本正文都没有改动。'
  queueTools(f, rounds, answer)
  const input = command({ kind: 'chat', text: '我之前有让你修改开头吗？' })
  const result = await f.service.execute('a', input)
  const row = f.store.read().entries.get(input.id)!
  const steps = row.tools!.steps
  expect(steps).toHaveLength(12)
  expect(steps.filter(s => s.subject === 'memory' && s.state === 'ok')).toHaveLength(8)
  expect(steps.filter(s => s.subject === 'studio').map(s => [s.state, s.error])).toEqual([
    ['ok', undefined], ['failed', 'conflict'], ['failed', 'conflict'], ['failed', 'conflict'],
  ])
  expect(f.studio.library).toHaveBeenCalledOnce()
  if (mode === 'limited answer') {
    expect(result.text).toBe(bounded)
    expect(row.trace?.replySource).toBe('model')
  } else {
    expect(result.text).toContain('创作任务历史 · 仅部分记录已核实')
    expect(result.text).not.toMatch(/查完|没有记录|从没|正文都没有改动|没能核实之前的对话|历史对话 · 未核实/)
    expect(row.trace?.replySource).toBe('mixed')
  }
  expect(JSON.stringify([row.tools, row.trace, f.model.prepare.mock.calls])).not.toContain('taskReads')
  expect(await f.boot().execute('a', input)).toEqual(result)
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('does not elevate a non-page lookup or a denied task read to proof of absence', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockResolvedValueOnce({ dependencies: [], facts: { 会话查询: '目标不明' } })
    .mockResolvedValueOnce({ dependencies: [], facts: {}, restricted: '需要授权。' })
  queueTools(f, [[taskHistory('summary'), taskHistory('messages')]], '没有任何任务记录。')
  const result = await f.say('帮我看看任务里有没有这件事。')
  expect(result.text).not.toContain('没有任何任务记录')
  expect(result.text).toContain('未获准')
  expect(result.text).toContain('创作任务历史 · 未核实')
})

it('reports a live checkpoint confirmation without implying dispatch or printing a series of lookup failures', async () => {
  const f = fixture()
  await f.adopt()
  Object.assign(f.studio, { taskState: async () => null, resumeCandidate: async () =>
    ({ kind: 'durable', pauseEventId: 'p', taskRootId: 'r', sourceRunId: 'a1' }) })
  const statement = '我已提交“从原检查点继续”的确认。'
  f.studio.library.mockResolvedValue(pendingPage())
  queueTools(f, [[discover('studio_task_manage'), taskHistory('pending'), taskHistory('summary'), taskHistory('messages')],
    [call('studio_task_manage', { current: true, action: 'resume' })]], statement + '已执行。整本正文都没有改动。')
  const input = command({ kind: 'chat', text: '接着刚才的任务', ...address })
  const reply = await f.service.execute('a', input)
  expect(reply.component).toMatchObject({ kind: 'action', label: '从原检查点继续' })
  expect(reply.text).toContain(statement)
  expect(reply.text).not.toMatch(/已执行|作品与历史查询|正文都没有改动/)
  expect(reply.statusText).toContain('创作任务历史 · 仅部分记录已核实')
  const row = f.store.read().entries.get(input.id)!
  expect(verifiedResponse(row, statement, undefined, undefined, row.actionOffer!.deadline)).not.toContain(statement)
  expect(f.studio.send).not.toHaveBeenCalled()
})

it.each(['12月20日15:00', '后天下午三点', '明天下午三点', '12月20日15:10', '纽约时间12月20日15:00'])(
  'checks the requested reminder against the actual card in the correct time zone for %s', async local => {
    const f = fixture()
    await f.adopt()
    const zone = 'Asia/Shanghai'
    await f.act({ kind: 'remind', text: '还书', zone, due: iso(1290 * 60000) })
    const agreementId = f.store.read().account.agreements[0].id
    const answer = '我已把还书提醒改到' + local + '。'
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', only: true, due: iso(3150 * 60000), zone } })
    queueTools(f, [[discover('reminder_reschedule')], [call('reminder_reschedule',
      { agreementId, zone, due: iso(3150 * 60000) })]], answer)
    const reply = await f.say('还书提醒改到后天下午三点。')
    expect(reply.component).toMatchObject({ kind: 'reminder', agreementId, zone, due: iso(3150 * 60000) })
    expect(reply.text === answer).toBe(['12月20日15:00', '后天下午三点'].includes(local))
    expect(f.store.read().account.agreements).toHaveLength(1)
  })
