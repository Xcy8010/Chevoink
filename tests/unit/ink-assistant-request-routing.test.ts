import { describe, expect, it } from 'vitest'
import { fixture, receipt } from './ink-assistant.fixture.js'
import { discover, expectedFirstTools, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

describe('author language is interpreted by the main model, not routed by a keyword', () => {
  it.each([
    '改一下自己的名字吧', '你就叫雨声', '改作品名而不是小墨名字', '把角色名换掉',
    '她说“帮我改名字”，这个对白怎么样？', '不要改你的名字，看看作品', '作品名改一下，顺便小墨你的名字改为雨声',
  ])('retains the real model tool choices for %s', async text => {
    const f = fixture()
    await f.adopt()
    await f.say(text)
    expect(f.model.prepare.mock.calls[0][0].tools).toEqual(expectedFirstTools())
    if (text === '不要改你的名字，看看作品') {
      expect(f.model.prepare.mock.calls[0][0].messages[1].content).toContain('本轮不读取作品、记忆或历史资料')
      expect(f.studio.library).not.toHaveBeenCalled()
    }
    expect(f.model.prepare.mock.calls[0][0].messages.at(-1)?.content).toBe(text)
    expect(f.store.read().account.profile?.name).toBe('小墨')
  })
  it('main model can choose the exact assistant action in ordinary wording', async () => {
    const f = fixture()
    await f.adopt()
    const text = '以后我叫你雨声吧'
    queueTools(f, [[nativeCall('assistant_profile_update', { name: '雨声', source: text })]], '好，我叫雨声了。')
    await f.say(text)
    expect(f.store.read().account.profile?.name).toBe('雨声')
    expect(f.review).not.toHaveBeenCalled()
  })
  it.each(['改一下这部作品的名字', '把角色名字换掉，不要改你自己的'])('lets the main model choose the writing tool for %s', async text => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { current: true, instruction: text })]], '先确认对应写作任务。')
    await f.act({ kind: 'chat', text, novelId: 'book', sessionId: 'thread' })
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.model.prepare.mock.calls[0][0].tools).toEqual(expectedFirstTools())
  })
  it('does not block normal work merely because the request also mentions a protected account field', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('reminder_create', 'settings_link')], [nativeCall('reminder_create', { afterSeconds: 300 }),
      nativeCall('settings_link', { page: 'security' })]],
      '提醒设置好了，手机号请在安全设置查看。')
    const reply = await f.say('我的手机号在哪里看？五分钟后叫我。')
    expect(reply.component).toMatchObject({ kind: 'reminder', text: '时间到啦' })
    expect(reply.links).toEqual([{ kind: 'settings', page: 'security' }])
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.store.read().account.agreements).toHaveLength(1)
    expect(f.model.prepare.mock.calls[0][0].tools).toEqual(expectedFirstTools())
  })
  it('does not send real credential bytes to the provider or expose a fabricated protected result', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('我的手机号是13800000000，五分钟后叫我')
    expect(f.post).not.toHaveBeenCalled()
    f.post.mockResolvedValueOnce(receipt('你的手机号是13800000000。密码是sk-abcdefghijklmnopqrstuv。'))
    const result = await f.say('帮我看一下手机号和密钥')
    expect(JSON.stringify(result)).not.toMatch(/13800000000|sk-abcdefghijklmnopqrstuv/u)
    expect(f.studio.account).not.toHaveBeenCalled()
  })
})
