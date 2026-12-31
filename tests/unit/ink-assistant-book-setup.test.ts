import { directReview } from './ink-assistant-direct.fixture.js'
import { describe, expect, it, vi } from 'vitest'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { command, fixture } from './ink-assistant.fixture.js'

describe('小墨按用户要求单独建书', () => {
  it.each([
    '帮我新建一本小说《收声人》', '建一本名叫收声人的书', '请在创作区帮我创建作品，书名是「收声人」',
    '帮我建个作品叫收声人', '给我开本书《收声人》，先不写正文', '建一本叫《收声人》的小说',
    '请创建一个新的作品，名字叫“收声人”。', '新建一部作品《收声人》，不要开任务。',
  ])('executes a structured title for %s', async text => {
    const f = await fresh()
    directReview(f, { name: 'novel_blank_create', args: { title: '收声人' } })
    prepare(f, '收声人')
    await f.say(text)
    expect(f.create).toHaveBeenCalledExactlyOnceWith('a', '收声人', false)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each([
    '如果我说新建一本书《暗潮》', '给我新建一本小说《春汛》并写大纲', '帮我建一本小说《春汛》吗？',
    '新建作品的步骤', '新建一本书《春汛》并发布', '新建作品《一》或《二》', '不要建书《江心》',
    '帮我创建小说简介《书名》', '帮我开一本书《别动》，先别执行', '帮我写一篇短篇小说《窗》',
    '帮我创建一本小说《春汛》然后用风格库润色序章', '帮我写个故事', '帮我创建一个技能', '请翻译「创建作品」',
  ])('does not turn %s into a manual write', async text => {
    const f = await fresh()
    await f.say(text)
    expect(f.create).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledOnce()
  })
  function prepare(f: ReturnType<typeof fixture>, title = '晨光') {
    queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title })]], '请查看作品。')
  }
  it.each([['book'], ['other'], ['book', 'other'], []].map(ids => ({ ids })))('rechecks a creation receipt before global follow-up (%j)', async ({ ids }) => {
    const f = await fresh()
    directReview(f, { name: 'novel_blank_create', args: { title: '晨光' } })
    prepare(f)
    await f.say('创建作品《晨光》')
    f.studio.booksNamed.mockResolvedValue(ids)
    await f.say('帮我初始化一下这本小说')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.at(-1)?.content).toBe('帮我初始化一下这本小说')
    expect(JSON.stringify(messages).includes('建书回执')).toBe(ids.length === 1 && ids[0] === 'book')
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['expired', 'disabled', 'revoked'] as const)('drops the private book hint when %s', async reason => {
    const f = await fresh()
    directReview(f, { name: 'novel_blank_create', args: { title: '晨光' } })
    prepare(f)
    await f.say('创建作品《晨光》')
    f.studio.booksNamed.mockResolvedValue(['book'])
    if (reason === 'expired') f.state.now += 86400001
    if (reason === 'disabled') await f.store.locked('a', async tx => { tx.account.assistantMemoryDisabled = true })
    if (reason === 'revoked') f.studio.accountAllowed.mockResolvedValue(false)
    await f.say('继续聊聊')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toContain('建书回执')
  })
  const fresh = async () => {
    const f = fixture()
    const create = vi.fn<NonNullable<StudioBridge['createBlankBook']>>(async (_owner, title) =>
      ({ kind: 'created', book: { novelId: 'book', title } }))
    Object.assign(f.studio, { createBlankBook: create })
    await f.adopt()
    return { ...f, create }
  }
  it('asks for a missing title, leaves the new window untouched and authenticates each explicit confirmation', async () => {
    const f = await fresh()
    const start = await f.say('新建一本书')
    expect(start.component).toBeUndefined()
    expect(f.create).not.toHaveBeenCalled()
    f.create.mockResolvedValueOnce({ kind: 'confirm' })
    const title = command({ kind: 'chat', text: '叫《晨光》' })
    directReview(f, { name: 'novel_blank_create', args: { title: '晨光' } })
    prepare(f)
    const response = await f.service.execute('a', title)
    expect(response.component?.kind).toBe('draftBook')
    expect(f.create).toHaveBeenCalledWith('a', '晨光', false)
    await f.adopt('b')
    const confirm = command({ kind: 'draftBook', accept: true, offerId: title.id })
    await f.service.execute('b', confirm)
    const done = await f.service.execute('a', confirm)
    expect(done.links?.[0]).toMatchObject({ kind: 'book', label: '打开《晨光》' })
    expect(await f.boot().execute('a', confirm)).toEqual(done)
    await f.act({ kind: 'draftBook', accept: true, offerId: title.id })
    expect(f.create).toHaveBeenCalledTimes(2)
    expect(f.create).toHaveBeenLastCalledWith('a', '晨光', true)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(4)
  })
  it('observes cancellation, expiry and access denial', async () => {
    const f = await fresh()
    f.create.mockResolvedValue({ kind: 'confirm' })
    const offer = () => { prepare(f); return command({ kind: 'chat', text: '创建作品《晨光》' }) }
    directReview(f, { name: 'novel_blank_create', args: { title: '晨光' } })
    const a = offer()
    await f.service.execute('a', a)
    await f.act({ kind: 'draftBook', accept: false, offerId: a.id })
    await f.act({ kind: 'draftBook', accept: true, offerId: a.id })
    directReview(f, { name: 'novel_blank_create', args: { title: '晨光' } })
    const b = offer()
    await f.service.execute('a', b)
    f.state.now += 301000
    await f.act({ kind: 'draftBook', accept: true, offerId: b.id })
    f.studio.access.mockResolvedValue({text: '无权限'})
    expect((await f.service.execute('a', offer())).component).toBeUndefined()
    expect(f.studio.access).toHaveBeenCalled()
    expect(f.create).toHaveBeenCalledTimes(2)
    expect(f.create.mock.calls.every(([, , approved]) => !approved)).toBe(true)
  })
})
