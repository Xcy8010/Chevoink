import { effectiveProviderAttempts } from './runtime-operations.js'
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
import { missingReviewDeliveryProof, permitsLimitedWritingContract, requiresCompletedReview, currentChapterWritingRequest, precedingNumberedRead, requiresInitialChapterRead } from './writing-delivery-limitations.js'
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
const reviewDependencies = new Set(['continuity_validate', 'quality_analyze', 'chapter_bridge_commit'])
const independentReads = new Set(['chapter_read', 'chapter_list_summaries', 'plan_read', 'novel_get_context', 'read_file'])
type ProposedCall = { name: string; arguments: string }

async function independentCall(tx: RuntimeTx, lease: RunLeaseToken, subject: Subject, sourceRevision: number, review: { chapterId: string; compilationId: string | null; revision: number }, call: ProposedCall, mandatory: boolean) {
  if (independentReads.has(call.name)) return true
  // These tools use their normal original-task authorization and revision checks.
  if (review.compilationId === null && (['volume_create', 'chapter_create'].includes(call.name) || !mandatory && isChapterBodyWriter(call.name))) return true
  const writing = ['chapter_append', 'chapter_edit_range', 'chapter_write'].includes(call.name)
  const newReview = review.compilationId === null && ['continuity_validate', 'quality_analyze'].includes(call.name)
  if (!writing && !newReview) return false
  let args: unknown
  try { args = JSON.parse(call.arguments) } catch { return false }
  const input = z.object({ chapterId: z.string().min(1) }).safeParse(args)
  if (!input.success || !newReview && input.data.chapterId === review.chapterId) return false
  const target = input.data.chapterId
  const scope = await readWritingScope(tx, subject)
  if (scope.writing?.kind !== 'bounded' || !scope.writing.targets.some(item =>
    (item.chapterId ?? scope.bindings?.targets.find(binding => binding.orderIndex === item.orderIndex)?.chapterId) === target)) return false
  const baseline = await readObservedBaseline(tx, lease.taskRootId, sourceRevision, { kind: 'chapter', id: target })
  if (baseline?.kind !== 'chapter') return false
  const chapter = await tx.chapter.findFirst({ where: { id: target, authorId: subject.userId, novelId: subject.novelId }, select: { revision: true } })
  return chapter?.revision === baseline.revision && (!newReview || target !== review.chapterId || baseline.revision !== review.revision)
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
  const numberedRead = original.prompt ? precedingNumberedRead(original.prompt) : null
  if (saved?.chapters.length !== 1 || !numberedRead && saved.chapters[0].id !== run?.chapterId) return null
  if (requiresInitialChapterRead(original.prompt)) {
    const source = numberedRead && await tx.chapter.findFirst({ where: {
      novelId: subject.novelId, authorId: subject.userId, orderIndex: numberedRead.orderIndex, status: { not: 'archived' },
    }, select: { id: true, revision: true } })
    if (numberedRead && !source) return null
    const { frame } = await readExecutionStateInTransaction(tx, original.taskId)
    const evidence = await collectDurableToolEvidence(tx, original.taskId, frame.revision)
    let read = false
    for (const effect of evidence.effects) {
      if (effect.outcome !== 'succeeded' || (effect.action !== 'chapter_read' && !isChapterBodyWriter(effect.action))) continue
      const receipt = await tx.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: effect.operationId } })
      const parsed = z.object({ toolResult: z.object({ display: z.object({ chapterId: z.string(), kind: z.string(), revision: z.number().optional() }),
        observedChapterRange: z.object({ start: z.number(), end: z.number() }).optional() }) }).safeParse(receipt.result)
      if (!parsed.success) continue
      const { display, observedChapterRange: range } = parsed.data.toolResult
      if (isChapterBodyWriter(effect.action) && display.chapterId === saved.chapters[0].id) return read ? saved : null
      const sourceMatches = source ? display.chapterId === source.id && display.revision === source.revision : display.chapterId === run?.chapterId
      read ||= sourceMatches && display.kind === 'chapterRef' && !!range && range.start === 0 && range.end > 0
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
    effectReceipt: true, children: { include: { attempts: { include: { usageReceipt: true } }, events: true } },
  } })
  if (!op || op.effectReceipt) return null
  const parsed = inputSchema.safeParse(op.inputSnapshot)
  if (!parsed.success || parsed.data.input.novelId !== novelId || runtimeJsonHash(op.inputSnapshot) !== op.inputHash) return null
  const { work, callId, args } = parsed.data.input
  const toolName = work.kind === 'check' ? 'quality_analyze' as const : 'continuity_validate' as const
  if (toolName !== op.action) return null
  const unresolved = op.children.filter(child => ['prepared', 'dispatched', 'unknown'].includes(child.status))
  if (unresolved.length !== 1) return null
  const [child] = unresolved, attempts = effectiveProviderAttempts(child.attempts, child.events, child.taskRootId), [attempt] = attempts
  if (child.kind !== 'provider' || child.status !== 'unknown' || child.originRunId !== op.originRunId
    || !child.action.startsWith(work.kind === 'check' ? 'quality_' : 'continuity_')
    || child.operationKey !== `aux:${op.id}:${child.action}` || runtimeJsonHash(child.inputSnapshot) !== child.inputHash
    || attempts.length !== 1 || !attempt.dispatchedAt || attempt.status !== 'unknown'
    || !attempt.requestSnapshot || runtimeJsonHash(attempt.requestSnapshot) !== attempt.requestHash
    || !attempt.resultHash || runtimeJsonHash(attempt.result) !== attempt.resultHash) return null
  const receipt = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
  if (receipt?.operationId !== child.id || receipt.type !== 'provider.result.recorded'
    || runtimeJsonHash(receipt.payload) !== runtimeJsonHash({ attemptId: attempt.id, status: 'unknown', resultHash: attempt.resultHash })) return null
  return { call: { compilationId: work.kind === 'check' ? work.compiler?.id ?? null : args.compilationId ?? null,
    chapterId: work.kind === 'check' ? work.chapter.id : work.chapterId, revision: work.kind === 'check' ? work.chapter.revision : work.revision,
    toolName, callId, sourceId: op.id }, operationIds: [op.id, child.id], attemptId: attempt.id, resultHash: attempt.resultHash }
}

/** The detached tool's slot is already in immutable history. Keep its
 * original limited-delivery observation, even after the same attempt settles. */
async function settledDeferredReview(tx: RuntimeTx, rootId: string, novelId: string, marker: { operationId: string | null; payload: unknown }) {
  const saved = z.object({ sourceHash: z.string(), observation: z.object({
    call: z.object({ compilationId: z.string().nullable(), chapterId: z.string(), revision: z.number(),
      toolName: z.enum(['continuity_validate', 'quality_analyze']), callId: z.string(), sourceId: z.string() }),
    operationIds: z.tuple([z.string(), z.string()]), attemptId: z.string(), resultHash: z.string(),
  }) }).safeParse(marker.payload)
  if (!saved.success || saved.data.observation.call.sourceId !== marker.operationId) return null
  const { observation, sourceHash } = saved.data
  const operation = await tx.agentOperation.findFirst({ where: { id: observation.call.sourceId, taskRootId: rootId, kind: 'tool' } })
  const input = inputSchema.safeParse(operation?.inputSnapshot)
  if (!operation || !input.success || input.data.input.novelId !== novelId
    || !await recordedMissingReview(tx, operation, sourceHash, observation.call.callId)) return null
  const attempt = await tx.agentProviderAttempt.findFirst({ where: { id: observation.attemptId, status: 'succeeded',
    operation: { id: observation.operationIds[1], taskRootId: rootId, parentOperationId: operation.id, status: 'succeeded' },
  }, include: { usageReceipt: true } })
  if (!attempt?.resultHash || runtimeJsonHash(attempt.result) !== attempt.resultHash || attempt.usageReceipt?.settlementStatus !== 'settled') return null
  const result = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
  return result?.taskRootId === rootId && result.operationId === attempt.operationId && result.type === 'provider.result.recorded'
    && runtimeJsonHash(result.payload) === runtimeJsonHash({ attemptId: attempt.id, status: 'succeeded', resultHash: attempt.resultHash }) ? observation : null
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
    const pending = event.operationId ? await originalReview(tx, root.id, subject.novelId, event.operationId) : null
    const review = pending ?? await settledDeferredReview(tx, root.id, subject.novelId, event)
    const payload = z.object({ observation: z.unknown() }).safeParse(event.payload)
    if (!review || !payload.success || event.eventKey !== `missing-review:${event.operationId}` || runtimeJsonHash(review) !== runtimeJsonHash(payload.data.observation)) return null
    calls.push(review.call)
    operationIds.push(...review.operationIds)
    if (pending) attemptIds.push(pending.attemptId)
  }
  const proof = missingReviewDeliveryProof(subject, original, delivery, calls, attemptIds.length < calls.length)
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
    const standaloneWriting = review.call.compilationId === null && ['write', 'revise'].includes(spec.intent)
    if (!standaloneWriting && !(await readCurrentSavedTaskChapters(tx, subject)).some(item => item.id === review.call.chapterId && item.revision === review.call.revision)) return null
    const assistant = [...frame.state.messages].reverse().find(item => item.role !== 'tool')
    const remaining = assistant?.role === 'assistant' ? assistant.toolCalls?.filter(call => !frame.state.messages.some(message => message.role === 'tool' && message.toolCallId === call.id)) : undefined
    if (remaining?.[0]?.id !== review.call.callId || remaining[0].name !== review.call.toolName)
      return runtimeError('RUNTIME_RECEIPT_INVALID', '待确认的检查与原工具位置不一致。')
    if (mandatory && remaining.length === 1)
      return { kind: 'needs_attention' as const, authorInputRequired: true, frame, reason: REVIEW_RETRY_DECISION, pauseReason: 'review_retry_decision' as const }
    const nextCall = remaining[1]
    if (nextCall) {
      let independent = false
      for (const candidate of remaining.slice(1)) {
        if (await independentCall(tx, lease, subject, frame.revision, review.call, candidate, mandatory)) {
          independent = true
          break
        }
        if (!standaloneWriting || !reviewDependencies.has(candidate.name)) break
      }
      if (!independent) return null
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
  const pending = await originalReview(tx, root.id, root.novelId, marker.operationId)
  const review = pending ?? await settledDeferredReview(tx, root.id, root.novelId, marker)
  if (!review) return { reason: '原检查记录已更新，需核对保存的结果。', pauseReason: 'review_receipt_pending' as const }
  const original = await readOriginalTaskRequest(tx, subject)
  const spec = taskSpecSchema.parse(root.specSnapshot)
  const mandatory = original.taskId === root.id && requiresReview(original.prompt, spec)
  if (next) {
    if (await independentCall(tx, lease, subject, sourceRevision, review.call, next, mandatory)) return null
    const reason = '后续操作依赖尚未确认的检查，已保留正文和待执行步骤。'
    if (review.call.compilationId === null && reviewDependencies.has(next.name)) return { deferProposal: reason } as const
    if (!pending && !mandatory) return null
    return { reason, pauseReason: 'review_receipt_pending' as const }
  }
  return mandatory ? { reason: REVIEW_RETRY_DECISION, pauseReason: 'review_retry_decision' as const, authorInputRequired: true as const } : null
}
