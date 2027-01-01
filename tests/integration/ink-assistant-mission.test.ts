import { randomUUID } from 'node:crypto'
import { describe, it, expect, afterEach } from 'vitest'
import { env } from '../../api/config/env.js'
import { prisma } from '../../api/lib/prisma.js'
import { missionBridge } from '../../api/lib/ink-assistant/mission-storage.js'
import { missionState } from '../../api/lib/ink-assistant/mission-state.js'
import { readGoalExecutionControl } from '../../api/lib/agent/goal-execution-control.js'
import type { MissionAction } from '../../api/lib/ink-assistant/mission-tools.js'
import { actOnAgentGoal } from '../../api/lib/agent/goal-service.js'
import { admit, nextOrder, available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

const enabled = env.agentGoalEnabled
afterEach(() => { env.agentGoalEnabled = enabled })
const api = missionBridge(prisma)
async function testMission(test: (owner: string, source: Awaited<ReturnType<typeof start>>) => Promise<void>, handoff = false, fallback = false) {
  env.agentGoalEnabled = true
  await withWriter(async owner => {
    try { await test(owner, await start(owner, handoff, fallback)) }
    finally { await prisma.agentGoalCommand.deleteMany({ where: { userId: owner } }) }
  })
}
async function start(owner: string, handoff: boolean, fallback: boolean) {
  const { novelId } = await manuscript(owner)
  const title = '新稿'
  const session = await prisma.agentSession.create({ data: { userId: owner, novelId, title } })
  const target = { title, novelTitle: '雾港来信', novelId, sessionId: session.id }
  const request = randomUUID()
  const action: Extract<MissionAction, { operation: 'start' }> = { operation: 'start', kind: 'mission', owner, target,
    origin: randomUUID(), fresh: false, models: fallback ? ['speed', 'standard'] : handoff ? ['speed'] : [], tokenLimit: 90000, handoff, stages: ['读取已有稿件并核对后续章节'],
    objective: '授权小墨托管，使用 speed 写第三章，写作上限90000 tokens。' + (fallback ? '失败可切换 standard。' : '') + (handoff ? '失败可在新会话交接一次。' : '') }
  const snapshot = await api.start(owner, 0, request, action)
  const ref = { goalId: snapshot.id, novelId, sessionId: session.id, epoch: 0, next: 0 }
  return { ref, target, session, snapshot, request, action }
}
async function failRun(owner: string, ref: Awaited<ReturnType<typeof start>>['ref'], tokensUsed = 0) {
  const { goalId, sessionId, novelId } = ref
  const run = await prisma.agentRun.create({ data: { userId: owner, novelId, sessionId, mode: 'act', action: 'workspaceAgent',
    agentType: 'writingOrchestrator', engine: 'loop', status: 'failed' } })
  const goal = await prisma.agentGoal.update({ where: { id: goalId }, data: { phase: 'reviewing', reasonCode: 'INK_REVIEW',
    currentRunId: run.id, budget: { update: { tokensUsed } } } })
  await prisma.agentGoalExecution.create({ data: { runId: run.id, goalId, goalRevision: 1, epoch: goal.epoch, continuationIndex: 1,
    trigger: 'author', sourceEventId: randomUUID() } })
  return { goal, run }
}
describe.skipIf(!available)('创作托管的授权与结算', () => {
  it('普通托管只认本轮成功保存的正文，作者再次编辑后旧回执失效', () => testMission(async (owner, { ref }) => {
    const { run } = await failRun(owner, ref)
    await prisma.agentRun.update({ where: { id: run.id }, data: { status: 'completed', outputSummary: '已经写好了' } })
    const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId: ref.novelId, authorId: owner } })
    const read = async () => (await api.poll(owner, ref))!.review!.data.items
    expect(await read()).toHaveLength(0)
    const display = { kind: 'chapterDiff', chapterId: chapter.id, appliedDirectly: true,
      revision: chapter.revision, before: '', after: chapter.content }
    const message = { runId: run.id, sessionId: ref.sessionId, role: 'assistant' as const }
    const part = { type: 'tool-call', status: 'success', toolName: 'chapter_create', display }
    await prisma.agentMessage.create({ data: { ...message, parts: [{ ...part, status: 'failed' }] } })
    expect(await read()).toHaveLength(0)
    await prisma.agentMessage.create({ data: { ...message, parts: [part] } })
    expect(await read()).toMatchObject([{ content: chapter.content, revision: chapter.revision }])
    await prisma.chapter.update({ where: { id: chapter.id }, data: { revision: { increment: 1 } } })
    expect(await read()).toHaveLength(0)
  }))
  it('重放确认只保留原目标，拒绝变更交接权限和同窗口单次委派，独立窗口可入队', () =>
    testMission(async (owner, { ref, target, action, request }) => {
      const restarted = missionBridge(prisma)
      expect((await restarted.start(owner, 0, request, action)).id).toBe(ref.goalId)
      await expect(api.start(owner, 0, request, { ...action, handoff: true })).rejects.toMatchObject({ code: 'GOAL_CONFLICT' })
      await expect(api.start(owner, 0, randomUUID(), action)).rejects.toMatchObject({ code: 'GOAL_CONFLICT' })
      const order = await nextOrder(owner, ref.novelId, '审查第一章的时间线。')
      expect(await admit(owner, { ...order, newSession: false, target })).toBe('attention')
      expect(await admit(owner, order)).toBe('queued')
      expect(await prisma.agentQueuedRequest.count({ where: { userId: owner } })).toBe(1)
      expect(await prisma.agentGoal.count({ where: { userId: owner } })).toBe(1)
      expect(await prisma.agentRun.count({ where: { userId: owner } })).toBe(0)
    }))
  for (const fault of ['cancel', 'permission', 'usage'] as const) it('审稿途中失效，迟到结果不重派 ' + fault, () =>
    testMission(async (owner, { ref, target }) => {
      const { goalId } = ref
      const { run, goal } = await failRun(owner, ref)
      const key = (await api.poll(owner, ref))!.review!.binding
      if (fault === 'cancel') await api.control(owner, randomUUID(), { operation: 'cancel', kind: 'mission', target, goalId, owner,
        origin: randomUUID(), version: goal.stateVersion })
      if (fault === 'permission') await prisma.agentPersonalization.create({ data: { userId: owner,
        toolRules: [{ toolName: 'task_context_read', permission: 'deny' }] } })
      if (fault === 'usage') await prisma.agentGoalUsage.create({ data: { goalId, runId: run.id, status: 'unknown', sourceKey: randomUUID() } })
      expect(await api.current(owner, key)).toBe(false)
      await api.finish(owner, key, { decision: 'revise', summary: '没有交付', instruction: '再核对第三章' })
      expect(await api.status(owner, target)).toMatchObject({ status: fault === 'cancel' ? 'cancelled' : 'blocked' })
      expect(await prisma.agentGoal.count({ where: { userId: owner } })).toBe(1)
      expect(await prisma.agentSession.count({ where: { userId: owner } })).toBe(1)
      if (fault === 'usage') expect(await prisma.agentGoalUsage.count({ where: { goalId, status: 'unknown' } })).toBe(1)
    }, true))
  it('暂停操作可核对原始回执，过期指令不能恢复', () => testMission(async (owner, { ref, target }) => {
    const state = (await api.status(owner, target))!
    const request = randomUUID()
    const action = { operation: 'pause', kind: 'mission', target, goalId: ref.goalId, owner, origin: randomUUID(), version: state.version } as const
    expect((await api.control(owner, request, action))?.status).toBe('paused')
    expect(await api.receipt(owner, request, { ...ref, operation: 'pause' })).toBe(true)
    expect(await api.receipt(owner, request, { ...ref, operation: 'pause', sessionId: randomUUID() })).toBe(false)
    expect(await api.control(owner, randomUUID(), { ...action, operation: 'resume' })).toBeUndefined()
    const version = (await api.status(owner, target))!.version
    expect((await api.control(owner, randomUUID(), { ...action, version, operation: 'cancel' }))?.status).toBe('cancelled')
  }))
  it('允许按明确顺序换模型，重复提交不能再次交接', () => testMission(async (owner, { ref }) => {
    await failRun(owner, ref)
    const key = (await api.poll(owner, ref))!.review!.binding
    const verdict = { decision: 'revise' as const, summary: '未写入', instruction: '先核对原稿' }
    const results = await Promise.all([api.finish(owner, key, verdict), missionBridge(prisma).finish(owner, key, verdict)])
    expect(results.filter(Boolean)).toHaveLength(1)
    const next = await prisma.agentGoal.findFirstOrThrow({ where: { userId: owner, status: 'active' } })
    expect(next.executionOptions).toMatchObject({ modelTier: 'standard', modelSelectionExplicit: true })
    expect(await missionState(prisma, next)).toMatchObject({ modelIndex: 1, handoff: false, transferredFrom: ref.goalId })
    expect(await prisma.agentSession.count({ where: { userId: owner } })).toBe(2)
  }, true, true))
  it('等待明确答复时拒绝盲恢复，答复与下一轮提示绑定', () => testMission(async (owner, { target, ref }) => {
    const { goalId, sessionId } = ref
    await failRun(owner, ref)
    const work = await api.poll(owner, ref)
    const summary = '信号员是否知道船已离港？'
    await api.finish(owner, work!.review!.binding, { decision: 'ask', summary, instruction: '' })
    expect(await api.poll(owner, ref)).toMatchObject({ status: 'blocked', last: summary })
    const state = (await api.status(owner, target))!
    const action = { operation: 'resume', kind: 'mission', target, goalId, owner, origin: randomUUID(), version: state.version } as const
    await expect(api.control(owner, randomUUID(), action)).rejects.toMatchObject({ code: 'GOAL_CONFLICT' })
    const paused = await actOnAgentGoal(owner, sessionId, goalId, { action: 'pause', requestId: randomUUID(), expectedStateVersion: state.version })
    expect(paused.reasonCode).toBe('INK_NEEDS_AUTHOR')
    await expect(api.control(owner, randomUUID(), action)).rejects.toMatchObject({ code: 'GOAL_CONFLICT' })
    const answer = '他知道了，继续。'
    const resumed = await api.control(owner, randomUUID(), { ...action, answer, model: 'lite' })
    expect(resumed?.status).toBe('active')
    const latest = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goalId } })
    expect(latest.executionOptions).toMatchObject({ modelTier: 'lite', modelSelectionExplicit: true })
    expect(await missionState(prisma, latest)).toMatchObject({ answer, models: [], review: { epoch: String(latest.epoch), verdict: { decision: 'continue' } } })
  }, false, true))
  for (const handoff of [false, true]) it('失败无摘要，按交接授权处理并保持余量 ' + handoff, () => testMission(async (owner, { ref, session }) => {
    const { goalId, novelId } = ref
    const { goal } = await failRun(owner, ref, 1000)
    const work = await api.poll(owner, ref)
    expect(work?.review?.data.reply).toBeNull()
    const key = work!.review!.binding
    const verdict = { decision: 'revise' as const, summary: '原任务中断', instruction: '核对进度后再写第三章' }
    expect(await api.current(owner, key)).toBe(true)
    const result = await api.finish(owner, key, verdict)
    expect(await api.finish(owner, key, verdict)).toBeUndefined()
    expect(await prisma.agentGoal.count({ where: { userId: owner, status: 'active' } })).toBe(1)
    if (!handoff) {
      expect(result).toBeUndefined()
      expect((await missionState(prisma, goal))?.review?.verdict).toEqual(verdict)
      return
    }
    expect(result?.sessionId).not.toEqual(session.id)
    expect(result?.novelId).toBe(novelId)
    expect((await readGoalExecutionControl(prisma, result!.id)).limits.tokens).toBe(89000n)
    const next = await prisma.agentGoal.findUniqueOrThrow({ where: { id: result!.id } })
    expect(next.executionOptions).toMatchObject({ modelTier: 'speed', modelSelectionExplicit: true })
    expect(await missionState(prisma, next)).toMatchObject({ transferredFrom: goalId, handoff: false })
  }, handoff))
})
