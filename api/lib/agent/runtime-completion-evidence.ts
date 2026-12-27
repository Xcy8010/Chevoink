import { unfinishedBatch } from './write-batch-progress.js'
import { isBodyWriteAction } from './chapter-write-target.js'
import { chapterReviewWorkflowEnabled } from './chapter-review-rollout.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { readChapterReviewReadiness } from './chapter-review-guard.js'
import { projectCurrentReviewNextStep, currentReviewNextStepGuidance } from './review-dispatch.js'
import { countReportChineseCharacters } from '../../../shared/agent-output.js'
import { runtimeError, runtimeJson, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withManuscriptRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { readTaskBudgetInTransaction } from './runtime-budget.js'
import { collectDurableToolEvidence } from './runtime-evidence.js'
import { readDurableTodoItems } from './tools/durable-todo.js'
import { evaluateTaskPostconditions } from './runtime-postconditions.js'
import { collectDurableDeliverables } from './runtime-deliverables.js'
import { collectDurableMemoryWork } from './runtime-memory.js'
import { readCompletedWritingDelivery, readCompletedWritingPresentation, effectiveWritingTaskSpec, requiresCompletedWritingPresentation } from './writing-scope.js'
import { readOriginalTaskRequest } from './original-request.js'
import { missingReviewEvidence } from './runtime-missing-review.js'
import { durableQuestionContent, durableQuestionSchema, questionCancellationReceiptSchema } from './runtime-question.js'
import { readLimitedWritingDelivery, limitedReviewDependency, verifyRunLimitedWritingOutcome, permitsLimitedWritingContract } from './writing-delivery-limitations.js'
import { z } from 'zod'

/** Review input, NOT a completion certificate. The goal/output/postcondition
 * obligations remain explicit and unverified until their domain checks run.
 * Same-book legacy tasks never enter this root's completion obligations. */
export async function collectDurableCompletionEvidence(token: RunLeaseToken, cursor: { expectedRevision: number; expectedHash: string }) {
  const lease = { ...token }, expected = { ...cursor }
  return withManuscriptRunLease(lease, tx => collectCompletionEvidenceInTransaction(tx, lease, expected), { timeoutMs: 20_000 })
}

/** Caller owns the current lease transaction. A limited delivery records the
 * exact outstanding review and usage IDs independently of completion blockers. */
export async function collectCompletionEvidenceInTransaction(tx: RuntimeTx, lease: RunLeaseToken,
  expected: { expectedRevision: number; expectedHash: string }) {
    const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const frame = state.frame, last = frame.state.messages.at(-1)
    if (frame.revision !== expected.expectedRevision || frame.snapshotHash !== expected.expectedHash || frame.state.phase !== 'idle'
      || last?.role !== 'assistant' || last.toolCalls?.length) return runtimeError('RUNTIME_STATE_CONFLICT', '完成审查必须绑定当前已保存的候选答复。')
    const frozenSpec = taskSpecSchema.parse(state.originalSpec)
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    const spec = frozenSpec.scope.agentWritingProtocol === 1 && !lease.parent ? await effectiveWritingTaskSpec(tx,
      { userId: lease.userId, novelId: root.novelId, runId: lease.runId }, frozenSpec) : frozenSpec
    const evidence = await collectDurableToolEvidence(tx, root.id, frame.revision)
    const deliverables = await collectDurableDeliverables(tx, root, evidence.effects)
    const memoryWork = await collectDurableMemoryWork(tx, root, evidence.effects)
    const localCompletion = last.localCompletion
    const closedQuestion = localCompletion?.kind === 'question_timeout' || localCompletion?.kind === 'question_cancelled'
      || localCompletion?.kind === 'question_unanswered' ? localCompletion : null
    if (closedQuestion) {
      const source = await readExecutionFrame(tx, root.id, frame.revision - 1)
      const receipt = await tx.agentEffectReceipt.findUnique({ where: { operationId: closedQuestion.operationId }, include: { operation: true } })
      const cancelled = closedQuestion.kind !== 'question_timeout'
      const flag = cancelled ? 'questionCancelled' : 'questionTimedOut'
      const result = z.object({ toolResult: z.object({ [flag]: z.literal(true), questionCancellationVersion: z.literal(2).optional() }) }).safeParse(receipt?.result)
      if (source.state.pendingOperationId !== receipt?.operationId || !receipt || receipt.operation.taskRootId !== root.id
        || receipt.operation.action !== 'ask_user' || receipt.operation.status !== 'succeeded'
        || runtimeJsonHash(receipt.result) !== receipt.resultHash
        || !result.success || (result.data.toolResult.questionCancellationVersion === 2) !== (closedQuestion.kind === 'question_unanswered')) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '提问收尾缺少原回执。')
      }
      if (cancelled) {
        const request = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `question:${receipt.operationId}` } })
        const prompt = durableQuestionSchema.safeParse(request?.payload)
        const original = z.object({ input: z.object({ callId: z.string(), args: z.unknown() }) }).safeParse(receipt.operation.inputSnapshot)
        if (!request || request.type !== 'question.requested' || request.taskRootId !== root.id || request.operationId !== receipt.operationId
          || !prompt.success || prompt.data.operationId !== receipt.operationId || !original.success
          || original.data.input.callId !== prompt.data.callId || runtimeJsonHash(receipt.operation.inputSnapshot) !== receipt.operation.inputHash
          || runtimeJsonHash(original.data.input.args) !== runtimeJsonHash(durableQuestionContent.parse(prompt.data))) {
          return runtimeError('RUNTIME_RECEIPT_INVALID', '提问取消缺少原工具请求。')
        }
        const response = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `question-answer:${request.id}` } })
        const decision = questionCancellationReceiptSchema.safeParse(response?.payload)
        if (!response || response.type !== 'question.cancelled' || response.taskRootId !== root.id || response.operationId !== receipt.operationId
          || !decision.success || decision.data.requestId !== request.id || decision.data.userId !== lease.userId
          || decision.data.requestHash !== runtimeJsonHash(request.payload)) return runtimeError('RUNTIME_RECEIPT_INVALID', '提问取消缺少作者的原决定。')
      }
    }
    const postconditionChecks = (await evaluateTaskPostconditions(tx, root, lease.runId)).map(check =>
      closedQuestion && check.code === 'NOVEL_METADATA_INITIALIZED' && check.status === 'failed'
        ? { ...check, status: 'deferred', deferredBy: closedQuestion.kind } : check)
    const todos = await readDurableTodoItems(tx, root.id, frame.revision)
    const writingDelivery = await (spec.scope.agentWritingBinding ? readCompletedWritingPresentation : readCompletedWritingDelivery)(tx,
      { userId: lease.userId, novelId: root.novelId, runId: lease.runId })
    const missing = await missingReviewEvidence(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId })
    const limitedWritingDelivery = missing?.proof ?? (writingDelivery ? null : await readLimitedWritingDelivery(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId }))
    // An explicitly bound writing request cannot finish on a prose promise or
    // a read-only result. Use the same current chapter and receipt checks as
    // writing delivery, even when the author did not ask to display the body.
    const boundDevice = spec.scope.deviceToolWindowProtocol === 1
      && spec.scope.writingActions?.operations.some(operation => operation.resolution === 'bound')
    const boundWriting = !lease.parent && spec.scope.agentWritingProtocol === 1 && !!spec.scope.agentWritingBinding
    const missingChapterDelivery = (boundDevice || boundWriting) && !closedQuestion
      && requiresCompletedWritingPresentation(spec) && !writingDelivery && !limitedWritingDelivery
      && !await readCompletedWritingPresentation(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId })
    const budget = await readTaskBudgetInTransaction(tx, root.id)
    const compilations = await tx.storyCompilation.findMany({ where: { userId: lease.userId, novelId: root.novelId, run: { taskRootId: root.id } },
      select: { id: true, chapterId: true, status: true, stage: true, bridge: { select: { targetRevision: true, committedAt: true } }, chapter: { select: { revision: true } } }, orderBy: { id: 'asc' } })
    const pendingOperations = await tx.agentOperation.findMany({ where: { taskRootId: root.id, status: { in: ['prepared', 'dispatched', 'unknown'] } }, select: { id: true, action: true, status: true }, orderBy: { id: 'asc' } })
    const failedOperations = await tx.agentOperation.findMany({ where: { taskRootId: root.id, status: 'failed' }, select: { id: true, action: true }, orderBy: { id: 'asc' } })
    // Failed operations are recorded separately from committed tool effects.
    // A revision conflict with no saved draft cannot substantiate a delivery.
    const failedDraft = !lease.parent && !closedQuestion && spec.scope.authorEffects?.manuscript
      && spec.intent === 'write' && !writingDelivery && !limitedWritingDelivery
      && failedOperations.some(op => isBodyWriteAction(op.action))
      && !evidence.effects.some(effect => effect.outcome === 'succeeded' && isBodyWriteAction(effect.action))
    const subtasks = await tx.agentSubtaskRun.findMany({ where: { userId: lease.userId, novelId: root.novelId, parentRun: { taskRootId: root.id } }, select: { id: true, status: true }, orderBy: { id: 'asc' } })
    const children = await tx.agentChildExecutionGrant.findMany({ where: { parentRootId: root.id }, include: { childRun: true } })
    const original = children.length ? await readOriginalTaskRequest(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId }) : null
    const permitsLimitedChild = original?.taskId === root.id
      && await permitsLimitedWritingContract(tx, { spec, prompt: original.prompt, root })
    const limitedChildren = []
    for (const child of children) {
      const proof = await verifyRunLimitedWritingOutcome(tx, { userId: lease.userId, novelId: root.novelId, runId: child.childRunId })
      // A permitted child limitation still requires the parent's own current
      // delivery proof; otherwise ordinary completion would discard it.
      if (proof && (!permitsLimitedChild || (!writingDelivery && !limitedWritingDelivery))) limitedChildren.push(child)
    }
    const reportLengthChecks = spec.expectedOutputs.filter(output => output.required && output.minimumChineseCharacters !== undefined)
      .map(output => ({ description: output.description, required: output.minimumChineseCharacters!,
        actual: output.kind === 'text' || output.kind === 'validation_report' ? countReportChineseCharacters(last.content ?? '') : null }))
    const batch = unfinishedBatch(frame.state.writeBatches)
    const outstanding = [
      ...(!closedQuestion && batch ? [{ code: 'unfinished_write_batch', reference: batch.target }] : []),
      ...(!closedQuestion && frame.state.replacementDraft ? [{ code: 'unfinished_replacement', reference: frame.state.replacementDraft.target }] : []),
      ...(missingChapterDelivery || failedDraft ? [{ code: 'chapter_delivery_unverified', reference: root.id }] : []),
      ...reportLengthChecks.filter(check => check.actual === null || check.actual < check.required)
        .map(check => ({ code: 'report_length_unmet', reference: check.description })),
      ...memoryWork.filter(item => !item.completed).map(item => ({ code: 'unresolved_memory_job', reference: item.job.id })),
      ...deliverables.filter(item => item.status === 'missing' || item.status === 'changed').map(item => ({ code: `deliverable_${item.status}`, reference: item.id })),
      ...postconditionChecks.filter(item => item.severity === 'error' && item.status !== 'passed' && item.status !== 'deferred').map(item => ({ code: `postcondition_${item.status}`, reference: item.code })),
      ...todos.filter(item => !(limitedWritingDelivery && limitedReviewDependency(item.content))
        && (item.status === 'pending' || item.status === 'in_progress')).map(item => ({ code: 'unfinished_todo', reference: runtimeJsonHash({ content: item.content }) })),
      ...pendingOperations.filter(item => !budget.continuedOperations.includes(item.id) && !budget.pendingRefundedCovers.includes(item.id) && !missing?.operationIds.includes(item.id) && !budget.pendingOptionalSummaries.some(summary => summary.operationId === item.id)).map(item => ({ code: 'unresolved_operation', reference: item.id })),
      ...subtasks.filter(item => !['completed', 'cancelled'].includes(item.status)).map(item => ({ code: 'unresolved_subtask', reference: item.id })),
      ...limitedChildren.map(item => ({ code: 'limited_child_delivery', reference: item.childRunId })),
      ...(budget.unresolvedAttempts !== BigInt((missing?.attemptIds.length ?? 0) + budget.pendingOptionalSummaries.length + budget.pendingAuthorRetries + budget.continuedOperations.length + budget.pendingRefundedCovers.length) ? [{ code: 'unresolved_usage', reference: root.id }] : []),
    ]
    // Ending the conversation defers known unfinished work without marking
    // any output or todo complete. Unknown effects and child fences stay live.
    const deferred = closedQuestion ? outstanding.filter(item => ['report_length_unmet', 'deliverable_missing', 'deliverable_changed',
      'postcondition_failed', 'unfinished_todo'].includes(item.code)) : []
    const blockers = outstanding.filter(item => !deferred.includes(item))
    const observations = []
    // Shared current facts do not upgrade an old durable continuation protocol.
    // Only roots admitted with the sidecar marker add these capability gates;
    // legacy reads and their real terminal checks use the shared projection.
    if (spec.scope.reviewProtocol === 1) for (const item of blockers.filter(item => item.code === 'uncommitted_compilation')) {
      const review = await readChapterReviewReadiness(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId }, item.reference)
      const next = review && projectCurrentReviewNextStep(review)
      if (next) observations.push({ compilationId: next.compilationId, chapterId: next.chapterId, revision: next.revision,
        state: next.state, requiredToolNames: next.requiredTools.map(tool => tool.name), selectionOnly: next.selectionOnly,
        facts: next, content: currentReviewNextStepGuidance(next, chapterReviewWorkflowEnabled(spec)) })
    }
    const reviewObservation = observations.length ? { version: 1, observations, fingerprint: runtimeJsonHash(observations) } : null
    const snapshot = runtimeJson({ version: 1, taskRootId: root.id, inputHash: root.inputHash, sourceRevision: frame.revision, sourceHash: frame.snapshotHash,
      candidateHash: runtimeJsonHash({ content: last.content, reasoning: last.reasoning ?? null }),
      originalRequest: root.requestSnapshot,
      obligations: { goals: spec.goals, expectedOutputs: spec.expectedOutputs, postconditions: spec.postconditions, hardConstraints: spec.hardConstraints },
      verification: 'required', postconditionChecks, reportLengthChecks, deliverables, blockers, effects: evidence.effects, failedOperations, todos,
      ...(closedQuestion ? { terminalReason: closedQuestion.kind, deferredBlockers: deferred } : {}),
      ...(reviewObservation ? { reviewObservation } : {}),
      ...(limitedWritingDelivery ? { limitedWritingDelivery } : {}),
      ...(missing ? { pendingReviewOperations: missing.operationIds, pendingReviewUsage: missing.attemptIds } : {}),
      ...(budget.continuedOperations.length ? { pendingModelUsage: budget.continuedOperations } : {}),
      ...(budget.pendingOptionalSummaries.length ? { pendingOptionalSummaries: budget.pendingOptionalSummaries } : {}),
      ...(budget.pendingRefundedCovers.length ? { pendingRefundedCovers: budget.pendingRefundedCovers } : {}),
      memoryJobs: memoryWork.map(item => ({ id: item.job.id, sourceOperationId: item.source.operationId, chapterId: item.job.chapterId,
        chapterRevision: item.job.chapterRevision, verified: item.completed })),
      compilations: compilations.map(item => ({ id: item.id, chapterId: item.chapterId, status: item.status, stage: item.stage, currentRevision: item.chapter?.revision ?? null, committedRevision: item.bridge?.targetRevision ?? null })),
      budget: { usedTokens: String(budget.usedTokens), unresolvedAttempts: String(budget.unresolvedAttempts), deadlineExceeded: budget.deadlineExceeded } })
    return { snapshot: snapshot.value, snapshotHash: snapshot.hash }
}
