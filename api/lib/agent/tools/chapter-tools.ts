import { bindCreatedChapterWritingPlan } from '../writing-plan-context.js'
import { readSemanticStructureHash } from '../semantic-progress.js'
import { bindWritingChapter, readWritingScope, resolveWritingCreateTarget, originalSelectionBoundary } from '../writing-scope.js'
import { sequentialWritingEnabled } from '../sequential-writing-rollout.js'
import { assertLocalEditArguments, originalLocalEditBoundary } from '../local-edit-scope.js'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'

import { DataAccessError, prisma } from '../../prisma.js'
import { getChapterBaseline, getCreatedChapter, getLastTouchedChapter, recordChapterBaseline, recordChapterWrite, recordCreatedChapter } from '../baseline.js'
import { isBodyWriteAction, resolveChapterWriteTarget } from '../chapter-write-target.js'
import { activeChapterScope, recalculateNovelStats } from '../../data/internal.js'
import { assertAgentManuscriptCurrent } from '../manuscript-scope.js'
import { readChapterReviewWriteAdmission, type ChapterReviewRevisionOptions } from '../chapter-review-guard.js'
import { updateOwnedChapterAtRevision } from './chapter-mutation.js'
import { defineTool, type ToolContext, type ToolResult } from './types.js'
import { placeCreatedChapter, resolveChapterPlacement } from '../../data/volume.js'
import { normalizeToolInput } from './input-validation.js'
import { enqueueChapterMemoryExtraction } from '../story-memory.js'
import { isAgent2FeatureEnabled } from '../../agent2-feature-flags.js'
import { resolveAgentChapterVolumeId } from './chapter-placement.js'
import { recordStoryCompilerWrite } from '../story-compiler.js'
import { assertCraftOutputSafe } from '../craft-library.js'
import { executeDurableChapter } from './durable-chapter.js'
import { executeDurableCreate } from './durable-create.js'
import { partialChapterNotice, partialReplacement } from '../write-sections.js'
import { chapterWriteArguments, chapterAppendArguments, chapterEditArguments, preserveChapterHeadingArgument } from './chapter-arguments.js'
import { chapterEditReadback, composeChapterEdit } from './chapter-patches.js'
import { composeChapterBody } from './chapter-body.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import { normalizeAgentChapterBody } from './chapter-heading.js'
import { plainChapterTitle } from '../../../../shared/structure/chapter-title.js'
import { writingNewVolumeSchema } from '../../../../shared/contracts/writing-volume-contracts.js'
import { createWritingTailVolume, readTailVolumeBinding } from '../writing-volume.js'
import { projectChapterBodyResult, projectConfirmedToolFailure } from './contract.js'
import { readReviewBoundEditPlan } from '../review-bound-edit.js'
import { chapterAnchorFailureSummary } from '../tool-failure-recovery.js'

function requireChapterTitle(value: string): string {
  const title = plainChapterTitle(value)
  if (!title) throw new DataAccessError(400, 'CHAPTER_RENAME_INVALID', '章节标题不能为空。')
  return title
}

/**
 * 章节写工具集（自 write-tools.ts 模块级拆分而来，工具定义逐字保留）：
 * 新建/覆盖/追加/区间改写/重命名，统一走基线冲突检测与作品统计重算。
 */

const WRITE_PERMISSION = { plan: 'deny', build: 'allow', review: 'deny' } as const

async function findOwnedChapter(ctx: ToolContext, chapterId: string) {
  return (ctx.transaction ?? prisma).chapter.findFirst({
    where: { id: chapterId, ...activeChapterScope(ctx.novelId), authorId: ctx.userId },
  })
}

/** chapterId 兜底：模型写长正文时经常漏传 chapterId，与其打回重试（重发整章又贵又易错），
 * 不如服务端直接补：优先本 run 最近读/写过的章节，其次作者当前打开的章节 */
async function resolveChapterId(ctx: ToolContext, chapterId: string | undefined): Promise<string | null> {
  const trimmed = chapterId?.trim()
  if (trimmed) {
    return trimmed
  }
  if (ctx.durableContent?.chapterId) return ctx.durableContent.chapterId
  const scope = await readWritingScope(ctx.transaction ?? prisma, ctx)
  if (scope.writing?.kind === 'bounded') {
    const targets = scope.writing.targets.map(target => target.chapterId
      ?? scope.bindings?.targets.find(binding => binding.orderIndex === target.orderIndex)?.chapterId)
    const touched = getLastTouchedChapter(ctx.runId)
    return targets.length === 1 ? targets[0] ?? null : touched && targets.includes(touched) ? touched : null
  }
  if (scope.writing?.kind === 'needs_input') return null
  return getLastTouchedChapter(ctx.runId) ?? ctx.chapterId
}

const MISSING_CHAPTER_HINT =
  '还没有可写入的目标章。已有章请用实际 chapterId 或全书章号 targetOrderIndex；新章先用 chapter_create 建立，然后继续写入。'
const legacyMissingChapterHint =
  '未传 chapterId 且当前没有正在编辑的章节。请先用 novel_get_context 查看章节列表拿到 chapterId，或用 chapter_create 新建章节。'

const readbackEnabled = (ctx: ToolContext) => ctx.agentReviewReadbackEnabled ?? agentReviewReadbackEnabled(ctx.writingScope)
const sequentialWriting = (ctx: ToolContext) => ctx.sequentialWritingEnabled ?? sequentialWritingEnabled({ scope: ctx.writingScope })

function preparedChapterId(ctx: ToolContext, chapterId?: string) {
  if (ctx.durableContent && !ctx.durableContent.cursor) return chapterId?.trim() || ctx.durableContent.chapterId
  return ctx.durableContent?.chapterId ?? ctx.resolvedWriteChapterId
}

export async function resolveBodyWriteChapter(ctx: ToolContext, action: Parameters<typeof resolveChapterWriteTarget>[2],
  args: { chapterId?: string; targetOrderIndex?: number }) {
  if (!sequentialWriting(ctx)) return resolveChapterId(ctx, args.chapterId)
  return preparedChapterId(ctx, args.chapterId) ?? resolveChapterWriteTarget(ctx.transaction ?? prisma, ctx, action, args)
}

function recordWritingTarget(ctx: ToolContext, chapterId: string, revision: number) {
  if (ctx.transaction) return
  if (ctx.inlineChild || !sequentialWriting(ctx)) recordChapterBaseline(ctx.runId, chapterId, revision)
  else recordChapterWrite(ctx.runId, chapterId, revision)
}

/** Same identity and composition as the effect adapters; malformed inputs and
 * stale anchors remain the handler's existing errors. This never reserves work. */
export async function preflightChapterReviewWrite(ctx: ToolContext, name: string, raw: unknown) {
  const tool = name === 'chapter_write' ? chapterWriteTool : name === 'chapter_append' ? chapterAppendTool
    : name === 'chapter_edit_range' ? chapterEditRangeTool : null
  if (!tool || !isBodyWriteAction(name)) return null
  let parsed: ReturnType<typeof chapterEditArguments.safeParse> | ReturnType<typeof chapterWriteArguments.safeParse>
  try { parsed = tool.parameters.safeParse(normalizeToolInput(tool, raw, readbackEnabled(ctx))) } catch { return null }
  if (!parsed.success) return null
  const args = parsed.data
  const chapterId = await resolveBodyWriteChapter(ctx, name, args)
  if (!chapterId) return null
  const chapter = await findOwnedChapter(ctx, chapterId)
  if (!chapter) return null
  const baseline = ctx.durableContent?.expectedRevision ?? getChapterBaseline(ctx.runId, chapter.id)
  if (baseline !== null && baseline !== chapter.revision) return null
  let effect: ReturnType<typeof composeChapterBody>
  const scope = await readWritingScope(ctx.transaction ?? prisma, ctx)
  const conditionalBoundary = originalLocalEditBoundary(scope.spec)?.version === 3
  try {
    if (name === 'chapter_edit_range') {
      const editArgs = chapterEditArguments.parse(args)
      assertLocalEditArguments(scope.spec, editArgs)
      effect = composeChapterBody(chapter.content, 'range', editArgs,
        originalSelectionBoundary(scope.spec) || originalLocalEditBoundary(scope.spec) ? 1 : 2)
    } else if (readbackEnabled(ctx)) {
      const body = chapterWriteArguments.parse(args)
      effect = composeChapterBody(chapter.content, name === 'chapter_write' ? 'replace' : 'append', {
        content: normalizeAgentChapterBody(body.content, chapter, body.preserveChapterHeading),
      })
    } else effect = composeChapterBody(chapter.content, name === 'chapter_write' ? 'replace' : 'append', args)
  } catch (error) { if (error instanceof DataAccessError) return null; throw error }
  const conditional = conditionalBoundary ? await readReviewBoundEditPlan(ctx.transaction ?? prisma, ctx, chapter, { after: effect.after, ranges: effect.ranges ?? [] }) : null
  if (conditional && effect.after !== chapter.content && conditional.state !== 'findings_available') {
    return { kind: 'decision_required' as const, code: 'AUTHOR_LOCAL_SCOPE', guidance: conditional.guidance, conditional }
  }
  return readChapterReviewWriteAdmission(ctx.transaction ?? prisma, ctx, {
    chapterId, revision: chapter.revision, after: effect.after, editRanges: effect.ranges,
  })
}

/** 章节不存在时附带当前章节提示，帮模型一次性纠错而不是盲猜 */
async function buildChapterNotFound(ctx: ToolContext, chapterId: string): Promise<ToolResult> {
  let hint = ''
  try {
    const scope = await readWritingScope(ctx.transaction ?? prisma, ctx)
    const ids = scope.writing?.kind === 'bounded' ? scope.writing.targets.map(target => target.chapterId
      ?? scope.bindings?.targets.find(binding => binding.orderIndex === target.orderIndex)?.chapterId).filter((id): id is string => !!id) : []
    if (ids.length) hint = `本任务已冻结或绑定的章节编号：${ids.slice(0, 10).join('、')}。显式错误编号未被自动替换，请逐字复制真实编号纠正。`
  } catch { /* Diagnostics never manufacture a target when original scope cannot be read. */ }
  return projectConfirmedToolFailure(ctx, {
    outcome: 'failed',
    failureCode: 'CHAPTER_NOT_FOUND',
    summary: '章节编号不存在或不匹配',
    output: `章节 ${chapterId} 已归档、不存在或不属于当前作品。${hint}编辑器当前打开的旧章不决定本任务目标。必要时用 novel_get_context 核对真实章节列表；不要猜编号、重复建章或按同序号替换旧章节 ID。`,
  }, 'CHAPTER_NOT_FOUND')
}

/** 基线冲突检测：用户在 Agent 运行期间改过章节时不盲写 */
function buildConflictResult(chapterTitle: string, ctx?: ToolContext): ToolResult {
  const result: ToolResult = {
    outcome: 'failed',
    output: `冲突：章节《${chapterTitle}》在你上次读取后已被修改或归档。请先用 chapter_read 重新读取当前内容，再决定如何写入，避免覆盖用户的修改。`,
    summary: `《${chapterTitle}》存在编辑冲突，已阻止写入`,
  }
  return ctx ? projectConfirmedToolFailure(ctx, result, 'CHAPTER_REVISION_CONFLICT') : result
}

function assertChapterMutable(ctx: ToolContext, chapter: { id: string; title: string }) {
  if (ctx.protectedChapterIds?.has(chapter.id)) {
    throw new DataAccessError(
      409,
      'AUTHOR_SCOPE_PROTECTED',
      `作者明确要求前文保持不变，章节《${chapter.title}》属于本轮开始前已有内容，禁止写入、改名或改动结构。请只操作本轮新建章节。`,
    )
  }
}

async function writeChapterContent(
  ctx: ToolContext,
  chapterId: string,
  content: string,
  actionLabel: string,
  leakageCandidate: string,
  mutation: 'replace' | 'append',
  retainedFindings?: ChapterReviewRevisionOptions['retainedFindings'],
  preserveChapterHeading?: boolean,
  batch?: { writeBatchId?: string; writeBatchFinal?: boolean },
): Promise<ToolResult> {
  const chapter = await findOwnedChapter(ctx, chapterId)

  if (!chapter) {
    return buildChapterNotFound(ctx, chapterId)
  }
  assertChapterMutable(ctx, chapter)

  const baseline = getChapterBaseline(ctx.runId, chapter.id)
  if (baseline !== null && baseline !== chapter.revision) {
    return buildConflictResult(chapter.title, ctx)
  }

  const before = chapter.content
  if (ctx.assembledReplacement && (ctx.assembledReplacement.target !== chapter.id
    || ctx.assembledReplacement.chapterRevision !== chapter.revision)) return buildConflictResult(chapter.title, ctx)
  if (mutation === 'replace' && batch && partialReplacement(before, batch, !!ctx.assembledReplacement)) return {
    outcome: 'failed', failureCode: 'CHAPTER_PARTIAL_REPLACEMENT', output: partialChapterNotice, summary: '分段未覆盖已有正文',
  }
  const after = composeChapterBody(before, mutation, {
    content: readbackEnabled(ctx) ? normalizeAgentChapterBody(content, chapter, preserveChapterHeading) : content,
  }).after

  if (isAgent2FeatureEnabled('craftLibrary', ctx.userId) && leakageCandidate.trim().length >= 80) {
    await assertCraftOutputSafe({
      userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, chapterId: chapter.id, content: leakageCandidate,
    })
  }

  const updated = await updateOwnedChapterAtRevision(ctx, chapter, {
    content: after,
    wordCount: after.length,
  }, mutation, false, { retainedFindings })
  if (!updated) {
    return buildConflictResult(chapter.title, ctx)
  }
  if (sequentialWriting(ctx) || after !== before) recordWritingTarget(ctx, chapter.id, updated.revision)
  if (after === before) return unchangedChapterResult(chapter, ctx)
  await recalculateNovelStats(ctx.transaction ?? prisma, ctx.novelId)
  if (isAgent2FeatureEnabled('memory2', ctx.userId)) {
    await enqueueChapterMemoryExtraction({
      novelId: ctx.novelId, chapterId: chapter.id, chapterRevision: updated.revision, before, after,
    }, ctx.transaction)
  }

  return projectChapterBodyResult(ctx, {
    output: `已${actionLabel}章节《${chapter.title}》，当前正文 ${after.length} 字。`,
    summary: `${actionLabel}《${chapter.title}》 · ${after.length} 字`,
    display: {
      kind: 'chapterDiff',
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      before,
      after,
      appliedDirectly: true,
      revision: updated.revision,
    },
    snapshot: { target: 'chapter', targetId: chapter.id, field: 'content', previousValue: before },
  })
}

function unchangedChapterResult(chapter: { id: string; title: string; content: string; revision: number }, ctx: ToolContext): ToolResult {
  return projectChapterBodyResult(ctx, { output: `章节《${chapter.title}》正文未变化。`, summary: `未变化《${chapter.title}》 · ${chapter.content.length} 字`,
    display: { kind: 'chapterDiff', chapterId: chapter.id, chapterTitle: chapter.title, before: chapter.content, after: chapter.content,
      appliedDirectly: true, revision: chapter.revision } })
}

export const chapterCreateTool = defineTool({
  name: 'chapter_create',
  title: '新建章节',
  description:
    '创建空章节，续写只传 {"title":"章名"}。全书定位示例 {"title":"章名","position":8}，省略所有卷字段。作者指定卷内位置才传 positionInVolume 和已知的 volumeId 或 volumeOrder，此时省略 position。新卷用 volume_create。返回 chapterId 后用 chapter_write 保存，再建下一章。',
  coerceArgs(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const args = { ...raw } as Record<string, unknown>
    for (const key of ['position', 'volumeOrder', 'positionInVolume']) {
      const value = args[key]
      if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value)) continue
      const number = Number(value)
      if (Number.isSafeInteger(number) && number <= 2_147_483_647) args[key] = number
    }
    return args
  },
  parameters: z.object({
    title: z.string().min(1).max(120).describe('章节标题'),
    content: z.string().optional().describe('章节正文，可留空'),
    preserveChapterHeading: preserveChapterHeadingArgument,
    position: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('全书插入位置（仅“全书第 N 章”使用）。不得与 volumeId/volumeOrder/positionInVolume 混用'),
    volumeId: z.string().min(1).optional().describe('目标卷 ID；缺省时使用全书最后一个已有章节所在卷，而不是后方空卷'),
    volumeOrder: z.number().int().min(1).optional().describe('目标卷显示序号，例如“第二卷”传 2；与 volumeId 二选一'),
    positionInVolume: z.number().int().min(1).optional().describe('目标卷内位置；必须同时传 volumeId 或 volumeOrder'),
    newVolume: writingNewVolumeSchema.optional().describe('仅原冻结任务允许的未创建末尾章：PREPARE已决定新阶段时，提交同一新尾卷及前章收束原文证据；缺证据留当前卷，不能按章数切卷'),
  }).superRefine((args, refinement) => {
    const hasExplicitVolume = Boolean(args.volumeId) || args.volumeOrder !== undefined
    if (args.newVolume && (hasExplicitVolume || args.positionInVolume !== undefined)) refinement.addIssue({ code: 'custom', path: ['newVolume'], message: '新尾卷不能与固定卷或卷内位置混用' })
    if (args.volumeId && args.volumeOrder !== undefined) {
      refinement.addIssue({ code: 'custom', path: ['volumeOrder'], message: 'volumeId 与 volumeOrder 只能传一个' })
    }
    if (args.positionInVolume !== undefined && !hasExplicitVolume) {
      refinement.addIssue({ code: 'custom', path: ['positionInVolume'], message: '卷内位置必须同时指定 volumeId 或 volumeOrder' })
    }
    if (args.position !== undefined && args.positionInVolume !== undefined) {
      refinement.addIssue({ code: 'custom', path: ['position'], message: '全书位置不得与卷内位置混用；第 M 卷第 N 章请只传 volumeOrder/volumeId + positionInVolume' })
    }
  }),
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args): Promise<ToolResult> {
    const readback = readbackEnabled(ctx)
    const content = readback ? normalizeAgentChapterBody(args.content ?? '', { title: args.title, content: '' }, args.preserveChapterHeading) : args.content ?? ''
    if (!ctx.transaction && isAgent2FeatureEnabled('craftLibrary', ctx.userId) && content.trim().length >= 80) {
      await assertCraftOutputSafe({ userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, content })
    }
    if (ctx.durableCreate) {
      const captured = { ...ctx, protectedChapterIds: new Set(ctx.protectedChapterIds), toolAuthority: new Map(ctx.toolAuthority), durableCreate: { ...ctx.durableCreate, lease: { ...ctx.durableCreate.lease }, cursor: { ...ctx.durableCreate.cursor } } }
      const normalize = (raw: unknown) => {
        const parsed = chapterCreateTool.parameters.parse(normalizeToolInput(chapterCreateTool, raw, readback))
        return Object.fromEntries(Object.entries({ ...parsed, title: parsed.title.trim() }).filter(([, value]) => value !== undefined))
      }
      const effective = chapterCreateTool.parameters.parse(normalize(args))
      return executeDurableCreate(captured, effective, normalize, tx => chapterCreateTool.execute({ ...captured, durableCreate: undefined, transaction: tx }, effective))
    }
    const alreadyCreatedId = ctx.transaction ? undefined : getCreatedChapter(ctx.runId, args.title) ?? undefined
    if (alreadyCreatedId && !await findOwnedChapter(ctx, alreadyCreatedId)) return buildChapterNotFound(ctx, alreadyCreatedId)
    let semanticTransition: ToolResult['semanticTransition']
    const create = async (tx: Prisma.TransactionClient) => {
      ctx.signal.throwIfAborted()
      await assertAgentManuscriptCurrent(tx, ctx)
      const { slot, volumeId: requestedVolumeId, positionInVolume, chapters, scope: frozen } = await resolveWritingCreateTarget(tx, ctx, args, alreadyCreatedId)
      {
        const boundId = slot?.chapterId ?? frozen.bindings?.targets.find(item => item.orderIndex === slot?.orderIndex)?.chapterId ?? alreadyCreatedId
        if (boundId) {
          const existing = await tx.chapter.findFirst({ where: { id: boundId, authorId: ctx.userId, ...activeChapterScope(ctx.novelId) }, include: { volume: { select: { title: true, orderIndex: true } } } })
          if (!existing) throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '原目标章节已归档或消失，不能创建替代身份。')
          ctx.signal.throwIfAborted()
          return { ...existing, scopeReused: true }
        }
      }
      const tailVolumeId = slot && !args.newVolume
        ? (await readTailVolumeBinding(tx, ctx, slot.orderIndex, frozen)).binding?.volumeId
        : undefined
      if (tailVolumeId && requestedVolumeId && tailVolumeId !== requestedVolumeId) {
        throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '章节位置与本任务已创建的真实尾卷不一致。')
      }
      const beforeHash = await readSemanticStructureHash(tx, ctx.novelId)
      if (args.newVolume && (ctx.inlineChild || ctx.sandboxMode === 'read_only' || ctx.protectedChapterIds?.size)) {
        throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '子执行、只读或受保护任务不能为章节新建尾卷。')
      }
      const newVolume = args.newVolume ? await createWritingTailVolume(tx, ctx, slot?.orderIndex ?? args.position ?? 0, args.newVolume) : null
      const effectivePosition = slot?.orderIndex ?? args.position
      const globalTarget = effectivePosition
        ? await tx.chapter.findFirst({ where: { ...activeChapterScope(ctx.novelId), orderIndex: effectivePosition } })
        : null
      const lastExisting = await tx.chapter.findFirst({
        where: activeChapterScope(ctx.novelId),
        orderBy: { orderIndex: 'desc' },
        select: { volumeId: true },
      })
      const placement = await resolveChapterPlacement(
        tx,
        ctx.novelId,
        resolveAgentChapterVolumeId({
          requestedVolumeId: newVolume?.id ?? tailVolumeId ?? slot?.volumeId ?? requestedVolumeId,
          globalTargetVolumeId: globalTarget?.volumeId,
          lastExistingVolumeId: lastExisting?.volumeId,
        }),
        slot?.positionInVolume ?? positionInVolume ?? globalTarget?.orderInVolume,
      )
      // The placement API clamps positions. Frozen slots must match the actual
      // insertion, never the unclamped request that happened to name a slot.
      const resolvedOrder = slot ? chapters.filter(item => item.volume.orderIndex < placement.volume.orderIndex).length + placement.position + 1 : null
      if (slot && (resolvedOrder !== slot.orderIndex || slot.volumeId && placement.volume.id !== slot.volumeId
        || slot.positionInVolume !== undefined && placement.position + 1 !== slot.positionInVolume)) {
        throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '实际创建位置不匹配原始请求的冻结章节目标，本次未创建章节。')
      }
      const chapterCount = await tx.chapter.count({ where: activeChapterScope(ctx.novelId) })
      ctx.signal.throwIfAborted()
      const created = await tx.chapter.create({
        data: {
          novelId: ctx.novelId,
          authorId: ctx.userId,
          title: requireChapterTitle(args.title),
          content,
          volumeId: placement.volume.id,
          orderInVolume: -(placement.count + 1),
          orderIndex: -(chapterCount + 1),
          wordCount: content.length,
          status: 'draft',
          visibility: 'public',
        },
      })
      await placeCreatedChapter(tx, ctx.novelId, created, placement.volume.id, placement.position)
      const result = await tx.chapter.findFirstOrThrow({
        where: { id: created.id, ...activeChapterScope(ctx.novelId), authorId: ctx.userId },
        include: { volume: { select: { title: true, orderIndex: true } } },
      })
      if (slot && (result.orderIndex !== slot.orderIndex || result.volumeId !== placement.volume.id || result.orderInVolume !== placement.position + 1
        || slot.volumeId && result.volumeId !== slot.volumeId || slot.positionInVolume !== undefined && result.orderInVolume !== slot.positionInVolume)) {
        throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '创建后的章节位置与冻结目标不一致，本次事务需要回滚。')
      }
      if (slot) await bindWritingChapter(tx, ctx, slot.orderIndex, result.id)
      await bindCreatedChapterWritingPlan(tx, ctx, result)
      semanticTransition = { targetId: ctx.novelId, beforeHash, afterHash: await readSemanticStructureHash(tx, ctx.novelId) }
      if (content && isAgent2FeatureEnabled('storyCompiler', ctx.userId)) {
        await recordStoryCompilerWrite({ userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId,
          chapterId: result.id, chapterOrderIndex: result.orderIndex, chapterRevision: result.revision }, tx)
      }
      ctx.signal.throwIfAborted()
      return { ...result, scopeReused: false }
    }
    const chapter = ctx.transaction ? await create(ctx.transaction) : await prisma.$transaction(create)
    if (!chapter.scopeReused) await recalculateNovelStats(ctx.transaction ?? prisma, ctx.novelId)
    if (!ctx.transaction) {
      recordWritingTarget(ctx, chapter.id, chapter.revision)
      if (!chapter.scopeReused) recordCreatedChapter(ctx.runId, args.title, chapter.id)
    }
    if (!chapter.scopeReused && content && isAgent2FeatureEnabled('memory2', ctx.userId)) {
      await enqueueChapterMemoryExtraction({
        novelId: ctx.novelId, chapterId: chapter.id, chapterRevision: chapter.revision, before: '', after: content,
      }, ctx.transaction)
    }


    return {
      output: `${chapter.scopeReused ? '复用原请求已绑定的' : '已原子创建'}全书第 ${chapter.orderIndex} 章《${chapter.title}》，位于第 ${chapter.volume.orderIndex} 卷《${chapter.volume.title}》卷内第 ${chapter.orderInVolume} 章，chapterId=${chapter.id}${!chapter.scopeReused && (args.position || args.positionInVolume) ? '，后续章节顺序已自动校正' : ''}${chapter.content ? `，当前正文 ${chapter.content.length} 字` : '（暂无正文）'}。${chapter.scopeReused ? '本次未创建、改名或写入章节。' : '创建已成功。'}后续必须复用该 chapterId，禁止重建同名章。`,
      ...(semanticTransition ? { semanticTransition } : {}),
      observedState: { kind: 'chapter', id: chapter.id, revision: chapter.revision },
      ...(chapter.scopeReused ? { chapterCreateReuse: { version: 1 as const, userId: ctx.userId, novelId: ctx.novelId, chapterId: chapter.id, revision: chapter.revision } } : {}),
      summary: `${chapter.scopeReused ? '复用' : '新建'}第 ${chapter.orderIndex} 章《${chapter.title}》 · ${chapter.volume.title}${chapter.scopeReused ? '（未创建）' : ''}`,
      // 带正文创建时返回 chapterDiff（空基线→全绿新增），前端才能挂上绿增红减的审查条；空章节仍用 chapterRef
      // 普通执行从事件恢复版本；可恢复执行已将版本记录在 observedState 中。
      display: !chapter.scopeReused && chapter.content
        ? {
            kind: 'chapterDiff',
            chapterId: chapter.id,
            chapterTitle: chapter.title,
            before: '',
            after: chapter.content,
            appliedDirectly: true,
            revision: chapter.revision,
          }
        : { kind: 'chapterRef', chapterId: chapter.id, title: chapter.title, wordCount: chapter.wordCount,
            ...(!ctx.transaction && sequentialWriting(ctx) ? { revision: chapter.revision } : {}) },
      ...(!chapter.scopeReused && content
        ? { snapshot: { target: 'chapter' as const, targetId: chapter.id, field: 'content', previousValue: '' } }
        : {}),
    }
  },
})

export const chapterWriteTool = defineTool({
  name: 'chapter_write',
  title: '写入章节正文',
  description:
    '用新内容整体覆盖已建章节的正文。连续写多章时，建当前章后可省略 chapterId，沿用当前写入目标；回读前文不会切换写入目标。明确回头写另一章时传 targetOrderIndex（全书章号）。已有正文先读再按作者要求修改，接着写请用 chapter_append。标题独立展示，正文默认从叙事开始；作者要求保留正文标题或作品已有此格式时照其要求。若目标位置和现有章名不符，先核对作者真正指定的章节再操作。',
  parameters: chapterWriteArguments,
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args) {
    const chapterId = await resolveBodyWriteChapter(ctx, 'chapter_write', args)
    if (!chapterId) {
      return projectConfirmedToolFailure(ctx, { outcome: 'failed', failureCode: 'CHAPTER_NOT_FOUND', output: sequentialWriting(ctx) ? MISSING_CHAPTER_HINT : legacyMissingChapterHint }, 'CHAPTER_NOT_FOUND')
    }
    if (ctx.durableContent) return executeDurableChapter(ctx, 'chapter_write', { ...args, chapterId })
    return writeChapterContent(ctx, chapterId, args.content, '覆盖写入', args.content, 'replace', args.retainedFindings, args.preserveChapterHeading, args)
  },
})

export const chapterAppendTool = defineTool({
  name: 'chapter_append',
  title: '追加章节正文',
  description: '把内容追加到当前写入章末尾，自动用空行分隔。回读其他章节不会切换目标；明确回到另一章追加时传其全书章号 targetOrderIndex。',
  parameters: chapterAppendArguments,
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args) {
    const chapterId = await resolveBodyWriteChapter(ctx, 'chapter_append', args)
    if (!chapterId) {
      return projectConfirmedToolFailure(ctx, { outcome: 'failed', failureCode: 'CHAPTER_NOT_FOUND', output: sequentialWriting(ctx) ? MISSING_CHAPTER_HINT : legacyMissingChapterHint }, 'CHAPTER_NOT_FOUND')
    }
    if (ctx.durableContent) return executeDurableChapter(ctx, 'chapter_append', { ...args, chapterId })
    return writeChapterContent(
      ctx,
      chapterId,
      args.content,
      '追加',
      args.content,
      'append',
      undefined,
      args.preserveChapterHeading,
    )
  },
})

export const chapterEditRangeTool = defineTool({
  name: 'chapter_edit_range',
  title: '改写章节片段',
  description:
    '按当前原文精确替换章节片段。相关改动优先合并为 patches（每次最多8处），也可连续调用单片段替换；每次 oldText 必须来自当前正文、唯一且不重叠，任一无效则本批全部不写入。单片段用 oldText/newText；仅作者选区提供坐标时用 start/end。批量与单片段参数互斥，每批为一次原子写入，调用次数不作为正文修订权限。',
  parameters: chapterEditArguments,
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args) {
    const chapterId = await resolveBodyWriteChapter(ctx, 'chapter_edit_range', args)
    if (!chapterId) {
      return projectConfirmedToolFailure(ctx, { outcome: 'failed', failureCode: 'CHAPTER_NOT_FOUND', output: sequentialWriting(ctx) ? MISSING_CHAPTER_HINT : legacyMissingChapterHint }, 'CHAPTER_NOT_FOUND')
    }
    if (ctx.durableContent) return executeDurableChapter(ctx, 'chapter_edit_range', { ...args, chapterId })
    const chapter = await findOwnedChapter(ctx, chapterId)

    if (!chapter) {
      return buildChapterNotFound(ctx, chapterId)
    }
    assertChapterMutable(ctx, chapter)

    const before = chapter.content

    let edit: ReturnType<typeof composeChapterEdit>
    const scope = await readWritingScope(ctx.transaction ?? prisma, ctx)
    try {
      assertLocalEditArguments(scope.spec, args)
      edit = composeChapterEdit(before, args, originalSelectionBoundary(scope.spec) || originalLocalEditBoundary(scope.spec) ? 1 : 2)
    } catch (error) {
      if (!(error instanceof DataAccessError)) throw error
      // Single-anchor legacy recovery still recognizes the historical receipt.
      const summary = args.patches && error.code === 'CHAPTER_ANCHOR_CONFLICT'
        ? chapterAnchorFailureSummary(error.message) : '正文片段需要纠正定位'
      return projectConfirmedToolFailure(ctx, { outcome: 'failed', failureCode: error.code, summary, output: `chapterId=${chapter.id}，当前 r${chapter.revision}。${error.message}` }, error.code)
    }

    const baseline = getChapterBaseline(ctx.runId, chapter.id)
    if (baseline !== null && baseline !== chapter.revision) {
      return buildConflictResult(chapter.title, ctx)
    }

    const after = edit.after
    const candidate = (args.patches ?? [args]).map(patch => patch.newText).join('\n')

    if (isAgent2FeatureEnabled('craftLibrary', ctx.userId) && candidate.trim().length >= 80) {
      await assertCraftOutputSafe({
        userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, chapterId: chapter.id, content: candidate,
      })
    }

    const updated = await updateOwnedChapterAtRevision(ctx, chapter, {
      content: after,
      wordCount: after.length,
    }, 'range', !!args.patches, { retainedFindings: args.retainedFindings, editRanges: edit.ranges })
    if (!updated) {
      return buildConflictResult(chapter.title, ctx)
    }
    if (sequentialWriting(ctx) || after !== before) recordWritingTarget(ctx, chapter.id, updated.revision)
    if (after === before) return unchangedChapterResult(chapter, ctx)
    await recalculateNovelStats(ctx.transaction ?? prisma, ctx.novelId)
    if (isAgent2FeatureEnabled('memory2', ctx.userId)) {
      await enqueueChapterMemoryExtraction({
        novelId: ctx.novelId, chapterId: chapter.id, chapterRevision: updated.revision, before, after,
      }, ctx.transaction)
    }

    return projectChapterBodyResult(ctx, {
      output: `已一次合并改写《${chapter.title}》${edit.ranges.length} 处，当前正文 ${after.length} 字。` + (ctx.chapterReviewWorkflowEnabled && after !== before
        ? chapterEditReadback(chapter.id, updated.revision, edit.ranges, ctx.agentReviewReadbackEnabled) : '写入回执仅证明实际文本变化，不代表全部意见已解决或新版已复核。'),
      summary: `改写《${chapter.title}》${edit.ranges.length} 处`,
      display: {
        kind: 'chapterDiff',
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        // 必须返回完整正文：前端审查态直接把 before/after 当整章内容构建 diff 视图与回滚快照，
        // 若只截片段会导致审查视图缺失未修改部分、撤销时整章被错误替换成片段
        before,
        after,
        appliedDirectly: true,
        revision: updated.revision,
      },
      snapshot: { target: 'chapter', targetId: chapter.id, field: 'content', previousValue: before },
    })
  },
})

export const chapterRenameTool = defineTool({
  name: 'chapter_rename',
  title: '重命名章节',
  description: '修改指定章节的标题。',
  parameters: z.object({
    chapterId: z.string().optional().describe('目标章节 ID；缺省时默认操作最近操作/当前正在编辑的章节'),
    title: z.string().min(1).max(120).describe('新的章节标题'),
  }),
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args) {
    const chapterId = await resolveChapterId(ctx, args.chapterId)
    if (!chapterId) {
      return { outcome: 'failed', failureCode: 'CHAPTER_NOT_FOUND', output: sequentialWriting(ctx) ? MISSING_CHAPTER_HINT : legacyMissingChapterHint }
    }
    const chapter = await findOwnedChapter(ctx, chapterId)

    if (!chapter) {
      return buildChapterNotFound(ctx, chapterId)
    }
    assertChapterMutable(ctx, chapter)

    const previousTitle = chapter.title
    const baseline = getChapterBaseline(ctx.runId, chapter.id)
    if (baseline !== null && baseline !== chapter.revision) {
      return buildConflictResult(chapter.title)
    }

    const title = requireChapterTitle(args.title)
    const updated = await updateOwnedChapterAtRevision(ctx, chapter, { title })
    if (!updated) {
      return buildConflictResult(chapter.title)
    }
    await recalculateNovelStats(ctx.transaction ?? prisma, ctx.novelId)
    if (!ctx.transaction) recordChapterBaseline(ctx.runId, chapter.id, updated.revision)

    return {
      output: `已把章节《${previousTitle}》重命名为《${title}》。`,
      summary: `章节改名《${title}》`,
      snapshot: { target: 'chapter', targetId: chapter.id, field: 'title', previousValue: previousTitle },
    }
  },
})
