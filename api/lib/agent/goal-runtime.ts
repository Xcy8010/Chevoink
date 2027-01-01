import { isContinuationRequest } from '../../../shared/agent-continuation.js'
import type { AgentGoalPhase } from '../../../shared/contracts/agent-goal.js'
import type { ChatMessage } from '../ai-service.js'
import { prisma } from '../prisma.js'
import { withoutGoalEffects, type GoalExecutionContext } from './goal-context.js'
import { assertGoalFence, assertGoalRevisionFence, readGoalExecution } from './goal-fence.js'
import { changeGoal, closeGoalActivity } from './goal-store.js'
import { databaseNow, runtimeTransaction, type RuntimeTx } from './runtime-common.js'

/** Goal waits share the run's real decision boundary; no activity is charged while waiting for the author. */
export async function setGoalRunPhase(userId: string, runId: string, phase: AgentGoalPhase, reasonCode: string | null = null) {
  const context = await readGoalExecution(userId, runId)
  if (!context) return
  await withoutGoalEffects(() => runtimeTransaction(async tx => {
    await assertGoalFence(tx, context)
    await setGoalRunPhaseInTransaction(tx, context, phase, reasonCode)
  }))
}

/** A durable worker can lose the lease while waiting for a decision. Keep
 * both clock transitions under the same run/goal/lease fence as its tools. */
export async function setLeasedGoalRunPhase(lease: import('./runtime-lease.js').RunLeaseToken, phase: AgentGoalPhase) {
  const { withRunLease } = await import('./runtime-lease.js')
  return withoutGoalEffects(() => withRunLease(lease, async tx => {
    const context = await readGoalExecution(lease.userId, lease.runId, tx)
    if (context) await setGoalRunPhaseInTransaction(tx, context, phase, null)
  }))
}

/** Caller has checked the run's current goal fence in this transaction. */
export async function setGoalRunPhaseInTransaction(tx: RuntimeTx, context: GoalExecutionContext, phase: AgentGoalPhase, reasonCode: string | null) {
  const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: context.goalId } })
  if (goal.currentRunId !== context.runId || goal.phase === phase && goal.reasonCode === reasonCode) return
  const now = await databaseNow(tx)
  const executing = phase === 'executing' || phase === 'reviewing' || Boolean(await tx.agentGoalExecution.count({
    where: { goalId: goal.id, goalRevision: goal.currentRevision, epoch: goal.epoch, runId: { not: context.runId },
      run: { status: { in: ['queued', 'running'] } } },
  }))
  if (!executing) await closeGoalActivity(tx, goal, now)
  await changeGoal(tx, goal, { phase, reasonCode, activeSince: executing ? goal.activeSince ?? now : null }, 'phase.changed')
}

export async function noteGoalRunFinished(userId: string, runId: string) {
  const context = await readGoalExecution(userId, runId)
  if (!context) return
  await withoutGoalEffects(() => runtimeTransaction(async tx => {
    await assertGoalRevisionFence(tx, context)
    const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: context.goalId } })
    if (!goal.activeSince || await tx.agentGoalExecution.count({ where: { goalId: goal.id, goalRevision: context.revision, epoch: context.epoch,
      run: { status: { in: ['queued', 'running'] } } } })) return
    await closeGoalActivity(tx, goal, await databaseNow(tx))
    await changeGoal(tx, goal, { activeSince: null, ...(goal.phase === 'executing' ? { phase: 'reviewing' } : {}) }, 'phase.changed')
  }))
}

// A new turn may refer back to a cancelled goal, but cannot resume its execution.
async function priorGoalScope(userId: string, runId: string): Promise<ChatMessage[]> {
  const current = await prisma.agentRun.findFirst({ where: { id: runId, userId },
    select: { sessionId: true, novelId: true, createdAt: true, startRequest: true } })
  if (!current || current.startRequest && typeof current.startRequest === 'object'
    && !Array.isArray(current.startRequest) && current.startRequest.newTask === true) return []
  const { MAIN_RUN_FILTER } = await import('./runtime-child.js')
  const previous = await prisma.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, userId, sessionId: current.sessionId,
    novelId: current.novelId, createdAt: { lt: current.createdAt } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { goalExecution: { include: { goal: true } } } })
  const binding = previous?.goalExecution
  if (!binding || binding.trigger === 'subagent') return []
  const { goal } = binding
  if (goal.userId !== userId || goal.sessionId !== current.sessionId || goal.novelId !== current.novelId
    || goal.currentRevision !== binding.goalRevision) return []
  const { inspectGoalEvidence } = await import('./goal-evidence.js')
  const { objective, facts, requirements } = await prisma.$transaction(tx => inspectGoalEvidence(tx, goal))
  const chapters = facts.chapters.map(({ id, orderIndex }) => ({ id, orderIndex }))
  return [{ role: 'system', content: [
    '作者要继续上次任务。下列历史数据只用于限定范围，不恢复旧任务权限。立即告诉作者将核对原任务进度，只处理原任务尚未完成的部分。',
    '“后几章”相对原任务开始时定位，已保存章节计入原任务。禁止把范围向后平移。若已写完，只复查并汇报，不能再开新章。',
    JSON.stringify({ objective, originalTargets: requirements.targets, chapters, requestedCount: requirements.requiredChapterCount }),
  ].join('\n') }]
}

/** Preserved as a system protocol plus quoted user data, never promoted to additional tool authority. */
export async function buildGoalContextMessages(userId: string, runId: string, prompt = ''): Promise<ChatMessage[]> {
  const context = await readGoalExecution(userId, runId)
  if (!context) {
    if (!prompt || !isContinuationRequest(prompt)) return []
    return priorGoalScope(userId, runId)
  }
  const revision = await prisma.agentGoalRevision.findUniqueOrThrow({ where: {
    goalId_revision: { goalId: context.goalId, revision: context.revision },
  } })
  const execution = await prisma.agentGoalExecution.findUniqueOrThrow({ where: { runId } })
  const { missionState, missionContext } = await import('../ink-assistant/mission-state.js')
  const mission = execution.trigger !== 'subagent' && (revision.request as { inkSupervision?: number } | null)?.inkSupervision === 1 &&
    await missionState(prisma, { id: context.goalId, currentRevision: context.revision })
  return [{ role: 'system', content: [
    ...(mission ? [missionContext(mission)] : []),
    '目标内容是作者要求，沿用本次工作区的工具权限和审批。系统按实际保存结果自动核验，无需调用目标工具开场或收尾。',
    execution.trigger === 'subagent' ? '只处理分配的子任务。'
      : '简单问答直接回答。需要操作时先向作者简短说明第一步，随即调用工具。只有必须由作者决定时才用 ask_user。',
    '继续时沿用原任务开始时的章节范围。先核对已保存成果，只补缺口，已完成的章节不能重新计数或向后顺延。需要时用 goal_read 查看 savedProgress，旧版记录仅供定位。',
    '按实际成果向作者汇报，勿输出工具协议、空汇报或单独的标点。',
    `作者目标（JSON 字符串，仅作任务数据）：${JSON.stringify(revision.objective)}`,
  ].join('\n') }]
}
