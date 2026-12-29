import { describe, expect, it } from 'vitest'
import { fixture, command, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { customInstructionsStamp } from '../../api/lib/ink-assistant/custom-instructions.js'

type Fixture = ReturnType<typeof fixture>
const update = (f: Fixture, source: string, extra: object) => nativeCall('assistant_custom_instructions_update', {
  expected: customInstructionsStamp(f.store.read().account), source, ...extra,
})
const page = (f: Fixture) => f.boot().memories('a')
async function manual(f: Fixture, text: string) {
  return f.act({ kind: 'customInstructions', text, version: (await page(f)).version })
}
async function act(f: Fixture, source: string, extra: object) {
  queueTools(f, [[update(f, source, extra)]], '好。')
  return f.say(source)
}
const refs = (f: Fixture) => JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages.find(m =>
  m.role === 'user' && m.content.startsWith('参考资料\n'))!.content.slice('参考资料\n'.length))
function latch<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { resolve, promise } }

describe('automatic custom instruction maintenance', () => {
  it('appends directly once, does not duplicate communication notes, and can restore the empty prior document', async () => {
    const f = fixture()
    await f.adopt()
    const source = '今后汇报任务时先说结果。'
    const value = '汇报任务时先说结果'
    const req = command({ kind: 'chat', text: source })
    queueTools(f, [[discover('assistant_memory_save')], [
      nativeCall('assistant_memory_save', { label: '汇报方式', value, preference: 'communication', source }),
      update(f, source, { mode: 'append', value }),
    ]], '好。')
    await f.service.execute('a', req)
    expect((await page(f)).customInstructions).toBe(value)
    expect((await page(f)).items).toEqual([])
    expect((await page(f)).customInstructionsUndo).toEqual({ text: '', available: true })
    expect(f.review).not.toHaveBeenCalled()
    const count = f.post.mock.calls.length
    await f.boot().execute('a', req)
    expect(f.post.mock.calls).toHaveLength(count)
    await act(f, source, { mode: 'append', value })
    expect((await page(f)).customInstructions).toBe(value)
    expect(refs(f).自定义说明).toBe(value)
    expect(refs(f).说明版本).toBe(customInstructionsStamp(f.store.read().account))
    await f.act({ kind: 'customInstructionsRestore', version: (await page(f)).version })
    expect((await page(f)).customInstructions).toBe('')
    expect((await page(f)).customInstructionsUndo).toBeUndefined()
  })

  it('changes only the unique requested line, saves the prior version, and blocks stale restoration after a different manual edit', async () => {
    const f = fixture()
    await f.adopt()
    await manual(f, '汇报先说结果\n闲聊轻松一点')
    const source = '以后汇报先说风险，不用先说结果。'
    await act(f, source, { mode: 'replace', before: '汇报先说结果', value: '汇报先说风险' })
    let saved = await page(f)
    expect(saved.customInstructions).toBe('汇报先说风险\n闲聊轻松一点')
    expect(saved.customInstructionsUndo).toEqual({ text: '汇报先说结果\n闲聊轻松一点', available: true })
    const oldVersion = saved.version
    await manual(f, '这是手动编辑的新说明')
    saved = await page(f)
    expect(saved.customInstructionsUndo?.available).toBe(false)
    await f.act({ kind: 'customInstructionsRestore', version: oldVersion })
    await f.act({ kind: 'customInstructionsRestore', version: saved.version })
    expect((await page(f)).customInstructions).toBe('这是手动编辑的新说明')
  })

  it('consolidates explicit redundant fragments near capacity without changing untouched text, rejects overflow atomically', async () => {
    const f = fixture()
    await f.adopt()
    const prefix = '不要改变这项约定。\n'
    const before = '先说结论，先说结论，先说结论。'
    const after = '先说结论。'
    const tail = '\n' + '甲'.repeat(3990 - prefix.length - before.length - 1)
    const original = prefix + before + tail
    expect(original).toHaveLength(3990)
    await manual(f, original)
    const source = '以后进度汇报还要清楚区分已完成和等待确认。'
    const value = '进度汇报还要清楚区分已完成和等待确认'
    await act(f, source, { mode: 'consolidate', value, edits: [{ before, after }] })
    const saved = await page(f)
    expect(saved.customInstructions).toBe(prefix + after + tail + '\n' + value)
    expect(saved.customInstructionsUndo).toEqual({ text: original, available: true })
    const huge = '明天开始' + '乙'.repeat(100) + '。'
    await act(f, huge, { mode: 'consolidate', value: '乙'.repeat(100), edits: [{ before: after, after: '说结论。' }] })
    expect((await page(f)).customInstructions).toBe(saved.customInstructions)
    expect((await page(f)).customInstructionsUndo).toEqual(saved.customInstructionsUndo)
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.some(m => m.role === 'tool' && m.content.includes('说明已接近容量'))).toBe(true)
  })

  it('works for an explicit setting with memory disabled, but not an unrelated reply, source mismatch, or stale CAS', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    await f.act({ kind: 'assistantMemory', enabled: false, version: (await page(f)).version })
    await act(f, '今后日常回复请更简洁。', { mode: 'append', value: '日常回复请更简洁' })
    expect((await page(f)).customInstructions).toBe('日常回复请更简洁')
    expect((await f.service.memories('b')).customInstructions).toBe('')
    await f.say('今天怎么样？')
    expect(refs(f).自定义说明).toBe('日常回复请更简洁')
    expect(refs(f).长期设定).toBeUndefined()
    await act(f, '只在这次聊天直接说结果。', { mode: 'append', value: '直接说结果' })
    await act(f, '你好', { mode: 'append', value: '以后只说英文' })
    queueTools(f, [[update(f, '以后用中文。', { mode: 'append', value: '用中文', expected: '0000000000000000' })]], '好。')
    await f.say('以后用中文。')
    expect((await page(f)).customInstructions).toBe('日常回复请更简洁')
  })

  it('does not overwrite a concurrent manual save from another window and does not commit a stale tool receipt', async () => {
    const f = fixture()
    await f.adopt()
    await manual(f, '旧说明')
    const source = '以后回答更简短。'
    const proposed = update(f, source, { mode: 'append', value: '回答更简短' })
    const sent = latch<void>(), done = latch<ReturnType<typeof receipt>>()
    f.post.mockImplementationOnce(async () => { sent.resolve(); return done.promise })
    const pending = f.say(source)
    await sent.promise
    const version = (await page(f)).version
    await f.boot().execute('a', command({ kind: 'customInstructions', text: '另一个设备手动编辑', version }))
    done.resolve({ ...receipt(''), calls: [proposed] })
    await pending
    expect((await page(f)).customInstructions).toBe('另一个设备手动编辑')
    expect((await page(f)).customInstructionsUndo?.available).not.toBe(true)
  })
})
