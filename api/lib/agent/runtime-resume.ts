import { agentWork } from './task-output-policy.js'
import { interruptedTurn } from './runtime-interrupted-turn.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { assertAgentManuscriptCurrent, assertAgentManuscriptRevisionCurrent } from './manuscript-scope.js'
import { env } from '../../config/env.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { databaseNow, lockRunRoot, runtimeError, runtimeId, runtimeJson, runtimeTransaction, type RuntimeTx } from './runtime-common.js'
import { appendModelRetryFrameInTransaction, readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { readTaskBudgetInTransaction, taskTurnLimit } from './runtime-budget.js'
import { durablePauseSchema } from './runtime-common.js'
import { MAIN_RUN_FILTER } from './runtime-child.js'
import { interactiveRunSlots } from './run-slots.js'
import { confirmRejectedModelRoute, hasProviderServiceUnavailableReceipt, readCorrectedModelForRetry, readOriginalModelPrice, readProviderFailureReceipt, readRejectedRoute, readRetryableUnsentModel } from './runtime-model-failover.js'
import { carryModelRecoveryReceipts } from './runtime-model-recovery.js'
import { handOffPendingInputs } from './live-run-input.js'
import { MODEL_RECEIPT_PENDING_MESSAGE, MODEL_RETRY_BLOCKED_MESSAGE, PROVIDER_QUOTA_USAGE_PENDING_MESSAGE, PROVIDER_SERVICE_UNAVAILABLE_MESSAGE } from '../../../shared/agent-interruption.js'
import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'
import { hasIndependentObservation } from './execution-placement.js'
import { isRetryTurnDeleted } from './task-lineage.js'
import { inkResumePrice } from './ink-resume-price.js'

const pausePayload = durablePauseSchema
const resumePayload = z.object({ sourceRunId: z.string(), runId: z.string(), pauseEventId: z.string(),
  revision: z.number().int().nonnegative(), snapshotHash: z.string(), configurationHash: z.string() }).strict()
const live = ['queued', 'running', 'awaiting_approval'] as const
type ResumeInput = {
  userId: string; runId: string; pauseEventId: string
  activation?: { goalId: string; epoch: bigint }
  refreshRejectedModel?: true
  /** A request to finish existing work is not a separate Retry click for a paid image. */
  inkResume?: true
  retryModel?: import('./run-service.js').ContinueLoopRunModelSelection
  authorInput?: import('../../../shared/contracts/agent-events.js').StartAgentLoopRunRequest
  /** Internal-only continuation authorized by the locked goal action transaction. */
  goalContinuation?: { goalId: string; epoch: bigint }
}

/** Durable resume admission, shared by the service and recovery tests.
 * Caller supplies the exact original run/pause identity; an old tab cannot
 * authorize a later pause, task, or new objective.
 * This creates queued work, not a claim that an executor has started. */
export async function resumeDurableTask(input: ResumeInput) {
  const captured = { ...input }
  return runtimeTransaction(async tx => {
    // All resume and fresh admissions share this account lock.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-admission:${captured.userId}`}, 0))::text`
    return resumeDurableTaskInTransaction(tx, captured)
  })
}

/** Caller holds the account admission lock. */
export async function resumeDurableTaskInTransaction(tx: RuntimeTx, captured: ResumeInput, questionRequestId?: string) {
  const resumedRunId = randomUUID(), eventId = randomUUID()
  runtimeId(captured.userId); runtimeId(captured.runId); runtimeId(captured.pauseEventId)
  const concurrencyLimit = env.agentUserMaxConcurrent
  if (!Number.isSafeInteger(concurrencyLimit) || concurrencyLimit < 1) runtimeError('RUNTIME_INPUT_INVALID', '任务并发策略无效。')
  let activationGoal: import('@prisma/client').AgentGoal | null = null
  if (captured.activation) {
    const source = await tx.agentRun.findFirst({ where: { id: captured.runId, userId: captured.userId } })
    if (!source) return runtimeError('RUNTIME_SCOPE_MISMATCH', '原任务不存在。')
    activationGoal = await (await import('./goal-store.js')).lockOwnedGoal(tx, captured.userId, source.sessionId, captured.activation.goalId)
    if (activationGoal.status !== 'active' || activationGoal.currentRevision !== 1 || activationGoal.pendingRevision !== null
      || activationGoal.epoch !== captured.activation.epoch || activationGoal.currentRunId !== source.id
      || activationGoal.reasonCode !== 'GOAL_ACTIVATION_RESUME_READY') return runtimeError('GOAL_VERSION_CONFLICT', '原任务继续授权已变化。')
    const consent = await tx.agentGoalEvidence.findUnique({ where: { goalId_revision_criterionId: { goalId: activationGoal.id, revision: 1, criterionId: 'activation-resume' } } })
    if (consent?.status !== 'verified' || !consent.receipt || typeof consent.receipt !== 'object' || Array.isArray(consent.receipt)
      || consent.receipt.epoch !== String(activationGoal.epoch) || consent.receipt.sourceRunId !== captured.runId) return runtimeError('GOAL_VERSION_CONFLICT', '缺少本次作者继续授权。')
    const ready = await (await import('./goal-activation-supervisor.js')).reconcileGoalActivation(tx, activationGoal, await databaseNow(tx))
    const original = await (await import('./goal-activation.js')).readGoalActivationReceipt(tx, activationGoal)
    if (!ready || ready === true || ready.kind !== 'activation_continue' || ready.runId !== captured.runId || !original?.receipt.baselineBound) {
      return runtimeError('GOAL_RECONCILIATION_REQUIRED', '原任务尚未具备本次安全继续条件。')
    }
  }
  const goalContinuation = captured.goalContinuation
  if (goalContinuation) {
    if (captured.activation || questionRequestId) return runtimeError('GOAL_VERSION_CONFLICT', '原目标继续入口不一致。')
    const source = await tx.agentRun.findFirst({ where: { id: captured.runId, userId: captured.userId }, include: { goalExecution: true } })
    if (!source?.goalExecution || source.goalExecution.goalId !== goalContinuation.goalId || source.goalExecution.taskRootId !== source.taskRootId)
      return runtimeError('GOAL_VERSION_CONFLICT', '原目标运行关联已变化。')
    const goal = await (await import('./goal-store.js')).lockOwnedGoal(tx, captured.userId, source.sessionId, goalContinuation.goalId)
    if (goal.status !== 'active' || goal.phase !== 'queued' || goal.pendingRevision !== null
      || goal.epoch !== goalContinuation.epoch || goal.currentRunId !== source.id
      || goal.currentRevision !== source.goalExecution.goalRevision || goal.epoch <= source.goalExecution.epoch)
      return runtimeError('GOAL_VERSION_CONFLICT', '原目标继续授权已变化。')
  }
  const { run, root } = await lockRunRoot(tx, captured.userId, captured.runId)
  if (captured.refreshRejectedModel && await isRetryTurnDeleted(tx, run)) return runtimeError('RUN_HISTORY_DELETED', '这轮对话已删除。')
  if (await tx.agentChildExecutionGrant.findFirst({ where: { childRun: { taskRootId: root.id } } })) return runtimeError('RUNTIME_CHILD_SOURCE_REQUIRED', '子任务只能由原父任务恢复，不能从普通继续入口取得新的执行授权。')
  if (goalContinuation) {
    if (!hasIndependentObservation(root)) return runtimeError('GOAL_VERSION_CONFLICT', '缺少原目标执行位置，不能创建新任务。')
    // The old run is paused. The authenticated caller installs and rechecks
    // the new goal binding before this transaction can commit.
    await assertAgentManuscriptRevisionCurrent(tx, { userId: captured.userId, runId: run.id, novelId: run.novelId })
  } else if (!activationGoal) await assertAgentManuscriptCurrent(tx, { userId: captured.userId, runId: run.id, novelId: run.novelId })
  if (root.authorizationMode !== 'legacy') runtimeError('TASK_AUTHORIZATION_NOT_ACTIVATED', '阶段授权执行器尚未接入，不能降级恢复。')
  const pause = await tx.agentExecutionOutbox.findUnique({ where: { id: captured.pauseEventId } })
  const parsedPause = pausePayload.safeParse(pause?.payload)
  const latestPause = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: root.id, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
  if (!pause || pause.taskRootId !== root.id || pause.type !== 'run.paused' || latestPause?.id !== pause.id
    || pause.eventKey !== `pause:${pause.id}` || !parsedPause.success || !parsedPause.data.runIds.includes(run.id)) runtimeError('STALE_RESUME_TARGET', '继续请求不是当前任务本次暂停的授权。')
  const state = await readExecutionStateInTransaction(tx, root.id)
  if (parsedPause.success && parsedPause.data.reason !== 'user_stop') {
    const source = await readExecutionFrame(tx, root.id, parsedPause.data.sourceRevision)
    if (source.snapshotHash !== parsedPause.data.sourceHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '暂停判定的原执行位置损坏。')
  }
  const spec = taskSpecSchema.safeParse(state.originalSpec)
  if (!spec.success || spec.data.id !== root.id || spec.data.scope.novelId !== root.novelId) return runtimeError('RUNTIME_RECEIPT_INVALID', '原任务合同缺失或范围不一致。')
  const budget = await readTaskBudgetInTransaction(tx, root.id)
  const turnLimit = taskTurnLimit(budget.policy, budget.budget.checkpointCount)
  if (state.frame.state.checkpointIndex !== budget.budget.checkpointCount
    || turnLimit !== null && state.frame.state.turn > turnLimit) runtimeError('RUNTIME_STATE_CONFLICT', '原执行位置与预算回执不一致。')
  const eventKey = `resume:${pause.id}`
  const existing = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
  const latestRun = await tx.agentRun.findFirst({ where: { sessionId: root.sessionId, ...MAIN_RUN_FILTER }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })
  if (existing) {
    const parsed = resumePayload.safeParse(existing.payload)
    if (!parsed.success || existing.taskRootId !== root.id || existing.type !== 'run.resume.queued'
      || parsed.data.sourceRunId !== run.id || parsed.data.pauseEventId !== pause.id || existing.runId !== parsed.data.runId
      || parsed.data.configurationHash !== state.head.configurationHash || existing.sequence <= pause.sequence) return runtimeError('RUNTIME_RECEIPT_INVALID', '原恢复准入回执不一致。')
    const originalFrame = await readExecutionFrame(tx, root.id, parsed.data.revision)
    if (originalFrame.snapshotHash !== parsed.data.snapshotHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原恢复位置摘要不一致。')
    const resumed = await tx.agentRun.findFirst({ where: { id: parsed.data.runId, taskRootId: root.id, userId: run.userId } })
    if (!resumed) return runtimeError('RUNTIME_RECEIPT_INVALID', '已准入的运行实例缺失，不能再建一个。')
    if (latestRun?.id !== resumed.id) runtimeError('STALE_RESUME_TARGET', '当前会话已有后续任务，旧恢复回执不能启动它。')
    await assertAgentManuscriptCurrent(tx, { userId: captured.userId, runId: resumed.id, novelId: resumed.novelId })
    const message = captured.authorInput ? await (await import('./request-queue.js')).admitResumedLiveMessage(tx, captured.userId, resumed, captured.authorInput) : undefined
    return { run: resumed, taskRootId: root.id, replay: true as const, ...message }
  }
  if (root.status !== 'paused' || run.status !== 'paused' || state.frame.state.phase === 'completed') runtimeError('RUN_NOT_PAUSED', '仅本次已暂停且未完成的任务可恢复。')
  if (latestRun?.id !== run.id) runtimeError('STALE_RESUME_TARGET', '当前会话已有后续任务，请勿从旧入口恢复。')
  if (state.frame.state.pendingOperationId) {
    const request = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: root.id, operationId: state.frame.state.pendingOperationId,
      type: 'question.requested', payload: { path: ['version'], equals: 2 } }, select: { id: true } })
    if (request && request.id !== questionRequestId) {
      const decision = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `question-answer:${request.id}` }, select: { type: true } })
      if (!decision) return runtimeError('QUESTION_ANSWER_REQUIRED', '请先在原提问卡片上回答或取消。')
      if (decision.type === 'question.cancelled') return runtimeError('QUESTION_CLOSED', '原提问已取消。如需继续，请发送新的要求。')
    }
  }
  if (await tx.agentRun.count({ where: { sessionId: root.sessionId, status: { in: [...live] }, ...MAIN_RUN_FILTER } })) runtimeError('RUN_IN_PROGRESS', '当前会话已有任务执行。')
  if (await tx.agentRun.count({ where: { userId: run.userId, ...interactiveRunSlots, ...MAIN_RUN_FILTER } }) >= concurrencyLimit) runtimeError('RUN_LIMIT', '同时进行的任务数已达上限。')
  // A pause is required to revoke every old owner; do not repair a corrupt fence
  // by silently granting another executable run.
  if (await tx.agentRunLease.count({ where: { run: { taskRootId: root.id }, enabled: true } })) runtimeError('RUNTIME_STATE_CONFLICT', '暂停的所有权撤销尚未完整，不能恢复。')
  const explicitRetry = captured.refreshRejectedModel && !activationGoal && !goalContinuation && !questionRequestId
  const pending = state.frame.state.pendingOperationId
  const pendingOperation = pending && state.frame.state.phase === 'awaiting_operation'
    ? await tx.agentOperation.findUniqueOrThrow({ where: { id: pending } }) : null
  const modelCursor = pendingOperation?.kind === 'provider' && pendingOperation.action === 'workspaceAgent'
    && pendingOperation.parentOperationId === null ? pendingOperation : null
  // A verified author goal continuation may reopen a proven unsent marker
  // on the original route. It cannot refresh a routed rejection or an unknown.
  const operation = explicitRetry || (goalContinuation && modelCursor?.status === 'cancelled') ? modelCursor : null
  const original = state.configuration.model
  const pick = captured.retryModel
  const changedRoute = Boolean(pick?.modelTier && !pick.creditRecoveryOnly && (pick.modelTier !== original.tier
    || pick.modelTier === 'custom' && pick.customModelId && pick.customModelId !== original.customModelId))
  const continuation = operation && ['dispatched', 'unknown'].includes(operation.status)
    // The previous owner has already been revoked under the task lock.
    // A lost device may have no terminal result, even on a paid route.
    // Explicit continuation uses a new operation and wallet admission;
    // the old paid reservation and observation remain bound to that request.
    && (original.tier === 'custom' ? original.customModelId && original.tokenPrice?.multiplierBps === 0
      : operation.status === 'unknown' || original.tokenPrice)
    && hasIndependentObservation(root) && budget.policy.version === 3
    && operation.taskRootId === root.id && operation.operationKey === 'exec:' + (state.frame.state.nextOperationSequence - 1)
    && !await tx.agentGoalExecution.findFirst({ where: { taskRootId: root.id } })
    ? await interruptedTurn(tx, operation, original.customModelId ?? original.tier, changedRoute, parsedPause.data.reason === 'user_stop') : null
  if (operation && !continuation && ['dispatching', 'dispatched', 'unknown'].includes(operation.status)) {
    return runtimeError('MODEL_RECEIPT_PENDING', MODEL_RECEIPT_PENDING_MESSAGE)
  }
  const quota = operation?.status === 'failed' ? await readRejectedRoute(tx, state, operation, 'quota_retry') : null
  const ordinary = operation?.status === 'failed' ? await readRejectedRoute(tx, state, operation) : null
  const quotaReady = quota && isExplicitlyZeroProviderUsage(quota.attempt.usageReceipt)
  const authorRetry = operation?.status === 'failed' && !ordinary && !quotaReady && budget.policy.version === 3
    && await readProviderFailureReceipt(tx, root.id, operation.id, pause.sequence)
    && !await tx.agentGoalExecution.findFirst({ where: { taskRootId: root.id } })
    && !await tx.agentChildExecutionGrant.findFirst({ where: { childRun: { taskRootId: root.id } } })
    ? await readRejectedRoute(tx, state, operation, 'author_retry') : null
  if (quota && !quotaReady && !authorRetry) {
    return runtimeError('AI_PROVIDER_QUOTA_USAGE_PENDING', PROVIDER_QUOTA_USAGE_PENDING_MESSAGE)
  }
  const unavailable = operation?.status === 'failed' && !quota && await hasProviderServiceUnavailableReceipt(tx, root.id, operation.id)
  const rejected = authorRetry ?? quota ?? ordinary
  const unsent = operation?.status === 'cancelled' && await readRetryableUnsentModel(tx, state, operation)
  if ((operation?.status === 'failed' && !rejected) || (operation?.status === 'cancelled' && !unsent)) {
    if (unavailable) return runtimeError('AI_PROVIDER_SERVICE_UNAVAILABLE', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
    return runtimeError('MODEL_RETRY_BLOCKED', MODEL_RETRY_BLOCKED_MESSAGE)
  }
  const custom = state.configuration.model.tier === 'custom'
  const retry = rejected && !unavailable && !custom ? await readCorrectedModelForRetry(tx, state, rejected) : null
  let configuration = retry?.configuration ?? state.configuration
  let reopen = retry?.rejected
  if (operation && (rejected || unsent)) {
    const model = configuration.model
    const price = readOriginalModelPrice(model, operation)
    if (!price) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型请求的计费回执不完整，请核对后重试。')
    if (!model.tokenPrice) configuration = { ...configuration, model: { ...model, tokenPrice: price } }
    // Lite keeps its verified route sweep for non-quota HTTP failures.
    if (rejected && (authorRetry || quota || model.tier !== 'lite')) reopen = rejected
  }
  // Leave committed results and in-flight tools on their existing receipts.
  const idleSelection = explicitRetry && !custom && state.frame.state.phase === 'idle'
  const switchTurn = (idleSelection || continuation || (explicitRetry && !custom && (reopen || unsent && !['CREDITS_RESERVED', 'CREDITS_EXHAUSTED'].includes(unsent.code))))
    && pick?.modelTier && !pick.creditRecoveryOnly
    && (changedRoute || original.tier !== 'custom' && pick.reasoningEffort && pick.reasoningEffort !== original.reasoningEffort)
    ? await (await import('./runtime-admission-model.js')).resolveInterruptedSelection(tx, root.userId, pick, undefined, agentWork(spec.data)) : null
  const customResume = !switchTurn && custom && explicitRetry && (state.frame.state.phase === 'idle' || continuation || rejected || unsent || operation?.status === 'prepared')
    ? await (await import('./runtime-admission-model.js')).resolveCustomContinuation(tx, root.userId, configuration.model,
      captured.retryModel?.creditRecoveryOnly ? undefined : captured.retryModel, operation?.status === 'prepared')
    : null
  const replacement = switchTurn ?? customResume ?? (!custom && explicitRetry && unsent && captured.retryModel
    ? await (await import('./runtime-admission-model.js')).resolveCreditRetryModel(tx, root.userId, configuration.model.tier, unsent.code, captured.retryModel, agentWork(spec.data))
    : null)
  if (replacement) configuration = { ...configuration, model: replacement }
  if (captured.inkResume) {
    const saved = inkResumePrice(run, configuration.model)
    if (!saved) return runtimeError('RUNTIME_PRICE_INVALID', '原任务的模型和计价记录不一致，请在会话中核对。')
    if (!configuration.model.tokenPrice && saved.price) configuration = { ...configuration, model: { ...configuration.model, tokenPrice: saved.price } }
  }
  const model = configuration.model
  const now = await databaseNow(tx)
  const resumed = await tx.agentRun.create({ data: { id: resumedRunId, userId: run.userId, sessionId: run.sessionId,
    novelId: run.novelId, manuscriptRevision: run.manuscriptRevision, chapterId: run.chapterId, engine: 'loop', mode: state.configuration.mode === 'build' ? 'act' : state.configuration.mode,
    action: run.action, agentType: run.agentType, status: 'queued', taskRootId: root.id, runtimeProtocolVersion: root.protocolVersion,
    taskSpec: runtimeJson({ ...spec.data, runId: resumedRunId }).value, currentTurn: state.frame.state.turn,
    ...(run.startRequest !== null ? { startRequest: runtimeJson(run.startRequest).value } : {}),
    // Make queued recovery discoverable in the admission transaction, even
    // if the process exits before the dispatcher first acquires its lease.
    executionLease: { create: {} },
    modelTier: model.tier, customModelId: model.customModelId,
    ...(replacement || captured.inkResume && model.tokenPrice ? { modelPriceSnapshot: model.tokenPrice } : {}),
    modelConfigId: model.modelConfigId, modelConfigRevision: model.modelConfigRevision,
    reasoningEffort: model.reasoningEffort, createdAt: now } })
  await handOffPendingInputs(tx, { userId: run.userId, sessionId: run.sessionId, novelId: run.novelId, runId: run.id }, resumed.id)
  let frame = state.frame
  let configurationHash = state.head.configurationHash
  if (authorRetry) {
    const { attempt } = authorRetry
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id,
      operationId: attempt.operationId, eventKey: `model-author-retry:${attempt.id}`, type: 'model.author_retried',
      payload: { attemptId: attempt.id, resultHash: attempt.resultHash, failedRunId: attempt.runId, sourceRunId: run.id, pauseId: pause.id } } })
  } else if (reopen) await confirmRejectedModelRoute(tx, root.id, reopen)
  // Rechecking the previous attempt is independent of permission to reopen it.
  if (state.frame.state.phase === 'idle' || modelCursor?.status === 'prepared' || modelCursor?.status === 'cancelled') {
    const key = modelCursor?.operationKey ?? `exec:${state.frame.state.nextOperationSequence}`
    await carryModelRecoveryReceipts(tx, root.id, key, resumed.id)
  }
  if (continuation && operation) {
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id,
      operationId: operation.id, eventKey: 'model-continue:' + continuation.attemptId, type: 'model.author_continued',
      payload: { ...continuation, pauseId: pause.id } } })
    frame = await appendModelRetryFrameInTransaction(tx, { taskRootId: root.id, runId: resumed.id }, state.frame, continuation.attemptId)
  } else if (reopen || unsent) {
    frame = await appendModelRetryFrameInTransaction(tx, { taskRootId: root.id, runId: resumed.id }, state.frame)
  }
  if (configuration !== state.configuration) {
    const frozen = runtimeJson(configuration).value
    configurationHash = runtimeJson({ configuration: frozen, inputHash: root.inputHash }).hash
    await tx.agentExecutionState.update({ where: { taskRootId: root.id }, data: { configuration: frozen, configurationHash } })
  }
  if (switchTurn) {
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id,
      operationId: operation?.id, eventKey: 'model-switch:' + resumed.id, type: 'model.route.switched',
      payload: { fromHash: state.head.configurationHash, toHash: configurationHash, pauseId: pause.id } } })
  } else if (customResume) {
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id,
      eventKey: `custom-model-resume:${resumed.id}`, type: 'model.custom_resumed',
      payload: { fromHash: state.head.configurationHash, toHash: configurationHash, pauseId: pause.id } } })
  } else if (replacement && unsent) {
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id,
      operationId: unsent.attempt.operationId, eventKey: `model-credit-retry:${resumed.id}`, type: 'model.credit_retried',
      payload: { attemptId: unsent.attempt.id, fromHash: state.head.configurationHash, toHash: configurationHash } } })
  }
  if (retry) {
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id,
      operationId: retry.rejected.attempt.operationId, eventKey: `model-config-retry:${resumed.id}`, type: 'model.route.config_retried',
      payload: { attemptId: retry.rejected.attempt.id, fromHash: state.head.configurationHash, toHash: configurationHash } } })
  }
  await tx.agentTaskRoot.update({ where: { id: root.id }, data: { status: 'active' } })
  if (activationGoal) {
    const index = activationGoal.continuationIndex + 1
    await tx.agentGoalExecution.create({ data: { goalId: activationGoal.id, goalRevision: activationGoal.currentRevision, epoch: activationGoal.epoch,
      taskRootId: root.id, runId: resumed.id, continuationIndex: index, trigger: 'author', sourceEventId: `activation-resume:${pause.id}` } })
    // A paused source is an admission identity, not a live writer. The new
    // attempt must pass the unchanged full effect fence before consuming consent.
    await assertAgentManuscriptCurrent(tx, { userId: captured.userId, runId: resumed.id, novelId: resumed.novelId })
    await tx.agentGoalEvidence.update({ where: { goalId_revision_criterionId: { goalId: activationGoal.id, revision: 1, criterionId: 'activation-resume' } }, data: { status: 'consumed' } })
    await (await import('./goal-store.js')).changeGoal(tx, activationGoal, { continuationIndex: index, currentRunId: resumed.id,
      phase: 'executing', reasonCode: null, nextEligibleAt: null, activeSince: now }, 'activation.continued')
  }
  // An explicit Retry click authorizes one independent retry of this
  // exact pending cover tool only. Its original dispatch and receipt remain
  // immutable; the cover executor must prove a full refund and no delivery.
  if (explicitRetry && !captured.inkResume && !captured.authorInput && pendingOperation?.kind === 'tool' && pendingOperation.action === 'cover_generate'
    && !await tx.agentGoalExecution.findFirst({ where: { taskRootId: root.id }, select: { id: true } })) {
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: resumed.id, operationId: pendingOperation.id,
      eventKey: 'cover-author-retry:' + resumed.id, type: 'cover.author_retry.authorized',
      payload: { sourceRunId: run.id, pauseId: pause.id, parentOperationId: pendingOperation.id } } })
  }
  await tx.agentExecutionOutbox.create({ data: { id: eventId, taskRootId: root.id, runId: resumed.id, eventKey, type: 'run.resume.queued',
    payload: { sourceRunId: run.id, runId: resumed.id, pauseEventId: pause.id, revision: frame.revision,
      snapshotHash: frame.snapshotHash, configurationHash } } })
  // Budget, original request and historical frames remain untouched. Zero
  // balance or unresolved usage does not erase results: provider admission still
  // controls new spending separately. This does not approve pending tool effects.
  const message = captured.authorInput ? await (await import('./request-queue.js')).admitResumedLiveMessage(tx, captured.userId, resumed, captured.authorInput) : undefined
  return { run: resumed, taskRootId: root.id, replay: false as const, ...message }
}
