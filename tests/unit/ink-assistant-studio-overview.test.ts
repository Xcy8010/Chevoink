import { legacyGuideFacts } from '../../api/lib/ink-assistant/guide.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { command, fixture as assistant } from './ink-assistant.fixture.js'
import { expect, it, vi } from 'vitest'
import { digest } from '../../api/lib/ink-assistant/catalog-access.js'
import type { Prisma } from '@prisma/client'
import { studioOverview, type StudioOverviewRequest } from '../../api/lib/ink-assistant/studio-overview.js'

const now = Date.parse('2026-12-28T02:00:00Z')
const earlier = new Date(now - 86_400_000)
const owner = 'writer'
const item = { novel: 'private-book', book: '夜航', at: earlier, created: earlier, total: 1 }
const session = { ...item, thread: 'private-session', title: '开篇' }
function fixture() {
  const read = vi.fn().mockResolvedValue([])
  const write = vi.fn().mockResolvedValue(1)
  const tx = { $queryRaw: read, $executeRaw: write } as unknown as Prisma.TransactionClient
  const ask = (req: Omit<StudioOverviewRequest, 'page'>) => studioOverview(tx, owner, { ...req, page: 1 }, now)
  return { ask, tx, read, write }
}

it.each([
  ['今天我写了多少字？', 'words', '今天'],
  ['我昨天码了几个字', 'words', '昨天'],
  ['看看本周已写章节', 'chapters', '本周'],
  ['本周我写了哪几章？', 'chapters', '本周'],
  ['上周更新了哪些章节', 'chapters', '上周'],
  ['《白昼》这周写了几章？', 'chapters', '本周'],
  ['查下我的最近进度', 'recent', undefined],
  ['最近的创作进度', 'recent', undefined],
  ['哪些作品很久没有更新', 'stale', undefined],
  ['有没有超过两周没更新的书', 'stale', undefined],
  ['我还有哪些未完成的任务', 'unfinished', undefined],
  ['帮我查这本书哪些章节还缺细纲', 'missing', undefined],
])('executes the selected progress scope in %s', async (text, view, period) => {
  const f = assistant()
  await f.adopt()
  const overview = vi.fn(async () => ({ text: '已查询' }))
  Object.assign(f.studio, { overview })
  queueTools(f, [[discover('studio_progress')], [nativeCall('studio_progress', { area: 'progress', view, period })]])
  await f.say(text)
  expect(overview).toHaveBeenCalledWith('a', { area: 'progress', view, period, page: 1 }, expect.any(Number))
})

it('keeps date and work follow-ups scoped to the resolved book', async () => {
  const f = assistant()
  await f.adopt()
  const overview = vi.fn(async () => ({ text: '已查询' }))
  Object.assign(f.studio, { overview })
  for (const [text, args] of [
    ['看看《白昼》这周写了哪些章节', { view: 'chapters', period: '本周', book: '白昼' }],
    ['那上周呢？', { view: 'chapters', period: '上周', book: '白昼' }],
    ['下一页', { view: 'chapters', period: '上周', book: '白昼', page: 2 }],
    ['那《旧船》呢？', { view: 'chapters', period: '上周', book: '旧船' }],
    ['超过两周没更新的作品', { view: 'stale', days: 14 }],
    ['查看我归档的作品和任务', { area: 'archive', view: 'all' }],
  ] as const) {
    const scope = { area: 'progress', page: 1, ...args }
    queueTools(f, [[discover('studio_progress')], [nativeCall('studio_progress', scope)]])
    await f.say(text, 'book')
    expect(overview).toHaveBeenLastCalledWith('a', scope, expect.any(Number))
  }
  for (const text of ['查看这本书的未完成任务', '今天写一章']) await f.say(text)
  expect(overview).toHaveBeenCalledTimes(6)
})

it.each([
  '我归档了作品《夜航》', '帮我把《夜航》归档', '翻译“帮我恢复归档作品《夜航》”',
  '如果恢复归档作品《夜航》会怎样', '别恢复这个归档', '归档作品《夜航》如何恢复',
  '可以恢复已归档的《夜航》吗？', '帮我恢复所有归档任务', '恢复《夜航》和《旧船》的归档',
  '把别人的归档《夜航》恢复', '恢复归档《夜航》然后发布作品', '恢复任务「开篇」继续执行', '恢复这个任务的执行',
  '查看今天写了多少字的字数要求', '提醒我本周哪些章节缺细纲', '帮我补齐缺少的细纲',
])('does not authorize an archive change for %s', async text => {
  const f = assistant()
  await f.adopt()
  const { tx, write } = fixture()
  Object.assign(f.studio, { overview: (user: string, req: StudioOverviewRequest) => studioOverview(tx, user, req) })
  queueTools(f, [[discover('studio_progress')], [nativeCall('studio_progress', { area: 'archive', view: 'books', book: '夜航', restore: true })]])
  await f.say(text)
  expect(write).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('uses a reference only for explicit recovery and rejects changed, mismatched or missing targets', async () => {
  const { tx, read, write } = fixture()
  const ref = { bookKey: digest(session.book), novelId: session.novel, sessionId: session.thread, updatedAt: earlier.getTime() }
  const cmd = { area: 'archive', view: 'sessions', page: 1, binding: ref, restore: true } as const
  for (const bad of [{ ...cmd, view: 'books' as const }, { ...cmd, binding: undefined }]) {
    expect((await studioOverview(tx, owner, bad, now)).changed).toBeUndefined()
  }
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...session, at: new Date(now) }])
  await studioOverview(tx, owner, cmd, now)
  expect(write).not.toHaveBeenCalled()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([session])
  write.mockResolvedValueOnce(0)
  const race = await studioOverview(tx, owner, cmd, now)
  expect(race.changed).toBeUndefined()
  expect(race.text).toContain('已变化')
})

it('never turns a list or title into authority, requires an explicit restore and reuses a pinned ordinal', async () => {
  const { ask, read, write } = fixture()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([item])
  const list = await ask({ area: 'archive', view: 'books' })
  expect(list.state?.bindings).toHaveLength(1)
  expect(list.text).not.toContain('private-book')
  expect(list.state?.restore).toBeFalsy()
  expect(write).not.toHaveBeenCalled()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([item])
  const result = await ask({ area: 'archive', view: 'books', binding: list.state?.bindings?.[0], restore: true })
  expect(result).toMatchObject({ changed: 'book', links: [{ novelId: item.novel }] })
  const [sql, ...values] = write.mock.calls[0] as [TemplateStringsArray, ...unknown[]]
  expect(sql.join('?')).toMatch(/UPDATE novels SET status = 'draft', published_at = NULL/)
  expect(sql.join('?')).not.toMatch(/visibility|agent_runs|agent_queued_requests/)
  expect(values).toEqual([item.novel, owner, earlier])
})

it('narrows repeated session names by confirmed book only within the candidates just seen', async () => {
  const { ask, read, write } = fixture()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...session, total: 2 },
    { ...session, total: 2, novel: 'other', book: '旧船', thread: 'another' }])
  const first = await ask({ area: 'archive', view: 'sessions', title: '开篇' })
  expect(first.state?.choose).toBe(true)
  expect(write).not.toHaveBeenCalled()
  expect(first.state?.bindings?.some(x => x.bookKey === digest('陌生书'))).toBe(false)
  expect(first.state?.bindings?.find(x => x.bookKey === digest('旧船'))).toMatchObject({ novelId: 'other', sessionId: 'another' })
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([session])
  const result = await ask({ area: 'archive', view: 'sessions', binding: first.state?.bindings?.[0], restore: true })
  expect(result).toMatchObject({ changed: 'session', links: [{ novelId: session.novel, sessionId: session.thread }] })
  expect(write.mock.calls[0][0].join('?')).toMatch(/UPDATE agent_sessions s SET status = 'active'/)
})

it('checks rules before exposing the catalog and never restores a still ambiguous operation', async () => {
  const { ask, read, write } = fixture()
  read.mockResolvedValueOnce([{ tool_rules: [{ toolName: 'account_novels', permission: 'ask' }] }])
  const result = await ask({ area: 'archive', view: 'books', book: '夜航', restore: true })
  expect(result.text).toContain('权限')
  expect(read).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
})

it('uses a half-open UTC+8 period and never labels edited chapter totals as words added', async () => {
  const { ask, read } = fixture()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...item, chapter: 'ch', title: '旧船', words: 8795,
    newCount: 0, newWords: 0n, oldCount: 1, orderNo: 4 }])
  const result = await ask({ area: 'progress', view: 'words', period: '今天' })
  expect(result.text).toContain('目前共 0 字')
  expect(result.text).toContain('无法核算净增')
  expect(result.links?.[0]).toMatchObject({ chapterId: 'ch', novelId: item.novel })
  const sql = read.mock.calls[1][0] as Prisma.Sql
  expect(sql.sql).not.toMatch(/content|snapshot/)
  expect(sql.values).toContainEqual(new Date('2026-12-27T16:00:00Z'))
  expect(sql.values).toContainEqual(new Date(now + 1))
})

it.each(['confirm', 'cancel', 'expired', 'changed', 'ambiguous', 'permission'] as const)(
  'requires a live owner card to restore the selected archive (%s)', async scenario => {
    const f = assistant()
    await f.adopt()
    const { tx, read, write } = fixture()
    f.studio.readable.mockResolvedValue({ books: new Set([item.novel]), sessions: new Map(), chapters: new Map() })
    const overview = vi.fn((user: string, req: StudioOverviewRequest) => studioOverview(tx, user, req))
    Object.assign(f.studio, { overview })
    read.mockResolvedValueOnce([]).mockResolvedValueOnce([item])
    queueTools(f, [[discover('archive_restore_preview')], [nativeCall('archive_restore_preview', { book: '夜航' })]])
    const preview = await f.say('恢复归档的作品「夜航」')
    expect(preview.component).toMatchObject({ kind: 'action', detail: expect.stringContaining('夜航') })
    expect(write).not.toHaveBeenCalled()
    const offerId = (await f.view()).turns.at(-1)!.id
    if (scenario === 'expired') f.state.now += 300001
    read.mockResolvedValueOnce(scenario === 'permission' ? [{ tool_rules: [{ toolName: 'account_novels', permission: 'deny' }] }] : [])
      .mockResolvedValueOnce([{ ...item, at: scenario === 'changed' ? new Date(now) : earlier, total: scenario === 'ambiguous' ? 2 : 1 }])
    const request = command({ kind: scenario === 'cancel' ? 'actionCancel' : 'actionConfirm', offerId })
    const reply = await f.service.execute('a', request)
    if (scenario === 'confirm') {
      expect(reply.settingsChanged).toBe('library')
      expect(await f.service.execute('a', request)).toEqual(reply)
      expect(write).toHaveBeenCalledOnce()
    } else expect(write).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

it.each([
  ['恢复归档的任务“起点”', { session: '起点' }, 'sessions'],
  ['恢复归档的任务「开篇」', { session: '开篇' }, 'sessions'],
  ['帮我恢复已归档的《夜航》', { book: '夜航' }, 'books'],
  ['恢复这个归档', { index: 1 }, undefined],
  ['恢复这本归档作品', { index: 1, book: '夜航' }, undefined],
] as const)('previews an exact archive only, never guessing from the editor (%s)', async (text, args, view) => {
  const f = assistant()
  await f.adopt()
  const { tx, read, write } = fixture()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([view === 'sessions' ? { ...session, title: 'session' in args ? args.session : session.title } : item])
  const overview = vi.fn((user: string, req: StudioOverviewRequest) => studioOverview(tx, user, req))
  Object.assign(f.studio, { overview })
  queueTools(f, [[discover('archive_restore_preview')], [nativeCall('archive_restore_preview', args)]])
  const result = await f.say(text, 'book')
  if (view) {
    expect(overview).toHaveBeenCalledWith('a', expect.objectContaining({ view, area: 'archive' }), expect.any(Number))
    expect(result.component?.kind).toBe('action')
  } else expect(overview).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it.each([
  ['我的已归档作品有哪些？', '恢复第一个', 'books', 1],
  ['归档内容有哪些', '恢复这个归档', 'sessions', 1],
  ['恢复归档的任务「开篇」', '是《旧船》的', 'sessions', 2],
  ['恢复归档的任务「开篇」', '是《夜航》的', 'sessions', 1],
  ['恢复归档的任务「开篇」', '是《陌生书》的', 'sessions', 3],
  ['我的已归档作品有哪些？', '第一个', 'books', 0],
] as const)('binds an archive preview to a visible ordinal (%s → %s)', async (text, follow, view, index) => {
  const f = assistant()
  await f.adopt()
  const { tx, read, write } = fixture()
  const rows = view === 'books' ? [item] : [session, { ...session, novel: 'other', book: '旧船', thread: 'other-thread' }]
  read.mockResolvedValueOnce([]).mockResolvedValueOnce(rows.map(r => ({ ...r, total: rows.length })))
  const overview = vi.fn((user: string, req: StudioOverviewRequest) => studioOverview(tx, user, req))
  Object.assign(f.studio, { overview })
  queueTools(f, [[discover('studio_progress')], [nativeCall('studio_progress', { area: 'archive', view })]])
  await f.say(text)
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toMatch(/private-book|private-session|other-thread/)
  const selected = rows[index - 1]
  if (selected) read.mockResolvedValueOnce([]).mockResolvedValueOnce([selected])
  if (index) queueTools(f, [[discover('archive_restore_preview')], [nativeCall('archive_restore_preview', { index })]])
  const result = await f.say(follow)
  if (selected) {
    expect(overview.mock.calls.at(-1)?.[1].binding).toMatchObject({ novelId: selected.novel, updatedAt: earlier.getTime() })
    expect(result.component).toMatchObject({ kind: 'action', detail: expect.stringContaining(selected.book) })
  } else expect(overview).toHaveBeenCalledOnce()
  expect(write).not.toHaveBeenCalled()
})

it.each(['current', 'stale'] as const)('revalidates a same-title progress choice (%s)', async scenario => {
  const f = assistant()
  await f.adopt()
  const { tx, read } = fixture()
  const chosen = { ...item, novel: 'book' }
  const overview = vi.fn((user: string, req: StudioOverviewRequest) => studioOverview(tx, user, req))
  Object.assign(f.studio, { overview })
  f.studio.readable.mockResolvedValue({ books: new Set([item.novel, 'book']), sessions: new Map(), chapters: new Map() })
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([item, chosen])
  const scope = { area: 'progress', view: 'words', period: '今天' }
  queueTools(f, [[discover('studio_progress')], [nativeCall('studio_progress', { ...scope, book: '夜航' })]])
  await f.say('今天的字数统计')
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...chosen, at: scenario === 'stale' ? new Date(now) : earlier }])
  queueTools(f, [[discover('studio_progress')], [nativeCall('studio_progress', { ...scope, choice: 2 })]])
  const result = await f.say('对，就是第二个。')
  expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ novelId: 'book', book: '夜航', binding: { updatedAt: earlier.getTime() } })
  expect(read).toHaveBeenCalledTimes(scenario === 'current' ? 5 : 4)
  if (scenario === 'stale') expect(result.statusText).toContain('变化')
})

it('rebuilds legacy guidance only from pinned, ordered, same-work destinations', () => {
  const styles = { kind: 'settings', page: 'styles', novelId: 'work' } as const
  const permissions = { kind: 'settings', page: 'permissions' } as const
  expect(legacyGuideFacts([permissions, styles], 'work')?.墨域使用说明).toEqual([
    expect.stringContaining('权限规则'), expect.stringContaining('文笔库'),
  ])
  expect(legacyGuideFacts([styles], 'other')).toBeUndefined()
  expect(legacyGuideFacts([styles, permissions], 'work')).toBeUndefined()
  expect(legacyGuideFacts(undefined)).toBeUndefined()
})
