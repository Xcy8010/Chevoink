import { DataAccessError } from '../prisma.js'
import { isTaskApprovalTool } from '../../../shared/agent-approval.js'
import { grantTaskTools, taskToolGrant } from './task-tool-grants.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { databaseNow, lockRunRoot, runtimeError, runtimeId, runtimeJson, runtimeTransaction, type RuntimeTx } from './runtime-common.js'
import { assertGoalRevisionFence, readGoalExecution } from './goal-fence.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { parseToolArgsTolerant } from './tool-argument-parser.js'
import { coerceToolArgumentEnvelope } from './tools/argument-coercion.js'
import type { AgentStreamEventBody } from '../../../shared/contracts/index.js'
import type { AgentExecutionOutbox } from '@prisma/client'
import { writingServiceManifestSchema } from './coordinated-writing-input.js'
import { readAuthorChangeSetObservation } from './runtime-changeset-author-confirmation.js'

const requestSchema = z.object({ version: z.literal(1), callId: z.string(), toolName: z.string(), sourceRevision: z.number().int().nonnegative(),
  sourceHash: z.string(), rawArguments: z.string(), args: z.unknown(), argsHash: z.string(), expiresAt: z.string().datetime(),
  taskEligible: z.literal(true).optional(), taskGrantId: z.string().optional(), writingServices: writingServiceManifestSchema.optional() }).strict()
const decisionSchema = z.object({ version: z.literal(1), requestId: z.string(), requestHash: z.string(), approved: z.boolean(), userId: z.string(), taskScope: z.literal(true).optional(), automaticGrantId: z.string().optional(), timedOut: z.literal(true).optional(), authorChangeSetReceipt: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict()
// Historical readers validate already saved facts without invoking the active
// reader below, whose timeout observation can create a new refusal event.
export { requestSchema as recordedToolApprovalRequestSchema, decisionSchema as recordedToolApprovalDecisionSchema }

function requestKey(rootId: string, sourceHash: string, callId: string) {
  return `approval:${rootId}:${runtimeJson({ sourceHash, callId }).hash}`
}

function displayedApprovalArgs(input: z.infer<typeof requestSchema>) {
  if (!input.writingServices) return input.args
  const names: Record<string, string> = { story_compiler_prepare: '准备本章', scene_task_build: '保存场景方案', chapter_write: '保存正文',
    chapter_append: '追加正文', chapter_edit_range: '修改指定正文', continuity_validate: '独立连续性复核', quality_analyze: '独立质量复核', chapter_bridge_commit: '提交本章承接状态' }
  return { 写入参数: input.args, 后续操作: [...new Set(input.writingServices.steps.flatMap(step => step.actions))].map(action => names[action] ?? action) }
}

/** Read-only projection from saved facts, including while a task is paused. */
export async function projectApprovalEvent(tx: RuntimeTx, source: AgentExecutionOutbox, userId: string): Promise<AgentStreamEventBody> {
  if (source.type === 'approval.requested') {
    const parsed = requestSchema.safeParse(source.payload)
    if (!parsed.success || source.eventKey !== requestKey(source.taskRootId, parsed.data.sourceHash, parsed.data.callId)
      || runtimeJson(parsed.data.args).hash !== parsed.data.argsHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '审批事件源损坏。')
    const committed = parsed.data.toolName === 'changeset_apply' && await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `approval-decision:${source.id}` } })
    const answer = committed && decisionSchema.safeParse(committed.payload)
    const authorApplied = !!(committed && answer && answer.success && committed.taskRootId === source.taskRootId
      && committed.type === 'approval.resolved' && answer.data.requestId === source.id && answer.data.approved
      && answer.data.userId === userId && answer.data.requestHash === runtimeJson(source.payload).hash && answer.data.authorChangeSetReceipt)
    return { type: 'permission.ask', approvalId: source.id, callId: parsed.data.callId, toolName: parsed.data.toolName,
      title: parsed.data.toolName, args: displayedApprovalArgs(parsed.data), expiresAt: parsed.data.expiresAt, allowAlways: Boolean(parsed.data.taskEligible), ...(parsed.data.taskGrantId ? { taskApproved: true as const } : {}), ...(authorApplied ? { authorApplied: true as const } : {}) }
  }
  const decision = decisionSchema.safeParse(source.payload)
  if (source.type !== 'approval.resolved' || !decision.success || decision.data.userId !== userId
    || (decision.data.approved && decision.data.timedOut) || source.eventKey !== `approval-decision:${decision.data.requestId}`) return runtimeError('RUNTIME_RECEIPT_INVALID', '审批决定事件源损坏。')
  const request = await tx.agentExecutionOutbox.findFirst({ where: { id: decision.data.requestId, taskRootId: source.taskRootId, type: 'approval.requested' } })
  if (!request || runtimeJson(request.payload).hash !== decision.data.requestHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '审批事件缺少原请求。')
  const event = await projectApprovalEvent(tx, request, userId)
  if (event.type !== 'permission.ask') return runtimeError('RUNTIME_RECEIPT_INVALID', '审批事件类型无效。')
  return { type: 'permission.resolved', approvalId: request.id, callId: event.callId, approved: decision.data.approved }
}

/** One non-blocking scheduler step. Returned events are projections of saved
 * identities; callers must deliver through the durable event publisher. */
export async function pollToolApproval(token: RunLeaseToken, input: { expectedRevision: number; expectedHash: string; callId: string }) {
  token = { ...token }; input = { ...input }
  return withRunLease(token, async tx => {
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    if (current.frame.revision !== input.expectedRevision || current.frame.snapshotHash !== input.expectedHash || current.frame.state.phase !== 'idle') runtimeError('RUNTIME_STATE_CONFLICT', '审批轮询不是当前执行位置。')
    let index = current.frame.state.messages.length - 1
    while (index >= 0 && current.frame.state.messages[index].role === 'tool') index--
    const assistant = current.frame.state.messages[index]
    const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(call => !current.frame.state.messages.slice(index + 1).some(message => message.role === 'tool' && message.toolCallId === call.id)) : undefined
    if (!call || call.id !== input.callId) return runtimeError('RUNTIME_STATE_CONFLICT', '审批轮询不是当前调用。')
    const outcome = await readToolApprovalOutcome(tx, token, input.expectedHash, call.id, call.name, call.arguments)
    if (!outcome) return runtimeError('RUNTIME_APPROVAL_REQUIRED', '尚未创建审批请求。')
    const event: AgentStreamEventBody = outcome.status === 'pending'
      ? { type: 'permission.ask', approvalId: outcome.request.id, callId: call.id, toolName: call.name, title: call.name,
        args: displayedApprovalArgs(outcome.requestData), allowAlways: Boolean(outcome.requestData.taskEligible), expiresAt: outcome.requestData.expiresAt }
      : { type: 'permission.resolved', approvalId: outcome.request.id, callId: call.id, approved: outcome.status === 'approved' }
    return { status: outcome.status, event, sourceEventId: outcome.decision?.id ?? outcome.request.id }
  })
}

/** Approval is not dependency admission. Missing/denied checks are closed by
 * the actual compiler adapter before dispatch; they cannot hide another real
 * ask grant or turn an already complete report into a new paid approval. */
export async function readCommitReviewApproval(tx: RuntimeTx, token: RunLeaseToken,
  subject: { userId: string; novelId: string; runId: string }, compilationId?: string) {
  const services = await import('./runtime-writing-service.js')
  const manifest = await services.requiredCommitReviewManifest(tx, subject, compilationId)
  const readiness = await (await import('./chapter-review-guard.js')).readChapterReviewReadiness(tx, subject, compilationId)
  const actions = readiness?.requiredTools.length ? manifest.steps.flatMap(step => step.actions) : ['chapter_bridge_commit']
  const confirmations: string[] = []
  for (const action of actions) {
    try { confirmations.push(...await services.readWritingServiceConfirmations(tx, token, [action])) }
    catch (error) { if (!(error instanceof DataAccessError) || error.code !== 'RUNTIME_EFFECT_NOT_AUTHORIZED') throw error }
  }
  return { manifest, confirmations }
}

/** Persists the exact call shown for approval; requesting is not execution. */
export async function requestToolApproval(token: RunLeaseToken, input: { expectedRevision: number; expectedHash: string; callId: string; timeoutMs: number; normalize: (raw: unknown) => unknown }) {
  token = { ...token }; input = { ...input }
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 86_400_000) runtimeError('RUNTIME_INPUT_INVALID', '审批期限无效。')
  return withRunLease(token, async tx => {
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    const frame = await readExecutionFrame(tx, token.taskRootId, input.expectedRevision)
    if (frame.snapshotHash !== input.expectedHash || frame.state.phase !== 'idle') runtimeError('RUNTIME_STATE_CONFLICT', '审批必须绑定原始执行位置。')
    let index = frame.state.messages.length - 1
    while (index >= 0 && frame.state.messages[index].role === 'tool') index--
    const assistant = frame.state.messages[index]
    const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(call => !frame.state.messages.slice(index + 1).some(message => message.role === 'tool' && message.toolCallId === call.id)) : undefined
    if (!call || call.id !== input.callId || call.incomplete) return runtimeError('RUNTIME_STATE_CONFLICT', '审批不是当前完整待执行调用。')
    const tooling = await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, token, current.configuration,
      (await import('../../../shared/contracts/task-spec-contracts.js')).taskSpecSchema.parse(current.originalSpec))
    const grant = tooling.toolAuthority.find(grant => grant.name === call.name)
    if (!grant || grant.permission === 'deny'
      || !tooling.tools.some(tool => tool.function.name === call.name)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '审批不能扩大实际工具权限。')
    const args = runtimeJson(input.normalize(coerceToolArgumentEnvelope(call.arguments ? parseToolArgsTolerant(call.arguments, false) : {})))
    const key = requestKey(token.taskRootId, frame.snapshotHash, call.id)
    const existing = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: key } })
    if (existing) {
      const parsed = requestSchema.safeParse(existing.payload)
      if (existing.taskRootId !== token.taskRootId || existing.type !== 'approval.requested' || !parsed.success
        || parsed.data.sourceHash !== frame.snapshotHash || parsed.data.sourceRevision !== frame.revision || parsed.data.callId !== call.id
        || parsed.data.toolName !== call.name || parsed.data.rawArguments !== call.arguments || parsed.data.argsHash !== args.hash
        || runtimeJson(parsed.data.args).hash !== args.hash
) runtimeError('RUNTIME_RECEIPT_INVALID', '原审批请求损坏或实际参数已变化。')
    }
    // A saved approval remains bound to its original exact payload, including
    // historical service details. New proposals use only the real tool policy.
    if (existing) return existing
    let writingServices: z.infer<typeof requestSchema>['writingServices']
    let serviceConfirmation = false
    if (call.name === 'chapter_bridge_commit') {
      const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
      const parsed = z.object({ compilationId: z.string().optional() }).parse(args.value)
      const review = await readCommitReviewApproval(tx, token, { userId: token.userId, novelId: root.novelId, runId: token.runId }, parsed.compilationId)
      writingServices = review.manifest
      serviceConfirmation = review.confirmations.length > 0
    }
    if ((await import('./personalization-operations.js')).PERSONALIZATION_WRITE_ACTIONS.includes(call.name)) {
      const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
      const { readPersonalizationWriteAdmission } = await import('./personalization-authority.js')
      const admission = await readPersonalizationWriteAdmission(tx, { ...token, sessionId: root.sessionId, novelId: root.novelId }, call.name, args.value)
      if (admission === 'reject') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '个性化操作缺少可核实的作者来源。')
      serviceConfirmation = admission === 'confirm'
    }
    if (grant.permission !== 'ask' && !grant.alwaysConfirm && !serviceConfirmation) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '原工具不需要本次确认。')
    if (current.frame.revision !== frame.revision) runtimeError('RUNTIME_STATE_CONFLICT', '不能为已经离开的执行位置新建审批。')
    const taskEligible = !grant.alwaysConfirm && !serviceConfirmation && !writingServices && isTaskApprovalTool(call.name)
    const taskGrantId = taskEligible ? await taskToolGrant(tx, token, call.name) : null
    const now = await databaseNow(tx)
    const request = await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: token.taskRootId, runId: token.runId,
      eventKey: key, type: 'approval.requested', payload: { version: 1, ...(taskEligible ? { taskEligible: true } : {}), ...(taskGrantId ? { taskGrantId } : {}), callId: call.id, toolName: call.name, sourceRevision: frame.revision,
        sourceHash: frame.snapshotHash, rawArguments: call.arguments, args: args.value, argsHash: args.hash, expiresAt: new Date(now.getTime() + input.timeoutMs).toISOString(), ...(writingServices ? { writingServices } : {}) } } })
    if (taskGrantId) await recordTaskApproval(tx, token, request, taskGrantId)
    if (!taskGrantId && call.name === 'changeset_apply') await acceptAuthorChangeSetConfirmation(tx, token, request)
    return request
  })
}

// Even a task grant produces a new decision for the exact normalized call.
async function recordTaskApproval(tx: RuntimeTx, actor: Pick<RunLeaseToken, 'taskRootId' | 'runId' | 'userId'>, request: AgentExecutionOutbox, automaticGrantId: string) {
  const { taskRootId, runId, userId } = actor
  await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId, runId,
    eventKey: 'approval-decision:' + request.id, type: 'approval.resolved',
    payload: { version: 1, requestId: request.id, requestHash: runtimeJson(request.payload).hash, approved: true, userId, taskScope: true, automaticGrantId } } })
}

// The executor holds the lease, has checked expiry and found no previous
// decision. A live author message may have granted this tool while waiting.
export async function acceptWaitingTaskGrant(tx: RuntimeTx, token: RunLeaseToken, request: AgentExecutionOutbox) {
  const parsed = requestSchema.parse(request.payload)
  if (!parsed.taskEligible || parsed.writingServices || request.taskRootId !== token.taskRootId
    || request.eventKey !== requestKey(token.taskRootId, parsed.sourceHash, parsed.callId)
    || runtimeJson(parsed.args).hash !== parsed.argsHash) return false
  const grantId = await taskToolGrant(tx, token, parsed.toolName)
  if (!grantId) return false
  const current = await readExecutionStateInTransaction(tx, token.taskRootId)
  if (current.frame.snapshotHash !== parsed.sourceHash || current.frame.revision !== parsed.sourceRevision || current.frame.state.phase !== 'idle') return false
  const tooling = await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, token, current.configuration,
    (await import('../../../shared/contracts/task-spec-contracts.js')).taskSpecSchema.parse(current.originalSpec), 'share')
  const policy = tooling.toolAuthority.find(grant => grant.name === parsed.toolName)
  if (!policy || policy.permission === 'deny' || policy.alwaysConfirm || (await databaseNow(tx)).getTime() >= Date.parse(parsed.expiresAt)) return false
  await recordTaskApproval(tx, token, request, grantId)
  return true
}

/** The direct dialog already committed this exact application. Record the
 * equivalent decision for the original call, without widening any grant. */
export async function acceptAuthorChangeSetConfirmation(tx: RuntimeTx, token: RunLeaseToken, request: AgentExecutionOutbox) {
  const parsed = requestSchema.parse(request.payload)
  if (parsed.toolName !== 'changeset_apply' || request.taskRootId !== token.taskRootId
    || request.eventKey !== requestKey(token.taskRootId, parsed.sourceHash, parsed.callId)
    || runtimeJson(parsed.args).hash !== parsed.argsHash) return null
  const current = await readExecutionStateInTransaction(tx, token.taskRootId)
  if (current.frame.snapshotHash !== parsed.sourceHash || current.frame.revision !== parsed.sourceRevision || current.frame.state.phase !== 'idle') return null
  const proof = await readAuthorChangeSetObservation(tx, token, parsed.sourceRevision, parsed.args)
  if (!proof || Date.parse(proof.confirmedAt) >= Date.parse(parsed.expiresAt)) return null
  return tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: token.taskRootId, runId: token.runId,
    eventKey: `approval-decision:${request.id}`, type: 'approval.resolved', payload: { version: 1, requestId: request.id,
      requestHash: runtimeJson(request.payload).hash, approved: true, userId: token.userId, authorChangeSetReceipt: proof.receiptHash } } })
}

/** Authenticated user decision, not a worker lease. Root/run lock serializes stop. */
export async function resolveDurableApproval(input: { userId: string; runId: string; requestId: string; callId: string; approved: boolean; alwaysAllow: boolean }) {
  input = { ...input }
  runtimeId(input.requestId)
  if (typeof input.callId !== 'string' || !input.callId || typeof input.approved !== 'boolean' || typeof input.alwaysAllow !== 'boolean') runtimeError('RUNTIME_INPUT_INVALID', '审批身份与决定字段不完整。')
  return runtimeTransaction(async tx => {
    const goal = await readGoalExecution(input.userId, input.runId, tx)
    if (goal) await assertGoalRevisionFence(tx, goal)
    const { run, root } = await lockRunRoot(tx, input.userId, input.runId)
    const request = await tx.agentExecutionOutbox.findFirst({ where: { id: input.requestId, taskRootId: root.id, type: 'approval.requested' } })
    const parsed = requestSchema.safeParse(request?.payload)
    if (!request || !parsed.success || parsed.data.callId !== input.callId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '审批请求不属于当前调用。')
    const payload = parsed.data
    if (input.alwaysAllow && (!input.approved || !payload.taskEligible || payload.writingServices))
      runtimeError('RUNTIME_APPROVAL_SCOPE_INVALID', '这次操作需要单独确认。')
    if (runtimeJson(payload.args).hash !== payload.argsHash) runtimeError('RUNTIME_RECEIPT_INVALID', '审批参数摘要不一致。')
    if (request.eventKey !== requestKey(root.id, payload.sourceHash, payload.callId)) runtimeError('RUNTIME_RECEIPT_INVALID', '审批请求身份不一致。')
    const requestHash = runtimeJson(request.payload).hash
    const decision = { version: 1, requestId: request.id, requestHash, approved: input.approved, userId: input.userId, ...(input.alwaysAllow ? { taskScope: true } : {}) }
    const old = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `approval-decision:${request.id}` } })
    if (old) {
      const recorded = decisionSchema.safeParse(old.payload)
      if (old.taskRootId === root.id && old.type === 'approval.resolved' && recorded.success && recorded.data.authorChangeSetReceipt
        && payload.toolName === 'changeset_apply' && recorded.data.approved && input.approved && !input.alwaysAllow
        && recorded.data.requestId === request.id && recorded.data.requestHash === requestHash && recorded.data.userId === input.userId) return { resolved: true }
      if (old.taskRootId !== root.id || old.type !== 'approval.resolved' || runtimeJson(old.payload).hash !== runtimeJson(decision).hash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '审批已有不同决定，不能覆盖。')
      return { resolved: true }
    }
    if (root.status !== 'active' || ['paused', 'cancelled', 'completed', 'failed'].includes(run.status)) runtimeError('RUNTIME_APPROVAL_NOT_PENDING', '任务已停止，不能新批准。')
    const current = await readExecutionStateInTransaction(tx, root.id)
    if (current.frame.revision !== payload.sourceRevision || current.frame.snapshotHash !== payload.sourceHash || current.frame.state.phase !== 'idle') runtimeError('RUNTIME_APPROVAL_NOT_PENDING', '当前任务已离开待审批位置。')
    if ((await databaseNow(tx)).getTime() >= Date.parse(payload.expiresAt)) runtimeError('RUNTIME_APPROVAL_EXPIRED', '审批已超时。')
    if (input.alwaysAllow) await grantTaskTools(tx, { taskRootId: root.id, runId: run.id, userId: input.userId }, [payload.toolName], 'button', request.id)
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: run.id, eventKey: `approval-decision:${request.id}`, type: 'approval.resolved', payload: decision } })
    return { resolved: true }
  })
}

/** Caller holds withRunLease; absence/denial never grants an effect. */
export async function assertToolApproval(tx: RuntimeTx, token: RunLeaseToken, sourceHash: string, callId: string, toolName: string, rawArguments: string, argsHash: string, mandatory = false) {
  const outcome = await readToolApprovalOutcome(tx, token, sourceHash, callId, toolName, rawArguments)
  if (!outcome || outcome.status === 'pending') return runtimeError('RUNTIME_APPROVAL_REQUIRED', '尚未收到明确审批。')
  if (mandatory && decisionSchema.parse(outcome.decision.payload).automaticGrantId)
    return runtimeError('RUNTIME_APPROVAL_REQUIRED', '当前权限要求单独确认此操作。')
  if (outcome.requestData.argsHash !== argsHash) runtimeError('RUNTIME_RECEIPT_INVALID', '审批不匹配实际参数。')
  if (outcome.status === 'expired') runtimeError('RUNTIME_APPROVAL_EXPIRED', '审批已超时。')
  if (outcome.status === 'denied') runtimeError('RUNTIME_APPROVAL_DENIED', '用户拒绝本次调用。')
}

/** The existing author decision must expressly cover the frozen whole service
 * manifest and this exact writer input. An ordinary writer-only approval is
 * never relabeled as independent review or commit authority. */
export async function assertWritingServiceApproval(tx: RuntimeTx, token: RunLeaseToken, input: {
  sourceHash: string; callId: string; toolName: string; rawArguments: string; argsHash: string; manifest: import('@prisma/client').Prisma.InputJsonValue
}) {
  await assertToolApproval(tx, token, input.sourceHash, input.callId, input.toolName, input.rawArguments, input.argsHash)
  const outcome = await readToolApprovalOutcome(tx, token, input.sourceHash, input.callId, input.toolName, input.rawArguments)
  if (!outcome?.requestData.writingServices || runtimeJson(outcome.requestData.writingServices).hash !== runtimeJson(input.manifest).hash) {
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原确认未明确覆盖此写入及完整复核、提交步骤，不能沿用普通写入确认。')
  }
}

/** A service-only confirmation can also be refused before the writer starts.
 * Authenticate the original marked manifest; an arbitrary ordinary allow-tool
 * request cannot become proof of a composite refusal. */
export async function readWritingServiceRefusal(tx: RuntimeTx, token: RunLeaseToken, input: {
  sourceHash: string; callId: string; toolName: string; rawArguments: string
}) {
  const outcome = await readToolApprovalOutcome(tx, token, input.sourceHash, input.callId, input.toolName, input.rawArguments)
  if (!outcome?.requestData.writingServices || !['denied', 'expired'].includes(outcome.status)) return null
  if (input.toolName === 'chapter_bridge_commit') {
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
    const args = z.object({ compilationId: z.string().optional() }).parse(outcome.requestData.args)
    const manifest = await (await import('./runtime-writing-service.js')).requiredCommitReviewManifest(tx,
      { userId: token.userId, novelId: root.novelId, runId: token.runId }, args.compilationId)
    if (runtimeJson(manifest).hash !== runtimeJson(outcome.requestData.writingServices).hash)
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原提交确认不匹配当前任务的必要检查。')
    return outcome
  }
  const { taskSpecSchema } = await import('../../../shared/contracts/task-spec-contracts.js')
  const { coordinatedWriterActions, coordinatedWritingManifest } = await import('./coordinated-writing-input.js')
  const current = await readExecutionStateInTransaction(tx, token.taskRootId)
  const spec = taskSpecSchema.parse(current.originalSpec)
  if (!spec.scope.writingCoordinationProtocol || !coordinatedWriterActions.some(action => action === input.toolName)) return null
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
  const request = await (await import('./original-request.js')).readOriginalTaskRequest(tx, { userId: token.userId, novelId: root.novelId, runId: token.runId })
  const writer = z.object({ chapterId: z.string().min(1), writing: z.unknown() }).parse(outcome.requestData.args)
  const manifest = coordinatedWritingManifest({ spec, prompt: request.prompt }, input.toolName, writer.chapterId, writer.writing, { frozenManifest: outcome.requestData.writingServices })
  if (runtimeJson(manifest).hash !== runtimeJson(outcome.requestData.writingServices).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '组合确认拒绝不匹配原写入步骤。')
  return outcome
}

/** Caller holds the lease/root lock. A timed-out refusal and its observation can
 * be committed in the same transaction; a concurrently approved decision wins
 * only if it was already committed before the original deadline. */
export async function readToolApprovalOutcome(tx: RuntimeTx, token: RunLeaseToken, sourceHash: string, callId: string, toolName: string, rawArguments: string) {
  const request = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: requestKey(token.taskRootId, sourceHash, callId) } })
  const parsed = requestSchema.safeParse(request?.payload)
  if (!request) return null
  if (!parsed.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '审批请求损坏。')
  if (request.taskRootId !== token.taskRootId || request.type !== 'approval.requested' || parsed.data.sourceHash !== sourceHash
    || parsed.data.callId !== callId || parsed.data.toolName !== toolName || parsed.data.rawArguments !== rawArguments
    || runtimeJson(parsed.data.args).hash !== parsed.data.argsHash) runtimeError('RUNTIME_RECEIPT_INVALID', '审批不匹配原调用或实际参数。')
  let decision = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `approval-decision:${request.id}` } })
  if (!decision && toolName === 'changeset_apply') decision = await acceptAuthorChangeSetConfirmation(tx, token, request)
  if (!decision && (await databaseNow(tx)).getTime() >= Date.parse(parsed.data.expiresAt)) {
    decision = await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: token.taskRootId, runId: token.runId,
      eventKey: `approval-decision:${request.id}`, type: 'approval.resolved', payload: { version: 1, requestId: request.id,
        requestHash: runtimeJson(request.payload).hash, approved: false, userId: token.userId, timedOut: true } } })
  }
  if (!decision) return { status: 'pending' as const, request, requestData: parsed.data, decision: null }
  const resolved = decisionSchema.safeParse(decision?.payload)
  if (!resolved.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '审批决定损坏。')
  if (decision.taskRootId !== token.taskRootId || decision.type !== 'approval.resolved' || resolved.data.requestId !== request.id
    || resolved.data.userId !== token.userId || resolved.data.requestHash !== runtimeJson(request.payload).hash) runtimeError('RUNTIME_RECEIPT_INVALID', '审批决定身份不一致。')
  if (resolved.data.automaticGrantId && (!resolved.data.approved || !parsed.data.taskEligible || parsed.data.writingServices
    || resolved.data.automaticGrantId !== await taskToolGrant(tx, token, toolName)))
    return runtimeError('RUNTIME_RECEIPT_INVALID', '当前任务的操作授权不匹配。')
  if (resolved.data.authorChangeSetReceipt && (toolName !== 'changeset_apply' || !resolved.data.approved || resolved.data.taskScope || resolved.data.automaticGrantId || resolved.data.timedOut))
    return runtimeError('RUNTIME_RECEIPT_INVALID', '全书修改确认不匹配原操作。')
  if (resolved.data.timedOut && resolved.data.approved) runtimeError('RUNTIME_RECEIPT_INVALID', '超时决定不能批准操作。')
  return { status: resolved.data.approved ? 'approved' as const : resolved.data.timedOut ? 'expired' as const : 'denied' as const,
    request, requestData: parsed.data, decision }
}
