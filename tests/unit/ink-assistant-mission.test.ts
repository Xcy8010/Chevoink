import { describe, expect, it, vi } from 'vitest'
import { address, command, fixture, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { disclosureScope } from '../../api/lib/ink-assistant/reading.js'
import { parseVerdict } from '../../api/lib/ink-assistant/mission-state.js'

const objective = '请你全权托管雾港来信，安排写作助手写第一章并跟踪验收。'
const stages = ['核对大纲和设定', '完成第一章并复核时间线']
async function session() {
  const f = fixture()
  const goal = { id: 'g', novelId: target.novelId, sessionId: target.sessionId }
  const state = { goalId: goal.id, version: 3, status: 'active', phase: 'executing', plan: stages }
  const missions = { enabled: () => true, start: vi.fn(async () => goal), status: vi.fn(async () => state),
    control: vi.fn(async () => goal), poll: vi.fn<() => Promise<object>>(async () => state),
    current: vi.fn(async () => true), finish: vi.fn(), block: vi.fn() }
  Object.assign(f.studio, { missions })
  await f.adopt()
  const request = command({ kind: 'chat', text: objective, ...address })
  queueTools(f, [[discover('mission_start')], [nativeCall('mission_start', { current: true, stages, fresh: false, handoff: false })]])
  const reply = await f.service.execute('a', request)
  const confirm = command({ kind: 'actionConfirm', offerId: request.id })
  return { ...f, missions, request, reply, confirm, stateGoal: state }
}
describe('小墨托管与普通交办分离', () => {
  it('需要明确的卡片确认，重放只产生一个持久目标，不重复发到写作队列', async () => {
    const f = await session()
    expect(f.reply.component).toMatchObject({ kind: 'action', detail: expect.stringContaining(objective) })
    expect(f.missions.start).not.toHaveBeenCalled()
    const result = await f.service.execute('a', f.confirm)
    expect(result.text).toContain('已开始托管')
    await f.boot().execute('a', f.confirm)
    expect(f.missions.start).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().account.missions).toHaveLength(1)
    f.state.now += 6000
    const before = f.post.mock.calls.length
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(before)
    f.stateGoal.status = 'completed'
    f.state.now += 31000
    expect(await f.boot().due()).toHaveLength(1)
    expect(await f.boot().due()).toHaveLength(0)
  })
  it('选任务窗口与模型不等于限制阅读，限定资料或明确禁止读取仍然有效', () => {
    const policy = '只用当前会话与默认模型分配，不要另设 token 限额。'
    expect(disclosureScope(policy + '信要用蓝墨水书写。')).toBe('normal')
    expect(disclosureScope('不要交给写作助手或启动托管。第一项只读第一章。')).toBe('normal')
    expect(disclosureScope('不要交给写作助手。不要读取原稿。')).toBe('none')
    for (const limit of ['不读原稿', '只能用这句话，不查资料', '只用当前会话里的文字', '不要读取历史']) {
      expect(disclosureScope(policy + limit)).toBe('none')
    }
  })
  it.each([true, false])('按当前环境与真实工具目录回答平台能力 enabled=%s', async enabled => {
    const f = fixture()
    Object.assign(f.studio, { missions: { enabled: () => enabled } })
    await f.adopt()
    queueTools(f, [[discover('platform_help')], [nativeCall('platform_help', { topic: 'companion' })]])
    await f.say('现在能帮我整理哪些作品资料？')
    const receipt = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    expect(receipt).toContain('workbench_read')
    expect(receipt.includes('mission_start')).toBe(enabled)
    expect(receipt).toContain('prose_save')
  })
  it('撤销和过期不产生任务', async () => {
    const f = await session()
    await f.act({ kind: 'actionCancel', offerId: f.request.id })
    await f.boot().execute('a', f.confirm)
    expect(f.missions.start).not.toHaveBeenCalled()
    const g = await session()
    g.state.now += 310000
    await g.boot().execute('a', g.confirm)
    expect(g.missions.start).not.toHaveBeenCalled()
  })
  it('后台独立核对已保存章节，重启不双发，审查原文和指令不进聊天', async () => {
    const f = await session()
    await f.service.execute('a', f.confirm)
    f.state.now += 6100
    const binding = { ...address, goalId: 'g', runId: 'r', revision: 1, goalEpoch: '1', progress: 'p', evidence: 'e' }
    f.missions.poll.mockResolvedValueOnce({ status: 'active', phase: 'reviewing',
      review: { binding, data: { items: [{ content: '灯塔里没有灯' }] }, objective, plan: stages, answer: '灯塔午夜熄灯', unchanged: true } })
    const verdict = { decision: 'revise', summary: '灯塔熄灯时间不符', instruction: '核对午夜的停电记录' }
    const receipt = f.post.getMockImplementation()!
    f.post.mockImplementationOnce(async (...args) => ({ ...await receipt(...args), answer: JSON.stringify(verdict) }))
    await Promise.all([f.boot().due(), f.boot().due()])
    expect(f.missions.current).toHaveBeenCalledOnce()
    const reviewInput = JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)
    expect(reviewInput).toContain('灯塔午夜熄灯')
    expect(reviewInput).toContain('unchanged')
    expect(f.missions.finish).toHaveBeenCalledExactlyOnceWith('a', binding, verdict, 0)
    expect(JSON.stringify(await f.view())).not.toContain(verdict.instruction)
  })
  it('审查结果不能注入额外工具、改预算或以空白指令触发执行', () => {
    for (const x of ['通过', '{"decision":"continue","instruction":"","summary":"继续"}',
      '{"decision":"complete","instruction":"","summary":"好","tokenLimit":5}']) expect(parseVerdict(x)).toBeUndefined()
  })
})
