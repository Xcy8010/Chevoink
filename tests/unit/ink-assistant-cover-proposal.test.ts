import { describe, expect, it } from 'vitest'
import { address, command, fixture } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { coverImageBrief } from '../../api/lib/cover-design.js'

const text = '给《雾港来信》设计一版封面'
const design = '水彩，留白处一艘渡船，书名深蓝'
async function propose(book = '雾港来信', draft = design, instruction = text, nested = false) {
  const f = fixture()
  const identity = { id: 'book', title: '雾港来信', revision: 'version', byline: '听风 著' }
  Object.assign(f.store.gallery, { coverIdentity: async () => identity })
  await f.adopt()
  queueTools(f, [[discover('image_prepare', 'platform_help', 'workspace_context')],
    [nativeCall('platform_help', { topic: 'writing' }), nativeCall('workspace_context', { source: 'current' })],
    [nativeCall('image_prepare', {
    source: 'new', shape: 'jacket', ...(nested ? {} : { instruction }), cover: { book, design: draft, ...(nested && { instruction }) },
  })]], '请查看确认卡。')
  const input = command({ kind: 'chat', text, ...address })
  const reply = await f.service.execute('a', input)
  const accept = () => f.boot().execute('a', command({ kind: 'actionConfirm', offerId: input.id }))
  return { f, reply, accept, identity }
}

describe('workshop layout in a confirmed private jacket', () => {
  it('separates source words and design, sends the workshop layout once after reopening', async () => {
    const { f, reply, accept } = await propose()
    expect(reply.component).toMatchObject({ kind: 'action', detail: expect.stringContaining(design) })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    await accept()
    await accept()
    expect(f.pictures.draw).toHaveBeenCalledTimes(1)
    const picture = f.pictures.draw.mock.calls[0][1]
    expect(picture.prompt).toContain(coverImageBrief(false, '雾港来信', '听风 著', text))
    expect(picture.prompt).toContain(text)
    expect(picture.prompt).toContain(design)
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it('validates misplaced verbatim requirements without a spurious failed operation', async () => {
    const { reply, accept, f } = await propose(undefined, undefined, text, true)
    expect(reply.component?.kind).toBe('action')
    expect(reply.text).not.toContain('未完成')
    await accept()
    expect(f.pictures.draw.mock.calls[0][1].prompt).toContain('指定留空处不安排图文')
    const invalid = await propose(undefined, undefined, design, true)
    expect(invalid.reply.component?.kind).not.toBe('action')
  })
  it('keeps application separate and limits a generated candidate to its original book', async () => {
    const { f, accept } = await propose()
    await accept()
    const imageId = [...f.store.read().entries.values()].find(row => row.picture?.asset)!.turn.id
    const choose = command({ kind: 'choose-book', applyBound: true, imageId })
    const second = { id: 'other', title: '另一本', previous: null, public: false, revision: 'version' }
    f.store.gallery.books.mockResolvedValue([second, { ...second, id: 'book', title: '雾港来信' }])
    const preview = await f.boot().execute('a', choose)
    expect(preview.component).toMatchObject({ kind: 'applied', novelId: 'book', title: '雾港来信' })
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    await f.act({ kind: 'apply-cover', offerId: choose.id, novelId: 'book', confirm: '设为作品封面' })
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.store.gallery.assign).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'book' }))
    expect(f.pictures.draw).toHaveBeenCalledTimes(1)
  })
  it.each(['revision', 'id', 'byline', 'title'] as const)('revalidates %s', async key => {
    const { identity, reply, accept, f } = await propose()
    expect(reply.component?.kind).toBe('action')
    identity[key] = 'changed'
    await accept()
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })
  it.each([['旧作', design, text], ['雾港来信', '画《旧作》的红船', text],
    ['雾港来信', design, design], ['雾港来信', '参考 https://example.org', text]])('rejects mixed provenance %s %s %s', async (...args) => {
    const { f, reply, accept } = await propose(...args)
    expect(reply.component?.kind).not.toBe('action')
    await accept()
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })
})
