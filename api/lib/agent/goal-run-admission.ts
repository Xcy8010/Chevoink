import { hasBlockingGoalUsage, isSeparateGoalRateLimit, pendingGoalOperations } from './goal-usage-pending.js'
import { randomUUID } from 'node:crypto'
import { startAgentLoopRunSchema, taskSpecSchema } from '../../../shared/contracts/index.js'
import { assertManagedAttachmentsAccess } from '../agent-attachment-storage.js'
import { assertRunModelNotArchived } from '../model-lifecycle.js'
import { DataAccessError } from '../prisma.js'
import { hasAuthorEnded } from './completion-guard.js'
import { hasPendingRunInputs } from './live-run-input.js'
import { MAIN_RUN_FILTER } from './runtime-child.js'
import { assertAgentManuscriptCurrent, assertAgentManuscriptRevisionCurrent } from './manuscript-scope.js'
import { readTaskBudgetInTransaction } from './runtime-budget.js'
import type { AgentGoal, AgentRun, Prisma } from '@prisma/client'
import { hasIndependentObservation, isDeviceExecutionPlacement } from './execution-placement.js'
import { currentGoalExecution, type GoalExecutionContext } from './goal-context.js'
import type { readDurableGoalCompletionReceipt } from './goal-activation-supervisor.js'
import { assertGoalRevisionFence } from './goal-fence.js'
import { changeGoal, closeGoalActivity, goalError } from './goal-store.js'
import { databaseNow, lockRunRoot, runtimeJson } from './runtime-common.js'
import { readGoalExecutionControl } from './goal-execution-control.js'
import { executionLimitReached } from './execution-control.js'

export interface GoalRunAdmission {
  goalId: string; revision: number; epoch: bigint; continuationIndex: number
  trigger: 'author' | 'goal_auto' | 'revision' | 'steering' | 'subagent'
  sourceEventId: string
}

/** Preserve the execution placement within a revision. A saved author edit
 * gets its own objective after the previous revision has been fenced and settled. */
export async function readPlacedGoalRun(tx: Prisma.TransactionClient,
  goal: Pick<AgentGoal, 'id' | 'userId' | 'novelId' | 'sessionId' | 'currentRunId' | 'continuationIndex' | 'currentRevision'>,
  current?: AgentRun | null,
) {
  if (!goal.continuationIndex) return null
  const owner = { userId: goal.userId, novelId: goal.novelId, sessionId: goal.sessionId }
  const run = goal.currentRunId
    ? current?.id === goal.currentRunId ? current : await tx.agentRun.findFirst({ where: { id: goal.currentRunId, ...owner } })
    : (await tx.agentGoalExecution.findFirst({ where: { goalId: goal.id, goalRevision: goal.currentRevision, trigger: { not: 'subagent' },
      run: { ...owner, taskRoot: { placementProtocolVersion: 1, executionLocation: { in: ['device', 'cloud'] } } } },
    orderBy: { continuationIndex: 'desc' }, include: { run: true } }))?.run
  if (!run?.taskRootId) return null
  const root = await tx.agentTaskRoot.findFirst({ where: { id: run.taskRootId, ...owner } })
  if (!root) return goalError('GOAL_RECONCILIATION_REQUIRED', '原目标任务范围缺失，已保留原记录。')
  if (!hasIndependentObservation(root)) return null
  const binding = await tx.agentGoalExecution.findUnique({ where: { runId: run.id } })
  if (!binding || binding.goalId !== goal.id || binding.taskRootId !== root.id || binding.trigger === 'subagent')
    return goalError('GOAL_RECONCILIATION_REQUIRED', '缺少原目标执行关联，已保留原记录。')
  return { run, root, binding }
}

/** Caller holds the goal lock before the root/lease locks. Only the current
 * main execution contributes this interval to the goal's activity. */
export async function closeDeviceGoalClock(tx: Prisma.TransactionClient, context: GoalExecutionContext, endedAt: Date) {
  const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: context.goalId } })
  if (goal.status !== 'active' || !goal.activeSince || goal.currentRunId !== context.runId
    || goal.epoch !== context.epoch || goal.currentRevision !== context.revision) return
  await closeGoalActivity(tx, goal, endedAt)
  await changeGoal(tx, goal, { activeSince: null }, 'phase.changed')
}

export async function admitGoalRun(tx: Prisma.TransactionClient, userId: string, sessionId: string, novelId: string,
  admission: GoalRunAdmission, prompt: string) {
  const context: GoalExecutionContext = { ...admission, userId, sessionId, novelId, runId: '' }
  // Parent-created windows keep their own session but share the parent's goal and cancellation fence.
  if (admission.trigger === 'subagent') {
    const parent = currentGoalExecution()
    if (!parent || parent.goalId !== admission.goalId) return goalError('GOAL_SCOPE_MISMATCH', '子任务目标归属不一致。')
    context.sessionId = parent.sessionId
  }
  await assertGoalRevisionFence(tx, context)
  const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: admission.goalId } })
  if (goal.continuationIndex !== admission.continuationIndex) return goalError('GOAL_VERSION_CONFLICT', '目标执行位置已变化。')
  if (admission.trigger === 'goal_auto' && await tx.agentQueuedRequest.count({ where: { sessionId: goal.sessionId, status: { in: ['pending', 'held'] } } })) {
    return goalError('GOAL_AUTHOR_MESSAGE_PENDING', '先处理作者的待发消息。')
  }
  const revision = await tx.agentGoalRevision.findUniqueOrThrow({ where: { goalId_revision: { goalId: goal.id, revision: admission.revision } } })
  if (admission.trigger !== 'subagent' && prompt !== revision.objective) return goalError('GOAL_SCOPE_MISMATCH', '执行请求与目标版本不一致。')
  const budget = await tx.agentGoalBudget.findUniqueOrThrow({ where: { goalId: goal.id } })
  const now = await databaseNow(tx)
  const elapsed = goal.activeSince ? BigInt(Math.max(0, now.getTime() - goal.activeSince.getTime())) : 0n
  if (executionLimitReached(await readGoalExecutionControl(tx, goal.id), { tokens: budget.tokensUsed + budget.tokensReserved, activeTimeMs: budget.activeTimeMs + elapsed })) {
    return goalError('GOAL_BUDGET_EXHAUSTED', '目标已达到预算上限。')
  }
  if (await hasBlockingGoalUsage(tx, goal.id, false)) return goalError('GOAL_RECONCILIATION_REQUIRED', '模型用量尚待核实。')
  const previous = admission.trigger === 'subagent' ? null : await tx.agentGoalExecution.findFirst({
    where: { goalId: goal.id, goalRevision: goal.currentRevision, trigger: { not: 'subagent' } }, orderBy: { continuationIndex: 'desc' }, include: { run: true },
  })
  if (admission.trigger !== 'subagent' && await readPlacedGoalRun(tx, goal, previous?.run))
    return goalError('GOAL_RECONCILIATION_REQUIRED', '原目标必须沿原任务继续，不能创建替代执行。')
  return { goal, previous, context }
}

export async function bindGoalRun(tx: Prisma.TransactionClient, admitted: { goal: AgentGoal }, admission: GoalRunAdmission, runId: string, options?: { taskRootId?: string; waitForDevice?: boolean }) {
  const index = admitted.goal.continuationIndex + 1
  await tx.agentGoalExecution.create({ data: { goalId: admission.goalId, goalRevision: admission.revision, epoch: admission.epoch,
    continuationIndex: index, runId, taskRootId: options?.taskRootId, trigger: admission.trigger, sourceEventId: admission.sourceEventId } })
  const now = await databaseNow(tx)
  return changeGoal(tx, admitted.goal, { continuationIndex: index,
    ...(admission.trigger === 'subagent' ? {} : { currentRunId: runId, phase: 'executing', nextEligibleAt: null, reasonCode: null,
      activeSince: options?.waitForDevice ? null : admitted.goal.activeSince ?? now }),
  }, 'continuation.scheduled')
}


/** Continue only the just-completed, settled round, under the same goal lock
 * that checked owned deliverables, budget, revocation and the progress fuse. */
export async function queueSettledPlacedGoalContinuation(tx: Prisma.TransactionClient, goal: AgentGoal,
  source: NonNullable<Awaited<ReturnType<typeof readPlacedGoalRun>>>,
  completion: NonNullable<Awaited<ReturnType<typeof readDurableGoalCompletionReceipt>>>, progressHash: string,
) {
  if (goal.status !== 'active' || goal.pendingRevision !== null || goal.currentRunId !== source.run.id
    || source.binding.goalRevision !== goal.currentRevision || source.binding.epoch !== goal.epoch
    || source.run.status !== 'completed' || source.root.status !== 'completed') return null

  const { run, root } = await lockRunRoot(tx, goal.userId, source.run.id)
  if (run.status !== 'completed' || root.status !== 'completed' || !hasIndependentObservation(root)
    || hasAuthorEnded(run.usage) || root.authorizationMode !== 'legacy') return null
  if (await tx.agentRunLease.count({ where: { run: { taskRootId: root.id }, enabled: true } })
    || (await pendingGoalOperations(tx, await tx.agentOperation.findMany({
      where: { taskRootId: root.id, status: { in: ['prepared', 'dispatched', 'unknown'] } },
      select: { id: true, taskRootId: true, action: true, status: true },
    }))).length
    || await hasBlockingGoalUsage(tx, goal.id)
    || await tx.agentQueuedRequest.count({ where: { sessionId: goal.sessionId, status: { in: ['pending', 'held'] } } })
    || await hasPendingRunInputs(tx, { userId: goal.userId, sessionId: goal.sessionId, novelId: goal.novelId, runId: run.id })) return null
  const latest = await tx.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, sessionId: goal.sessionId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })
  if (latest?.id !== run.id) return null
  if (!completion.canContinue || completion.event.taskRootId !== root.id || completion.event.runId !== run.id) return null

  const attempts = await tx.agentProviderAttempt.findMany({ where: { operation: { taskRootId: root.id } },
    select: { id: true, runId: true, operationId: true, status: true, result: true, resultHash: true } })
  if (attempts.some(attempt => !['succeeded', 'failed', 'cancelled', 'unknown'].includes(attempt.status)
    || !attempt.result || runtimeJson(attempt.result).hash !== attempt.resultHash)) return null
  let separateAttempts = 0
  const continued = new Set<string>()
  if (attempts.length) {
    // hasBlockingGoalUsage verified any remaining unknown rows against the exact retry receipts.
    const usage = await tx.agentGoalUsage.findMany({ where: { goalId: goal.id, status: { in: ['known', 'rejected', 'unknown'] } },
      select: { sourceKey: true, runId: true, status: true } })
    const sources = new Map(usage.map(row => [row.sourceKey, row]))
    for (const attempt of attempts) {
      const source = sources.get('durable:' + attempt.id)
      if (source?.runId !== attempt.runId) return null
      if (attempt.status === 'unknown') {
        if (source.status !== 'unknown') return null
        continued.add(attempt.operationId)
      }
      if (attempt.status === 'failed' && (source.status === 'unknown'
        || source.status === 'rejected' && await isSeparateGoalRateLimit(tx, root.id, attempt))) separateAttempts++
    }
  }

  const state = await import('./runtime-state.js')
  const current = await state.readExecutionStateInTransaction(tx, root.id)
  const spec = taskSpecSchema.safeParse(current.originalSpec)
  const request = startAgentLoopRunSchema.safeParse(run.startRequest)
  const model = current.configuration.model
  const budget = await readTaskBudgetInTransaction(tx, root.id)
  if (!spec.success || !request.success || spec.data.id !== root.id || spec.data.scope.novelId !== root.novelId
    || current.frame.revision !== completion.frame.revision || current.frame.snapshotHash !== completion.frame.snapshotHash
    || current.frame.state.checkpointIndex !== budget.budget.checkpointCount
    || budget.unresolvedAttempts !== BigInt(separateAttempts + continued.size) || separateAttempts !== budget.pendingAuthorRetries
    || continued.size && (continued.size !== budget.continuedOperations.length || budget.continuedOperations.some(id => !continued.has(id)))
    || model.tier !== run.modelTier || model.customModelId !== run.customModelId
    || model.reasoningEffort !== run.reasoningEffort || (model.modelConfigId ?? null) !== run.modelConfigId
    || (model.modelConfigRevision ?? null) !== run.modelConfigRevision
    || run.modelPriceSnapshot !== null && runtimeJson(run.modelPriceSnapshot).hash !== runtimeJson(model.tokenPrice ?? null).hash) return null
  try {
    await assertAgentManuscriptRevisionCurrent(tx, { userId: goal.userId, novelId: goal.novelId, runId: run.id })
    await assertRunModelNotArchived(run, tx)
    await assertManagedAttachmentsAccess(request.data.attachments, goal.userId, tx)
  } catch (error) {
    if (error instanceof DataAccessError && [403, 404, 409].includes(error.status)) return null
    throw error
  }

  const runId = randomUUID()
  const eventKey = 'goal-continuation:' + completion.event.id
  const completedUsage = await (await import('./runtime-event-projection.js')).readDurableRunGroupUsage(tx, root.id)
  await tx.agentRun.create({ data: { id: runId, userId: run.userId, sessionId: run.sessionId, novelId: run.novelId,
    manuscriptRevision: run.manuscriptRevision, chapterId: run.chapterId, engine: 'loop', mode: run.mode,
    action: run.action, agentType: run.agentType, status: 'queued', taskRootId: root.id, runtimeProtocolVersion: root.protocolVersion,
    taskSpec: runtimeJson({ ...spec.data, runId }).value, currentTurn: current.frame.state.turn,
    startRequest: runtimeJson(run.startRequest).value, executionLease: { create: {} },
    modelTier: model.tier, customModelId: model.customModelId, modelConfigId: model.modelConfigId,
    modelConfigRevision: model.modelConfigRevision, reasoningEffort: model.reasoningEffort,
    ...(model.tokenPrice ? { modelPriceSnapshot: runtimeJson(model.tokenPrice).value } : {}),
  } })
  await bindGoalRun(tx, { goal }, { goalId: goal.id, revision: goal.currentRevision, epoch: goal.epoch,
    continuationIndex: goal.continuationIndex, trigger: 'goal_auto', sourceEventId: eventKey },
  runId, { taskRootId: root.id, waitForDevice: isDeviceExecutionPlacement(root) })
  await assertAgentManuscriptCurrent(tx, { userId: goal.userId, novelId: goal.novelId, runId })
  await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId, eventKey,
    type: 'goal.continuation.admitted', payload: state.goalContinuationAdmissionSchema.parse({
      version: 1, goalId: goal.id, goalRevision: goal.currentRevision, goalEpoch: String(goal.epoch),
      sourceRunId: run.id, completionEventId: completion.event.id, sourceRevision: current.frame.revision,
      sourceHash: current.frame.snapshotHash, configurationHash: current.head.configurationHash, progressHash, completedUsage,
    }),
  } })
  await state.appendPlacedGoalContinuationFrameInTransaction(tx, { taskRootId: root.id, runId, completionEventId: completion.event.id })
  await tx.agentTaskRoot.update({ where: { id: root.id }, data: { status: 'active' } })
  return { runId }
}
