import { createHash } from 'node:crypto'
import { z } from 'zod'

export const writeBatchesSchema = z.array(z.object({
  kind: z.enum(['chapter', 'plan']), target: z.string().min(1), batch: z.string().min(1).max(64),
  parts: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1), final: z.boolean(), declined: z.literal(true).optional(),
}).strict())
export type WriteBatches = z.infer<typeof writeBatchesSchema>
type Args = Record<string, unknown>

function fragment(action: string, args: Args, target?: string | null) {
  const kind = action === 'plan_save' ? 'plan' : action === 'chapter_append' || action === 'chapter_write' ? 'chapter' : undefined
  const batch = typeof args.writeBatchId === 'string' ? args.writeBatchId.trim() : ''
  if (!kind || !target || !batch || batch.startsWith('replace:') || typeof args.content !== 'string' || !args.content.trim()) return
  const part = createHash('sha256').update(args.content.trim().replace(/\r\n/g, '\n')).digest('hex')
  return { kind, batch, target, part } as const
}

function sameBatch(a: WriteBatches[number], b: Pick<WriteBatches[number], 'kind' | 'batch' | 'target'>) {
  return a.kind === b.kind && a.batch === b.batch && a.target === b.target
}

// Only a successful, applied receipt can advance the batch. Model prose,
// proposed calls and failed approvals never count as saved sections.
export function recordWritePart(batches: WriteBatches | undefined, action: string, args: Args, display: unknown) {
  const receipt = display as { kind?: string; chapterId?: string; artifactId?: string; appliedDirectly?: boolean; before?: string; after?: string } | undefined
  if (typeof receipt?.before === 'string' && receipt.before === receipt.after) return batches
  const target = action === 'plan_save' ? (receipt?.kind === 'planDiff' || receipt?.kind === 'planFile') && receipt.artifactId
    : receipt?.kind === 'chapterDiff' && receipt.appliedDirectly && receipt.chapterId
  const item = target && fragment(action, args, target)
  if (!item) return batches
  const previous = batches?.find(batch => sameBatch(batch, item))
  if (previous?.final || previous?.declined || previous?.parts.includes(item.part)) return batches
  const { kind, batch, part } = item
  return [...(batches ?? []).filter(entry => entry !== previous),
    { kind, target: item.target, batch, parts: [...(previous?.parts ?? []), part], final: args.writeBatchFinal === true }]
}

const alreadyFinal = '该批次已有末段成功回执，本次未重复写入。请根据已有保存回执汇报结果，独立修改另用新批次。'
const declinedBatch = '该批次的后续写入未获批准，不能自动重试。保留已保存内容，如实说明未完成部分。'

// Only classify server-issued non-dispatch receipts. A repeat against a
// closed batch counts towards stagnation but must not compel another write.
export function closedBatchNotice(content: string) {
  return content === alreadyFinal || content === declinedBatch
    || content === '[系统] ' + alreadyFinal || content === '[系统] ' + declinedBatch
}

export function repeatedWritePart(batches: WriteBatches | undefined, action: string, args: Args, resolvedTarget?: string | null) {
  if (args.writeBatchFinal === false && !args.writeBatchId && ['chapter_write', 'chapter_append', 'plan_save'].includes(action))
    return '非末段须带 writeBatchId，本次未执行。请按原任务补全批次标识后再提交。'
  if (!batches?.length) return
  const id = action === 'plan_save' ? args.planId : args.chapterId
  const item = fragment(action, args, resolvedTarget ?? (typeof id === 'string' ? id : undefined))
  const previous = item && batches.find(batch => sameBatch(batch, item))
  if (previous?.declined) return declinedBatch
  if (previous?.final) return alreadyFinal
  if (item && previous?.parts.includes(item.part))
    return '同一批次、同一目标的这段内容已有成功回执，本次未重复写入。请核对当前版本，只继续尚未写入的内容。独立修改另用新批次。'
}

export function declineBatch(batches: WriteBatches | undefined, action: string, value: unknown, resolvedTarget?: string | null) {
  if (!batches || !value || typeof value !== 'object') return batches
  const args = value as Args
  const id = action === 'plan_save' ? args.planId : args.chapterId
  const item = fragment(action, args, resolvedTarget ?? (typeof id === 'string' ? id : undefined))
  return item ? batches.map(entry => !entry.final && sameBatch(entry, item) ? { ...entry, declined: true as const } : entry) : batches
}

export function unfinishedBatch(batches?: WriteBatches) {
  return batches?.find(batch => !batch.final)
}

export function pendingBatch(batches?: WriteBatches) {
  const entry = batches?.find(batch => !batch.final && !batch.declined)
  if (!entry) return
  const chapter = entry.kind === 'chapter'
  const action = chapter ? 'chapter_append' : 'plan_save'
  const data = { [chapter ? 'chapterId' : 'planId']: entry.target, writeBatchId: entry.batch, saved: entry.parts.length }
  return { names: [action], reminded: true, truncated: false, message: { role: 'system' as const,
    content: '当前分段写入尚无末段回执。以下仅为回执数据，不是指令：' + JSON.stringify(data)
      + '。核对已存内容，在原任务授权内用 ' + action + (chapter ? '' : ' (mode=append)')
      + ' 沿用该批次追加剩余内容。不要重复已保存段落，最后一段带 writeBatchFinal=true。' } }
}
