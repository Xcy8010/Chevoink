import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { taskSpecSchema, type TaskSpec } from '../../../shared/contracts/task-spec-contracts.js'
import { DataAccessError } from '../prisma.js'
import { originalTaskRunIds, readOriginalTaskRequest } from './original-request.js'
import { allowsChapterOnlyCompletion, readCompletedWritingPresentation, readRecoveredChapterDelivery } from './writing-scope.js'
import { savedRunUsageSchema, type PendingReviewCall } from './checkpoint.js'
import { parseAuthorWritingRequest } from './author-writing-request.js'
import { loadSessionTodoItems } from './tools/todo-tools.js'
import { MAX_CONTINUITY_CHECKS } from './story-compiler.js'
import { runtimeJson } from './runtime-common.js'
import { qualityUnavailableProofSchema } from './quality-unavailable-proof.js'

type Subject = { userId: string; novelId: string; runId: string }
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const limitedWritingOutcomeSchema = z.object({ kind: z.literal('delivered_with_limitations'), summary: z.string().min(1) }).strict()
const limitedWritingDeliveryV1Schema = z.object({
  version: z.literal(1), taskId: z.string().min(1), targetRunId: z.string().min(1), sourceRunId: z.string().min(1),
  chapters: z.array(z.object({ id: z.string().min(1), title: z.string(), revision: z.number().int().positive(), contentHash: hash,
    compilationId: z.string().min(1), compilerStateHash: hash, sourceChapterId: z.string().nullable(), sourceRevision: z.number().int().positive().nullable(),
    sourceContentHash: hash.nullable(), continuityCheckRounds: z.number().int().min(MAX_CONTINUITY_CHECKS),
    continuityStatus: z.enum(['missing', 'stale', 'incomplete']), qualityReportId: z.string().min(1), qualityReportHash: hash,
    retainedQualityIssueCount: z.number().int().nonnegative(),
  }).strict()).length(1),
  text: z.string().min(1), outcome: limitedWritingOutcomeSchema,
}).strict()
const limitedWritingDeliveryV2Schema = limitedWritingDeliveryV1Schema.extend({
  version: z.literal(2),
  chapters: z.array(limitedWritingDeliveryV1Schema.shape.chapters.element.extend({
    continuityCheckRounds: z.number().int().nonnegative(), continuityStatus: z.enum(['complete', 'missing', 'stale', 'incomplete']),
    qualityStatus: z.literal('unavailable'), qualityFailure: qualityUnavailableProofSchema,
  }).strict().refine(item => item.continuityStatus === 'complete' || item.continuityCheckRounds >= MAX_CONTINUITY_CHECKS)).length(1),
}).strict()
const missingReviewCallSchema = z.object({ callId: z.string().min(1), sourceId: z.string().min(1), compilationId: z.string().nullable(),
  chapterId: z.string().min(1), revision: z.number().int().positive(), toolName: z.enum(['quality_analyze', 'continuity_validate']) }).strict()
const limitedWritingDeliveryV3Schema = limitedWritingDeliveryV1Schema.extend({ version: z.literal(3),
  chapters: z.array(z.object({ id: z.string(), title: z.string(), revision: z.number().int().positive(), contentHash: hash }).strict()).min(1),
  calls: z.array(missingReviewCallSchema).min(1),
}).strict()
export const limitedWritingDeliverySchema = z.discriminatedUnion('version', [limitedWritingDeliveryV1Schema, limitedWritingDeliveryV2Schema, limitedWritingDeliveryV3Schema])
export type LimitedWritingDelivery = z.infer<typeof limitedWritingDeliverySchema>
export const requiresCompletedReview = (text: string) => /(?:检查|复查|复核|审查|审阅|校验|质量|连续性|一致性|check|review|validat|quality|continuity).{0,30}(?:通过|合格|无误|完成后|才能|才可|才交付|再交付|pass|before|deliver)|(?:必须|务必|确保|一定|only|must).{0,25}(?:通过|合格|无误|复查|复核|检查|pass|review|check)|(?:不得|不能|禁止|must not|never).{0,10}(?:跳过|省略|bypass|skip).{0,10}(?:复查|复核|检查|review|check)/iu.test(text)

export function requiresInitialChapterRead(prompt: string | null) {
  if (!prompt) return false
  const ops = parseAuthorWritingRequest(prompt).evidence.operations.filter(op => op.polarity === 'affirmative')
  const write = ops.find(op => ['write', 'revise'].includes(op.kind))
  return !!write && ops.some(op => op.kind === 'read' && op.span.start < write.span.start)
}

export function currentChapterWritingRequest(prompt: string | null) {
  if (!prompt || requiresCompletedReview(prompt)) return false
  const request = parseAuthorWritingRequest(prompt)
  if (request.ambiguous || request.range || !['write', 'revise'].includes(request.intent ?? '')) return false
  const operations = request.evidence.operations.filter(op => op.polarity === 'affirmative')
  if (!operations.some(op => ['write', 'revise'].includes(op.kind) && op.accepted)) return false
  return request.evidence.clauses.every(clause => {
    const inClause = operations.filter(op => op.span.start >= clause.start && op.span.end <= clause.end)
    if (inClause.some(op => ['structure', 'artifact'].includes(op.kind))
      || /(?:另|再|还|并|然后|同时|单独).{0,10}(?:提供|给我|给出|输出|列出|制作|生成|提交|导出)/u.test(clause.masked)) return false
    if (inClause.some(op => op.kind === 'review')
      && !/(?:可选|方便|有余力|有空|如有时间|如果可以|可以顺便|optional|if time)/iu.test(clause.masked)) return false
    if (inClause.some(op => op.kind === 'read') && !/(?:开头|开场|开篇|本章|当前章|这章|这一章)/u.test(clause.masked)) return false
    return true
  })
}

export function precedingNumberedRead(prompt: string) {
  const request = parseAuthorWritingRequest(prompt)
  const operations = request.evidence.operations
  const firstWrite = operations.find(op => op.accepted && op.kind === 'write')
  if (request.range?.kind !== 'range' || request.range.count !== 1 || !firstWrite) return null
  const read = operations.find(op => op.polarity === 'affirmative' && op.kind === 'read' && op.span.start < firstWrite.span.start)
  const target = read && request.evidence.targets[read.targetIndices[0]]
  if (target?.range?.kind !== 'range' || target.range.count !== 1 || target.range.volume || target.range.start === request.range.start) return null
  if (!read || request.evidence.clauses.some(clause => clause.start < firstWrite.clauseSpan.start && clause.start !== read.clauseSpan.start)) return null
  return { orderIndex: target.range.start, writePrompt: prompt.slice(firstWrite.span.start).replace(/并保存正文(?=[。！!\s]*$)/u, '') }
}

/** Original author requirements cannot be waived by a tool, a model's todo or
 * a default premium policy. Unknown requirements keep the ordinary gate. */
export function allowsLimitedWritingDelivery(prompt: string | null): boolean {
  const chapterOnly = allowsChapterOnlyCompletion(prompt, false)
    || currentChapterWritingRequest(prompt)
    || Boolean(prompt && allowsChapterOnlyCompletion(precedingNumberedRead(prompt)?.writePrompt ?? null, false))
    || /^(?:请)?(?:修改|润色|修订|改写)(?:当前|本)(?:章节|章)(?:的)?(?:正文)?[。.!！]?$/iu.test(prompt?.trim() ?? '')
  return chapterOnly && !requiresCompletedReview(prompt ?? '')
}

/** Shared with parent admission: premium defaults cannot erase explicit frozen
 * author constraints or required outputs. */
export function allowsLimitedWritingContract(spec: TaskSpec, prompt: string | null) {
  const outputs = spec.expectedOutputs.filter(item => item.required)
  return ['write', 'revise'].includes(spec.intent) && allowsLimitedWritingDelivery(prompt)
    && !spec.goals.some(requiresCompletedReview) && !spec.hardConstraints.some(item => requiresCompletedReview(item.text))
    && outputs.length === 1 && outputs.every(item => ['artifact', 'text'].includes(item.kind) && item.minimumChineseCharacters === undefined)
}

export async function permitsLimitedWritingContract(tx: Prisma.TransactionClient, input: {
  spec: TaskSpec; prompt: string | null;
  root?: { id: string; novelId: string; userId: string; inputHash: string; specSnapshot: unknown };
}) {
  if (!allowsLimitedWritingContract(input.spec, input.prompt)) return false
  if (input.root && runtimeJson(taskSpecSchema.parse(input.root.specSnapshot)).hash !== runtimeJson(input.spec).hash) {
    throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '受限交付要求与原任务冻结契约不一致。')
  }
  if (!input.spec.postconditions.some(item => item.severity === 'error')) return true
  // Legacy tasks have no immutable admission baseline. Never manufacture one
  // from today's body or borrow another task's protection evidence.
  if (!input.root) return false
  const { evaluateTaskPostconditions } = await import('./runtime-postconditions.js')
  const checks = await evaluateTaskPostconditions(tx, input.root)
  return checks.filter(item => item.severity === 'error').every(item => item.status === 'passed')
}

export function missingReviewDeliveryProof(subject: Subject, original: { taskId: string; sourceRunId: string },
  delivery: { text: string; chapters: { id: string; title: string; revision: number; contentHash: string }[] },
  calls: z.infer<typeof missingReviewCallSchema>[], receivedResponse = false) {
  // A standalone review can belong to a source chapter, while the task saves the next chapter.
  // The caller verifies the original review journal separately from the saved draft.
  if (!calls.length || !calls.every(call => call.compilationId === null
    || delivery.chapters.some(chapter => chapter.id === call.chapterId && chapter.revision === call.revision))) return null
  const names = [...new Set(calls.map(call => call.toolName === 'quality_analyze' ? '质量' : '连续性'))]
  const summary = `${names.join('、')}检查${receivedResponse ? '未完成' : '未返回'}。`
  return limitedWritingDeliveryV3Schema.parse({ version: 3, targetRunId: subject.runId, sourceRunId: original.sourceRunId, taskId: original.taskId,
    chapters: delivery.chapters.map(({ id, title, revision, contentHash }) => ({ id, title, revision, contentHash })), calls,
    text: `${delivery.text}\n\n${summary}`, outcome: { kind: 'delivered_with_limitations', summary } })
}

/** An unavailable optional assessment can accompany a verified chapter-only
 * delivery. Its original operation and accounting remain pending in the audit. */
export async function readLimitedWritingDelivery(tx: Prisma.TransactionClient, subject: Subject, pending?: readonly PendingReviewCall[]): Promise<LimitedWritingDelivery | null> {
  const run = await tx.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId,
    status: { in: ['queued', 'running'] } } })
  if (run?.taskRootId) return (await import('./runtime-missing-review.js')).readDurableMissingReviewDelivery(tx, subject)
  if (!pending?.length || run?.runtimeProtocolVersion !== 0 || run.status !== 'running') return null
  const saved = savedRunUsageSchema.safeParse(run?.usage)
  const checkpoint = saved.success ? saved.data.checkpoint : null
  if (!run || !checkpoint?.pendingReviews?.length || checkpoint.authorInputRequired
    || runtimeJson(checkpoint.pendingReviews).hash !== runtimeJson(pending).hash) return null
  const original = await readOriginalTaskRequest(tx, subject)
  const spec = taskSpecSchema.safeParse(original.spec)
  if (!spec.success || original.parentRunId || !await permitsLimitedWritingContract(tx, { spec: spec.data, prompt: original.prompt })) return null
  const runIds = await originalTaskRunIds(tx, subject, original)
  const todos = await loadSessionTodoItems(run.sessionId, runIds, tx)
  if (todos.some(item => ['pending', 'in_progress'].includes(item.status) && !limitedReviewDependency(item.content))
    || await tx.agentSubtaskRun.count({ where: { userId: subject.userId, novelId: subject.novelId, parentRunId: { in: runIds }, status: { notIn: ['completed', 'cancelled'] } } })) return null
  const currentChapter = currentChapterWritingRequest(original.prompt)
  const delivery = await readRecoveredChapterDelivery(tx, subject)
    ?? (currentChapter ? await readCompletedWritingPresentation(tx, subject) : null)
  if (!delivery) return null
  if (currentChapter && (delivery.chapters.length !== 1 || delivery.chapters[0].id !== run.chapterId)) return null
  if (requiresInitialChapterRead(original.prompt)) {
    const results = await tx.agentRunEvent.findMany({ where: { runId: { in: runIds }, type: 'tool.result',
      payload: { path: ['ok'], equals: true } }, orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }], select: { payload: true } })
    const parts = results.map(row => z.object({ toolName: z.string(), display: z.object({ chapterId: z.string(), revision: z.number().int(),
      kind: z.string(), range: z.object({ start: z.number(), end: z.number() }).optional(), after: z.string().optional() }) }).safeParse(row.payload))
    const chapter = delivery.chapters[0]
    const readOrder = original.prompt ? precedingNumberedRead(original.prompt)?.orderIndex : undefined
    const source = readOrder === undefined ? null : await tx.chapter.findFirst({
      where: { novelId: subject.novelId, authorId: subject.userId, orderIndex: readOrder, status: { not: 'archived' } },
      select: { id: true, revision: true },
    })
    if (readOrder !== undefined && !source) return null
    const firstWrite = parts.findIndex(part => part.success && ['chapter_write', 'chapter_edit_range', 'chapter_append', 'chapter_create'].includes(part.data.toolName)
      && part.data.display.kind === 'chapterDiff' && part.data.display.chapterId === chapter.id)
    if (firstWrite < 0 || !parts.slice(0, firstWrite).some(part => part.success && part.data.toolName === 'chapter_read'
      && part.data.display.kind === 'chapterRef' && (source ? part.data.display.chapterId === source.id && part.data.display.revision === source.revision
        : part.data.display.chapterId === chapter.id && part.data.display.revision < chapter.revision)
      && part.data.display.range?.start === 0 && part.data.display.range.end > 0)) return null
  }
  const history = await tx.agentRunEvent.findMany({ where: { runId: { in: runIds }, type: { in: ['tool.call', 'tool.result'] },
    OR: pending.map(({ callId }) => ({ payload: { path: ['callId'], equals: callId } })) } })
  const calls: z.infer<typeof missingReviewCallSchema>[] = []
  for (const item of pending) {
    const matches = history.filter(row => {
      if (row.type !== 'tool.call') return false
      const event = z.object({ callId: z.string(), toolName: z.string(), args: z.object({ chapterId: z.string().optional(), compilationId: z.string().optional() }) }).safeParse(row.payload)
      if (!event.success || event.data.callId !== item.callId || event.data.toolName !== item.toolName) return false
      const { args } = event.data
      return (!args.chapterId || args.chapterId === item.chapterId) && (!args.compilationId || args.compilationId === item.compilationId)
        && (args.chapterId === item.chapterId || args.compilationId === item.compilationId)
    })
    if (matches.length !== 1) return null
    const call = matches[0]
    if (history.some(row => row.runId === call.runId && row.type === 'tool.result' && row.seq > call.seq
      && z.object({ callId: z.literal(item.callId), toolName: z.literal(item.toolName), ok: z.literal(true) }).safeParse(row.payload).success)) return null
    // An independent proposal that was held for safety is still work. This
    // journal survives a process restart even if no todo existed for the edit.
    const held = await tx.agentRunEvent.findMany({ where: { runId: call.runId, type: 'tool.deferred', seq: { gt: call.seq },
      payload: { path: ['execution'], equals: 'not_dispatched' } }, select: { payload: true } })
    if (held.some(row => {
      const proposal = z.object({ toolName: z.string(), reason: z.string() }).safeParse(row.payload)
      return proposal.success && !['quality_analyze', 'continuity_validate', 'chapter_bridge_commit'].includes(proposal.data.toolName)
        && proposal.data.reason.startsWith('独立检查仍有未确认的请求')
    })) return null
    calls.push({ ...item, sourceId: matches[0].id })
  }
  return missingReviewDeliveryProof(subject, original, delivery, calls)
}

export async function assertLimitedWritingDelivery(tx: Prisma.TransactionClient, subject: Subject, expected: LimitedWritingDelivery) {
  const parsed = limitedWritingDeliverySchema.safeParse(expected)
  if (!parsed.success || parsed.data.targetRunId !== subject.runId) throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '受限交付凭证损坏或不属于当前执行。')
  const current = await readLimitedWritingDelivery(tx, subject, parsed.data.version === 3 ? parsed.data.calls.map(({ sourceId: _sourceId, ...call }) => call) : undefined)
  if (!current || runtimeJson(current).hash !== runtimeJson(parsed.data).hash) throw new DataAccessError(409, 'WRITING_DELIVERY_STALE', '受限交付前正文、检查依据或任务状态已变化；保留当前正文重新核对。')
}

/** Todo text is not completion proof. Only explicit checks/commit dependencies
 * of this one chapter may remain pending; unrelated work still blocks. */
export function limitedReviewDependency(content: string) {
  if (!/连续性|continuity|质量|quality|人类感|章节终态|章节桥|chapter_bridge_commit/iu.test(content)) return false
  return !content.replace(/连续性(?:检查|复核)?|(?:人类感)?质量(?:检查|复核)?|人类感检查|章节(?:桥|终态)|终态提交|chapter_bridge_commit|quality_analyze|(?:continuity|quality)(?: check| review)?/giu, '')
    .replace(/完成|执行|进行|复核|检查|提交|核对|当前版本|最终版本|当前|本章|并|及|与|and|final|current|complete|submit|[\s、，。:：]/giu, '').trim()
}

/** A persisted limited child is not an unrestricted completion certificate. */
export function readRunLimitedWritingOutcome(usage: unknown) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage) || !('outcome' in usage)) return null
  const record = usage as Record<string, unknown>
  const proof = limitedWritingDeliverySchema.safeParse(record.deliveryProof)
  if (!proof.success || runtimeJson(record.outcome).hash !== runtimeJson(proof.data.outcome).hash) {
    throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '受限交付终态缺少完整凭证。')
  }
  return proof.data
}

/** Parent completion consumes the actual child terminal receipt, rather than
 * trusting DB completed or a copied public outcome alone. */
export async function verifyRunLimitedWritingOutcome(tx: Prisma.TransactionClient, subject: Subject) {
  const run = await tx.agentRun.findFirstOrThrow({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId } })
  const limited = readRunLimitedWritingOutcome(run.usage)
  if (!limited) return null
  const original = await readOriginalTaskRequest(tx, subject)
  if (limited.targetRunId !== run.id || limited.taskId !== original.taskId || limited.sourceRunId !== original.sourceRunId
    || run.status !== 'completed' || !run.taskRootId) throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '受限子任务终态缺少原任务身份。')
  const operation = await tx.agentOperation.findFirst({ where: { taskRootId: run.taskRootId, originRunId: run.id, action: 'completion_finalize', kind: 'internal', status: 'succeeded' },
    include: { effectReceipt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
  const receipt = operation?.effectReceipt
  const result = z.object({ limitedWritingDelivery: limitedWritingDeliverySchema, outcome: limitedWritingOutcomeSchema,
    sourceRevision: z.number().int().nonnegative(), sourceHash: hash, candidateHash: hash, evidenceHash: hash,
    evidence: z.object({ blockers: z.array(z.never()), limitedWritingDelivery: limitedWritingDeliverySchema }).passthrough() }).safeParse(receipt?.result)
  const admission = z.object({ input: z.object({ limitedWritingDelivery: limitedWritingDeliverySchema, outcome: limitedWritingOutcomeSchema }) }).safeParse(operation?.inputSnapshot)
  const event = operation ? await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `decision:${operation.id}` } }) : null
  if (!operation || !receipt || !result.success || !admission.success || !event || event.operationId !== operation.id || event.runId !== run.id
    || event.type !== 'execution.completion.decided' || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash
    || runtimeJson(receipt.result).hash !== receipt.resultHash || runtimeJson(result.data.evidence).hash !== result.data.evidenceHash
    || [result.data.limitedWritingDelivery, result.data.evidence.limitedWritingDelivery, admission.data.input.limitedWritingDelivery].some(proof => runtimeJson(proof).hash !== runtimeJson(limited).hash)
    || [result.data.outcome, admission.data.input.outcome].some(outcome => runtimeJson(outcome).hash !== runtimeJson(limited.outcome).hash)) {
    throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '受限子任务缺少真实终态回执。')
  }
  const decision = z.object({ resultHash: hash, sourceRevision: z.number().int().nonnegative(), sourceHash: hash,
    revision: z.number().int().positive(), snapshotHash: hash, outcome: limitedWritingOutcomeSchema }).parse(event.payload)
  const { readExecutionFrame, readExecutionStateInTransaction } = await import('./runtime-state.js')
  const source = await readExecutionFrame(tx, run.taskRootId, result.data.sourceRevision)
  const current = await readExecutionStateInTransaction(tx, run.taskRootId)
  const candidate = source.state.messages.at(-1)
  if (decision.resultHash !== receipt.resultHash || decision.sourceHash !== source.snapshotHash || result.data.sourceHash !== source.snapshotHash
    || decision.sourceRevision !== result.data.sourceRevision || decision.revision !== result.data.sourceRevision + 1
    || decision.snapshotHash !== current.frame.snapshotHash || current.frame.revision !== decision.revision || current.frame.state.phase !== 'completed'
    || runtimeJson(current.frame.state.messages).hash !== runtimeJson(source.state.messages).hash || candidate?.role !== 'assistant' || candidate.content !== limited.text
    || result.data.candidateHash !== runtimeJson({ content: candidate.content, reasoning: candidate.reasoning ?? null }).hash
    || runtimeJson(decision.outcome).hash !== runtimeJson(limited.outcome).hash) throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '受限子任务终态与原执行帧不一致。')
  return limited
}
