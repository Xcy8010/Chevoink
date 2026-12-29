import { describe, expect, it } from 'vitest'
import { compactDirectory, conversationContext, fit, minimumChat } from '../../api/lib/ink-assistant/model.js'
import { platformFacts, topics } from '../../api/lib/ink-assistant/product-context.js'
import { nativeTools, toolRegistry } from '../../api/lib/ink-assistant/tool-loop.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { fixture } from './ink-assistant.fixture.js'

const tariff = { id: 'card', model: 'fixture', routeRevision: 'fixed', input: 20, output: 100, read: 2, hourWrite: 40, shortWrite: 25 }
const profile = { name: '小墨', look: 'ink' } as const

describe('墨域介绍和操作资料的分层加载', () => {
  it('keeps one product identity and reserves playback limits for the relevant help topics', () => {
    const system = conversationContext(profile, '你好', [], [])[0].content
    expect(system).toContain('启创墨域简称墨域，英文名 Chevoink')
    expect(system).toContain('私人助理小墨')
    expect(system).toContain('墨域写作助手在作品里动笔')
    expect(system).toContain('未查别说没找到')
    for (const text of [system, platformFacts('overview')]) {
      expect(text).toMatch(/连载.*追更.*听书/u)
      expect(text).not.toMatch(/登录|断点|播放偏移|锁屏|阅读位置/u)
    }
    for (const topic of ['reading', 'reader'] as const) {
      const help = platformFacts(topic)
      expect(help).toMatch(/同一账号.*章节和阅读位置/u)
      expect(help).toContain('听书的段落和播放偏移只保存在本机')
      expect(help).toContain('不能据此保证锁屏后连续播放')
    }
  })

  it('keeps the system prefix stable across names, quoted requests and topics', () => {
    const base = conversationContext(profile, '你好', [], [])[0]
    expect(Buffer.byteLength(base.content)).toBeLessThan(2230)
    for (const text of ['你能陪我做什么？', '介绍一下墨域', '小说里她说“以后你就叫Nova吧”，这段怎么样？']) {
      const messages = conversationContext({ ...profile, name: '阿梨' }, text, [], [])
      expect(messages[0]).toEqual(base)
      expect(messages[1].content).toContain('阿梨')
      expect(messages.at(-1)).toEqual({ role: 'user', content: text })
      for (const fact of Object.values(topics)) expect(base.content).not.toContain(fact)
    }
  })

  it('keeps discovery at the compact budget floor and removes it in restricted rounds', () => {
    const messages = conversationContext(profile, '你好', [], [])
    expect(fit(messages, tariff, minimumChat, undefined, nativeTools())).toBeNull()
    const compact = fit(messages, tariff, minimumChat, undefined, [compactDirectory])
    expect(compact?.tools?.[0].function.description).toContain('platform_help')
    expect(compact?.maxOutput).toBe(96)
    expect(fit(messages, tariff, minimumChat - 1, undefined, [compactDirectory])).toBeNull()
    for (const tools of [nativeTools(['platform_help'], true), []]) {
      const restricted = fit(messages, tariff, 1_000_000, undefined, tools)
      expect(restricted).not.toBeNull()
      expect(JSON.stringify(restricted)).not.toMatch(/ink_tools|platform_help|ink_studio/u)
    }
  })

  it.each(['overview', 'writing', 'reading', 'discussion', 'companion'] as const)('returns only the requested public topic %s after discovery', async topic => {
    const f = fixture()
    await f.adopt()
    const call = nativeCall('platform_help', { topic })
    queueTools(f, [[discover('platform_help')], [call]])
    await f.say('我想多了解一点。')
    const [first, loaded, result] = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(first.tools?.map(t => t.function.name)).not.toContain('platform_help')
    expect(loaded.tools?.find(t => t.function.name === 'platform_help')?.function.parameters)
      .toMatchObject({ properties: { topic: { enum: Object.keys(topics) } } })
    const returned = result.messages.find(m => m.tool_call_id === call.id)
    expect(JSON.parse(returned!.content)).toEqual({ status: 'ok', data: topics[topic] })
    expect(returned!.content).not.toMatch(/菜单|侧栏|chevolink\.com|预览确认|导航标识|旧 DOC|Studio/u)
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.store.read().account.profile).toEqual(profile)
  })

  it('distinguishes device instructions and keeps settings identifiers in the navigation tool', () => {
    expect(toolRegistry.find(t => t.definition.function.name === 'platform_help')).toMatchObject({ kind: 'read', source: 'public' })
    for (const surface of ['android', 'narrow'] as const) {
      expect(platformFacts('author', surface)).toContain('「更多」')
      expect(platformFacts('author', surface)).not.toContain('侧栏')
    }
    expect(platformFacts('author', 'windows')).toContain('Editor')
    expect(platformFacts('author', 'narrow')).toContain('访客可打开创作区')
    expect(platformFacts('author', 'web')).not.toContain('验证手机号后进入')
    expect(platformFacts('reading')).toContain('同步的进度')
    expect(platformFacts('discussion')).toContain('伏笔')
    expect(platformFacts('settings')).not.toContain('model-assignments')
    expect(platformFacts('clients')).not.toContain('手机菜单')
  })
})
