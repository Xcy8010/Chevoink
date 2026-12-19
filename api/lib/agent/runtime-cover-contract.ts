import { imagePriceSchema } from '../billing/image-price.js'
import { z } from 'zod'
import { FIXED_NOVEL_COVER_SIZE } from '../../../shared/contracts/index.js'
import { buildCoverSelectionQuestion } from '../../../shared/contracts/agent-cover-question.js'
import { runtimeJson } from './runtime-common.js'
import type { ToolResult } from './tools/types.js'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const coverRouteSchema = z.object({ modelConfigId: z.string().min(1).max(64).optional(), modelConfigRevision: z.number().int().positive().optional(),
  routeId: z.string().uuid().optional(), provider: z.string().min(1), modelName: z.string().min(1), baseUrl: z.string().min(1), providerMode: z.string(), quality: z.string().optional() }).strict()
const coverCommonSchema = z.object({ novelId: z.string().min(1), title: z.string(), displayTitle: z.string().nullable(),
  designBrief: z.string().min(1).optional(),
  references: z.array(z.object({ number: z.number().int().positive(), url: z.string().min(1).max(1024) }).strict()).min(1).max(4).optional(),
  prompt: z.string().min(4), count: z.number().int().min(1).max(2), size: z.literal(FIXED_NOVEL_COVER_SIZE),
  assetIds: z.array(z.string().uuid()).min(1).max(2),
  route: coverRouteSchema,
  contentPolicy: z.literal(true).optional(),
  fallbackRoutes: z.array(coverRouteSchema).min(1).max(7).optional(),
}).strict()
export const coverWorkSchema = z.discriminatedUnion('version', [
  coverCommonSchema.extend({ version: z.literal(1), tariff: z.literal('image_call_6000_v1'), amountMilli: z.literal(6000) }),
  coverCommonSchema.extend({ version: z.literal(2), tariff: z.literal('image_call_scheduled_v2'), amountMilli: z.number().int().nonnegative(), price: imagePriceSchema }),
]).refine(value => value.assetIds.length === value.count && new Set(value.assetIds).size === value.count && (value.version === 1 || value.price.amountMilli === value.amountMilli))
export type CoverWork = z.infer<typeof coverWorkSchema>
export const coverChildSchema = z.object({ version: z.literal(1), parentInputHash: hash, workHash: hash,
  routeIndex: z.number().int().min(1).max(7).optional(), chargeKey: z.string(), usageLogId: z.string(), request: z.unknown() }).strict()
export function coverRouteWork(work: CoverWork, index: number): CoverWork {
  const route = index === 0 ? work.route : work.fallbackRoutes?.[index - 1]
  if (!route) throw new Error('封面备用线路不属于原请求。')
  return index === 0 ? work : { ...work, route }
}
export const coverChargeKey = (parentId: string, index: number) => `image:${parentId}${index ? `:route:${index}` : ''}`
export function coverProviderPrompt(work: CoverWork) {
  // Existing paid requests keep the exact provider input they were admitted with.
  return work.designBrief ? work.designBrief + '\n以下为创作要求，说明文字不上封面。\n' + work.prompt : work.prompt
}
export function coverRequest(work: CoverWork) {
  const endpoint = work.references ? work.route.baseUrl.replace(/\/images\/(?:generations|edits)\/?$/, '/images/edits') : work.route.baseUrl
  return runtimeJson({ endpoint, ...(work.references && { references: work.references }), body: { model: work.route.modelName, prompt: coverProviderPrompt(work), size: work.size, n: work.count,
    ...(work.route.quality !== undefined ? { quality: work.route.quality } : {}) } }).value
}
const coverUnitCommonSchema = z.object({ operationId: z.string(), parentOperationId: z.string(), attemptId: z.string(),
  parentInputHash: hash, requestHash: hash, resultHash: hash, debitId: z.string(), chargeKey: z.string(),
  units: z.literal(1),
  outcome: z.enum(['images', 'empty', 'rejected', 'invalid']) }).strict()
export const coverUnitSchema = z.discriminatedUnion('tariff', [
  coverUnitCommonSchema.extend({ tariff: z.literal('image_call_6000_v1'), chargedMilli: z.literal(6000) }),
  coverUnitCommonSchema.extend({ tariff: z.literal('image_call_scheduled_v2'), chargedMilli: z.number().int().min(0).max(2147483647) }),
])
export const coverUnitUsage = { source: 'fixed_unit', promptTokens: null, completionTokens: null, cacheHitTokens: null, cacheMissTokens: null } as const

/** Never re-embed provider base64 in a bounded operation/cursor receipt. */
export function coverProjection(images: Array<{ id: string; imageUrl: string }>): ToolResult {
  const usable = images.filter(image => image.imageUrl.length <= 8192 && !image.imageUrl.startsWith('data:'))
  if (usable.length !== images.length) return { outcome: 'failed', failureCode: 'COVER_STORAGE_PENDING',
    output: `封面候选已保存：${images.map(image => `coverAssetId ${image.id}`).join('；')}。图片存储尚未完成；保留原候选及原响应，不能据此重新生成。可对原 coverAssetId 使用 view_image 核验，存储恢复仅处理这些候选。`,
    summary: '封面候选已保存，图片存储待恢复' }
  return { output: `已生成 ${images.length} 张封面候选图：${images.map((image, index) => `候选${index + 1}：coverAssetId ${image.id}，候选图 url ${image.imageUrl}`).join('；')}。先用 view_image 核对主视觉、书名和公开署名，缺字或漏署名要如实说明，不得声称核对通过或自行重复付费生成。作者明确委托选图时，可用 cover_apply 应用符合要求的已有候选。需要作者选图时，按以下参数调用 ask_user：${JSON.stringify(buildCoverSelectionQuestion(images))}。仅列出可用候选，保留对应图片 ID 和展示顺序。作者选「暂不应用」时保留候选。`,
    summary: `生成 ${images.length} 张封面候选`, display: { kind: 'coverImages', images: images.map(image => ({ id: image.id, url: image.imageUrl })) } }
}

const pairInput = z.object({ input: z.object({ coverPair: z.literal(true), callId: z.string(),
  work: z.object({ count: z.literal(2), assetIds: z.array(z.string()).length(2) }) }) })
const candidates = z.object({ toolResult: z.object({ display: z.object({ kind: z.literal('coverImages'),
  images: z.array(z.object({ id: z.string().min(1), url: z.string().min(1) })).min(1).max(2) }) }) })

// A local interaction, authenticated by the generation receipt rather than a
// model turn. Old operations without the pair marker retain their original frame.
export function coverSelectionTurn(operationId: string, input: unknown, result: unknown, callId: string) {
  const source = pairInput.safeParse(input).data?.input
  const images = candidates.safeParse(result).data?.toolResult.display.images
  if (!source || source.callId !== callId || !images || new Set(images.map(image => image.id)).size !== images.length
    || images.some((image, index) => image.id !== source.work.assetIds[index])) return
  const prompt = buildCoverSelectionQuestion(images)
  if (images.length === 1) prompt.question = '本次只返回一张候选图，要将它设为作品封面吗？'
  return { role: 'assistant' as const, content: null, coverSelectionSource: operationId, toolCalls: [
    { id: 'pick_' + operationId, name: 'ask_user', arguments: JSON.stringify(prompt) },
  ] }
}
