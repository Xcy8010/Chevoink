import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { queryFor } from '../../api/lib/ink-assistant/lookup-tools.js'
import { historyEvidence, type TaskHistoryView } from '../../api/lib/ink-assistant/task-history-query.js'
import type { HistoryRow } from '../../api/lib/ink-assistant/task-history-rows.js'
import { command, fixture, target } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const rules = vi.hoisted(() => vi.fn().mockResolvedValue([]))
vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: rules }))

const find = (area: string, args: object = {}) => nativeCall('ink_find', { area, ...args })
const history = (view: TaskHistoryView, args: object = {}) => find('task_history', { page: 1, view, ...args })
const selection = { book: target.novelTitle, session: target.title }
const results = (f: ReturnType<typeof fixture>) => f.model.prepare.mock.calls.at(-1)![0].messages
  .filter(message => message.role === 'tool').map(message => JSON.parse(message.content))

// Script the incoming provider protocol only. Inspect the service's outgoing
// messages and persisted steps, independently of the model's final wording.
it('keeps the last authorized view and independent lookups after a progress query', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockImplementation(async (owner, query) => {
    expect(owner).toBe('a')
    if (query.books) return { dependencies: [], facts: { 作品: { 总数: 2 } } }
    if (!query.taskHistory) return { dependencies: [], facts: { 任务会话: { 本页: [{ 状态: '已暂停' }] } } }
    const view = query.taskHistory.view
    const rows = view === 'changes' ? [] : [{ 摘录: '讨论过结尾' }]
    return { dependencies: [], session: 'thread', facts: { 任务历史: { 分类: view, 本页: rows } } }
  })
  const request = command({ kind: 'chat', text: '先告诉我它上次做到哪里，不要开始执行。' })
  queueTools(f, [
    [find('sessions', { details: true, ...selection }), history('summary', selection)],
    [history('messages'), history('changes')],
    [history('todos'), history('instructions')],
    [history('todos', selection), find('books')],
  ])
  await f.service.execute('a', request)
  expect(f.studio.library).toHaveBeenCalledTimes(5)
  expect(f.studio.library.mock.calls[3][1]).toMatchObject({ session: 'thread', title: target.title, taskHistory: { view: 'changes' } })
  const receipts = results(f)
  expect(receipts[0].data.范围).toContain('缺少摘录')
  expect(receipts[2].data.任务历史.本页).toEqual([{ 摘录: '讨论过结尾' }])
  expect(receipts[3]).toMatchObject({ status: 'ok', data: { 范围: expect.stringMatching(/指定会话.*本页无可展示.*不能据此断言正文没改过/) } })
  for (const failure of receipts.slice(4, 7)) {
    expect(failure).toMatchObject({ status: 'failed', data: { error: 'incompatible_context', 提示: expect.stringContaining('changes') } })
  }
  expect(receipts[7]).toMatchObject({ status: 'ok', data: { 作品: { 总数: 2 } } })
  expect(f.store.read().entries.get(request.id)?.tools?.steps.slice(4, 7).map(step => step.error))
    .toEqual(['conflict', 'conflict', 'conflict'])
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('does not read other views after pending, including in the same batch and after successful chat recall', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockResolvedValue({ dependencies: [], facts: { 任务历史: { 分类: 'pending', 本页: [] } } })
  queueTools(f, [
    [find('history', { keyword: '第一章' }), find('history', { keyword: '撤销' })],
    [history('pending'), history('summary')],
    [history('instructions', { keyword: '第一章' }), history('messages', { keyword: '删' })],
  ])
  await f.say('我什么时候让你删第一章了？')
  const receipts = results(f)
  expect(receipts.map(result => result.status)).toEqual(['ok', 'ok', 'ok', 'failed', 'failed', 'failed'])
  expect(receipts[2].data.范围).toContain('仅待授权和待回答事项')
  for (const result of receipts.slice(3)) {
    expect(result.data).toMatchObject({ error: 'incompatible_context', 提示: expect.stringMatching(/pending.*未执行.*不要重复尝试/) })
  }
  expect(f.studio.library).toHaveBeenCalledOnce()
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('keeps the history binding across ordinary searches, including cached reads and later rounds', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockImplementation(async (_, q) => q.taskHistory ? {
    dependencies: [{ novelId: 'book', sessionId: 'thread' }], session: 'thread',
    facts: { 任务历史: { 分类: q.taskHistory.view, 本页: [{ 序号: 2 }] } }, pins: [{ index: 2, key: 'pin' }],
  } : { dependencies: [{ book: true, novelId: 'book' }], facts: {} })
  const request = command({ kind: 'chat', text: '查当前会话待确认的事项和作品列表。', novelId: 'book', sessionId: 'thread' })
  const target = { current: 'session', keyword: '岸' }
  queueTools(f, [
    [history('summary', target), history('pending'), find('books'), history('summary', target)],
    [find('sessions'), history('messages'), history('pending', { session: '另一个' }),
      history('pending', { keyword: '潮' }), history('pending', { item: 2 })],
    [find('books'), history('pending', { item: 1 }), find('task_history', { page: 2 }), find('sessions')],
  ])
  await f.service.execute('a', request)
  expect(results(f).map(r => r.data.error ?? r.status)).toEqual([
    'ok', 'ok', 'ok', 'incompatible_context', 'ok', 'incompatible_context', 'incompatible_context',
    'incompatible_context', 'ok', 'ok', 'incompatible_context', 'ok', 'ok',
  ])
  const row = f.store.read().entries.get(request.id)!
  expect(row.historyQuery).toMatchObject({ keyword: '岸', page: 2, session: 'thread', novelId: 'book',
    taskHistory: { item: 2, view: 'pending', pins: [{ index: 2, key: 'pin' }] } })
  expect(row.library?.taskHistory).toBeUndefined()
  expect(row.dependencies).toEqual(expect.arrayContaining([{ novelId: 'book', sessionId: 'thread' }, { novelId: 'book', book: true }]))
  queueTools(f, [[history('messages', { session: '独立目标' })]])
  await f.say('下一条查另一个会话。')
  expect(f.studio.library).toHaveBeenLastCalledWith('a', expect.objectContaining({ title: '独立目标', taskHistory: { view: 'messages' } }))
})

it('does not let an intervening page select candidates or turn task history into a Studio offer', async () => {
  const f = fixture()
  await f.adopt()
  const catalog = vi.fn().mockResolvedValue([{ name: 'chapter_merge', title: '合并章节', approval: true, read: false }])
  Object.assign(f.studio, { catalog })
  f.studio.library.mockImplementation(async (_, q) => q.taskHistory ? {
    dependencies: [], choices: [{ novelId: 'book', session: 'thread' }], facts: { 候选会话: [{ 序号: 1 }] },
  } : { dependencies: [], facts: {} })
  const studio = (action: string) => nativeCall('ink_studio', { action, keyword: 'chapter_merge', current: true })
  queueTools(f, [[history('summary', { session: '重名' }), studio('catalog'), find('books'),
    studio('prepare'), studio('catalog'), find('task_history', { choice: 1 }), history('messages')]])
  const request = command({ kind: 'chat', text: '合并两个章节', novelId: 'book', sessionId: 'thread' })
  await f.service.execute('a', request)
  expect(results(f).map(r => r.data.error ?? r.status)).toEqual([
    'ok', 'ok', 'ok', 'incompatible_context', 'ok', 'missing_target', 'missing_target',
  ])
  expect(catalog).toHaveBeenCalledTimes(2)
  expect(f.studio.library).toHaveBeenCalledTimes(2)
  expect(f.store.read().entries.get(request.id)?.studioOffer).toBeUndefined()
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('classifies ordinary catalog restrictions without returning protected facts', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockResolvedValue({ dependencies: [], restricted: '权限受限', facts: { 正文: '隐藏字段' } })
  const request = command({ kind: 'chat', text: '看下目录。' })
  queueTools(f, [['books', 'characters', 'world', 'materials', 'plans', 'files', 'reports'].map(area => find(area))])
  await f.service.execute('a', request)
  const all = results(f)
  expect(all).toHaveLength(7)
  expect(all.every(r => r.status === 'failed' && r.data.error === 'access_denied')).toBe(true)
  expect(JSON.stringify(all)).not.toContain('隐藏字段')
  expect(f.store.read().entries.get(request.id)?.tools?.steps.map(s => s.error)).toEqual(Array(7).fill('denied'))
})

it('distinguishes denied, stale, malformed, missing and ambiguous results without disclosing private identifiers', async () => {
  const f = fixture()
  await f.adopt()
  const secret = { 内容: '不再可读' }
  f.studio.library.mockResolvedValueOnce({ dependencies: [], facts: secret, restricted: '读取需要授权。' })
    .mockResolvedValueOnce({ dependencies: [], facts: secret, changed: true })
    .mockResolvedValueOnce({ dependencies: [], facts: { 任务历史: { 分类: 'messages', ...secret } } })
  queueTools(f, [[history('summary'), history('summary', { page: 2 }), history('summary', { page: 3 }),
    history('summary', { page: 10_001 }), history('summary', { current: 'session' })]])
  await f.say('看一下任务历史')
  const receipts = results(f)
  expect(receipts.map(result => result.data.error)).toEqual([
    'access_denied', 'version_changed', 'tool_unavailable', 'invalid_arguments', 'missing_target',
  ])
  expect(JSON.stringify(receipts)).not.toContain('不再可读')
  expect(f.studio.library).toHaveBeenCalledTimes(3)

  f.studio.library.mockResolvedValueOnce({ dependencies: [], facts: { 候选会话: [{ 序号: 1 }, { 序号: 2 }] },
    choices: [{ novelId: 'private-1', session: 'first' }, { novelId: 'private-2', session: 'second' }] })
  queueTools(f, [[history('messages', { session: target.title }), find('task_history', { choice: 2 })]])
  await f.say('看看这个会话的消息')
  const candidates = results(f)
  expect(candidates[0].data.范围).toContain('尚未查历史')
  expect(candidates[1]).toMatchObject({ status: 'failed', data: { error: 'missing_target' } })
  expect(JSON.stringify(candidates)).not.toMatch(/private-|first|second/)
  expect(f.studio.library).toHaveBeenCalledTimes(4)
})

it('honors pinned records and document grants without expanding a selected scope', () => {
  const first = queryFor({ area: 'task_history', view: 'messages', keyword: '南岸', ...selection })!
  first.taskHistory!.pins = [{ index: 4, key: 'private' }]
  for (const extra of [{ book: '另一部' }, { session: '另一条' }, { keyword: '西岸' }, { item: 3 },
    { view: 'attachments' as const, attachmentText: true }]) {
    expect(queryFor({ area: 'task_history', ...extra }, first)).toBeUndefined()
  }
  const pinned = queryFor({ area: 'task_history', item: 4 }, first)!
  expect(queryFor({ area: 'task_history', view: 'instructions' }, pinned)).toBeUndefined()
  expect(queryFor({ area: 'task_history', page: 2 }, pinned)).toMatchObject({ page: 2, keyword: '南岸', taskHistory: { item: 4 } })
  const attachment = { area: 'task_history', view: 'attachments', session: '远洋', attachmentText: true, keyword: '清单.txt' } as const
  expect(queryFor(attachment, undefined, { kind: 'chat', text: '仅看上传记录' })).toBeUndefined()
  const doc = queryFor(attachment, undefined, { kind: 'chat', text: '查看远洋里的清单.txt' })!
  expect(queryFor({ ...attachment, keyword: '其他.txt' }, doc)).toBeUndefined()
})

it('preserves a partial lookup without claiming the requested history was read', () => {
  const query = queryFor({ area: 'task_history', view: 'instructions' })!
  const partial = historyEvidence(query, { dependencies: [], facts: { 任务会话: { 状态: '已暂停' } } })
  expect(partial).toMatchObject({ 任务会话: { 状态: '已暂停' }, 范围: expect.stringContaining('缺少任务历史页') })
  expect(partial).not.toHaveProperty('任务历史')
  expect(historyEvidence(query, { dependencies: [], facts: {} })).toMatchObject({ error: 'tool_unavailable' })
  const wrong = historyEvidence(query, { dependencies: [], facts: { 任务历史: { 分类: 'changes', 本页: ['不应出现'] } } })
  expect(wrong).toMatchObject({ error: 'incompatible_context' })
  expect(JSON.stringify(wrong)).not.toContain('不应出现')
})

it('limits projected tool details and does not distinguish a filtered keyword hit from no match', async () => {
  const row: HistoryRow = { id: 'internal', slot: 1, position: 1, total: 1, kind: 'tool', at: new Date(0),
    thread: 'thread', novel: 'book', book: '海风', title: '归来', data: { toolName: 'chapter_edit_range', status: 'success',
      display: { kind: 'chapterDiff', before: '礁石', after: '风帆' } } }
  const raw = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([row]).mockResolvedValueOnce([])
  const db = { $queryRaw: raw } as unknown as Prisma.TransactionClient
  rules.mockResolvedValue([{ toolName: 'chapter_read', permission: 'deny' }])
  const lookup = async (keyword?: string) => {
    const query = queryFor({ area: 'task_history', view: 'changes', keyword })!
    return historyEvidence(query, await readLibrary(db, 'owner', query, async () => []))
  }
  const summary = JSON.stringify(await lookup())
  expect(summary).toContain('详情受读取权限限制')
  expect(summary).not.toMatch(/礁石|风帆|internal/)
  expect(await lookup('风帆')).toEqual(await lookup('无匹配'))
  for (const [sql] of raw.mock.calls) expect(sql.values).toContain('owner')
})
