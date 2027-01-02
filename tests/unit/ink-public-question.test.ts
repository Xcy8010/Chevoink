import { describe, expect, it } from 'vitest'
import { fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'
import { publicQueryAllowed } from '../../api/lib/ink-assistant/public-question.js'
const search = (opening?: string) => ({ ...receipt(''), calls: [nativeCall('public_search', { query: '常州 今日 天气', opening })] })

const question = '你帮我查一下今天常州的天气'
describe('independent public searches', () => {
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
