import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import type { Prisma, PrismaClient } from '@prisma/client'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { describe, expect, it, vi } from 'vitest'
import { accountToolsAllowed } from '../../api/lib/ink-assistant/account-context.js'
import { bindLibrary } from '../../api/lib/ink-assistant/lookup-tools.js'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { readChapter } from '../../api/lib/ink-assistant/reading.js'
import { recordReadTools } from '../../api/lib/ink-assistant/read-policy.js'
import { contextFor, inheritAccess, readableSource, readableTurns } from '../../api/lib/ink-assistant/history.js'
import type { LibraryQuery } from '../../api/lib/ink-assistant/catalog-query.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'

function setup() {
  const rules: { toolName: string; permission: 'deny' | 'ask' | 'allow' }[] = []
  const query = vi.fn(async (sql: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
    if (!Array.isArray(sql)) throw new Error('Unexpected manuscript or history query')
    expect(sql.join('')).toContain('FOR SHARE')
    expect(values).toEqual(['a'])
    return [{ tool_rules: rules }]
  })
  const chapter = vi.fn(async () => ({ title: '灯塔', content: '灯塔上的灯熄了。' }))
  const db = { $queryRaw: query, chapter: { findFirst: chapter } } as unknown as PrismaClient
  const f = fixture()
  f.studio.accountAllowed.mockImplementation((owner, tools, shelf) => accountToolsAllowed(db, owner, tools, shelf))
  f.studio.library.mockImplementation((owner, request) => readLibrary(db, owner, request, async () => []))
  f.studio.excerpt.mockImplementation((owner, novel, request) => readChapter(db, owner, novel, request))
  f.studio.chapter.mockImplementation(studioBridge(db).chapter)
  return { ...f, rules, query, chapter }
}

const history = { page: 1, taskHistory: { view: 'summary' } } satisfies LibraryQuery
const projections: [string, LibraryQuery][] = [
  ['account_novels', { page: 1, books: true }],
  ['account_novels', { page: 1, titles: ['其他作品'], settings: 'characters' }],
  ['chapter_read', { page: 1, chapters: { index: 2 } }],
  ['chapter_read', { page: 1, chapters: {}, keyword: '邮戳' }],
  ['project_search', { page: 1, chapters: {}, keyword: '邮戳' }],
  ['chapter_list_summaries', { page: 1, chapters: {}, titleOnly: true }],
  ['task_context_list', { page: 1, tasks: true }],
  ['task_context_list', history],
  ['task_context_read', history],
  ['task_context_read', { page: 1, tasks: true, details: true }],
  ['task_context_read', { page: 1, tasks: true, files: true }],
  ['read_file', { page: 1, taskHistory: { view: 'attachments', attachmentText: true } }],
  ['plan_read', { page: 1, materials: 'plans' }],
  ['research_report_read', { page: 1, materials: 'all' }],
  ['memory_search', { page: 1, settings: 'world' }],
]
describe.each(['deny', 'ask'] as const)('private workspace queries with %s', permission => {
  it.each(projections)('checks %s before resolving a title, enumerating candidates or reading private data %j', async (toolName, request) => {
    const f = setup()
    f.rules.push({ toolName, permission })
    const page = await f.studio.library('a', request)
    expect(page).toEqual({ facts: {}, dependencies: [], restricted: expect.stringContaining('权限') })
    expect(f.query).toHaveBeenCalledTimes(1)
  })

  it('does not read or send a newly saved chapter just because a prior watch is active', async () => {
    const f = setup()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
    f.rules.push({ toolName: 'chapter_read', permission })
    const saved = { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 } as const
    expect(await f.service.observe('a', saved)).toBeNull()
    expect(f.studio.chapter).toHaveBeenCalled()
    expect(f.chapter).not.toHaveBeenCalled()
    expect(f.model.prepare).not.toHaveBeenCalled()
    f.rules[0].permission = 'allow'
    f.model.prepare.mockImplementationOnce(async () => {
      f.rules[0].permission = permission
      return f.post
    })
    expect(await f.service.observe('a', saved)).toBeNull()
    expect(f.chapter).toHaveBeenCalledOnce()
    expect(f.model.prepare).toHaveBeenCalledOnce()
    expect(f.post).not.toHaveBeenCalled()
  })

  it('blocks the direct route and does not send a blocked chapter to the provider', async () => {
    const f = setup()
    f.rules.push({ toolName: 'chapter_read', permission })
    await f.adopt()
    queueTools(f, [[discover('chapter_read')], [nativeCall('chapter_read', { book: '春汛', index: 1, start: true })]])
    await f.say('看看《春汛》的第一章开头')
    expect(f.chapter).not.toHaveBeenCalled()
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('灯塔上的灯熄了。')
    expect(f.query).toHaveBeenCalled()
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content).toContain('failed')
  })

  it('sends a restricted hint to ink_find, never the prior result or a guessed ID', async () => {
    const f = setup()
    f.rules.push({ toolName: 'chapter_read', permission })
    await f.adopt()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [{ id: 'find', type: 'function', function: {
      name: 'ink_find', arguments: JSON.stringify({ area: 'chapters', book: '春汛', chapter: 1 }),
    } }] })
    const input = command({ kind: 'chat', text: '我在写的故事是不是有一个跟信件有关的？', zone: 'Asia/Shanghai' })
    await f.service.execute('a', input)
    const result = f.model.prepare.mock.calls.at(-1)![0].messages.find(row => row.role === 'tool')
    const hint = permission === 'deny' ? '这项读取已在你的创作区权限设置里关闭。' : '这项读取需要你本人授权。请到创作区核对权限。'
    expect(JSON.parse(result!.content)).toEqual({ status: 'failed', data: { error: 'access_denied', 提示: hint } })
    expect(f.chapter).not.toHaveBeenCalled()
    const row = f.store.read().entries.get(input.id)!
    expect(row.tools?.steps.map(s => [s.name, s.subject, s.state, s.error])).toEqual([['ink_find', 'chapter', 'failed', 'denied']])
    expect(JSON.stringify([result, row.tools?.steps])).not.toMatch(/春汛|灯塔|信件|chapter-2|novelId|chapterId/)
    expect(row.dependencies ?? []).toEqual([])
    expect(f.query).toHaveBeenCalled()
  })
})

it.each(['style', 'skill'] as const)('limits an approved %s shelf to the owner and the original display turn', async shelf => {
  const f = setup()
  const tool = shelf === 'style' ? 'style_profile_get' : 'skill_catalog'
  f.rules.push({ toolName: tool, permission: 'ask' }, { toolName: 'chapter_read', permission: 'deny' })
  const id = command({ kind: 'chat', text: '查看清单' }).id
  const offer = { kind: 'shelf' as const, shelf, search: '', enabled: false, page: 1 }
  const page = {
    version: 1, owner: 'a', turnId: id, novelId: 'book', stage: 'page', title: '雾港来信',
    stamp: '', deadline: origin, command: offer, readApproved: true,
  } as const
  const row: RecordEntry = {
    turn: { id, at: new Date().toISOString(), reply: { text: '仅本次展示' } }, scope: 'book',
    phase: 'done', fingerprint: '', epoch: 0, version: 1, craftOffer: page,
  }
  const rows = [row,
    { ...row, craftOffer: { ...page, owner: 'other' } }, { ...row, craftOffer: { ...page, turnId: 'stale' } },
    { ...row, craftOffer: { ...page, novelId: 'other' } }, { ...row, craftOffer: { ...page, readApproved: undefined } },
    { ...row, readTools: ['chapter_read'] }]
  const live = await readableTurns(f.studio, 'a', rows)
  expect(live[0].reply.text).toBe('仅本次展示')
  expect(JSON.stringify(live.slice(1))).not.toContain('仅本次展示')
  expect(f.studio.accountAllowed.mock.calls.filter(call => call[2] === tool)).toHaveLength(1)
  expect(await f.studio.accountAllowed('a', [tool, 'chapter_read'], tool)).toBe(false)
  expect(await f.studio.accountAllowed('a', ['chapter_read'], tool)).toBe(false)
  expect(await readableSource(f.studio, 'a', row)).toBeUndefined()
  expect(await contextFor(f.studio, 'a', [row])).toEqual([])
  f.rules[0].permission = 'deny'
  expect(JSON.stringify(await readableTurns(f.studio, 'a', [row]))).not.toContain('仅本次展示')
  f.rules[0].permission = 'allow'
  expect((await readableSource(f.studio, 'a', row))?.reply.text).toBe('仅本次展示')
})

it('binds multi-tool answers to all read permissions and masks legacy and quoted copies on revoke', async () => {
  const f = setup()
  const result = (): RecordEntry => ({
    turn: { id: command({ kind: 'chat', text: '你好' }).id, at: new Date().toISOString(), reply: { text: '旧答复' } },
    phase: 'done', fingerprint: '', epoch: 0, version: 1,
  })
  const entry = result()
  bindLibrary(entry, history, { readTools: ['task_context_list', 'task_context_read'], dependencies: [], facts: {} })
  bindLibrary(entry, { page: 1, chapters: { index: 1 } }, { readTools: ['chapter_read'], dependencies: [], facts: {} })
  expect(entry.readTools).toEqual(['task_context_list', 'task_context_read', 'chapter_read'])
  const watched = { ...result(), dependencies: [{ novelId: 'book', sessionId: 'session' }] }
  expect(recordReadTools(watched)).toContain('task_context_list')
  const old = { ...result(), library: history }
  const quoted = result()
  expect(recordReadTools(old)).toContain('task_context_read')
  inheritAccess(quoted, [old])
  expect(quoted.readTools).toContain('task_context_read')
  const rows = [entry, old, quoted]
  expect(await contextFor(f.studio, 'a', rows)).toEqual(rows)
  f.rules.push({ toolName: 'task_context_read', permission: 'deny' })
  expect(await contextFor(f.studio, 'a', rows)).toEqual([])
  expect(await readableSource(f.studio, 'a', old)).toBeUndefined()
  f.rules[0].permission = 'ask'
  expect(await readableSource(f.studio, 'a', quoted)).toBeUndefined()
  f.rules[0].permission = 'allow'
  expect(await readableSource(f.studio, 'a', entry)).toBeDefined()
})
