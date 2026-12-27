import { PLAN_FAILURE_CODES } from '../novel-plan-contract.js'
import { createChapterReviewReadScope, type ChapterReviewReadScope } from '../chapter-review-guard.js'
import { assertWritingTarget, readWritingScope, originalSelectionBoundary } from '../writing-scope.js'
import { assertLocalEditArguments, originalLocalEditBoundary } from '../local-edit-scope.js'
import { z } from 'zod'
import { partialChapterNotice, partialReplacement, writeBatchFields } from '../write-sections.js'
import { plainChapterTitle } from '../../../../shared/structure/chapter-title.js'
import { isAgent2FeatureEnabled } from '../../agent2-feature-flags.js'
import { assertCraftOutputSafe } from '../craft-library.js'
import { runtimeError, runtimeJson, type RuntimeTx } from '../runtime-common.js'
import { commitOperationEffect, prepareOperation, recordToolFailure } from '../runtime-operations.js'
import { chapterAnchorFailureSummary } from '../tool-failure-recovery.js'
import { recordChapterWrite } from '../baseline.js'
import { enqueueChapterMemoryExtraction } from '../story-memory.js'
import { updateOwnedChapterAtRevision } from './chapter-mutation.js'
import { activeChapterScope, recalculateNovelStats } from '../../data/internal.js'
import { assertAgentManuscriptCurrent } from '../manuscript-scope.js'
import type { ToolContext, ToolResult, AgentTool } from './types.js'
import { chapterWriteArguments, chapterAppendArguments, chapterEditArguments, chapterInputForReadback, preserveChapterHeadingArgument } from './chapter-arguments.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import { normalizeAgentChapterBody } from './chapter-heading.js'
import { chapterPatchSchema, chapterTargetOrderIndex, retainedFindingSchema } from './chapter-arguments.js'
import { composeChapterBody } from './chapter-body.js'
import { chapterEditReadback } from './chapter-patches.js'
import { prepareToolCursorOperation, rejectToolCursorCall } from '../runtime-tool-cursor.js'
import { reduceExecutionReceipt, failedToolResultSchema } from '../runtime-reducer.js'
import { DataAccessError, prisma } from '../../prisma.js'
import { projectChapterBodyResult, projectConfirmedToolFailure } from './contract.js'

type Action = 'chapter_write' | 'chapter_append' | 'chapter_edit_range'

export async function executeDurableChapterRename(ctx: ToolContext, tool: AgentTool, input: Record<string, unknown>): Promise<ToolResult> {
  const capability = ctx.durableContent && { ...ctx.durableContent, lease: { ...ctx.durableContent.lease },
    ...(ctx.durableContent.cursor ? { cursor: { ...ctx.durableContent.cursor } } : {}) }
  if (!capability?.cursor || capability.lease.userId !== ctx.userId || capability.lease.runId !== ctx.runId || tool.name !== 'chapter_rename') return runtimeError('RUNTIME_SCOPE_MISMATCH', '章节改名缺少原始写入位置。')
  const lease = { ...capability.lease }, cursor = { ...capability.cursor }
  const normalize = (raw: unknown) => {
    const parsed = tool.parameters.parse(raw) as { chapterId?: string; title: string }
    return { chapterId: parsed.chapterId?.trim() || capability.chapterId, title: parsed.title }
  }
  const args = normalize(input)
  const prepared = await prepareToolCursorOperation(lease, cursor, { key: capability.operationKey, action: tool.name, callId: ctx.callId,
    targetId: capability.chapterId, normalize, effectiveArgs: args,
    operationInput: runtimeJson({ callId: ctx.callId, args, expectedRevision: capability.expectedRevision }).value })
  const receipt = await commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash, async tx => {
    ctx.signal.throwIfAborted()
    await assertAgentManuscriptCurrent(tx, ctx)
    await assertWritingTarget(tx, ctx, { chapterId: args.chapterId, effect: 'metadata' })
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    if (root.novelId !== ctx.novelId || root.sessionId !== ctx.sessionId || args.chapterId !== capability.chapterId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '章节改名范围与原任务不符。')
    const chapter = await tx.chapter.findFirst({ where: { id: args.chapterId, ...activeChapterScope(ctx.novelId), authorId: ctx.userId } })
    if (!chapter || chapter.revision !== capability.expectedRevision) return runtimeError('CHAPTER_REVISION_CONFLICT', '章节已变化或归档，请重新读取当前章节后改名。')
    const title = plainChapterTitle(args.title)
    if (!title) return runtimeError('CHAPTER_RENAME_INVALID', '章节标题不能为空。')
    const revision = chapter.revision + (chapter.title === title ? 0 : 1)
    if (revision !== chapter.revision) {
      const updated = await tx.chapter.updateMany({
        where: { id: chapter.id, ...activeChapterScope(ctx.novelId), authorId: ctx.userId, revision: capability.expectedRevision },
        data: { title, revision: { increment: 1 } },
      })
      if (updated.count !== 1) runtimeError('CHAPTER_REVISION_CONFLICT', '章节已变化或归档，改名未执行。')
      await recalculateNovelStats(tx, ctx.novelId)
    }
    return runtimeJson({ renamedChapter: { id: chapter.id, title, content: chapter.content, revision },
      toolResult: { output: `已把章节《${chapter.title}》重命名为《${title}》。`, summary: `章节改名《${title}》`,
        observedState: { kind: 'chapter', id: chapter.id, revision },
        snapshot: { target: 'chapter', targetId: chapter.id, field: 'title', previousValue: chapter.title } } }).value
  }, ctx.signal).catch(async error => {
    if (!(error instanceof DataAccessError) || ![...PLAN_FAILURE_CODES, 'TASK_SCOPE_REQUIRED', 'AUTHOR_LOCAL_SCOPE', 'AUTHOR_LOCAL_STALE', 'AUTHOR_SELECTION_SCOPE', 'AUTHOR_SELECTION_STALE', 'CHAPTER_REVISION_CONFLICT', 'CHAPTER_RENAME_INVALID', 'AUTHOR_CHAPTER_SCOPE', 'SCOPE_NEEDS_INPUT', 'RUNTIME_SCOPE_MISMATCH', 'RUNTIME_PARENT_LEASE_LOST'].includes(error.code)) throw error
    return recordToolFailure(lease, { operationId: prepared.operation.id, inputHash: prepared.operation.inputHash, code: error.code, output: error.message, summary: '章节未改名' })
  })
  await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
  const failed = failedToolResultSchema.safeParse(receipt.result)
  if (failed.success) return { ...failed.data.toolResult, outcome: 'failed' }
  return z.object({ toolResult: z.object({ output: z.string(), summary: z.string() }).passthrough() }).parse(receipt.result).toolResult as ToolResult
}
const argsSchema = z.object({ chapterId: z.string().min(1).max(64), content: z.string().min(1).optional(), targetOrderIndex: chapterTargetOrderIndex,
  oldText: z.string().optional(), start: z.number().int().nonnegative().optional(), end: z.number().int().nonnegative().optional(), newText: z.string().optional(), patches: z.array(chapterPatchSchema).min(1).max(8).optional(), retainedFindings: z.array(retainedFindingSchema).max(40).optional() }).strict()
const batchArgsSchema = argsSchema.extend({ ...writeBatchFields, preserveChapterHeading: preserveChapterHeadingArgument })
const resultSchema = z.object({
  toolResult: z.object({ output: z.string(), summary: z.string(), display: z.object({ kind: z.literal('chapterDiff'), chapterId: z.string(),
    chapterTitle: z.string(), before: z.string(), after: z.string(), appliedDirectly: z.literal(true), revision: z.number().int().positive() }),
  snapshot: z.object({ target: z.literal('chapter'), targetId: z.string(), field: z.literal('content'), previousValue: z.string() }) }),
  memoryJobId: z.string().nullable(),
})

/** Same actual chapter tools, opt-in durable admission. Stable request replay never appends twice. */
export async function executeDurableChapter(ctx: ToolContext, action: Action, input: unknown): Promise<ToolResult> {
  ctx = { ...ctx, protectedChapterIds: new Set(ctx.protectedChapterIds), toolAuthority: new Map(ctx.toolAuthority) }
  const capability = ctx.durableContent && { ...ctx.durableContent, lease: { ...ctx.durableContent.lease },
    ...(ctx.durableContent.cursor ? { cursor: { ...ctx.durableContent.cursor } } : {}) }
  if (!capability || capability.lease.userId !== ctx.userId || capability.lease.runId !== ctx.runId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '正文执行能力与任务身份不一致。')
  const lease = { ...capability.lease }, expectedRevision = capability.expectedRevision
  const grant = ctx.toolAuthority?.get(action)
  // A cursor-bound approval is checked against the frozen grant before preparation.
  // Legacy capabilities without a cursor cannot inherit that approval.
  if (ctx.mode !== 'build' || !grant || grant.permission === 'deny'
    || (!capability.cursor && (grant.permission !== 'allow' || grant.alwaysConfirm))) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '正文写入需要有效的服务端授权。')
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) runtimeError('RUNTIME_INPUT_INVALID', '缺少原始章节版本。')
  const readback = ctx.agentReviewReadbackEnabled ?? agentReviewReadbackEnabled(ctx.writingScope)
  const parsed = (action === 'chapter_edit_range' ? argsSchema : batchArgsSchema).safeParse(chapterInputForReadback(action, input, readback))
  if (!parsed.success) return runtimeError('RUNTIME_INPUT_INVALID', '正文工具参数无效。')
  const args = parsed.data
  if (args.chapterId !== capability.chapterId) runtimeError('RUNTIME_SCOPE_MISMATCH', '正文目标与冻结的执行授权不一致。')
  if (ctx.protectedChapterIds?.has(args.chapterId)) runtimeError('AUTHOR_SCOPE_PROTECTED', '作者要求保持不变的章节不能写入。')
  ctx.signal.throwIfAborted()
  const candidate = action === 'chapter_edit_range' ? args.patches?.map(patch => patch.newText).join('\n') ?? args.newText : args.content
  if (candidate === undefined) runtimeError('RUNTIME_INPUT_INVALID', '正文内容缺失。')
  if (isAgent2FeatureEnabled('craftLibrary', ctx.userId) && candidate.trim().length >= 80) {
    await assertCraftOutputSafe({ userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, chapterId: args.chapterId, content: candidate })
  }
  const effectiveArgs = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
  // Old operations keep exact-only semantics and their original hash. A fresh
  // edit freezes the formatting locator version into its immutable input.
  const prior = action === 'chapter_edit_range' || readback ? await prisma.agentOperation.findUnique({
    where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: capability.operationKey } }, select: { inputSnapshot: true },
  }) : null
  const priorInput = prior?.inputSnapshot && typeof prior.inputSnapshot === 'object' && !Array.isArray(prior.inputSnapshot)
    ? prior.inputSnapshot.input : undefined
  const priorProtocol = priorInput && typeof priorInput === 'object' && !Array.isArray(priorInput) ? priorInput.anchorProtocol : undefined
  if (priorProtocol !== undefined && priorProtocol !== 1 && priorProtocol !== 2) return runtimeError('RUNTIME_RECEIPT_INVALID', '原片段定位协议损坏，不能改变冻结操作。')
  // Prior operations already freeze their locator protocol, including receipt
  // replay after an import. Only new edits may consult the current scope, and
  // their manuscript fence must precede that authorization observation.
  const selection = action === 'chapter_edit_range' && !prior && await prisma.$transaction(async tx => {
    await assertAgentManuscriptCurrent(tx, ctx)
    const spec = (await readWritingScope(tx, ctx)).spec
    return originalSelectionBoundary(spec) || originalLocalEditBoundary(spec)
  })
  const anchorProtocol = prior ? priorProtocol === 2 ? 2 : 1 : selection ? 1 : 2
  const normalizeBody = readback && action !== 'chapter_edit_range' && (!prior || (priorInput && typeof priorInput === 'object' && !Array.isArray(priorInput) && priorInput.chapterBodyFormat === 1))
  const operationInput = runtimeJson({ callId: ctx.callId, novelId: ctx.novelId, chapterId: args.chapterId, expectedRevision, args: effectiveArgs,
    ...(normalizeBody ? { chapterBodyFormat: 1 } : {}),
    ...(action === 'chapter_edit_range' && (anchorProtocol === 2 || priorProtocol !== undefined || !prior && selection) ? { anchorProtocol } : {}) }).value
  const prepared = capability.cursor ? await prepareToolCursorOperation(lease, capability.cursor, { key: capability.operationKey, action,
    requireApproval: grant!.permission === 'ask' || grant!.alwaysConfirm,
    callId: ctx.callId, targetId: args.chapterId, operationInput, effectiveArgs, normalize: raw => {
      const schema = action === 'chapter_write' ? chapterWriteArguments : action === 'chapter_append' ? chapterAppendArguments : chapterEditArguments
      const parsed = schema.parse(chapterInputForReadback(action, raw, readback))
      return Object.fromEntries(Object.entries({ ...parsed, chapterId: capability.chapterId }).filter(([, value]) => value !== undefined))
    } }).catch(async error => {
      if (!(error instanceof DataAccessError) || !['RUNTIME_APPROVAL_DENIED', 'RUNTIME_APPROVAL_EXPIRED'].includes(error.code)) throw error
      const rejected = await rejectToolCursorCall(lease, capability.cursor!, ctx.callId)
      const failure = failedToolResultSchema.parse(rejected.receipt.result)
      await reduceExecutionReceipt(lease, { expectedRevision: rejected.pending.revision, expectedHash: rejected.pending.snapshotHash, operationId: rejected.operation.id })
      return { rejected: projectConfirmedToolFailure(ctx, { ...failure.toolResult, outcome: 'failed' as const }, failure.code,
        { taskRootId: lease.taskRootId, operationId: rejected.operation.id, receiptId: rejected.receipt.operationId, resultHash: rejected.receipt.resultHash }) }
    }) : undefined
  if (prepared && 'rejected' in prepared) return prepared.rejected
  const operation = prepared?.operation ?? await prepareOperation(lease, { key: capability.operationKey, kind: 'tool', action, input: operationInput })
  const deviceChapter = lease.device ? ctx.deviceChapter : undefined
  if (lease.device && operation.status === 'prepared' && !deviceChapter) {
    return runtimeError('RUNTIME_DEVICE_CHAPTER_WORK_REQUIRED', '原章节操作已准备，等待当前设备计算正文。')
  }
  if (deviceChapter && (deviceChapter.operationId !== operation.id || deviceChapter.inputHash !== operation.inputHash)) {
    return runtimeError('RUNTIME_STATE_CONFLICT', '设备正文与原章节操作身份不匹配。')
  }
  const receipt = await commitOperationEffect(lease, operation.id, operation.inputHash,
    tx => applyDurableChapterBody(ctx, tx, { taskRootId: lease.taskRootId, action, args, expectedRevision, anchorProtocol, normalizeBody: !!normalizeBody, deviceChapter }), prepared ? ctx.signal : undefined).catch(async error => {
    if (!prepared || !(error instanceof DataAccessError) || ![...PLAN_FAILURE_CODES, 'TASK_SCOPE_REQUIRED', 'AUTHOR_LOCAL_SCOPE', 'AUTHOR_LOCAL_STALE', 'AUTHOR_SELECTION_SCOPE', 'AUTHOR_SELECTION_STALE', 'CHAPTER_REVISION_CONFLICT', 'CHAPTER_PARTIAL_REPLACEMENT', 'CHAPTER_ANCHOR_CONFLICT', 'AUTHOR_CHAPTER_SCOPE', 'SCOPE_NEEDS_INPUT', 'RUNTIME_SCOPE_MISMATCH', 'RUNTIME_PARENT_LEASE_LOST', 'REVIEW_AUTOMATION_STOPPED', 'REPAIR_NOT_AUTHORIZED', 'REVIEW_REPAIR_RECHECK_REQUIRED', 'REVIEW_MERGED_REVISION_REQUIRED', 'REVIEW_CYCLE_DECISION_REQUIRED', 'REVIEW_DECISION_REQUIRED'].includes(error.code)) throw error
    const anchorConflict = error.code === 'CHAPTER_ANCHOR_CONFLICT'
    return recordToolFailure(lease, { operationId: operation.id, inputHash: operation.inputHash, code: error.code,
      ...(error.code === 'CHAPTER_PARTIAL_REPLACEMENT' || anchorConflict && action === 'chapter_edit_range' ? { argumentRejected: true as const } : {}),
      summary: error.code === 'REVIEW_DECISION_REQUIRED' ? '复查引用未匹配，正文未修改' : anchorConflict ? chapterAnchorFailureSummary(error.message) : '正文变更未执行',
      output: error.code === 'REVIEW_DECISION_REQUIRED' ? error.message + ' 请从当前检查结果复制准确引用后重试。只改正文时可省略 retainedFindings，未处理意见仍保留。' : anchorConflict ? `chapterId=${args.chapterId}，当前 r${expectedRevision}。${error.message}` : error.message })
  })
  const failed = failedToolResultSchema.safeParse(receipt.result)
  if (failed.success) {
    if (prepared) await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: operation.id })
    return projectConfirmedToolFailure(ctx, { ...failed.data.toolResult, failureCode: failed.data.code, outcome: 'failed' }, failed.data.code,
      { taskRootId: lease.taskRootId, operationId: operation.id, receiptId: receipt.operationId, resultHash: receipt.resultHash })
  }
  const saved = resultSchema.safeParse(receipt.result)
  if (!saved.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '正文工具回执损坏。')
  recordChapterWrite(ctx.runId, args.chapterId, saved.data.toolResult.display.revision)
  // The job is durable in the effect transaction. Do not launch the legacy
  // unfenced multi-write processor after losing/pausing this task's lease.
  ctx.signal.throwIfAborted()
  if (prepared) await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: operation.id })
  return projectChapterBodyResult(ctx, saved.data.toolResult,
    { taskRootId: lease.taskRootId, operationId: operation.id, receiptId: receipt.operationId, resultHash: receipt.resultHash })
}

/** Shared DB-only body effect for a real writer or its authenticated service
 * child. It never admits/reduces a cursor, dispatches HTTP or certifies review. */
export async function applyDurableChapterBody(ctx: ToolContext, tx: RuntimeTx, input: {
  taskRootId: string; action: Action; args: z.infer<typeof batchArgsSchema>; expectedRevision: number; anchorProtocol: 1 | 2
  normalizeBody?: boolean
  deviceChapter?: ToolContext['deviceChapter']
}, sourceReadScope?: ChapterReviewReadScope) {
  const readScope = sourceReadScope ?? createChapterReviewReadScope()
  const { action, args, expectedRevision, anchorProtocol } = input
  ctx.signal.throwIfAborted()
  await assertAgentManuscriptCurrent(tx, ctx)
  const scope = await assertWritingTarget(tx, ctx, { chapterId: args.chapterId, effect: action === 'chapter_edit_range' ? 'range' : action === 'chapter_append' ? 'append' : 'replace' })
  if (action === 'chapter_edit_range') assertLocalEditArguments(scope.spec, args)
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: input.taskRootId } })
  if (root.novelId !== ctx.novelId || root.sessionId !== ctx.sessionId) runtimeError('RUNTIME_SCOPE_MISMATCH', '正文操作不属于原任务范围。')
  const chapter = await tx.chapter.findFirst({ where: { id: args.chapterId, ...activeChapterScope(ctx.novelId), authorId: ctx.userId } })
  if (!chapter) return runtimeError('CHAPTER_REVISION_CONFLICT', '章节已归档、不存在或不属于当前作品，请重新读取当前章节。')
  if (chapter.revision !== expectedRevision) runtimeError('CHAPTER_REVISION_CONFLICT', '章节已被修改，请重新读取后建立新操作，不能覆盖用户修改。')
  const before = chapter.content
  if (action === 'chapter_write' && partialReplacement(before, args, ctx.assembledReplacement?.target === chapter.id)) runtimeError('CHAPTER_PARTIAL_REPLACEMENT', partialChapterNotice)
  const bodyArgs = input.normalizeBody && args.content !== undefined
    ? { ...args, content: normalizeAgentChapterBody(args.content, chapter, args.preserveChapterHeading) } : args
  const { after: verified, ranges: editRanges } = composeChapterBody(before,
    action === 'chapter_write' ? 'replace' : action === 'chapter_append' ? 'append' : 'range', bodyArgs, anchorProtocol)
  if (input.deviceChapter && input.deviceChapter.after !== verified) {
    return runtimeError('RUNTIME_STATE_CONFLICT', '设备计算结果与当前章节及原来的写入参数不一致。')
  }
  const after = input.deviceChapter?.after ?? verified
  const changed = before !== after
  const updated = await updateOwnedChapterAtRevision({ ...ctx, transaction: tx }, chapter, { content: after, wordCount: after.length },
    action === 'chapter_write' ? 'replace' : action === 'chapter_append' ? 'append' : 'range', !!args.patches,
    { editRanges, retainedFindings: args.retainedFindings }, readScope)
  if (!updated) runtimeError('CHAPTER_REVISION_CONFLICT', '章节已变化或归档，正文写入未执行。')
  if (changed) await recalculateNovelStats(tx, ctx.novelId)
  const revision = updated.revision
  const memoryJobId = changed && isAgent2FeatureEnabled('memory2', ctx.userId)
    ? await enqueueChapterMemoryExtraction({ novelId: ctx.novelId, chapterId: chapter.id, chapterRevision: revision, before, after }, tx) : null
  ctx.signal.throwIfAborted()
  const readback = changed && ctx.chapterReviewWorkflowEnabled && editRanges ? chapterEditReadback(chapter.id, revision, editRanges, ctx.agentReviewReadbackEnabled) : ''
  return { toolResult: { output: changed ? `已更新章节《${chapter.title}》，当前正文 ${after.length} 字。${readback}` : `章节《${chapter.title}》正文未变化。`,
    summary: `${changed ? '更新' : '未变化'}《${chapter.title}》 · ${after.length} 字`,
    display: { kind: 'chapterDiff' as const, chapterId: chapter.id, chapterTitle: chapter.title, before, after, appliedDirectly: true as const, revision },
    snapshot: { target: 'chapter' as const, targetId: chapter.id, field: 'content' as const, previousValue: before } }, memoryJobId,
    progress: { kind: 'content_revision' as const, targetId: chapter.id, beforeHash: runtimeJson({ content: before }).hash, afterHash: runtimeJson({ content: after }).hash } }
}
