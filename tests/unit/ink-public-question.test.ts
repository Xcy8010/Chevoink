import { describe, expect, it } from 'vitest'
import { address, command, fixture, receipt, tariff } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { publicQueryAllowed, publicSearch } from '../../api/lib/ink-assistant/public-question.js'
import { fitCompactChat, conversationContext } from '../../api/lib/ink-assistant/model.js'
import { nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
const search = (opening?: string) => ({ ...receipt(''), calls: [nativeCall('public_search', { query: '常州 今日 天气', opening })] })

const question = '你帮我查一下今天常州的天气'
describe('independent public searches', () => {
  it.each(['web', 'narrow', 'windows', 'android'] as const)('keeps direct search on signed-in %s messages with a display snapshot', async surface => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    const device = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
      reducedMotion: false, autoFollow: true, fullscreenEnabled: false } as const
    const ask = (text: string) => f.service.execute('a', command({ kind: 'chat', surface, text, deviceCheck: true, device, zone: 'Asia/Shanghai' }))
    f.post.mockResolvedValueOnce(receipt('没有当前会话。')).mockResolvedValueOnce(receipt('需要指定会话。'))
    await ask(question)
    await ask('再试一次')
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [discover('public_search')] })
      .mockResolvedValueOnce(search('我来查查今天常州的天气。'))
      .mockResolvedValueOnce(receipt('今天常州多云。'))
    const reply = await ask('你用public_search搜')
    const drafts = f.model.prepare.mock.calls.map(([draft]) => draft)
    for (const draft of drafts.slice(0, 4)) expect(draft.tools?.map(t => t.function.name)).toContain('public_search')
    expect(drafts[3].messages.at(-1)?.content).toContain('public_search')
    expect(drafts[4].publicWeb?.query).toBe('常州 今日 天气')
    expect(JSON.stringify(drafts[4].messages)).not.toContain('fullscreenEnabled')
    expect(reply.text).toContain('常州多云')
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each([{}, { groups: ['网站检索'] }, { names: ['public_search'] }])('keeps direct search discoverable after %j', async input => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('没有查到。'))
    await f.say(question)
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('ink_tools', input)] })
      .mockImplementationOnce(async () => {
        const draft = f.model.prepare.mock.calls.at(-1)![0]
        expect(draft.messages.at(-1)?.content).toContain('public_search')
        expect(draft.tools?.filter(t => t.function.name === 'public_search')).toHaveLength(1)
        expect(draft.tools?.some(t => t.function.name === 'web_search')).toBe(false)
        return search('好，我来重新查一下。')
      }).mockResolvedValueOnce(receipt('常州今天多云。'))
    expect((await f.say('再重试一下')).text).toContain('常州今天多云')
    expect(f.model.prepare.mock.calls.at(-1)?.[0].publicWeb?.query).toBe('常州 今日 天气')
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('recovers from a missing writing session without user repetition or a writing job', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    for (const call of [
      nativeCall('assistant_message_send', { text: '好，我再查一下常州天气。' }),
      nativeCall('ink_tools', { names: ['web_search'] }),
      nativeCall('web_search', { current: true, query: '常州天气' }),
    ]) f.post.mockResolvedValueOnce({ ...receipt(''), calls: [call] })
    f.post.mockResolvedValueOnce(search()).mockResolvedValueOnce(receipt('常州今天多云。'))
    expect((await f.say(question)).text).toContain('常州今天多云')
    expect(f.model.prepare.mock.calls[3][0].messages.at(-1)?.content).toContain('directAvailable')
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('can directly search after older replies incorrectly required a writing session', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('请打开创作会话。')).mockResolvedValueOnce(receipt('没有当前会话。'))
    await f.say(question)
    await f.say('再重试一下')
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('ink_tools')] })
      .mockResolvedValueOnce({ ...receipt(''), calls: [discover('public_search')] })
      .mockResolvedValueOnce(search('我来查查常州今天的天气。'))
      .mockResolvedValueOnce(receipt('常州今天多云。'))
    const reply = await f.say('你直接联网搜索找，不要用会话')
    expect(reply.text).toContain('常州今天多云')
    const drafts = f.model.prepare.mock.calls.map(([d]) => d)
    expect(drafts[2].tools?.find(t => t.function.name === 'ink_tools')?.function.description).toContain('public_search')
    expect(drafts[3].messages.at(-1)?.content).toContain('public_search')
    expect(drafts[4].messages.at(-1)?.content).toContain('仅小墨额度')
    expect(drafts[5].publicWeb).toEqual({ stage: 'search', query: '常州 今日 天气' })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('preserves search under a budget that cannot fit the other tools', () => {
    const messages = conversationContext({ name: '小墨', look: 'ink' }, '再重试一下', [], [])
    const cap = fitCompactChat(messages, tariff, 10000000, undefined, [publicSearch])!.ceiling
    const draft = fitCompactChat(messages, tariff, cap, undefined, [publicSearch, ...nativeTools()])
    expect(draft?.tools?.some(t => t.function.name === 'public_search')).toBe(true)
    expect(draft?.ceiling).toBeLessThanOrEqual(cap)
  })

  it('keeps explicitly delegated searches separate and subject to confirmation', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    queueTools(f, [[discover('web_search')], [nativeCall('web_search', { current: true, query: '潮汐规律' })]])
    const input = command({ kind: 'chat', text: '让当前会话的写作助手检索潮汐规律', ...address })
    expect((await f.service.execute('a', input)).component?.kind).toBe('action')
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.boot().execute('a', command({ kind: 'actionConfirm', offerId: input.id }))
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    expect(f.studio.send.mock.calls[0][1].mode).toBe('search')
  })

  it('drops both the route and its instructions after reading the author’s library', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    queueTools(f, [[nativeCall('ink_find', { area: 'books' })], [nativeCall('ink_tools')]])
    await f.say('查看作品列表')
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    expect(draft.messages.at(-1)?.content).not.toContain('public_search')
    expect(draft.messages[0].content).not.toContain('public_search')
    expect(draft.tools?.some(t => t.function.name === 'public_search')).toBe(false)
  })

  it('does not invent a direct route when the model adapter lacks it', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('ink_tools')] }).mockResolvedValueOnce(receipt('我看了一下。'))
    await f.say('你直接联网搜索找，不要用会话')
    const draft = f.model.prepare.mock.calls[1][0]
    expect(draft.messages.at(-1)?.content).not.toContain('public_search')
    expect(draft.tools?.some(t => t.function.name === 'public_search')).toBe(false)
  })

  it('delivers a model opening before the separately reserved search without creating a writing task', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    await f.say('我的手稿只有我知道')
    const opening = '好，我去看看常州今天的天气。'
    f.post.mockResolvedValueOnce(search(opening)).mockImplementationOnce(async () => {
      expect((await f.boot().view('a')).turns.filter(t => t.reply.text === opening)).toHaveLength(1)
      return receipt('常州今天多云。')
    })
    const reply = await f.say(question)
    expect(reply.text).toContain('常州今天多云')
    expect(f.model.prepare.mock.calls.slice(-2).map(([d]) => d.publicWeb?.stage)).toEqual([undefined, 'search'])
    expect(JSON.stringify(f.model.prepare.mock.calls.slice(-1))).not.toContain('我的手稿')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(3)
  })
  it('never publishes an unsupported claim or stops at a malformed opening', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.post.mockResolvedValueOnce(search()).mockResolvedValueOnce(receipt('今天晴。'))
    expect((await f.say(question)).text).toBe('今天晴。')
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(await f.boot().view('a'))).not.toContain('今天有雪')
  })
  it('rechecks the rule after the opening and suppresses the search if revoked', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.post.mockImplementationOnce(async () => {
      f.studio.accountAllowed.mockResolvedValue(false)
      return search('我去查一下常州今天的天气。')
    })
    await f.say(question)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('stops before dispatch when public search is denied', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.studio.accountAllowed.mockResolvedValue(false)
    f.post.mockResolvedValueOnce(search())
    await f.say(question)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('lets the model compose a query from history and does not route by weather keywords', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('没有查到。')).mockResolvedValueOnce(search()).mockResolvedValueOnce(receipt('今天晴。'))
    await f.say(question)
    expect((await f.say('再试一下')).text).toBe('今天晴。')
    expect(f.model.prepare.mock.calls.at(-1)?.[0].publicWeb?.query).toBe('常州 今日 天气')
    expect(f.post).toHaveBeenCalledTimes(3)
  })
  it('protects sensitive data and selected spans', () => {
    expect(publicQueryAllowed({ kind: 'chat', text: '查一下' }, 'user@example.org')).toBe(false)
    expect(publicQueryAllowed({ kind: 'chat', text: '查常州', contextRefs: [{ kind: 'web', start: 1, end: 3 }] }, '北京')).toBe(false)
  })
})
