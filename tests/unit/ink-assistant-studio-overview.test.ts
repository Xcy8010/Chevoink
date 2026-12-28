import { expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { studioOverview, studioOverviewRequest as request, type StudioOverviewState } from '../../api/lib/ink-assistant/studio-overview.js'

const now = Date.parse('2026-12-28T02:00:00Z')
const earlier = new Date(now - 86_400_000)
const owner = 'writer'
const item = { novel: 'private-book', book: '夜航', at: earlier, created: earlier, total: 1 }
const session = { ...item, thread: 'private-session', title: '开篇' }
function fixture() {
  const read = vi.fn().mockResolvedValue([])
  const write = vi.fn().mockResolvedValue(1)
  const tx = { $queryRaw: read, $executeRaw: write } as unknown as Prisma.TransactionClient
  const ask = (text: string, state?: StudioOverviewState) => studioOverview(tx, owner, request(text, 'book', state)!, now)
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
])('selects the requested progress scope in %s', (text, view, period) => {
  const query = request(text, 'book')
  expect(query?.view).toBe(view)
  expect(query?.period).toBe(period)
})

it('keeps date and work follow-ups scoped to the resolved book', () => {
  const first = request('看看《白昼》这周写了哪些章节')!
  expect(first).toMatchObject({ area: 'progress', book: '白昼' })
  const next = request('那上周呢？', 'other', { ...first, novelId: 'b' })!
  expect(next).toMatchObject({ book: '白昼', novelId: 'b', period: '上周', view: 'chapters' })
  expect(request('下一页', 'other', next)).toMatchObject({ page: 2, novelId: 'b', period: '上周' })
  expect(request('那《旧船》呢？', 'other', next)).toMatchObject({ book: '旧船', period: '上周' })
  expect(request('查看这本书的未完成任务')?.issue).toContain('书名')
  expect(request('超过两周没更新的作品')?.days).toBe(14)
  expect(request('今天写一章')).toBeUndefined()
  expect(request('查看我归档的作品和任务')).toMatchObject({ area: 'archive', view: 'all' })
  expect(request('恢复归档的作品「夜航」')).toMatchObject({ view: 'books', book: '夜航', restore: true })
  expect(request('恢复归档的任务“起点”')).toMatchObject({ view: 'sessions', title: '起点', restore: true })
})

it.each([
  '我归档了作品《夜航》', '帮我把《夜航》归档', '翻译“帮我恢复归档作品《夜航》”',
  '如果恢复归档作品《夜航》会怎样', '别恢复这个归档', '归档作品《夜航》如何恢复',
  '可以恢复已归档的《夜航》吗？', '帮我恢复所有归档任务', '恢复《夜航》和《旧船》的归档',
  '把别人的归档《夜航》恢复', '恢复归档《夜航》然后发布作品', '恢复任务「开篇」继续执行', '恢复这个任务的执行',
  '查看今天写了多少字的字数要求', '提醒我本周哪些章节缺细纲', '帮我补齐缺少的细纲',
])('does not authorize an archive change for %s', text => {
  expect(request(text, undefined, undefined, { novelId: 'b', sessionId: 's' })?.restore).not.toBe(true)
})

it('uses a reference only for explicit recovery and rejects changed, mismatched or missing targets', async () => {
  const { tx, read, write } = fixture()
  const ref = { novelId: session.novel, sessionId: session.thread, updatedAt: earlier.getTime() }
  expect(request('恢复这个归档', 'different', undefined, ref)).toMatchObject({ restore: true, binding: ref, view: 'sessions' })
  expect(request('恢复这本归档作品', 'different', undefined, ref)?.issue).toBeTruthy()
  expect(request('恢复这个归档', 'different')?.issue).toBeTruthy()
  expect(request('归档内容有哪些', undefined, undefined, ref)?.binding).toBeUndefined()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...session, at: new Date(now) }])
  await studioOverview(tx, owner, request('恢复这个归档', 'different', undefined, ref)!, now)
  expect(write).not.toHaveBeenCalled()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([session])
  write.mockResolvedValueOnce(0)
  const race = await studioOverview(tx, owner, request('恢复这个归档', undefined, undefined, ref)!, now)
  expect(race.changed).toBeUndefined()
  expect(race.text).toContain('已变化')
})

it('never turns a list or title into authority, requires an explicit restore and reuses a pinned ordinal', async () => {
  const { ask, read, write } = fixture()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([item])
  const list = await ask('我的已归档作品有哪些？')
  expect(list.state?.bindings).toHaveLength(1)
  expect(list.text).not.toContain('private-book')
  expect(request('第一个', undefined, list.state)?.restore).toBe(false)
  expect(write).not.toHaveBeenCalled()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([item])
  const result = await ask('恢复第一个', list.state)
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
  const first = await ask('恢复归档的任务「开篇」')
  expect(first.state?.choose).toBe(true)
  expect(write).not.toHaveBeenCalled()
  expect(request('是《陌生书》的', undefined, first.state)?.issue).toBeTruthy()
  expect(request('是《旧船》的', undefined, first.state)?.binding).toMatchObject({ novelId: 'other', sessionId: 'another' })
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([session])
  const result = await ask('是《夜航》的', first.state)
  expect(result).toMatchObject({ changed: 'session', links: [{ novelId: session.novel, sessionId: session.thread }] })
  expect(write.mock.calls[0][0].join('?')).toMatch(/UPDATE agent_sessions s SET status = 'active'/)
})

it('checks rules before exposing the catalog and never restores a still ambiguous operation', async () => {
  const { ask, read, write } = fixture()
  read.mockResolvedValueOnce([{ tool_rules: [{ toolName: 'account_novels', permission: 'ask' }] }])
  const result = await ask('帮我恢复已归档的《夜航》')
  expect(result.text).toContain('权限')
  expect(read).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
})

it('uses a half-open UTC+8 period and never labels edited chapter totals as words added', async () => {
  const { ask, read } = fixture()
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...item, chapter: 'ch', title: '旧船', words: 8795,
    newCount: 0, newWords: 0n, oldCount: 1, orderNo: 4 }])
  const result = await ask('今天的字数统计')
  expect(result.text).toContain('目前共 0 字')
  expect(result.text).toContain('无法核算净增')
  expect(result.links?.[0]).toMatchObject({ chapterId: 'ch', novelId: item.novel })
  const sql = read.mock.calls[1][0] as Prisma.Sql
  expect(sql.sql).not.toMatch(/content|snapshot/)
  expect(sql.values).toContainEqual(new Date('2026-12-27T16:00:00Z'))
  expect(sql.values).toContainEqual(new Date(now + 1))
})
