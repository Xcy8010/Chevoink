import { frameSelection, restoreStyleTurn, saveStyleProof, verifyReplayedSelection } from './style-frame-proof.js'
import { resumeGuidance } from './runtime-interrupted-turn.js'
import { randomUUID } from 'node:crypto'
import type { AgentExecutionFrame } from '@prisma/client'
import { encodeFrame, expandFrame, frameDelta, loadFrameBases, storageDelta } from './runtime-frame-storage.js'
import { z } from 'zod'
import { writeBatchesSchema } from './write-batch-progress.js'
import { replacementDraftSchema } from './replacement-draft.js'
import { NEXT_PROMPT_MAX_LENGTH } from './next-prompt.js'
import { responsesContinuationSchema } from '../ai-responses-continuation.js'
import { tokenPriceSchema } from '../billing/token-price.js'
import { weightedRouteSelectionSchema } from '../../../shared/contracts/model-weighted-routes.js'
import { lockRunRoot, runtimeError, runtimeJson, runtimeJsonHash, runtimeTransaction, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readTaskBudgetInTransaction, taskTurnLimit } from './runtime-budget.js'
import { withObjectType } from './tool-schema.js'
import { frozenModelAssignmentsSchema } from '../../../shared/contracts/agent-model-assignments.js'
import { readParentContentionScope } from './runtime-parent-contention.js'
import { assertUnsentPersonalizationRequest } from './runtime-personalization.js'
import { toolHistoryReceiptSchema } from './runtime-model-history.js'

const id = z.string().min(1).max(64)
const count = z.number().int().nonnegative().max(2147483647)
const toolCall = z.object({ id: z.string().min(1), name: z.string().min(1), arguments: z.string(), incomplete: z.boolean().optional() }).strict()
const message = z.discriminatedUnion('role', [
  z.object({ role: z.literal('system'), content: z.string() }).strict(),
  z.object({ role: z.literal('user'), content: z.union([z.string(), z.array(z.union([
    z.object({ type: z.literal('text'), text: z.string() }).strict(),
    z.object({ type: z.literal('image_url'), image_url: z.object({ url: z.string(), detail: z.enum(['low', 'high', 'auto']).optional() }).strict() }).strict(),
  ]))]), sessionReadingMaterial: z.literal(true).optional(), historySourceId: z.string().max(100).optional() }).strict(),
  z.object({ role: z.literal('assistant'), content: z.string().nullable(), historySourceId: z.string().max(100).optional(), reasoning: z.string().optional(), toolCalls: z.array(toolCall).optional(),
    coverSelectionSource: id.optional(),
    localCompletion: z.object({ kind: z.enum(['question_timeout', 'question_cancelled', 'question_unanswered', 'novel_setup', 'novel_setup_blocked', 'attachment_import']), operationId: id }).strict().optional(),
    responsesContinuation: responsesContinuationSchema.optional(),
    nextPrompt: z.string().min(1).max(NEXT_PROMPT_MAX_LENGTH).optional(),
    nextPromptSuppressed: z.literal(true).optional() }).strict(),
  z.object({ role: z.literal('tool'), toolCallId: z.string().min(1), content: z.string(), argumentRejected: z.literal(true).optional(), verifiedRead: z.literal(true).optional(), historyReceipt: toolHistoryReceiptSchema.optional() }).strict(),
])

/** Server configuration only; credentials are resolved separately and never serialized here. */
const configurationSchema = z.object({ version: z.literal(1), mode: z.enum(['plan', 'build', 'review']), agentType: z.string().min(1),
  creativeFreedom: z.enum(['stable', 'balanced', 'bold']), qualityMode: z.enum(['balanced', 'premium']),
  model: z.object({ modelConfigId: id.optional(), modelConfigRevision: z.number().int().positive().optional(), tokenPrice: tokenPriceSchema.optional(), weightedRoute: weightedRouteSelectionSchema.optional(), physicalRouteId: id.optional(), tier: z.string().min(1), provider: z.string().min(1), modelName: z.string().nullable(), customModelId: id.nullable(),
    customModelRevision: z.number().int().positive().optional(),
    reasoningEffort: z.string().min(1), routeRevision: z.string().regex(/^[a-f0-9]{64}$/),
    toolCallingProtocol: z.enum(['chat', 'responses']).optional(),
    maxOutputTokens: z.number().int().positive().max(4000000).optional(),
    draftRecoveryLimit: z.number().int().positive().max(4000000).optional(),
    contextWindowTokens: z.number().int().positive().max(4000000).optional() }).strict(),
  tools: z.array(z.object({ type: z.literal('function'), function: z.object({ name: z.string().min(1), strict: z.boolean().optional(), description: z.string(), parameters: z.record(z.string(), z.unknown()) }).strict() }).strict()),
  toolAuthority: z.array(z.object({ name: z.string().min(1), permission: z.enum(['allow', 'ask', 'deny']), alwaysConfirm: z.boolean(), dangerous: z.boolean() }).strict()),
  protectedChapterIds: z.array(id), pinnedSkillVersions: z.array(z.object({ id, version: z.string().min(1) }).strict()),
  planFolderVersions: z.array(z.object({ id, hash: z.string().regex(/^[a-f0-9]{64}$/u) }).strict()).optional(),
  // Old configurations may pin selected skills only. Only new admission can
  // attest that this list contains the complete available inventory.
  skillInventoryVersion: z.literal(1).optional(),
  skillRouterVersion: z.string().min(1).optional(),
  modelAssignments: frozenModelAssignmentsSchema.optional(),
  pinnedSubagentId: id.optional(),
  importFiles: z.array(z.string().min(1).max(1024)).min(2).max(3).optional(),
  writingSkillSource: z.string().min(1).max(255).optional(),
  styleFiles: z.array(z.object({name: z.string().min(1).max(255), url: z.string().min(1).max(1024)}).strict()).min(1).max(3).optional(),
  initialImportUrl: z.string().min(1).max(1024).optional(),
  nextPromptOnCompletion: z.literal(true).optional(),
  nextPromptMarker: z.string().regex(/^\[\[CHEVOINK_NEXT_PROMPT_[a-f0-9]{8}\]\]$/u).optional(),
}).strict().refine(value => new Set(value.tools.map(tool => tool.function.name)).size === value.tools.length
  && new Set(value.toolAuthority.map(tool => tool.name)).size === value.toolAuthority.length
  && value.tools.every(tool => value.toolAuthority.some(grant => grant.name === tool.function.name)))

export const executionSnapshotSchema = z.object({ version: z.literal(1), turn: count, nextOperationSequence: count,
  checkpointIndex: count, phase: z.enum(['idle', 'awaiting_operation', 'completed']), pendingOperationId: id.nullable(),
  replacementDraft: replacementDraftSchema.optional(),
  writeBatches: writeBatchesSchema.optional(),
  reportDraft: z.string().min(1).optional(),
  initialEmptyChapter: z.object({ id, revision: z.number().int().positive() }).strict().optional(),
  sessionCheckpointVersion: count.optional(),
  messages: z.array(message).min(1), successfulToolSignatures: z.array(z.string()),
  liveInputPhase: z.enum(['reply', 'apply']).optional(),
  liveInputAttachments: z.array(z.object({ url: z.string().min(1), kind: z.enum(['file', 'image']), attempted: z.literal(true).optional(), observed: z.literal(true).optional() }).strict()).optional(),
  stagnation: z.object({ sourceRevision: count, payloadHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
}).strict().refine(value => (value.phase === 'awaiting_operation') === (value.pendingOperationId !== null) && value.turn <= value.nextOperationSequence)

function parseSnapshotState(input: unknown) {
  const parsed = executionSnapshotSchema.safeParse(input)
  if (!parsed.success) return runtimeError('RUNTIME_STATE_INVALID', '执行快照不完整或计数无效。')
  return parsed.data
}
export function verifySnapshotContent(input: unknown, snapshotHash: string) {
  const state = parseSnapshotState(input)
  if (runtimeJsonHash(state) !== snapshotHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '执行快照或事件损坏。')
  return state
}

function parseSnapshot(input: unknown) {
  const state = parseSnapshotState(input)
  return { ...runtimeJson(state), state, selection: frameSelection(input, state.messages.at(-1)) }
}

export async function readExecutionFrame(tx: RuntimeTx, taskRootId: string, revision: number) {
  const frame = await tx.agentExecutionFrame.findUnique({ where: { taskRootId_revision: { taskRootId, revision } } })
  if (!frame) return runtimeError('RUNTIME_STATE_REQUIRED', '执行快照缺失，不能用历史摘要代替。')
  return verifyExecutionFrame(tx, taskRootId, revision, frame)
}

/** Reuse only the row read in this transaction; every receipt/chain check remains live. */
export async function verifyExecutionFrame(tx: Pick<RuntimeTx, 'agentExecutionFrame' | 'agentExecutionOutbox' | '$queryRaw'>,
  taskRootId: string, revision: number, frame: AgentExecutionFrame) {
  const delta = frameDelta(taskRootId, revision, frame.snapshot)
  const snapshot = delta ? expandFrame(frame.snapshot, delta,
    (await loadFrameBases(tx, taskRootId, [delta], verifySnapshotContent)).get(delta.baseRevision)) : frame.snapshot
  const state = verifySnapshotContent(snapshot, frame.snapshotHash)
  const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `state:${taskRootId}:${revision}` } })
  if (!event || event.taskRootId !== taskRootId || event.type !== 'execution.state.saved'
    || (frame.taskRootId !== undefined && frame.taskRootId !== taskRootId) || frame.revision !== revision
    || (frame.originRunId !== undefined && event.runId !== frame.originRunId)
    || runtimeJsonHash(event.payload) !== runtimeJsonHash({ revision, snapshotHash: frame.snapshotHash, previousHash: frame.previousHash })) runtimeError('RUNTIME_RECEIPT_INVALID', '执行快照或事件损坏。')
  if (revision > 0) {
    const previous = await tx.agentExecutionFrame.findUnique({ where: { taskRootId_revision: { taskRootId, revision: revision - 1 } }, select: { snapshotHash: true } })
    if (!previous || previous.snapshotHash !== frame.previousHash) runtimeError('RUNTIME_RECEIPT_INVALID', '执行快照链不连续。')
  } else if (frame.previousHash !== null) runtimeError('RUNTIME_RECEIPT_INVALID', '初始快照链无效。')
  const active = await restoreStyleTurn(tx, { taskRootId, runId: event.runId, revision, snapshotHash: frame.snapshotHash }, state.messages.at(-1))
  if (active) state.messages[state.messages.length - 1] = active
  // Preserve the public frame shape, including the full JSON for callers
  // that compare the persisted snapshot. No checkpoint content survives here.
  const verified = { ...frame, snapshot: snapshot as AgentExecutionFrame['snapshot'], state }
  if (delta) Object.defineProperty(verified, storageDelta, { value: delta })
  return verified
}
const readFrame = readExecutionFrame

export async function readExecutionStateInTransaction(tx: RuntimeTx, taskRootId: string) {
  const head = await tx.agentExecutionState.findUnique({ where: { taskRootId } })
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: taskRootId } })
  if (!head) return runtimeError('RUNTIME_STATE_REQUIRED', '缺少原执行状态，不能重新初始化继续。')
  const configuration = configurationSchema.safeParse(head.configuration)
  if (!configuration.success || runtimeJsonHash({ configuration: head.configuration, inputHash: root.inputHash }) !== head.configurationHash
    || runtimeJsonHash({ spec: root.specSnapshot, request: root.requestSnapshot }) !== root.inputHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原始输入或配置快照损坏。')
  const latest = await tx.agentExecutionFrame.findFirst({ where: { taskRootId }, orderBy: { revision: 'desc' } })
  if (!latest || latest.revision !== head.revision) runtimeError('RUNTIME_RECEIPT_INVALID', '执行头指针与最新快照不一致。')
  // 旧快照的工具参数可能缺顶层 type（被供应商拒绝、任务无法继续）；读取时统一修复，与新转换哈希口径一致。
  const storedConfiguration = { ...configuration.data, tools: configuration.data.tools.map(tool => ({ ...tool, function: { ...tool.function, parameters: withObjectType(tool.function.parameters) } })) }
  return { head, root, configuration: storedConfiguration, originalRequest: root.requestSnapshot, originalSpec: root.specSnapshot,
    frame: await verifyExecutionFrame(tx, taskRootId, head.revision, latest) }
}

const readState = readExecutionStateInTransaction

/** Dispatch must correspond to the saved pending operation or its internal child attempt.
 * The relationship is not an authorization grant; tool/phase admission remains separate. */
export async function assertPendingProviderState(tx: RuntimeTx, taskRootId: string, operationId: string) {
  if (!(await tx.agentExecutionState.findUnique({ where: { taskRootId }, select: { taskRootId: true } }))) return
  const current = await readState(tx, taskRootId), budget = await readTaskBudgetInTransaction(tx, taskRootId)
  const turnLimit = taskTurnLimit(budget.policy, budget.budget.checkpointCount)
  if (current.frame.state.phase !== 'awaiting_operation' || turnLimit !== null && current.frame.state.turn > turnLimit
    || current.frame.state.checkpointIndex !== budget.budget.checkpointCount) runtimeError('RUNTIME_STATE_CONFLICT', '模型派发不符合已保存的执行位置或轮次合同。')
  let cursor: string | null = operationId
  for (let depth = 0; cursor && depth < 64; depth++) {
    if (cursor === current.frame.state.pendingOperationId) return
    const operation: { taskRootId: string; parentOperationId: string | null } | null = await tx.agentOperation.findUnique({ where: { id: cursor }, select: { taskRootId: true, parentOperationId: true } })
    if (!operation || operation.taskRootId !== taskRootId) break
    cursor = operation.parentOperationId
  }
  runtimeError('RUNTIME_STATE_CONFLICT', '模型请求与原待执行操作无关，不能跳过恢复位置派发。')
}

async function insertFrame(tx: RuntimeTx, token: Pick<RunLeaseToken, 'taskRootId' | 'runId'>,
  snapshot: ReturnType<typeof parseSnapshot>, previous?: Awaited<ReturnType<typeof readExecutionFrame>>) {
  const revision = previous ? previous.revision + 1 : 0, previousHash = previous?.snapshotHash ?? null
  await tx.agentExecutionFrame.create({ data: { taskRootId: token.taskRootId, revision, originRunId: token.runId, previousHash,
    snapshot: encodeFrame(token.taskRootId, revision, snapshot.value, snapshot.state, previous), snapshotHash: snapshot.hash } })
  await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: token.taskRootId, runId: token.runId,
    eventKey: `state:${token.taskRootId}:${revision}`, type: 'execution.state.saved', payload: { revision, snapshotHash: snapshot.hash, previousHash } } })
  if (snapshot.selection) await saveStyleProof(tx, { taskRootId: token.taskRootId, runId: token.runId, revision,
    snapshotHash: snapshot.hash }, snapshot.selection)
}

export const goalContinuationAdmissionSchema = z.object({
  version: z.literal(1), goalId: id, goalRevision: count, goalEpoch: z.string().regex(/^\d+$/),
  sourceRunId: id, completionEventId: id, sourceRevision: count,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/), configurationHash: z.string().regex(/^[a-f0-9]{64}$/),
  progressHash: z.string().regex(/^[a-f0-9]{64}$/),
  completedUsage: z.object({ promptTokens: z.number().int().nonnegative(), completionTokens: z.number().int().nonnegative() }).strict(),
}).strict()

/** Only the locked goal supervisor can journal this admission. Normal executor
 * CAS remains terminal. Every previously saved frame and count stays intact. */
export async function appendPlacedGoalContinuationFrameInTransaction(tx: RuntimeTx, input: {
  taskRootId: string; runId: string; completionEventId: string
}) {
  const current = await readState(tx, input.taskRootId)
  const admission = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `goal-continuation:${input.completionEventId}` } })
  const allowed = goalContinuationAdmissionSchema.safeParse(admission?.payload)
  const completion = await tx.agentExecutionOutbox.findUnique({ where: { id: input.completionEventId } })
  const bound = await tx.agentGoalExecution.findUnique({ where: { runId: input.runId }, include: { goal: true, run: true } })
  if (!admission || admission.type !== 'goal.continuation.admitted' || admission.taskRootId !== current.root.id
    || admission.runId !== input.runId || !allowed.success || !completion || completion.type !== 'execution.completion.decided'
    || completion.taskRootId !== current.root.id || completion.id !== allowed.data.completionEventId
    || completion.runId !== allowed.data.sourceRunId || admission.sequence <= completion.sequence
    || !bound || bound.trigger !== 'goal_auto' || bound.sourceEventId !== admission.eventKey || bound.taskRootId !== current.root.id
    || bound.run.taskRootId !== current.root.id || bound.run.status !== 'queued'
    || bound.goalId !== allowed.data.goalId || bound.goalRevision !== allowed.data.goalRevision || String(bound.epoch) !== allowed.data.goalEpoch
    || bound.goal.currentRunId !== input.runId || bound.goal.status !== 'active' || bound.goal.pendingRevision !== null
    || bound.goal.currentRevision !== bound.goalRevision || bound.goal.epoch !== bound.epoch
    || current.root.status !== 'completed' || current.root.placementProtocolVersion !== 1
    || current.root.executionLocation !== 'device' && current.root.executionLocation !== 'cloud'
    || current.frame.state.phase !== 'completed' || current.frame.state.pendingOperationId !== null
    || current.frame.originRunId !== allowed.data.sourceRunId
    || current.frame.revision !== allowed.data.sourceRevision || current.frame.snapshotHash !== allowed.data.sourceHash
    || current.head.configurationHash !== allowed.data.configurationHash || current.frame.revision >= 2147483647) {
    return runtimeError('RUNTIME_STATE_CONFLICT', '缺少按原目标继续的完成帧或准入证据。')
  }
  const next = parseSnapshot({ ...current.frame.state, phase: 'idle', messages: [...current.frame.state.messages, {
    role: 'system', content: '目标监督已核对上一轮的已结算结果，原目标仍有未达成项。只沿用原任务合同推进剩余授权事项，复用已保存的成果与回执。按原任务开始时的章节范围核对进度，已保存章节计入原数量，不向后顺延。',
  }] })
  const revision = current.frame.revision
  await insertFrame(tx, input, next, current.frame)
  const saved = await tx.agentExecutionState.updateMany({ where: { taskRootId: current.root.id, revision }, data: { revision: revision + 1 } })
  if (saved.count !== 1) return runtimeError('RUNTIME_STATE_CONFLICT', '目标原执行状态已改变。')
  return readFrame(tx, current.root.id, revision + 1)
}


/** One-time initialization; an existing root never gets fresh messages/config on resume. */
export async function initializeExecutionState(token: RunLeaseToken, input: { configuration: unknown; snapshot: unknown; skillReceipt?: ReturnType<typeof import('./skills/receipts.js').initialSkillReceipt>; admittedModel?: { modelConfigId: string; modelConfigRevision: number } }) {
  const lease = { ...token }, parsed = configurationSchema.safeParse(input.configuration), snapshot = parseSnapshot(input.snapshot)
  if (!parsed.success) return runtimeError('RUNTIME_STATE_INVALID', '执行配置无效或含未允许字段。')
  const configuration = runtimeJson(parsed.data)
  if (snapshot.state.phase !== 'idle' || snapshot.state.turn !== 0 || snapshot.state.nextOperationSequence !== 0 || snapshot.state.checkpointIndex !== 0) runtimeError('RUNTIME_STATE_INVALID', '初始执行位置必须为零。')
  return withRunLease(lease, async tx => {
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    if (runtimeJsonHash({ spec: root.specSnapshot, request: root.requestSnapshot }) !== root.inputHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原始任务输入损坏。')
    const configurationHash = runtimeJsonHash({ configuration: configuration.value, inputHash: root.inputHash })
    const existing = await tx.agentExecutionState.findUnique({ where: { taskRootId: root.id } })
    if (existing) {
      const current = await readState(tx, root.id), initial = await readFrame(tx, root.id, 0)
      verifyReplayedSelection(initial.state.messages.at(-1), snapshot.selection)
      if (existing.configurationHash !== configurationHash || initial.snapshotHash !== snapshot.hash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '恢复不能替换原始模型配置或初始上下文。')
      return current
    }
    if (input.admittedModel) await (await import('../model-lifecycle.js')).assertAdmittedModelVersion(tx, input.admittedModel)
    const spec = (await import('../../../shared/contracts/task-spec-contracts.js')).taskSpecSchema.safeParse(root.specSnapshot)
    if (spec.success && spec.data.scope.capabilityCatalog) {
      // Same lease transaction as the first configuration/frame insertion.
      // A fee/web row racing context assembly cannot be erased by bootstrap.
      await (await import('./runtime-bootstrap.js')).assertUnstartedFreshBootstrap(tx, lease.userId, lease.runId)
    }
    const budget = await readTaskBudgetInTransaction(tx, root.id)
    taskTurnLimit(budget.policy, budget.budget.checkpointCount)
    if (budget.budget.checkpointCount !== 0 || await tx.agentOperation.count({ where: { taskRootId: root.id } })) runtimeError('RUNTIME_STATE_REQUIRED', '已有执行事实，不能事后补造初始状态。')
    await tx.agentExecutionState.create({ data: { taskRootId: root.id, configuration: configuration.value, configurationHash } })
    await insertFrame(tx, lease, snapshot)
    // The initial frame actually contains the routed resources. Reopening
    // this task returns above and never overwrites later explicit skill loads.
    if (input.skillReceipt) await tx.agentSkillRun.createMany({
      data: [{ ...input.skillReceipt, runId: lease.runId, novelId: root.novelId, userId: root.userId }],
      skipDuplicates: true,
    })
    return readState(tx, root.id)
  })
}

/** State persistence CAS. The executor still owns receipt-to-context reduction and authorization. */
export async function saveExecutionState(token: RunLeaseToken, input: { expectedRevision: number; expectedHash: string; snapshot: unknown }) {
  return withRunLease({ ...token }, executionStateWrite(token, input))
}

/** Caller must already hold withRunLease in this same transaction. */
export async function saveExecutionStateInTransaction(tx: RuntimeTx, token: RunLeaseToken, input: { expectedRevision: number; expectedHash: string; snapshot: unknown }) {
  return executionStateWrite(token, input)(tx)
}

/** Explicit resume admission holds the source run and task locks and has
 * created the replacement run. Only explicit continuation adds recovery context. */
export function appendModelRetryFrameInTransaction(tx: RuntimeTx, resumed: { taskRootId: string; runId: string }, frame: Awaited<ReturnType<typeof readExecutionFrame>>, interruptedAttempt?: string) {
  return executionStateWrite(resumed, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
    snapshot: { ...frame.state, phase: 'idle', pendingOperationId: null,
      ...(interruptedAttempt && frame.state.messages.at(-1)?.content !== resumeGuidance ? { messages: [...frame.state.messages, { role: 'system', content: resumeGuidance }] } : {}) } }, true, interruptedAttempt)(tx)
}

function executionStateWrite(token: Pick<RunLeaseToken, 'taskRootId' | 'runId'>,
  input: { expectedRevision: number; expectedHash: string; snapshot: unknown }, explicitModelRetry = false, interruptedAttempt?: string) {
  const lease = { ...token }, snapshot = parseSnapshot(input.snapshot)
  const revision = input.expectedRevision, expectedHash = input.expectedHash
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= 2147483647 || !/^[a-f0-9]{64}$/.test(expectedHash)) runtimeError('RUNTIME_STATE_INVALID', '执行版本或摘要无效。')
  return async (tx: RuntimeTx) => {
    const current = await readState(tx, lease.taskRootId)
    const replay = await tx.agentExecutionFrame.findUnique({ where: { taskRootId_revision: { taskRootId: lease.taskRootId, revision: revision + 1 } } })
    if (replay) {
      if (replay.previousHash !== expectedHash || replay.snapshotHash !== snapshot.hash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '同一状态转换已绑定不同内容。')
      const saved = await readFrame(tx, lease.taskRootId, revision + 1)
      verifyReplayedSelection(saved.state.messages.at(-1), snapshot.selection)
      return saved
    }
    if (current.head.revision !== revision || current.frame.snapshotHash !== expectedHash) runtimeError('RUNTIME_STATE_CONFLICT', '执行状态已推进，请读取已保存位置。')
    const before = current.frame.state, after = snapshot.state
    if (before.phase === 'completed' || after.turn < before.turn || after.turn > before.turn + 1
      || after.nextOperationSequence < before.nextOperationSequence || after.nextOperationSequence > before.nextOperationSequence + 1
      || after.checkpointIndex < before.checkpointIndex || after.checkpointIndex > before.checkpointIndex + 1) runtimeError('RUNTIME_STATE_CONFLICT', '执行位置不能倒退、跳号或从已完成状态继续。')
    if (before.successfulToolSignatures.some(value => !after.successfulToolSignatures.includes(value))) runtimeError('RUNTIME_STATE_CONFLICT', '恢复不能清空已成功操作的重复保护。')
    if (before.stagnation && !after.stagnation) return runtimeError('RUNTIME_RECEIPT_INVALID', '不能丢弃已保存的停滞判定证明。')
    const budget = await readTaskBudgetInTransaction(tx, lease.taskRootId)
    if (after.checkpointIndex !== budget.budget.checkpointCount) runtimeError('RUNTIME_STATE_CONFLICT', '快照检查点必须对应已提交预算回执。')
    const turnLimit = taskTurnLimit(budget.policy, budget.budget.checkpointCount)
    if (turnLimit !== null && after.turn > turnLimit) runtimeError('RUNTIME_TURN_CHECKPOINT_REQUIRED', '已达到当前有效轮次限制。')
    if (after.pendingOperationId) {
      const operation = await tx.agentOperation.findUnique({ where: { id: after.pendingOperationId } })
      if (!operation || operation.taskRootId !== lease.taskRootId) runtimeError('RUNTIME_SCOPE_MISMATCH', '待执行操作不属于原任务。')
      const samePending = before.pendingOperationId === after.pendingOperationId
      if (after.nextOperationSequence !== before.nextOperationSequence + (samePending ? 0 : 1)
        || (!samePending && operation.operationKey !== `exec:${before.nextOperationSequence}`)) runtimeError('RUNTIME_STATE_CONFLICT', '操作身份必须由原执行序号确定。')
      if (after.turn !== before.turn + (!samePending && operation.kind === 'provider' ? 1 : 0)) runtimeError('RUNTIME_STATE_CONFLICT', '模型轮次必须对应新模型操作。')
    } else if (after.nextOperationSequence !== before.nextOperationSequence || after.turn !== before.turn) runtimeError('RUNTIME_STATE_CONFLICT', '不能没有操作就推进序号或轮次。')
    if (before.pendingOperationId && before.pendingOperationId !== after.pendingOperationId) {
      const operation = await tx.agentOperation.findUnique({ where: { id: before.pendingOperationId }, include: { effectReceipt: true } })
      if (!operation) runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原操作尚未确认，不能跳过后继续。')
      let deferredReview = false
      if (operation.status === 'prepared' && ['quality_analyze', 'continuity_validate'].includes(operation.action)) {
        const { missingReviewNotice, recordedMissingReview } = await import('./runtime-missing-review.js')
        const last = after.messages.at(-1)
        deferredReview = last?.role === 'tool' && last.content === missingReviewNotice
          && runtimeJsonHash({ ...before, phase: 'idle', pendingOperationId: null, messages: [...before.messages, last] }) === snapshot.hash
          && await recordedMissingReview(tx, operation, expectedHash, last.toolCallId)
      }
      let continued = false
      if (explicitModelRetry && interruptedAttempt && operation.taskRootId === lease.taskRootId && operation.action === 'workspaceAgent'
        && operation.kind === 'provider' && !operation.parentOperationId && ['dispatched', 'unknown'].includes(operation.status)) {
        const marker = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'model-continue:' + interruptedAttempt } })
        continued = (marker?.type === 'model.author_continued' || marker?.type === 'model.stream_continued') && marker.runId === lease.runId
          && marker.taskRootId === lease.taskRootId && marker.operationId === operation.id
      }
      if (!continued && !deferredReview && !['succeeded', 'failed', 'cancelled'].includes(operation.status)) runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原操作尚未确认，不能跳过后继续。')
      if (!operation.inputSnapshot || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原操作输入回执损坏。')
      if (operation.kind === 'provider' && operation.status === 'cancelled' && after.phase === 'idle'
        && runtimeJsonHash({ ...before, phase: 'idle', pendingOperationId: null }) === snapshot.hash) {
        if (explicitModelRetry) {
          const { canRetryUnsentModel } = await import('./runtime-model-failover.js')
          if (!await canRetryUnsentModel(tx, current, operation)) {
            return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原请求未派发的回执无法核对，暂不能重试。')
          }
        } else await assertUnsentPersonalizationRequest(tx, lease.taskRootId, operation.id)
      } else if (operation.kind === 'provider' && !continued) {
        const attempt = await tx.agentProviderAttempt.findFirst({ where: { operationId: operation.id, status: operation.status, dispatchedAt: { not: null } }, orderBy: { createdAt: 'desc' } })
        if (!attempt?.result || !attempt.resultHash || runtimeJsonHash(attempt.result) !== attempt.resultHash) runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '缺少原模型结果回执，不能跳过。')
      } else if (!continued && !deferredReview && (!operation.effectReceipt || runtimeJsonHash(operation.effectReceipt.result) !== operation.effectReceipt.resultHash)) runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '缺少原工具效果回执，不能跳过。')
    }
    await insertFrame(tx, lease, snapshot, current.frame)
    const updated = await tx.agentExecutionState.updateMany({ where: { taskRootId: lease.taskRootId, revision }, data: { revision: revision + 1 } })
    if (updated.count !== 1) runtimeError('RUNTIME_STATE_CONFLICT', '执行位置并发更新冲突。')
    return readFrame(tx, lease.taskRootId, revision + 1)
  }
}

/** Read-only recovery works while paused; it does not grant a lease or re-enable the task. */
export async function loadExecutionState(userId: string, runId: string) {
  const contentionScope = await readParentContentionScope(userId, runId)
  return runtimeTransaction(async tx => { const { root } = await lockRunRoot(tx, userId, runId); return readState(tx, root.id) }, { contentionScope })
}
