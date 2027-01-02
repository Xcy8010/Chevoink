import { describe, expect, it } from 'vitest'
import { fixture, receipt } from './ink-assistant.fixture.js'
import { publicQuestion } from '../../api/lib/ink-assistant/public-question.js'

const question = '你帮我查一下今天常州的天气'
describe('independent public searches', () => {
  it('delivers a model opening before the separately reserved search without creating a writing task', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    await f.say('我的手稿只有我知道')
    const opening = '好，我去看看常州今天的天气。'
    f.post.mockResolvedValueOnce(receipt(opening)).mockImplementationOnce(async () => {
      expect((await f.boot().view('a')).turns.filter(t => t.reply.text === opening)).toHaveLength(1)
      return receipt('常州今天多云。')
    })
    const reply = await f.say(question)
    expect(reply.text).toContain('常州今天多云')
    expect(f.model.prepare.mock.calls.slice(-2).map(([d]) => d.publicWeb?.stage)).toEqual(['opening', 'search'])
    expect(JSON.stringify(f.model.prepare.mock.calls.slice(-2))).not.toContain('我的手稿')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(3)
  })
  it('never publishes an unsupported claim or stops at a malformed opening', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('查到了，今天有雪？')).mockResolvedValueOnce(receipt('今天晴。'))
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
      return receipt('我去查一下常州今天的天气。')
    })
    await f.say(question)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('stops before dispatch when public search is denied', async () => {
    const f = fixture()
    Object.assign(f.model, { publicSearch: true })
    await f.adopt()
    f.studio.accountAllowed.mockResolvedValue(false)
    expect((await f.say(question)).text).toContain('权限')
    expect(f.post).not.toHaveBeenCalled()
  })
  it.each(['帮我查一下我的额度', '请不要联网查天气', '帮我联网搜索私稿', '让写作助手联网查天气', '别搜今天常州的天气', '查一下账号的最新消息'])('keeps %s out of public search', text => {
    expect(publicQuestion({ kind: 'chat', text })).toBeUndefined()
  })
})
