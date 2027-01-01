import { describe, expect, it, vi } from 'vitest'
import type { NovelPlanArtifact } from '../../api/lib/agent/plan-artifacts.js'
import { emptyReason, modelReply, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { planTools } from '../../api/lib/ink-assistant/plan-tools.js'
import { sourceKey } from '../../api/lib/ink-assistant/catalog-access.js'
import { command, fixture } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const book = '雾港来信'
const outline = { title: '全书大纲', planKind: 'outline' as const, content: '## 主线\n寻找失踪的船。\n## 转折\n船在岸上。\n## 结局\n推船入海。' }
const original: NovelPlanArtifact = { ...outline, id: 'outline1', runId: 'carrier', orderIndex: 0, createdAt: new Date(1).toISOString(),
  updatedAt: new Date(2).toISOString(), parentPlanId: null, parentPlanHash: null, planHash: 'a'.repeat(64), target: null, reviewState: 'unlinked' }
const read = (intent = 'create') => nativeCall('plan_read', { book, intent })
const save = (fields = {}) => nativeCall('plan_save', { book, ...outline, ...fields })
async function setup(items: NovelPlanArtifact[] = []) {
  const f = fixture()
  await f.adopt()
  const readable = f.studio.readable.getMockImplementation()!
  f.studio.readable.mockImplementation(async (owner, batch) => ({
    ...await readable(owner, batch), names: new Map([['book', book]]),
    assets: new Set([...(batch.assets?.values() ?? [])].map(sourceKey)),
  }))
  const readPlans = vi.fn(async () => items)
  const savePlan = vi.fn(async () => original)
  Object.assign(f.studio, { readPlans, savePlan })
  return { f, readPlans, savePlan }
}

describe('XiaoMo writes directly to the plan folder', () => {
  it('按作者要求给已有单份计划入口，不触发保存或委派', async () => {
    const { f, savePlan } = await setup([original])
    queueTools(f, [[nativeCall('plan_read', { book, intent: 'read', planId: original.id, link: true })]], '点标题打开。')
    const reply = await f.say('帮我打开雾港来信的' + original.title)
    expect(reply.links).toContainEqual({ kind: 'plan', novelId: 'book', planId: original.id, title: original.title })
    expect(savePlan).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('accepts a long draft only as a single advertised plan write', () => {
    const call = save({ content: '海'.repeat(5200) })
    const envelope = (calls: typeof call[]) => ({ id: crypto.randomUUID(), usage: { prompt_tokens: 10, completion_tokens: 5200 },
      choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: calls } }] })
    const draft = { tools: planTools.map(t => t.definition) }
    expect(modelReply(envelope([call]), false, undefined, draft).calls).toEqual([call])
    expect(emptyReason(modelReply(envelope([call]), false))).toBe('invalid_call')
    expect(emptyReason(modelReply(envelope([read(), call]), false, undefined, draft))).toBe('invalid_call')
  })

  it('binds an exact title and persists only once without queueing a writer', async () => {
    const { f, savePlan } = await setup()
    const cmd = command({ kind: 'chat', text: '你帮我写一下雾港来信的大纲' })
    queueTools(f, [[read()], [save()]], '全书大纲已经写进《雾港来信》的计划里了。')
    const reply = await f.service.execute('a', cmd)
    expect(reply.planSaved).toEqual({ novelId: 'book' })
    expect(reply.text).not.toContain('寻找失踪')
    expect(f.model.prepare.mock.calls[0][0].messages[0].content).toContain('你自己负责创作')
    await f.boot().execute('a', cmd)
    expect(savePlan).toHaveBeenCalledExactlyOnceWith('a', 'book', { ...outline, expectedBookTitle: book }, undefined)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('uses the outline that was actually read and binds the chapter', async () => {
    const { f, savePlan } = await setup([original])
    const detail = { planKind: 'detail' as const, title: '第一章细纲', parentPlanId: original.id, targetOrderIndex: 1, content: '## 章末承接\n潮退。' }
    savePlan.mockResolvedValue({ ...original, ...detail, id: 'detail1', target: { kind: 'future', targetOrderIndex: 1 } })
    queueTools(f, [[read()], [save(detail)]], '第一章细纲已存好。')
    await f.say('帮我把雾港来信第一章细纲补上。')
    expect(savePlan).toHaveBeenCalledWith('a', 'book', expect.objectContaining({
      planKind: 'detail', parentPlanId: original.id, expectedParentPlanHash: original.planHash, target: { kind: 'future', targetOrderIndex: 1 },
    }), undefined)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each([
    ['discussion', 'read', {}],
    ['wrong title', 'create', { book: '另一部书' }],
    ['unread parent', 'create', { planKind: 'detail', parentPlanId: 'other', targetOrderIndex: 1 }],
    ['placeholder revision', 'revise', { planId: original.id, content: '待补充' }],
    ['unread revision', 'revise', { planId: 'missing' }],
    ['unexpected overwrite', 'create', { planId: original.id }],
  ] as const)('does not write or delegate on %s', async (_, intent, fields) => {
    const { f, savePlan } = await setup([original])
    queueTools(f, [[read(intent)], [save(fields)]], '我们先核对一下。')
    await f.say('看一下雾港来信的计划。')
    expect(savePlan).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('can write directly when the author declines delegation', async () => {
    const { f, savePlan } = await setup()
    queueTools(f, [[read()], [save()]], '已保存。')
    await f.say('不要转交，你自己把雾港来信的大纲写进计划。')
    expect(savePlan).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['雾港来信的大纲先讨论，不要写入。', '给雾港来信写个大纲看看，不要保存。'])('honors a hold even if the model proposes revise: %s', async text => {
    const { f, savePlan } = await setup([original])
    queueTools(f, [[read('revise')], [save({ planId: original.id })]], '先讨论一下。')
    await f.say(text)
    expect(savePlan).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('leaves the saved plan visible without replaying a write after a failed closing response', async () => {
    const { f, savePlan } = await setup()
    const cmd = command({ kind: 'chat', text: '帮我写雾港来信大纲。' })
    queueTools(f, [[read()], [save()]])
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    const reply = await f.service.execute('a', cmd)
    expect(reply.planSaved).toEqual({ novelId: 'book' })
    await f.boot().execute('a', cmd)
    expect(savePlan).toHaveBeenCalledOnce()
  })

  it('rejects simultaneous replacements instead of treating the first edit as reviewed', async () => {
    const { f, savePlan } = await setup([original])
    queueTools(f, [[read('revise')], [save({ planId: original.id }), save({ planId: original.id, content: '另一份' })]], '我再核对一下。')
    await f.say('核对雾港来信的大纲后修改。')
    expect(savePlan).not.toHaveBeenCalled()
  })

  it('cannot consume a read receipt in a parallel revision request', async () => {
    const { f, savePlan } = await setup([original])
    queueTools(f, [[read('read')], [read('revise'), save({ planId: original.id })]], '我再核对一下。')
    await f.say('核对雾港来信的大纲后修改。')
    expect(savePlan).not.toHaveBeenCalled()
  })

  it('stops a proposed write in the same batch as a clarification', async () => {
    const { f, savePlan } = await setup()
    queueTools(f, [[read()], [save(), nativeCall('assistant_message_send', { text: '全书还是首卷？', waitForReply: true })]])
    await f.say('写雾港来信的大纲。')
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(savePlan).not.toHaveBeenCalled()
    expect((await f.view()).turns.at(-1)?.reply.text).toBe('全书还是首卷？')
  })
})
