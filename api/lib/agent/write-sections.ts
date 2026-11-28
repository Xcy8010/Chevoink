import { z } from 'zod'

export const writeCutoffCounts = z.object({
  plan: z.number().int().min(0).max(3),
  chapter: z.number().int().min(0).max(3),
}).strict()
export type WriteFamily = keyof z.infer<typeof writeCutoffCounts>

export function stalledWriteReason(counts: z.infer<typeof writeCutoffCounts>) {
  const family = counts.plan === 3 ? '计划' : counts.chapter === 3 ? '章节' : undefined
  return family && `模型连续三轮未能为${family}生成完整写入参数，分段重试已暂停。此前成功保存的部分仍可继续。`
}

export function writeFamily(name: string): WriteFamily | undefined {
  if (name === 'plan_save') return 'plan'
  if (name === 'chapter_write' || name === 'chapter_append') return 'chapter'
}

const BATCH_GUIDANCE = '同一次长写入的首段与所有追加沿用同一writeBatchId。仅最后一段设置writeBatchFinal=true，前面各段省略。对同一文件的独立修改不沿用该标识。'
export const WRITE_SECTION_GUIDANCE = '长篇新建或续写每轮只生成一次完整写入，正文建议不超过1000字符。新计划首节成功后，同一planId用mode=append和最新回执版本逐节追加。新建并确认空章时chapter_write写首组自然段，其余用chapter_append追加到同一章。已有稿件先读取；仅明确续写才追加，局部修改正文用chapter_edit_range。对非空计划或章节的整体替换必须一次完整、原子写入，无法完整替换时保留原稿并说明。每段等回执再写下一段，全部完成才交付。' + BATCH_GUIDANCE

export function incompleteWriteGuidance(name: string, receivedChars: number, repeated = false): string | undefined {
  const family = writeFamily(name)
  if (!family) return undefined
  const target = repeated ? Math.min(125, Math.floor(receivedChars / 4)) : Math.min(500, Math.floor(receivedChars / 2))
  const size = target >= 100 ? `下一次正文控制在${target}字符以内` : '下一次仅生成一个完整短段'
  const route = family === 'plan'
    ? '已有计划先plan_read核对。新计划首节保存后或明确续写时，用同一planId、mode=append及回执contentHash作为expectedContentHash追加。'
    : '先chapter_read核对目标章。新建且已确认空章时chapter_write写首段；后续或明确续写时用chapter_append追加到同一章。已有正文的局部修订用chapter_edit_range。'
  return `本次写入因供应商输出上限未执行。${route}分段时${size}，每轮一个完整片段，等回执再写尚缺部分。非空稿件的整份替换必须一次完整、原子写入，无法完整替换时保留原稿并报告；禁止先覆盖首段、擅自改为续写或补括号执行残文。保留原交付总量。${BATCH_GUIDANCE}`
}

/** Count provider rounds, not sibling tool calls. Reads cannot replenish a failed write. */
export function updateWriteCutoffs(counts: z.infer<typeof writeCutoffCounts>, cutoffs: Set<WriteFamily>, saved: Set<WriteFamily>): string | undefined {
  for (const family of saved) counts[family] = 0
  for (const family of cutoffs) {
    if (saved.has(family)) continue
    counts[family] = Math.min(3, counts[family] + 1)
  }
  return stalledWriteReason(counts)
}

export const writeBatchFields = {
  writeBatchId: z.string().trim().min(1).max(64).optional().describe('一次长写入需分批时生成唯一短标识，首段及随后各段复用。同一文件的独立修改省略。仅用于展示进度。'),
  writeBatchFinal: z.boolean().optional().describe('仅在同一 writeBatchId 的最后一段置为 true。'),
}
