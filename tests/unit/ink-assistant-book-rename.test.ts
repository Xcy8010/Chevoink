import { describe, expect, it, vi } from 'vitest'
import { command, fixture } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { emptyReason, modelReply } from '../../api/lib/ink-assistant/model.js'
import { nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'

const before = { novelId: 'book', title: '雾港来信', displayTitle: null, updatedAt: '2026-12-18T00:00:00Z' }
const renamed = { kind: 'renamed', book: { novelId: 'book', title: '潮汐留言' } } as const
const requestText = '给作品《雾港来信》改名为《潮汐留言》。我说的是这本书的书名，不是你的名字。'

describe('real owner-bound book metadata tool', () => {
  it('is discoverable as a native tool, with no user-keyword routing', () => {
    const names = nativeTools().map(t => t.function.name)
    expect(names).toContain('assistant_profile_update')
    expect(names).toContain('novel_rename')
    expect(names).toContain('studio_delegate')
  })
  it('renames the explicitly selected private draft directly and replays only the original result', async () => {
    const f = fixture()
    await f.adopt()
    const renamePrivateBook = vi.fn().mockResolvedValue(renamed)
    Object.assign(f.studio, { renamePrivateBook })
    const request = command({ kind: 'chat', text: requestText })
    queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' })]], '好。')
    const reply = await f.service.execute('a', request)
    expect(reply.text).toBe('好。')
    expect(reply.bookEffects).toEqual([{ kind: 'renamed', novelId: 'book', title: '潮汐留言' }])
    expect(reply.settingsChanged).toBe('library')
    expect(renamePrivateBook).toHaveBeenCalledExactlyOnceWith('a', 'book', '潮汐留言')
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.review).not.toHaveBeenCalled()
    expect(await f.boot().execute('a', request)).toEqual(reply)
    expect(renamePrivateBook).toHaveBeenCalledTimes(1)
  })
  it('honors an ask rule with real confirmation and never consumes writing credits', async () => {
    const f = fixture()
    await f.adopt()
    const renamePrivateBook = vi.fn().mockResolvedValueOnce({ kind: 'confirm', before }).mockResolvedValueOnce(renamed)
    Object.assign(f.studio, { renamePrivateBook })
    const request = command({ kind: 'chat', text: requestText })
    queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' })]], '好。')
    expect((await f.service.execute('a', request)).component).toMatchObject({ kind: 'action', label: '确认修改书名' })
    expect(renamePrivateBook).toHaveBeenCalledTimes(1)
    const confirmation = command({ kind: 'actionConfirm', offerId: request.id })
    const result = await f.service.execute('a', confirmation)
    expect(result.text).toContain('潮汐留言')
    expect(renamePrivateBook).toHaveBeenLastCalledWith('a', 'book', '潮汐留言', before)
    expect(await f.service.execute('a', confirmation)).toEqual(result)
    expect(renamePrivateBook).toHaveBeenCalledTimes(2)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['unknown', 'ambiguous', 'foreign', 'deny', 'not_private'] as const)('never reports a forbidden or unbound rename as committed (%s)', async mode => {
    const f = fixture()
    await f.adopt()
    const renamePrivateBook = vi.fn().mockResolvedValue({ kind: mode === 'not_private' ? 'not_private' : 'denied' })
    Object.assign(f.studio, { renamePrivateBook })
    if (mode === 'unknown') f.studio.booksNamed.mockResolvedValue([])
    if (mode === 'ambiguous') f.studio.booksNamed.mockResolvedValue(['book', 'other'])
    if (mode === 'foreign') f.studio.hasBook.mockResolvedValue(false)
    queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' })]], '已修改书名。')
    const result = await f.say(requestText)
    expect(result.settingsChanged).toBeUndefined()
    expect(result.links?.length ?? 0).toBe(0)
    expect(f.store.read().account.profile?.name).toBe('小墨')
    if (['unknown', 'ambiguous', 'foreign'].includes(mode)) expect(renamePrivateBook).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('does not authorize a second unresolved selection or guess the current work', async () => {
    const f = fixture()
    await f.adopt()
    const renamePrivateBook = vi.fn()
    Object.assign(f.studio, { renamePrivateBook })
    queueTools(f, [[nativeCall('novel_rename', { current: true, title: '潮汐留言' })]], '请选择作品。')
    await f.say(requestText)
    expect(renamePrivateBook).not.toHaveBeenCalled()
  })
})

const usage = { prompt_tokens: 17, completion_tokens: 21 }
function providerText(content: string) {
  return modelReply({ id: 'provider-receipt', usage, choices: [{ message: { content }, finish_reason: 'stop' }] }, false)
}
const broken = '｜｜ invoke name="ink_tools">\n<｜ameter name="names" string="false">["book_rename", "novel_update"]｜ parameter>'

describe('discovery and provider protocol boundaries', () => {
  it('never executes or displays the precise malformed invocation observed in the real model test', async () => {
    const metered = providerText(broken)
    expect(emptyReason(metered)).toBe('protocol_filtered')
    expect(metered.answer).toBe('')
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(metered)
    const result = await f.say(requestText)
    expect(result.text).not.toMatch(/invoke|ameter|book_rename|novel_update/u)
    expect(result.delivery).toBe('unanswered')
    expect(f.store.read().charges).toHaveLength(1)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('retains an ordinary quoted or fenced discussion of the same syntax', () => {
    const quoted = '这个协议的错误示例是：\n\n"' + broken + '"'
    expect(providerText(quoted).answer).toBe(quoted)
    const fenced = '~~~text\n' + broken + '\n~~~'
    expect(providerText(fenced).answer).toBe(fenced)
  })
  it('gives explicit no-match evidence for invented tools and does not create them', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('book_rename', 'novel_update')]], '我可以直接使用现有的作品改名工具。')
    await f.say(requestText)
    const callResult = JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content)
    expect(callResult).toMatchObject({ status: 'failed', data: { error: 'unknown_tool', missing: ['book_rename', 'novel_update'] } })
    expect(callResult.data.notice).toContain('没有注册')
    expect(f.model.prepare.mock.calls.at(-1)![0].tools?.map(t => t.function.name)).toContain('novel_rename')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})

describe('one user-visible narration for a real direct book effect', () => {
  it('keeps the verified natural model response and the structured actual rename receipt', async () => {
    const f = fixture()
    await f.adopt()
    Object.assign(f.studio, { renamePrivateBook: vi.fn().mockResolvedValue(renamed) })
    const prose = '《雾港来信》现在叫《潮汐留言》了。'
    queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' })]], prose)
    const reply = await f.say(requestText)
    expect(reply.text).toBe(prose)
    expect(reply.bookEffects).toEqual([{ kind: 'renamed', novelId: 'book', title: '潮汐留言' }])
    expect(reply.links).toContainEqual({ kind: 'book', novelId: 'book', title: '潮汐留言', label: '打开《潮汐留言》' })
    expect(reply.settingsChanged).toBe('library')
  })
  it('preserves actual known rename receipt when the final provider reply is malformed', async () => {
    const f = fixture()
    await f.adopt()
    Object.assign(f.studio, { renamePrivateBook: vi.fn().mockResolvedValue(renamed) })
    queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' })]])
    f.post.mockResolvedValueOnce(providerText(broken))
    const reply = await f.say(requestText)
    expect(reply.text).toBe('书名已改为《潮汐留言》。')
    expect(reply.bookEffects).toEqual([{ kind: 'renamed', novelId: 'book', title: '潮汐留言' }])
    expect(reply.settingsChanged).toBe('library')
  })
  it('keeps the real canonical receipt for a mixed failed selection rather than discarding the successful outcome', async () => {
    const f = fixture()
    await f.adopt()
    Object.assign(f.studio, { renamePrivateBook: vi.fn().mockResolvedValue(renamed) })
    f.studio.booksNamed.mockResolvedValueOnce(['book']).mockResolvedValueOnce([])
    queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' }),
      nativeCall('novel_rename', { book: '没有那本书', title: '远山' })]], '另一个目标未找到。')
    const reply = await f.say('把《雾港来信》改名《潮汐留言》，还想把《没有那本书》改成《远山》。')
    expect(reply.text).toBe('另一个目标未找到。')
    expect(reply.statusText).toContain('书名已改为《潮汐留言》')
    expect(reply.bookEffects).toEqual([{ kind: 'renamed', novelId: 'book', title: '潮汐留言' }])
    expect(reply.links?.some(l => l.kind === 'book' && l.title === '远山')).toBe(false)
  })
})
