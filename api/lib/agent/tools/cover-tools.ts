import { createHash } from 'node:crypto'
import { z } from 'zod'

import { FIXED_NOVEL_COVER_SIZE } from '../../../../shared/contracts/index.js'
import { buildCoverSelectionQuestion } from '../../../../shared/contracts/agent-cover-question.js'
import { generateCoverImageData } from '../../ai-service.js'
import { AGENT_COVER_DESIGN } from '../../cover-design.js'
import { runtimeJson } from '../runtime-common.js'
import { DataAccessError, prisma } from '../../prisma.js'
import { enforceCoverTitleInPrompt } from './cover-prompt.js'
import { MAX_AGENT_IMAGE_COUNT } from '../../../../shared/contracts/agent-attachments.js'
import { defineTool, type ToolContext } from './types.js'
import { applyCoverSelection, prepareCoverSelection } from './cover-application.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import { coverCandidateCount, readCoverGenerationSource } from '../cover-generation-authority.js'

const WRITE_PERMISSION = { plan: 'deny', build: 'allow', review: 'deny' } as const

/** Only the current author's message establishes the numbered image list. */
export async function coverAttachments(ctx: ToolContext, numbers?: number[], sourceMessageId?: string, originalCoverAssetId?: string) {
  if (originalCoverAssetId) {
    ctx.signal.throwIfAborted()
    const asset = await (ctx.transaction ?? prisma).coverAsset.findFirst({
      where: { id: originalCoverAssetId, ownerUserId: ctx.userId, novelId: ctx.novelId }, select: { imageUrl: true },
    })
    if (!asset?.imageUrl.startsWith('/api/uploads/novel-covers/')) throw new DataAccessError(400, 'COVER_REFERENCE_INVALID', '原封面不可用，未提交生图。')
    return [asset.imageUrl]
  }
  if (!numbers?.length) return undefined
  ctx.signal.throwIfAborted()
  const message = await (ctx.transaction ?? prisma).agentMessage.findFirst({
    // Resume creates a new run without copying the initial user message.
    where: { sessionId: ctx.sessionId, role: 'user', ...(sourceMessageId && { id: sourceMessageId }),
      ...(ctx.durableCover || sourceMessageId ? {} : { runId: ctx.runId }),
      run: { userId: ctx.userId, novelId: ctx.novelId, ...(ctx.durableCover ? { taskRootId: ctx.durableCover.lease.taskRootId } : {}) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { parts: true },
  })
  const parts = Array.isArray(message?.parts) ? message.parts : []
  const images = parts.flatMap(part => part && typeof part === 'object' && !Array.isArray(part)
    && part.type === 'attachment' && part.kind === 'image' ? [part.url] : [])
  const urls = numbers.map(n => images[n - 1])
  if (numbers.some((n, i) => i > 0 && n <= numbers[i - 1]) || !urls.every((url): url is string => typeof url === 'string' && url.startsWith('/api/uploads/agent-attachments/'))) {
    throw new Error('请按本轮作者上传图片的顺序指定不重复的有效图号，未提交生图。')
  }
  ctx.signal.throwIfAborted()
  return urls
}

export function savedCoverPrompt(hash: string | undefined, current: string | null) {
  if (!hash) return
  if (!current || runtimeJson(current).hash !== hash) throw new DataAccessError(409, 'COVER_PROMPT_CHANGED', '保存的提示词已更改，重新读取后再使用。')
  return current
}

/** 生成封面候选图（复用现有生图与 CoverAsset 存储实现） */
export const coverGenerateTool = defineTool({
  name: 'cover_generate',
  title: '生成封面',
  description:
    '按提示词生成封面候选图（3:4 竖版书封），生成结果会展示给用户挑选。已有设计直接沿用，无需重新设计或保存。修改已有封面必须传 originalCoverAssetId，修改上传图传 referenceImageNumbers。作者要求参考本轮上传图时必须传 referenceImageNumbers，按上传顺序指定图号。提示词逐图说明借鉴部位，例如图1只参考构图、图2只参考字形，未授权的附件不传。最多4张参考图，超过时先请作者选择。单张可能需要几分钟。按作者指定的张数生成；默认一次生成两张候选，分别设计不同构图，由作者选择后应用。仅当作者要求一张时传 count=1，单张也可确认应用，不因选图或应用失败而重新生图。' + AGENT_COVER_DESIGN,
  parameters: z.object({
    prompt: z
      .string()
      .min(4)
      .max(2000)
      .describe('封面提示词（中文，含主体/氛围/构图/风格关键词）。平台规定书封必须带作品名：提示词必须要求画面包含书名标题文字，严禁写「无文字/没有文字/no text」类负向约束（服务端也会强制纠正）'),
    savedPromptHash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('沿用当前已保存提示词时传作品快照的 savedPromptHash，按真实版本原样生成'),
    originalCoverAssetId: z.string().trim().min(1).max(64).optional().describe('修改本作品已有封面时传真实封面 ID，不与上传图号混用'),
    referenceImageNumbers: z.array(z.number().int().min(1).max(MAX_AGENT_IMAGE_COUNT)).min(1).max(4).optional().describe('本轮需要参考的图片序号，从1开始，仅数图片。按原顺序填写，最多4张，提示词中的图号按传入顺序从1计。'),
    count: z.number().int().min(1).max(2).optional().describe('生成张数，默认 2，最多 2'),
  }).refine(value => !value.originalCoverAssetId || !value.referenceImageNumbers, '请选择一个原图来源'),
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args) {
    ctx.signal.throwIfAborted()
    const novel = await prisma.novel.findFirst({
      where: { id: ctx.novelId, authorId: ctx.userId },
      select: { title: true, displayTitle: true, coverPrompt: true },
    })

    if (!novel) {
      return { outcome: 'failed', failureCode: 'NOVEL_NOT_FOUND', output: '未找到当前作品。' }
    }

    const studio = ctx.agentReviewReadbackEnabled ?? agentReviewReadbackEnabled()
    const source = ctx.coverGenerationSource ?? await readCoverGenerationSource(prisma, ctx)
    const replyKey = (id: string) => 'reply-cover:' + createHash('sha256').update(id).digest('hex')
    const operationId = replyKey(source.sourceMessageId)
    // Pre-upgrade stable runs used the model call ID. Recover only genuine
    // calls journalled for this run after the last consumed author input.
    const legacyKey = (id: string) => 'legacy-cover:' + createHash('sha256').update(ctx.runId + ':' + id).digest('hex')
    const events = source.legacySince ? await prisma.agentRunEvent.findMany({
      where: { runId: ctx.runId, run: { userId: ctx.userId, novelId: ctx.novelId, sessionId: ctx.sessionId },
        type: 'tool.call', createdAt: { gte: source.legacySince } }, select: { payload: true },
    }) : []
    const previous = events.flatMap(({ payload }) => {
      const call = z.object({ type: z.literal('tool.call'), toolName: z.enum(['ask_user', 'cover_generate']), callId: z.string() }).safeParse(payload).data
      return call ? [call.toolName === 'cover_generate' ? legacyKey(call.callId) : replyKey('ask:' + ctx.runId + ':' + call.callId)] : []
    })
    const old = await (await import('../../image-operation.js')).frozenAgentImage(ctx.userId, ctx.novelId, [
      operationId, legacyKey(ctx.callId), ...previous,
      ...(source.answerId ? [replyKey('ask:' + ctx.runId + ':' + source.answerId)] : []),
    ])
    // 服务端强制保险：清洗「无文字」类负向短语，并确保提示词要求封面带书名标题文字
    const finalPrompt = old?.prompt ?? savedCoverPrompt(args.savedPromptHash, novel.coverPrompt) ?? (studio ? source.authorBrief : undefined) ?? enforceCoverTitleInPrompt(args.prompt.trim(), novel.title, novel.displayTitle)

    const references = old ? undefined : await coverAttachments(ctx, args.referenceImageNumbers, source.imageMessageId ?? source.sourceMessageId, args.originalCoverAssetId)
    const { images } = await generateCoverImageData(ctx.userId, old ?? {
      operationId,
      prompt: finalPrompt,
      ...(args.originalCoverAssetId && { editOriginal: true }),
      ...(references && { referenceImageUrl: references[0], ...(references.length > 1 && { additionalReferenceImageUrls: references.slice(1) }) }),
      size: FIXED_NOVEL_COVER_SIZE,
      count: coverCandidateCount(studio ? source : undefined, args.count),
      novelId: ctx.novelId,
    }, { signal: ctx.signal })

    if (images.length === 0) {
      return { outcome: 'failed', failureCode: 'COVER_GENERATION_EMPTY', output: '封面生成失败：图像服务没有返回结果，可稍后重试或调整提示词。' }
    }

    const candidates = images
      .map((image, index) => `候选${index + 1}：coverAssetId ${image.id}，候选图 url ${image.imageUrl}`)
      .join('；')

    return {
      output: `已生成 ${images.length} 张封面候选图：${candidates}。先用 view_image 核对主视觉、书名和公开署名，缺字或漏署名要如实说明，不得声称核对通过或自行重复付费生成（实际提示词「${finalPrompt.slice(0, 120)}」）。作者明确委托选图时，可用 cover_apply 应用符合要求的已有候选。需要作者选图时，按以下参数调用 ask_user：${JSON.stringify(buildCoverSelectionQuestion(images))}。仅列出可用候选，保留对应图片 ID 和展示顺序。作者选「暂不应用」时保留候选。`,
      summary: `生成 ${images.length} 张封面候选`,
      display: {
        kind: 'coverImages',
        images: images.map((image) => ({ id: image.id, url: image.imageUrl })),
      },
    }
  },
})

/** 把已生成的封面应用为作品封面 */
export const coverApplyTool = defineTool({
  name: 'cover_apply',
  title: '应用封面',
  coerceArgs(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('assetId' in raw)) return raw
    const { assetId, ...rest } = raw
    if ('attachmentUrl' in rest || 'coverAssetId' in rest) {
      if ('coverAssetId' in rest && rest.coverAssetId === assetId && !('attachmentUrl' in rest)) return rest
      // Ambiguous targets must fail normal validation, never throw out of the tool loop.
      return { ...rest, coverAssetId: null }
    }
    return { ...rest, coverAssetId: assetId }
  },
  description: '按作者明确要求，把候选图或当前任务中作者上传的图片设为当前作品封面。按作者选择或明确委托决定 coverAssetId；序号按最近实际展示顺序。上传图片传真实 attachmentUrl，二选一。使用已有图片，不重新生成。',
  parameters: z.object({
    coverAssetId: z.string().trim().min(1).max(64).optional().describe('要应用的封面候选资源 ID'),
    attachmentUrl: z.string().min(1).max(1024).optional().describe('当前任务的用户图片附件 URL'),
  }).refine(value => Boolean(value.coverAssetId) !== Boolean(value.attachmentUrl), '请选择一个封面候选或图片附件'),
  permission: WRITE_PERMISSION,
  readOnly: false,
  async execute(ctx, args) {
    const cover = await prepareCoverSelection(ctx, args)
    return prisma.$transaction(tx => applyCoverSelection(ctx, cover, tx))
  },
})
