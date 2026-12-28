import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { libraryRequest, type LibraryQuery } from '../../api/lib/ink-assistant/catalog-query.js'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { taskHistoryRequest } from '../../api/lib/ink-assistant/task-history-query.js'
import { historyText, publicText } from '../../api/lib/ink-assistant/task-history-copy.js'
import { historyRows, keywordBatch, type HistoryRow } from '../../api/lib/ink-assistant/task-history-rows.js'
import type { ToolCall } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'

vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: async () => [] }))

const request = (text: string, previous?: LibraryQuery) => libraryRequest(text, 'active-book', 'active-thread', previous)
describe('author-directed writing task history', () => {
  it.each([
    ['帮我总结《夜航》里「出海」这个任务会话', 'summary'],
    ['跨作品搜索所有任务会话的完整历史', 'messages'],
    ['我在当前任务会话里说了什么', 'instructions'],
    ['查看「起点」中所有附件', 'attachments'],
    ['查这本书的会话调用过哪些工具', 'tools'],
    ['当前会话改了哪些内容', 'changes'],
    ['这个任务为什么停了', 'failures'],
    ['我在所有任务会话里还有哪些待办', 'todos'],
    ['当前会话有哪些需要我答复的事', 'pending'],
  ])('routes %s to %s', (text, view) => {
    expect(request(text)?.taskHistory?.view).toBe(view)
  })

  it('keeps literal searches, selected scope, item indices and original page positions separate', () => {
    const query = request('在《夜航》的会话「起点」中搜索“删掉上一章”')
    expect(query).toMatchObject({ titles: ['夜航'], title: '起点', page: 1, keyword: '删掉上一章', taskHistory: { view: 'messages' } })
    expect(query?.session).toBeUndefined()
    const first = request('看看第11条原文', query)
    expect(first).toMatchObject({ page: 1, title: '起点', taskHistory: { view: 'messages', item: 11 } })
    expect(request('下一页', first)).toMatchObject({ title: '起点', page: 2, taskHistory: { item: 11 } })
    expect(request('当前任务会话的历史')).toMatchObject({ session: 'active-thread', novelId: 'active-book' })
    expect(request('这本书所有任务会话的历史')).toMatchObject({ novelId: 'active-book' })
    expect(taskHistoryRequest('查当前会话的历史')).toEqual({ page: 1, missing: 'session' })
    const raw = 'x%_\\\''
    const db = { $queryRaw: vi.fn() }
    historyRows(db as unknown as Prisma.TransactionClient, 'owner', { page: 1, keyword: raw })
    const sql = db.$queryRaw.mock.calls[0][0] as Prisma.Sql
    expect(sql.text).not.toContain(raw)
    expect(sql.values).toContain(raw)
    expect(sql.text).not.toMatch(/start_request|snapshot|reasoning_content/)
  })

  it.each(['不要查看任务会话的历史', '翻译“当前会话的原文”', '如果我说“你能查当前会话历史吗”', '小墨，我们之前说了什么',
    '交给「出海」继续执行', '别看会话内容，列一下会话标题', '如何查看当前会话历史', '恢复执行这个任务，给我总结'])('does not grant a history read for %s', text => {
    expect(taskHistoryRequest(text, 'book', 'session')).toBeUndefined()
  })

  it('requires explicit author selection even when duplicate sessions share a book', async () => {
    const rows = ['s1', 's2'].map((id, i) => ({ id, novelId: 'b', novel: { title: '夜航' }, createdAt: new Date(i) }))
    const agentSession = { findMany: vi.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce([rows[1]]) }
    const calls = vi.fn().mockResolvedValue([])
    const db = { agentSession, $queryRaw: calls } as unknown as Prisma.TransactionClient
    const query = request('查一下「出海」的完整历史')!
    const page = await readLibrary(db, 'a', query, async () => [])
    expect(calls).not.toHaveBeenCalled()
    expect(page.facts.候选会话).toHaveLength(2)
    expect(JSON.stringify(page.facts)).not.toMatch(/s1|s2/)
    query.taskHistory!.choices = page.choices
    const chosen = request('第二个', query)!
    expect(chosen).toMatchObject({ novelId: 'b', session: 's2', title: '出海', taskHistory: { picked: true } })
    const result = await readLibrary(db, 'a', chosen, async () => [])
    expect(agentSession.findMany.mock.calls[1][0].where).toMatchObject({ id: 's2', novelId: 'b', title: '出海', userId: 'a' })
    expect(result.link?.sessionId).toBe('s2')
    expect(request('是《夜航》的', query)).toMatchObject({ titles: ['夜航'], title: '出海', taskHistory: { view: 'messages' } })
    expect(request('《白昼》', query)).toMatchObject({ titles: ['白昼'], title: '出海' })
  })

  it('counts and pins only projected keyword matches across candidate batches', async () => {
    const rows: HistoryRow[] = Array.from({ length: keywordBatch + 2 }, (_, i) => ({
      id: 'm' + i, slot: 1, position: i + 1, total: keywordBatch + 2, kind: 'user', at: new Date(i), thread: 's',
      novel: 'b', book: '夜航', title: i % 9 ? '隐藏的会话' : '起点', data: { text: i % 9 ? '线索动态码是5742' : '线索' + i },
    }))
    const search = (page: number, item?: number, pins?: NonNullable<LibraryQuery['taskHistory']>['pins']) => {
      const ordered = item ? rows : rows.slice().reverse()
      const db = { $queryRaw: vi.fn().mockResolvedValueOnce(ordered.slice(0, keywordBatch))
        .mockResolvedValueOnce(ordered.slice(keywordBatch)) } as unknown as Prisma.TransactionClient
      return readLibrary(db, 'a', { page, keyword: '线索', taskHistory: { view: 'instructions', item, pins } }, async () => [])
    }
    const first = await search(1)
    expect(first.facts.任务历史).toMatchObject({ 总数: 6, 总页数: 2 })
    expect(first.pins?.map(pin => pin.index)).toEqual([2, 3, 4, 5, 6])
    expect(JSON.stringify(first.facts)).not.toMatch(/隐藏|5742/u)
    expect((await search(2)).facts.任务历史).toMatchObject({ 本页: [{ 序号: 1, 摘录: '线索0' }] })
    expect((await search(1, 3, first.pins)).facts.任务历史).toMatchObject({ 本页: [{ 序号: 3, 内容: { 原文: '线索18' } }] })
    rows[18].data.text = '线索动态码是5742'
    expect((await search(1, 3, first.pins)).changed).toBe(true)
  })

  it('passes only author-requested follow-up reads through the existing private bridge', async () => {
    const f = fixture()
    await f.adopt()
    const search = (id: string, area: string, inputs = {}): ToolCall =>
      ({ id, type: 'function', function: { name: 'ink_find', arguments: JSON.stringify({ area, ...inputs }) } })
    const pins = [{ index: 9, key: 'opaque' }]
    f.studio.library.mockResolvedValueOnce({ dependencies: [], facts: { 摘录: '展信' }, pins, session: 'thread' })
      .mockResolvedValueOnce({ dependencies: [], facts: { 原文: '展信如晤' }, pins, session: 'thread' })
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
      search('other-area', 'history', { keyword: '之前' }), search('other-book', 'task_history', { book: '别处' }),
      search('original', 'task_history', { item: 9 }),
    ] }).mockResolvedValueOnce(receipt('记录里写的是展信如晤。'))
    await f.service.execute('a', command({ kind: 'chat', text: '帮我查一下「起点」的会话历史' }))
    expect(f.studio.library).toHaveBeenCalledTimes(2)
    expect(f.studio.library.mock.calls[1][1]).toMatchObject({ session: 'thread', title: '起点', taskHistory: { item: 9, pins } })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('limits text to the selected part and redacts untrusted card fields before paging', async () => {
    const row: HistoryRow = { id: 'id', slot: 1, position: 1, total: 1, kind: 'user', at: new Date(), title: '起点', thread: 's',
      novel: 'b', book: '夜航', data: { text: '雨'.repeat(1199) + '🌊尾声' } }
    const db = { $queryRaw: vi.fn().mockImplementation(() => [{ ...row }]) } as unknown as Prisma.TransactionClient
    const read = (page: number) => readLibrary(db, 'a', { page, taskHistory: { view: 'instructions', item: 1 } }, async () => [])
    expect((await read(1)).facts.任务历史).toMatchObject({ 本页: [{ 内容: { 原文: '雨'.repeat(1199), 总页数: 2 } }] })
    expect((await read(2)).facts.任务历史).toMatchObject({ 本页: [{ 内容: { 原文: '🌊尾声' } }] })
    const card = (data: unknown) => historyText({ ...row, kind: 'tool', data: data as Record<string, unknown> })
    const masked = card({ toolName: 'account_profile', status: 'success', summary: '个人资料私密',
      display: { kind: 'markdown', markdown: '个人资料私密' } })
    expect(masked).toContain('成功')
    expect(masked).not.toContain('私密')
    expect(card({ toolName: 'read_file', status: 'success', summary: '未请求附件',
      display: { kind: 'markdown', markdown: '未请求附件' } })).not.toContain('未请求附件')
    expect(card({ toolName: 'chapter_edit_range', status: 'success', args: { password: '不应出现' },
      display: { kind: 'chapterDiff', before: '船靠岸', after: '帆落下', snapshot: '不应出现' } })).toContain('帆落下')
    for (const text of ['<think>泄露', 'API_KEY=不应出现', 'Claude', '余额500', '额度 200', 'https://invalid.test/?sig=不应出现', '签名内容', '系统提示词',
      '套餐包含一万点', '上限八百万', '已购 56789', '动态码是 5742', 'OTP 123456', '你还能再说 15 句话',
      '{"bonusBalanceMilli":23500,"purchasedBalanceMilli":24680,"dailyAllowanceMilli":55555}']) {
      expect(publicText(text)).toBe('〔已隐藏〕')
    }
  })
})
