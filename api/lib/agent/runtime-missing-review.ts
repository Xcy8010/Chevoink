import { REVIEW_RETRY_DECISION } from '../../../shared/agent-interruption.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { runtimeJson, runtimeJsonHash, runtimeError, type RuntimeTx } from './runtime-common.js'
import { readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { withManuscriptRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readOriginalTaskRequest } from './original-request.js'
import { readCompletedWritingPresentation, readRecoveredChapterDelivery, readWritingScope } from './writing-scope.js'
import { readObservedBaseline } from './runtime-observed-baseline.js'
import { missingReviewDeliveryProof, permitsLimitedWritingContract, requiresCompletedReview, currentChapterWritingRequest, requiresInitialChapterRead } from './writing-delivery-limitations.js'
import { collectDurableToolEvidence } from './runtime-evidence.js'
import { readCurrentSavedTaskChapters, isChapterBodyWriter } from './saved-chapter-work.js'

type Subject = { userId: string; novelId: string; runId: string }
export const missingReviewNotice = '原检查已派发，结果尚未确认。保留原请求和用量记录。'
const inputSchema = z.object({ input: z.object({ novelId: z.string(), callId: z.string(),
  args: z.object({ compilationId: z.string().optional() }), work: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('check'), chapter: z.object({ id: z.string(), revision: z.number().int().positive() }),
      compiler: z.object({ id: z.string() }).nullable() }),
    z.object({ kind: z.literal('continuityReview'), chapterId: z.string(), revision: z.number().int().positive() }),
  ]) }) })
const independentReads = new Set(['chapter_read', 'chapter_list_summaries', 'plan_read', 'novel_get_context', 'read_file'])
type ProposedCall = { name: string; arguments: string }

async function independentCall(tx: RuntimeTx, lease: RunLeaseToken, subject: Subject, sourceRevision: number, reviewedChapterId: string, call: ProposedCall) {
  if (independentReads.has(call.name)) return true
  if (!['chapter_append', 'chapter_edit_range', 'chapter_write'].includes(call.name)) return false
  let args: unknown
  try { args = JSON.parse(call.arguments) } catch { return false }
  const input = z.object({ chapterId: z.string().min(1) }).safeParse(args)
  if (!input.success || input.data.chapterId === reviewedChapterId) return false
  const target = input.data.chapterId
  const scope = await readWritingScope(tx, subject)
  if (scope.writing?.kind !== 'bounded' || !scope.writing.targets.some(item =>
    (item.chapterId ?? scope.bindings?.targets.find(binding => binding.orderIndex === item.orderIndex)?.chapterId) === target)) return false
  const baseline = await readObservedBaseline(tx, lease.taskRootId, sourceRevision, { kind: 'chapter', id: target })
  if (baseline?.kind !== 'chapter') return false
  const chapter = await tx.chapter.findFirst({ where: { id: target, authorId: subject.userId, novelId: subject.novelId }, select: { revision: true } })
  return chapter?.revision === baseline.revision
}

export async function recordedMissingReview(tx: RuntimeTx, operation: { id: string; taskRootId: string; action: string; inputHash: string; inputSnapshot: unknown },
  sourceHash: string, callId: string) {
  const marker = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `missing-review:${operation.id}` } })
  const parsed = z.object({ sourceHash: z.literal(sourceHash), observation: z.object({ call: z.object({
    sourceId: z.literal(operation.id), callId: z.literal(callId), toolName: z.literal(operation.action) }),
    attemptId: z.string(), resultHash: z.string(), operationIds: z.tuple([z.literal(operation.id), z.string()]) }) }).safeParse(marker?.payload)
  if (!marker || marker.taskRootId !== operation.taskRootId || marker.operationId !== operation.id || marker.type !== 'writing.review.pending'
    || !parsed.success || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) return false
  const observed = parsed.data.observation
  const paid = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${observed.attemptId}:${observed.resultHash}` } })
  return paid?.taskRootId === operation.taskRootId && paid.type === 'provider.result.recorded' && paid.operationId === observed.operationIds[1]
    && runtimeJsonHash(paid.payload) === runtimeJsonHash({ attemptId: observed.attemptId, status: 'unknown', resultHash: observed.resultHash })
}

async function savedReviewChapter(tx: RuntimeTx, subject: Subject, original: Awaited<ReturnType<typeof readOriginalTaskRequest>>) {
  const delivery = await readRecoveredChapterDelivery(tx, subject)
  if (delivery && !requiresInitialChapterRead(original.prompt)) return delivery
  // Pre-binding current-chapter edits have no numbered target. The exact
  // original chapter and its independently verified saved artifact still do.
  if (!delivery && !currentChapterWritingRequest(original.prompt)) return null
  const run = await tx.agentRun.findFirst({ where: { id: original.sourceRunId, userId: subject.userId, novelId: subject.novelId }, select: { chapterId: true } })
  const saved = delivery ?? await readCompletedWritingPresentation(tx, subject)
  if (saved?.chapters.length !== 1 || saved.chapters[0].id !== run?.chapterId) return null
  if (requiresInitialChapterRead(original.prompt)) {
    const { frame } = await readExecutionStateInTransaction(tx, original.taskId)
    const evidence = await collectDurableToolEvidence(tx, original.taskId, frame.revision)
    let read = false
    for (const effect of evidence.effects) {
      if (effect.outcome !== 'succeeded' || (effect.action !== 'chapter_read' && !isChapterBodyWriter(effect.action))) continue
      const receipt = await tx.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: effect.operationId } })
      const parsed = z.object({ toolResult: z.object({ display: z.object({ chapterId: z.string(), kind: z.string() }),
        observedChapterRange: z.object({ start: z.number(), end: z.number() }).optional() }) }).safeParse(receipt.result)
      if (!parsed.success || parsed.data.toolResult.display.chapterId !== run.chapterId) continue
      if (isChapterBodyWriter(effect.action)) return read ? saved : null
      const range = parsed.data.toolResult.observedChapterRange
      read ||= parsed.data.toolResult.display.kind === 'chapterRef' && !!range && range.start === 0 && range.end > 0
    }
    return null
  }
  return saved
}


const requiresReview = (prompt: string | null, spec: z.infer<typeof taskSpecSchema>) =>
  [prompt ?? '', ...spec.goals, ...spec.hardConstraints.map(item => item.text)].some(requiresCompletedReview)
  || spec.expectedOutputs.some(item => item.required && item.kind === 'validation_report')

/** Only an observed unknown paid child of this exact review can be deferred.
 * A late successful child or a completed tool receipt goes to ordinary replay. */
async function originalReview(tx: RuntimeTx, rootId: string, novelId: string, id: string) {
  const op = await tx.agentOperation.findFirst({ where: { id, taskRootId: rootId, kind: 'tool', status: 'prepared',
    action: { in: ['quality_analyze', 'continuity_validate'] }, parentOperationId: null }, include: {
    effectReceipt: true, children: { include: { attempts: true } },
  } })
  if (!op || op.effectReceipt) return null
  const parsed = inputSchema.safeParse(op.inputSnapshot)
  if (!parsed.success || parsed.data.input.novelId !== novelId || runtimeJsonHash(op.inputSnapshot) !== op.inputHash) return null
  const { work, callId, args } = parsed.data.input
  const toolName = work.kind === 'check' ? 'quality_analyze' as const : 'continuity_validate' as const
  if (toolName !== op.action) return null
  const unresolved = op.children.filter(child => ['prepared', 'dispatched', 'unknown'].includes(child.status))
  if (unresolved.length !== 1) return null
  const [child] = unresolved, [attempt] = child.attempts
  if (child.kind !== 'provider' || child.status !== 'unknown' || child.originRunId !== op.originRunId
    || !child.action.startsWith(work.kind === 'check' ? 'quality_' : 'continuity_')
    || child.operationKey !== `aux:${op.id}:${child.action}` || runtimeJsonHash(child.inputSnapshot) !== child.inputHash
    || child.attempts.length !== 1 || !attempt.dispatchedAt || attempt.status !== 'unknown'
    || !attempt.requestSnapshot || runtimeJsonHash(attempt.requestSnapshot) !== attempt.requestHash
    || !attempt.resultHash || runtimeJsonHash(attempt.result) !== attempt.resultHash) return null
  const receipt = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
  if (receipt?.operationId !== child.id || receipt.type !== 'provider.result.recorded'
    || runtimeJsonHash(receipt.payload) !== runtimeJsonHash({ attemptId: attempt.id, status: 'unknown', resultHash: attempt.resultHash })) return null
  return { call: { compilationId: work.kind === 'check' ? work.compiler?.id ?? null : args.compilationId ?? null,
    chapterId: work.kind === 'check' ? work.chapter.id : work.chapterId, revision: work.kind === 'check' ? work.chapter.revision : work.revision,
    toolName, callId, sourceId: op.id }, operationIds: [op.id, child.id], attemptId: attempt.id, resultHash: attempt.resultHash }
}

/** Recheck the persisted operation identities, usage and current chapter for
 * both projection and finalization. Never confer an exemption on another root. */
export async function missingReviewEvidence(tx: RuntimeTx, subject: Subject) {
  const run = await tx.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId }, include: { taskRoot: true } })
  const root = run?.taskRoot
  if (!root) return null
  const events = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: root.id, type: 'writing.review.pending' }, orderBy: { sequence: 'asc' } })
  if (!events.length) return null
  const original = await readOriginalTaskRequest(tx, subject)
  if (original.taskId !== root.id || !await permitsLimitedWritingContract(tx, { spec: taskSpecSchema.parse(root.specSnapshot), prompt: original.prompt, root })) return null
  const delivery = await savedReviewChapter(tx, subject, original)
  if (!delivery) return null
  const calls = [], operationIds = [], attemptIds = []
  for (const event of events) {
    const review = event.operationId && await originalReview(tx, root.id, subject.novelId, event.operationId)
    const payload = z.object({ observation: z.unknown() }).safeParse(event.payload)
    if (!review || !payload.success || event.eventKey !== `missing-review:${event.operationId}` || runtimeJsonHash(review) !== runtimeJsonHash(payload.data.observation)) return null
    calls.push(review.call)
    operationIds.push(...review.operationIds)
    attemptIds.push(review.attemptId)
  }
  const proof = missingReviewDeliveryProof(subject, original, delivery, calls)
  return proof && { proof, operationIds, attemptIds }
}

export async function readDurableMissingReviewDelivery(tx: RuntimeTx, subject: Subject) {
  return (await missingReviewEvidence(tx, subject))?.proof ?? null
}

export function advanceMissingReview(lease: RunLeaseToken) {
  return withManuscriptRunLease(lease, async tx => {
    const { frame } = await readExecutionStateInTransaction(tx, lease.taskRootId)
    if (frame.state.phase !== 'awaiting_operation' || !frame.state.pendingOperationId) return null
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    const review = await originalReview(tx, root.id, root.novelId, frame.state.pendingOperationId)
    if (!review) return null
    const subject = { userId: lease.userId, novelId: root.novelId, runId: lease.runId }
    const original = await readOriginalTaskRequest(tx, subject)
    if (original.taskId !== root.id) return null
    const spec = taskSpecSchema.parse(root.specSnapshot)
    const mandatory = requiresReview(original.prompt, spec)
    const chapters = await readCurrentSavedTaskChapters(tx, subject)
    if (!chapters.some(item => item.id === review.call.chapterId && item.revision === review.call.revision)) return null
    const assistant = [...frame.state.messages].reverse().find(item => item.role !== 'tool')
    const remaining = assistant?.role === 'assistant' ? assistant.toolCalls?.filter(call => !frame.state.messages.some(message => message.role === 'tool' && message.toolCallId === call.id)) : undefined
    if (remaining?.[0]?.id !== review.call.callId || remaining[0].name !== review.call.toolName)
      return runtimeError('RUNTIME_RECEIPT_INVALID', '待确认的检查与原工具位置不一致。')
    if (mandatory && remaining.length === 1)
      return { kind: 'needs_attention' as const, authorInputRequired: true, frame, reason: REVIEW_RETRY_DECISION, pauseReason: 'review_retry_decision' as const }
    const nextCall = remaining[1]
    if (nextCall) {
      if (!await independentCall(tx, lease, subject, frame.revision, review.call.chapterId, nextCall)) return null
    } else if (!await permitsLimitedWritingContract(tx, { spec, prompt: original.prompt, root }) || !await savedReviewChapter(tx, subject, original)) return null
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: lease.runId, operationId: review.call.sourceId,
      type: 'writing.review.pending', eventKey: `missing-review:${review.call.sourceId}`, payload: runtimeJson({ observation: review, sourceHash: frame.snapshotHash }).value } })
    const next = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
      snapshot: { ...frame.state, phase: 'idle', pendingOperationId: null, messages: [...frame.state.messages,
        { role: 'tool', toolCallId: review.call.callId, content: missingReviewNotice }] } })
    return { kind: 'context' as const, frame: next }
  })
}

export async function pendingReviewBoundary(tx: RuntimeTx, lease: RunLeaseToken, sourceRevision: number, next?: ProposedCall) {
  const marker = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId, type: 'writing.review.pending' } })
  if (!marker?.operationId) return null
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
  const subject = { userId: lease.userId, novelId: root.novelId, runId: lease.runId }
  const review = await originalReview(tx, root.id, root.novelId, marker.operationId)
  if (!review) return { reason: '原检查记录已更新，需核对保存的结果。', pauseReason: 'review_receipt_pending' as const }
  if (next) return await independentCall(tx, lease, subject, sourceRevision, review.call.chapterId, next) ? null
    : { reason: '后续操作依赖尚未确认的检查，已保留正文和待执行步骤。', pauseReason: 'review_receipt_pending' as const }
  const original = await readOriginalTaskRequest(tx, subject)
  return original.taskId === root.id && requiresReview(original.prompt, taskSpecSchema.parse(root.specSnapshot))
    ? { reason: REVIEW_RETRY_DECISION, pauseReason: 'review_retry_decision' as const, authorInputRequired: true as const } : null
}
