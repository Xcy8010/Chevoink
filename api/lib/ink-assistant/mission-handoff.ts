import type { AgentGoal, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { readGoalExecutionControl } from '../agent/goal-execution-control.js'
import { changeGoal } from '../agent/goal-store.js'
import { databaseNow, runtimeJson } from '../agent/runtime-common.js'
import { agentGoalExecutionOptionsSchema } from '../../../shared/contracts/agent-goal.js'
import { criterion, type MissionState, type Verdict } from './mission-state.js'

// Called under the original goal lock, only after rechecking a settled failure.
// No live job, approval, reservation, unknown operation or new privileges cross sessions.
export async function transferMission(tx: Prisma.TransactionClient, g: AgentGoal, state: MissionState,
  objective: string, verdict: Verdict, blockers: string[]) {
  if (!state.handoff || state.transferredFrom || g.pendingRevision || g.activeSince ||
      !['continue', 'revise'].includes(verdict.decision) || blockers.some(b =>
        !['CHAPTER_REQUIRED', 'PLAN_NOT_SAVED', 'REPORT_NOT_SAVED'].includes(b))) return
  // A new goal has its own evidence scope. Keep the original goal for
  // in-place recovery once a target was bound or any tools ran.
  const executions = await tx.agentGoalExecution.findMany({ where: { goalId: g.id },
    select: { runId: true, run: { select: { taskSpec: true, status: true } } } })
  if (executions.length !== 1 || executions[0].runId !== g.currentRunId || executions[0].run.status !== 'failed' ||
      executions[0].run.taskSpec !== null || await tx.agentRunEvent.count({ where: { runId: executions[0].runId,
        type: { in: ['tool.call', 'tool.result', 'permission.ask'] } } })) return
  const session = await tx.agentSession.findUniqueOrThrow({ where: { id: g.sessionId } })
  if (session.sandboxMode !== 'workspace' || session.spawnedFromRunId || session.toolPolicy !== null ||
      await tx.agentRun.count({ where: { sessionId: g.sessionId, status: { in: ['running', 'queued', 'awaiting_approval'] } } }) ||
      await tx.agentQueuedRequest.count({ where: { sessionId: g.sessionId, status: { in: ['pending', 'held'] } } })) return
  const budget = await tx.agentGoalBudget.findUniqueOrThrow({ where: { goalId: g.id } })
  const control = await readGoalExecutionControl(tx, g.id)
  if (budget.tokensReserved || control.origin === 'unknown_legacy' || control.limits.turns !== null) return
  const { tokens, activeTimeMs } = control.limits
  const limits = { ...(tokens !== null && { tokenLimit: Number(tokens - budget.tokensUsed) }),
    ...(activeTimeMs !== null && { activeTimeLimitMs: Number(activeTimeMs - budget.activeTimeMs) }) }
  if (Object.values(limits).some(x => x <= 0 || !Number.isSafeInteger(x))) return
  const parsed = agentGoalExecutionOptionsSchema.safeParse(g.executionOptions)
  if (!parsed.success || parsed.data.customModelId) return
  const fallback = state.models[state.modelIndex + 1]
  const { createAgentGoal } = await import('../agent/goal-service.js')
  const next = await createAgentGoal(g.userId, { novelId: g.novelId }, { requestId: randomUUID(), objective, options: {
    ...parsed.data, ...(fallback && { modelTier: fallback, modelSelectionExplicit: true as const }) },
    ...(Object.keys(limits).length && { limits }) }, { confirmedInk: tx })
  await tx.agentGoalEvidence.create({ data: { goalId: next.id, revision: next.revision, criterionId: criterion, kind: criterion,
    status: 'verified', verifiedAt: new Date(), description: '已确认的托管交接，沿用原要求与剩余限制',
    receipt: runtimeJson({ models: state.models, epoch: state.epoch, handoff: false, transferredFrom: g.id, modelIndex: state.modelIndex + Number(!!fallback),
      stages: state.stages, ...(state.answer && { answer: state.answer }), handoffReview: verdict }).value } })
  await changeGoal(tx, g, { status: 'cancelled', phase: 'idle', epoch: { increment: 1 }, activeSince: null, nextEligibleAt: null,
    reasonCode: 'INK_TRANSFERRED', finishedAt: await databaseNow(tx) }, 'cancelled')
  return next
}
