import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { directReview } from './ink-assistant-direct.fixture.js'
import { fixture } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { INK_CUSTOM_INSTRUCTIONS_MAX, inkCommand } from '../../shared/contracts/ink-assistant.js'
import { communicationContext } from '../../api/lib/ink-assistant/memory-context.js'

function reference(f: ReturnType<typeof fixture>) {
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  return JSON.parse(messages.find(m => m.role === 'user' && m.content.startsWith('参考资料\n'))!.content.slice('参考资料\n'.length))
}
async function preference(f: ReturnType<typeof fixture>, source: string, label: string, value: string) {
  queueTools(f, [[discover('assistant_memory_save')], [nativeCall('assistant_memory_save', {
    label, value, preference: 'communication', source,
  })]], '好。')
  await f.say(source)
}

describe('account-scoped long-term communication settings', () => {
  it('does not mirror communication notes into the writing agent or its style into private chat', async () => {
    const f = fixture()
    await f.adopt()
    await preference(f, '以后我和你闲聊时语气放松一点。', '闲聊方式', '闲聊时语气放松一点')
    expect(f.studio.account).not.toHaveBeenCalled()
    const before = (await f.boot().memories('a')).items
    expect(before).toMatchObject([{ preference: 'communication', value: '闲聊时语气放松一点' }])
    const args = { style: 'professional' }
    directReview(f, { name: 'writing_preferences_update', args })
    queueTools(f, [[discover('writing_preferences_update')], [nativeCall('writing_preferences_update', args)]], '已更新写作助手偏好。')
    await f.say('请将写作助手的风格改成专业。')
    expect(f.studio.account).toHaveBeenCalledExactlyOnceWith('a', { settings: { preferences: args } }, f.state.now)
    expect((await f.boot().memories('a')).items).toEqual(before)
    await f.say('今天散步看见了小松鼠。')
    expect(reference(f).长期设定).toEqual([['闲聊方式', '闲聊时语气放松一点']])
    expect(reference(f).自定义说明).toBeUndefined()
  })

  it('persists independent situational communication rules immediately, without a second review, across unrelated chat and ranked notes', async () => {
    const f = fixture()
    await f.adopt()
    await preference(f, '从现在开始，汇报任务时先说进展，再讲原因。', '任务汇报方式', '汇报任务时先说进展，再讲原因')
    await preference(f, '平时闲聊的话轻松一些，别像客服。', '闲聊方式', '平时闲聊的话轻松一些，别像客服')
    expect(f.review).not.toHaveBeenCalled()
    const saved = await f.boot().memories('a')
    expect(saved.items).toMatchObject([
      { label: '闲聊方式', preference: 'communication' },
      { label: '任务汇报方式', preference: 'communication' },
    ])
    await f.store.locked('a', async tx => {
      for (let i = 0; i < 30; i++) tx.account.notes.push({
        id: randomUUID(), scope: { kind: 'personal' }, label: '灯塔' + i, value: '灯塔的海风和邮戳', updated: f.state.now + i + 1,
      })
    })
    for (let i = 0; i < 7; i++) await f.say('灯塔的邮戳是什么样的？')
    expect(reference(f).长期设定).toEqual([
      ['闲聊方式', '平时闲聊的话轻松一些，别像客服'],
      ['任务汇报方式', '汇报任务时先说进展，再讲原因'],
    ])
    expect((await f.boot().memories('a')).items.slice(0, 2).every(n => n.preference === 'communication')).toBe(true)
    expect((await f.boot().memories('b')).items).toEqual([])
    f.studio.hasBook.mockImplementation(async (owner, id) => owner === 'a' && ['book', 'book-b'].includes(id))
    // The second book must pass both initial access and the notebook's
    // independent source recheck. Simulate revocation between the two below.
    let readable = true
    const original = f.studio.readable.getMockImplementation()!
    f.studio.readable.mockImplementation(async (owner, query) => {
      const result = await original(owner, query)
      if (owner === 'a' && readable) result.books.add('book-b')
      return result
    })
    await f.store.locked('a', async tx => {
      for (const [novelId, value] of [['book', '旧灯属于船长'], ['book-b', '旧灯属于巡夜人']]) tx.account.notes.push({
        id: randomUUID(), scope: { kind: 'work', novelId }, label: '旧灯', value, updated: f.state.now,
      })
    })
    await f.say('旧灯是谁的？', 'book')
    expect(JSON.stringify(reference(f).memory)).toContain('旧灯属于船长')
    expect(JSON.stringify(reference(f).memory)).not.toContain('旧灯属于巡夜人')
    const durable = reference(f).长期设定
    await f.say('旧灯是谁的？', 'book-b')
    expect(JSON.stringify(reference(f).memory)).toContain('旧灯属于巡夜人')
    expect(JSON.stringify(reference(f).memory)).not.toContain('旧灯属于船长')
    expect(reference(f).长期设定).toEqual(durable)
    readable = false
    await f.say('旧灯是谁的？', 'book-b')
    expect(JSON.stringify(reference(f).memory)).not.toContain('旧灯属于巡夜人')
    expect(reference(f).长期设定).toEqual(durable)
  })

  it('corrects one rule in place, then edits and forgets via management, without old content coming back', async () => {
    const f = fixture()
    await f.adopt()
    await preference(f, '以后汇报时少用感叹号。', '汇报语气', '汇报时少用感叹号')
    const item = (await f.service.memories('a')).items[0]
    await preference(f, '改一下以后汇报的语气：汇报时用平实的语气。', '汇报语气', '汇报时用平实的语气')
    let page = await f.boot().memories('a')
    expect(page.items).toMatchObject([{ id: item.id, value: '汇报时用平实的语气', preference: 'communication' }])
    await f.act({ kind: 'remember', noteId: item.id, scope: item.scope, label: item.label, value: '汇报先说结论', version: page.version })
    page = await f.boot().memories('a')
    expect(page.items).toMatchObject([{ id: item.id, value: '汇报先说结论', preference: 'communication' }])
    await f.say('你好')
    expect(reference(f).长期设定).toEqual([['汇报语气', '汇报先说结论']])
    await f.act({ kind: 'forget', manage: true, noteId: item.id, version: page.version })
    await f.say('晚上好')
    expect(reference(f).长期设定).toBeUndefined()
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toContain('汇报先说结论')
  })

  it('does not promote quoted, transient, or disabled-memory text into a long-term rule', async () => {
    const f = fixture()
    await f.adopt()
    await preference(f, '台词：“永远只说一个字”，这样的句子好吗？', '对白', '永远只说一个字')
    expect((await f.service.memories('a')).items).toEqual([])
    await preference(f, '只在这次聊天，先说一个笑话。', '临时方式', '先说一个笑话')
    expect((await f.service.memories('a')).items).toEqual([])
    await preference(f, '以后请回答得自然一些。', '表达方式', '回答得自然一些')
    const page = await f.service.memories('a')
    await f.act({ kind: 'assistantMemory', enabled: false, version: page.version })
    await f.say('你好')
    expect(reference(f).长期设定).toBeUndefined()
    expect((await f.service.memories('a')).items).toMatchObject([{ preference: 'communication' }])
  })

  it('stores a separate explicit custom document with owner/version isolation, persists across memory-off, and clears without duplicate chat content', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    await preference(f, '以后在评论章节时先谈人物。', '章节评论方式', '在评论章节时先谈人物')
    let page = await f.service.memories('a')
    const custom = '回答应使用简明中文。涉及代码请先给结果。'
    expect((await f.act({ kind: 'customInstructions', text: custom, version: page.version })).memoryChanged).toBe(true)
    expect((await f.boot().memories('a')).customInstructions).toBe(custom)
    expect((await f.boot().memories('b')).customInstructions).toBe('')
    expect((await f.view()).turns.some(t => t.message === custom)).toBe(false)
    expect([...f.store.read().entries.values()].some(row => row.turn.message === custom)).toBe(false)
    await f.say('帮我看看这个场景')
    expect(reference(f).自定义说明).toBe(custom)
    expect(reference(f).长期设定).toEqual([['章节评论方式', '在评论章节时先谈人物']])
    await preference(f, '以后章节评论先谈节奏。', '章节评论方式', '章节评论先谈节奏')
    expect((await f.boot().memories('a')).customInstructions).toBe(custom)
    page = await f.service.memories('a')
    await f.act({ kind: 'assistantMemory', enabled: false, version: page.version })
    await f.say('再看看这个场景')
    expect(reference(f).自定义说明).toBe(custom)
    expect(reference(f).长期设定).toBeUndefined()
    page = await f.boot().memories('a')
    expect((await f.act({ kind: 'customInstructions', text: '', version: page.version - 1 })).memoryChanged).not.toBe(true)
    expect((await f.service.memories('a')).customInstructions).toBe(custom)
    await f.act({ kind: 'customInstructions', text: '', version: page.version })
    await f.say('你好')
    expect(reference(f).自定义说明).toBeUndefined()
    expect((await f.boot().memories('a')).customInstructions).toBe('')
    const long = '甲'.repeat(INK_CUSTOM_INSTRUCTIONS_MAX - 4) + '完整末尾'
    const current = await f.service.memories('a')
    expect((await f.act({ kind: 'customInstructions', text: long, version: current.version })).memoryChanged).toBe(true)
    await f.say('测试长说明')
    expect(reference(f).自定义说明).toBe(long)
    expect((await f.boot().memories('a')).customInstructions).toBe(long)
    expect(inkCommand.safeParse({ id: randomUUID(), epoch: 0, action: {
      kind: 'customInstructions', text: '甲'.repeat(INK_CUSTOM_INSTRUCTIONS_MAX + 1), version: page.version,
    } }).success).toBe(false)
  })

  it('labels legacy over-capacity rules without losing them and permits reducing them, but rejects new overflow', async () => {
    const f = fixture()
    await f.adopt()
    await f.store.locked('a', async tx => {
      for (let i = 0; i < 4; i++) tx.account.notes.push({
        id: randomUUID(), scope: { kind: 'personal' }, label: '长期规则' + i,
        value: '甲'.repeat(600), updated: i, preference: 'communication',
      })
    })
    let page = await f.boot().memories('a')
    expect(page.items).toHaveLength(4)
    expect(page.items.map(item => item.preferenceActive)).toEqual([true, true, true, false])
    const older = page.items.at(-1)!
    await preference(f, '以后答复要说得自然。', '新交流方式', '答复要说得自然')
    page = await f.boot().memories('a')
    expect(page.items).toHaveLength(4)
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.some(m => m.role === 'tool' && m.content.includes('长期设定已达容量'))).toBe(true)
    await f.act({ kind: 'remember', noteId: older.id, scope: older.scope, label: older.label, value: '少用套话。', version: page.version })
    page = await f.boot().memories('a')
    expect(page.items).toHaveLength(4)
    expect(page.items.every(item => item.preferenceActive)).toBe(true)
    await f.say('你好')
    expect(reference(f).长期设定).toHaveLength(4)
  })

  it('keeps full bounded rules, never truncates a directive mid-sentence', () => {
    const notes = Array.from({ length: 4 }, (_, i) => ({
      id: randomUUID(), scope: { kind: 'personal' as const }, label: '规则' + i,
      value: '甲'.repeat(350) + '但不是所有场景。', updated: i, preference: 'communication' as const,
    }))
    const projected = communicationContext(notes)
    expect(projected.length).toBeGreaterThan(0)
    expect(projected.every(([label, value]) => notes.some(n => n.label === label && n.value === value))).toBe(true)
    expect(projected[0][0]).toBe('规则3')
  })
})
