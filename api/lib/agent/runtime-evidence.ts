import { observeSemanticTransition, observeRequiredResult, semanticReadIdentity, observeSemanticReadProgress, observeWritingWorkflowMilestone, writingWorkflowMilestoneSchema, chapterReviewProgressEvidenceSchema, observeChapterReviewProgress } from './semantic-progress.js'
import { taskSpecSchema } from '../../../shared/contracts/index.js'
import { readOriginalTaskRequest } from './original-request.js'
import { effectiveWritingTaskSpec } from './writing-scope.js'
import { z } from 'zod'
import { runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { verifyToolObservations } from './runtime-tool-observations.js'
import { hasReadFullToolOutput } from './runtime-observed-baseline.js'
import { durableProgressSchema } from './runtime-checkpoint.js'

const inputSchema = z.object({ input: z.object({ callId: z.string(), normalization: z.object({ sourceRevision: z.number().int().nonnegative() }) }) })
const resultSchema = z.object({ toolResult: z.object({ output: z.string(), summary: z.string(), outcome: z.literal('failed').optional(), semanticTransition: z.object({ targetId: z.string().min(1), beforeHash: z.string().regex(/^[a-f0-9]{64}$/), afterHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(), requiredResult: z.object({ targetId: z.string().min(1), contentHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
  workflowMilestone: writingWorkflowMilestoneSchema.optional(),
  reviewProgress: chapterReviewProgressEvidenceSchema.optional(),
  observedChapterRange: z.object({ targetId: z.string().min(1), contentHash: z.string().regex(/^[a-f0-9]{64}$/), start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).strict().refine(value => value.end >= value.start).optional(),
}).passthrough(), progress: z.unknown().optional() })
async function verifyEvidencePage(tx: RuntimeTx, taskRootId: string, revision: number, cursor: bigint | undefined, limit: number) {
  const events = await tx.agentExecutionOutbox.findMany({ where: { taskRootId, ...(cursor === undefined ? {} : { sequence: { gt: cursor } }), OR: [
    { type: 'effect.committed', operation: { kind: 'tool', status: 'succeeded' } },
    { type: 'tool.observation.recorded', operation: { kind: 'tool', action: 'chapter_bridge_commit', status: 'failed',
      children: { some: { kind: 'internal', action: { in: ['continuity_validate', 'quality_analyze'] }, status: 'succeeded' } } } },
  ] }, orderBy: { sequence: 'asc' }, take: limit, include: { operation: { include: { effectReceipt: true } } } })
  const candidates = events.flatMap(event => {
    const operation = event.operation!, receipt = operation.effectReceipt
    const input = inputSchema.safeParse(operation.inputSnapshot)
    const observedFailure = event.type === 'tool.observation.recorded'
    if (!input.success || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash || !receipt || runtimeJsonHash(receipt.result) !== receipt.resultHash
      || event.eventKey !== `${observedFailure ? 'observation' : 'effect'}:${operation.id}` || runtimeJsonHash(event.payload) !== runtimeJsonHash({ operationId: operation.id,
        ...(observedFailure ? { outcome: 'failed' } : {}), resultHash: receipt.resultHash })) return runtimeError('RUNTIME_RECEIPT_INVALID', '进展或完成审查的工具证据损坏。')
    const sourceRevision = input.data.input.normalization.sourceRevision
    if (sourceRevision + 2 > revision) return []
    const result = resultSchema.safeParse(receipt.result)
    if (!result.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '工具证据缺少完整结果。')
    return [{ event, operation, input, receipt, result, sourceRevision, observedFailure }]
  })
  const inline = await verifyToolObservations(tx, taskRootId, candidates.map(({ operation, input, receipt, result, sourceRevision }) => ({
    operationId: operation.id, action: operation.action, resultHash: receipt.resultHash,
    callId: input.data.input.callId, output: result.data.toolResult.output, sourceRevision,
  })))
  return { candidates, inline, next: events.length === limit ? events.at(-1)!.sequence : undefined }
}

// A cold worker can inherit hundreds of large snapshots. Verify them in
// short, fenced reads before the first effect. The effect's own transaction
// still checks current tuple versions, receipts, and the complete evidence set.
export async function warmToolEvidence(lease: RunLeaseToken, revision: number, signal: AbortSignal) {
  let cursor: bigint | undefined
  do {
    signal.throwIfAborted()
    const after = cursor
    cursor = await withRunLease(lease, async tx => {
      signal.throwIfAborted()
      return (await verifyEvidencePage(tx, lease.taskRootId, revision, after, 24)).next
    })
  } while (cursor !== undefined)
}

/** Receipt metadata is evidence only after its exact observation entered the
 * saved context. Repeated reads, bookkeeping and failed outcomes are not new
 * progress and cannot reset the task's stagnation ceiling. */
export async function collectDurableToolEvidence(tx: RuntimeTx, taskRootId: string, revision: number) {
  if (await tx.agentOperation.findFirst({ where: { taskRootId, kind: 'tool', status: 'succeeded', OR: [
    { effectReceipt: { is: null } }, { events: { none: { type: 'effect.committed' } } },
  ] }, select: { id: true } })) return runtimeError('RUNTIME_RECEIPT_INVALID', '已成功工具缺少效果回执或事件，不能从证据清单中静默遗漏。')
  let cursor: bigint | undefined
  let progressSequence = '0'
  const observations = new Set<string>()
  const effects: Array<{ operationId: string; action: string; resultHash: string; sequence: string; sourceRevision: number; outcome: 'succeeded' | 'failed'; summary: string }> = []
  for (;;) {
    const { candidates, inline, next } = await verifyEvidencePage(tx, taskRootId, revision, cursor, 100)
    for (const { event, operation, input, receipt, result, sourceRevision, observedFailure } of candidates) {
      const failed = observedFailure || result.data.toolResult.outcome === 'failed'
      effects.push({ operationId: operation.id, action: operation.action, resultHash: receipt.resultHash, sequence: String(event.sequence), sourceRevision,
        outcome: failed ? 'failed' : 'succeeded', summary: result.data.toolResult.summary })
      if (operation.action === 'chapter_bridge_commit') {
        const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: taskRootId } })
        const children = await tx.agentOperation.findMany({ where: { taskRootId, parentOperationId: operation.id, kind: 'internal',
          action: { in: ['continuity_validate', 'quality_analyze'] }, status: 'succeeded' }, include: { effectReceipt: true, events: true }, orderBy: { createdAt: 'asc' } })
        for (const child of children) {
          const effect = child.effectReceipt, saved = resultSchema.safeParse(effect?.result), committed = child.events.find(row => row.eventKey === `effect:${child.id}`)
          if (!effect || !saved.success || runtimeJsonHash(child.inputSnapshot) !== child.inputHash || runtimeJsonHash(effect.result) !== effect.resultHash
            || committed?.type !== 'effect.committed' || runtimeJsonHash(committed.payload) !== runtimeJsonHash({ operationId: child.id, resultHash: effect.resultHash }))
            return runtimeError('RUNTIME_RECEIPT_INVALID', '提交中的检查效果缺少真实原输入、回执或持久事件。')
          await (await import('./runtime-writing-service.js')).readHistoricalWritingServiceSource(tx,
            { userId: root.userId, runId: effect.runId, taskRootId }, { operationId: child.id, action: child.action, novelId: root.novelId, callId: input.data.input.callId })
          const progress = durableProgressSchema.safeParse(saved.data.progress)
          if (!progress.success || progress.data.kind !== 'content_revision' || progress.data.beforeHash === progress.data.afterHash) continue
          const display = z.object({ kind: z.literal('chapterDiff'), chapterId: z.string(), before: z.string(), after: z.string() }).safeParse(saved.data.toolResult.display)
          if (!display.success || display.data.chapterId !== progress.data.targetId || runtimeJsonHash({ content: display.data.before }) !== progress.data.beforeHash
            || runtimeJsonHash({ content: display.data.after }) !== progress.data.afterHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '检查改稿进度与真实正文效果不一致。')
          effects.push({ operationId: child.id, action: child.action, resultHash: effect.resultHash, sequence: String(event.sequence), sourceRevision,
            outcome: 'succeeded', summary: saved.data.toolResult.summary })
          if (observeSemanticTransition(observations, `content_revision:${progress.data.targetId}`, progress.data.beforeHash, progress.data.afterHash)) progressSequence = String(event.sequence)
        }
      }
      if (failed) {
        if (receipt.result && typeof receipt.result === 'object' && !Array.isArray(receipt.result) && receipt.result.writingCompletion !== undefined) {
          const progress = await (await import('./runtime-writing-service.js')).readCommittedWritingBodyProgress(tx, operation, receipt.result)
          if (observeSemanticTransition(observations, `${progress.kind}:${progress.targetId}`, progress.beforeHash, progress.afterHash)) progressSequence = String(event.sequence)
        }
        continue
      }
      if (operation.action === 'todo_write') continue
      const review = result.data.toolResult.reviewProgress
      if (review) {
        const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: taskRootId } })
        const original = await readOriginalTaskRequest(tx, { userId: root.userId, novelId: root.novelId, runId: receipt.runId })
        const spec = taskSpecSchema.safeParse(original.spec)
        if (operation.action !== 'continuity_validate' || !spec.success || review.taskId !== original.taskId || review.userId !== root.userId || review.novelId !== root.novelId
          || review.phases.some(phase => phase !== 'continuity' && phase !== 'terminal' && phase !== 'terminal_supported')) return runtimeError('RUNTIME_RECEIPT_INVALID', '检查进度不属于当前原始任务或实际检查阶段。')
        if (original.taskId === taskRootId && !original.parentRunId && observeChapterReviewProgress(observations, review, { userId: root.userId, novelId: root.novelId, expectedOriginalTaskId: original.taskId,
          taskSpec: await effectiveWritingTaskSpec(tx, { userId: root.userId, novelId: root.novelId, runId: receipt.runId }, spec.data) })) progressSequence = String(event.sequence)
      }
      const milestone = result.data.toolResult.workflowMilestone
      if (milestone) {
        const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: taskRootId } })
        const original = await readOriginalTaskRequest(tx, { userId: root.userId, novelId: root.novelId, runId: receipt.runId })
        const spec = taskSpecSchema.safeParse(original.spec)
        if (!spec.success || milestone.runId !== receipt.runId || milestone.userId !== root.userId || milestone.novelId !== root.novelId)
          return runtimeError('RUNTIME_RECEIPT_INVALID', '准备进度不属于当前原始任务。')
        if (original.taskId === taskRootId && !original.parentRunId && observeWritingWorkflowMilestone(observations, operation.action, milestone,
          { userId: root.userId, novelId: root.novelId, runId: receipt.runId,
            taskSpec: await effectiveWritingTaskSpec(tx, { userId: root.userId, novelId: root.novelId, runId: receipt.runId }, spec.data) })) progressSequence = String(event.sequence)
      }
      const progress = durableProgressSchema.safeParse(result.data.progress)
      if (progress.success && observeSemanticTransition(observations, `${progress.data.kind}:${operation.action === 'plan_save' ? 'plan' : progress.data.targetId}`, progress.data.beforeHash, progress.data.afterHash)) progressSequence = String(event.sequence)
      const transition = result.data.toolResult.semanticTransition
      if (transition && observeSemanticTransition(observations, `structure_revision:${transition.targetId}`, transition.beforeHash, transition.afterHash)) progressSequence = String(event.sequence)
      const required = result.data.toolResult.requiredResult
      if (operation.action === 'chapter_bridge_commit' && required && observeRequiredResult(observations, `chapter:${required.targetId}`, required.contentHash)) progressSequence = String(event.sequence)
      const identity = semanticReadIdentity(operation.action, result.data.toolResult.output)
      if (identity) {
        if (!inline.has(operation.id)
          && !await hasReadFullToolOutput(tx, taskRootId, revision, { operationId: operation.id, resultHash: receipt.resultHash, output: result.data.toolResult.output })) continue
        if (observeSemanticReadProgress(observations, operation.action, result.data.toolResult.output, result.data.toolResult.observedChapterRange)) progressSequence = String(event.sequence)
      }
    }
    if (next === undefined) break
    cursor = next
  }
  return { effects, progressSequence }
}
