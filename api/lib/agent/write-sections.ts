import { z } from 'zod'

export const writeCutoffCounts = z.object({
  plan: z.number().int().min(0).max(3),
  chapter: z.number().int().min(0).max(3),
  planChars: z.number().int().nonnegative().optional(),
  chapterChars: z.number().int().nonnegative().optional(),
}).strict()
export type WriteFamily = 'plan' | 'chapter'

export function stalledWriteReason(counts: z.infer<typeof writeCutoffCounts>) {
  const family = counts.plan === 3 ? '计划' : counts.chapter === 3 ? '章节' : undefined
  return family && `模型连续三轮未能为${family}生成完整写入参数，分段重试已暂停。此前成功保存的部分仍可继续。`
}

export function writeFamily(name: string): WriteFamily | undefined {
  if (name === 'plan_save') return 'plan'
  if (name === 'chapter_write' || name === 'chapter_append') return 'chapter'
}

const BATCH_GUIDANCE = '同一次长写入的首段与所有追加沿用同一writeBatchId。仅最后一段设置writeBatchFinal=true，前面各段省略。对同一文件的独立修改不沿用该标识。'
export const LEGACY_PLAN_CONTENT_DESCRIPTION = 'Markdown正文。长计划分完整小节写入，每次建议不超过2000字符且只调用一次plan_save；首次保存首节，后续mode=append追加，不能缩短原目标或把首节说成全文完成。禁止占位文本'
export const LEGACY_PLAN_MODE_DESCRIPTION = '默认replace替换全文；长计划用append逐节追加，每次等待回执再写下一节'
export const PLAN_SAVE_GUIDANCE = '创作计划优先一次保存完整稿，单章细纲通常一次完成。只有篇幅超出当前模型输出或任务本身分阶段时，才按完整小节分段；后续用同一planId和mode=append。新建计划区分大纲与细纲；细纲关联已查看的父大纲和实际目标章节（chapterId或future全书章号）。复用本任务已读取的版本，目标篇章及所需资料已有时直接写，不重复查阅；真实保存回执足以确认成功。修订带原planId，整份替换一次交付，续写已有计划只读需要的尾段。'
export const WRITE_SECTION_GUIDANCE = '正文章节需分段时，每轮只生成一次完整写入。新建并确认空章时chapter_write写首组自然段，其余用chapter_append追加到同一章。已有稿件按任务读取需要的范围，局部修改用chapter_edit_range。对非空计划或章节的整体替换必须一次完整、原子写入。' + PLAN_SAVE_GUIDANCE + BATCH_GUIDANCE

export function incompleteWriteGuidance(name: string, receivedChars: number, repeated = false): string | undefined {
  if (name === 'chapter_edit_range') {
    return '本批片段没有写入。先用 chapter_read 核对目标章当前原文；每处使用最短且唯一的连续原文作为 oldText，保留完整 newText 和原修订范围，重新生成完整参数。互相依赖的替换仍在同一批提交；无法完整提交时保留原稿并说明。'
  }
  const family = writeFamily(name)
  if (!family) return undefined
  const target = repeated ? Math.min(125, Math.floor(receivedChars / 4)) : Math.min(500, Math.floor(receivedChars / 2))
  const size = target >= 100 ? `下一次正文控制在${target}字符以内` : '下一次仅生成一个完整短段'
  const route = family === 'plan'
    ? '已有计划先plan_read核对。新计划首节保存后或明确续写时，用同一planId、mode=append及回执contentHash作为expectedContentHash追加。'
    : '先chapter_read核对目标章。新建且已确认空章时chapter_write写首段；后续或明确续写时用chapter_append追加到同一章。已有正文的局部修订用chapter_edit_range。'
  return `本次写入因供应商输出上限未执行。${route}分段时${size}，每轮一个完整片段，等回执再写尚缺部分。非空稿件的整份替换必须一次完整、原子写入，无法完整替换时保留原稿并报告；禁止先覆盖首段、擅自改为续写或补括号执行残文。保留原交付总量。${BATCH_GUIDANCE}`
}

export function recordWriteCutoff(cutoffs: Map<WriteFamily, number>, family: WriteFamily, chars: number) {
  cutoffs.set(family, Math.min(cutoffs.get(family) ?? chars, chars))
}

/** Count provider rounds once. A materially smaller attempt gets room to finish
 * its section. The low-water mark only falls, so varying sizes cannot loop. */
export function updateWriteCutoffs(counts: z.infer<typeof writeCutoffCounts>, cutoffs: Map<WriteFamily, number>, saved: Set<WriteFamily>): string | undefined {
  for (const family of saved) {
    counts[family] = 0
    delete counts[`${family}Chars`]
  }
  for (const [family, chars] of cutoffs) {
    if (saved.has(family)) continue
    const sizeKey = `${family}Chars` as const
    const previous = counts[sizeKey]
    const shorter = previous !== undefined && chars < previous && chars <= previous / 2
    counts[family] = shorter ? 1 : Math.min(3, counts[family] + 1)
    if (previous === undefined || shorter) counts[sizeKey] = chars
  }
  return stalledWriteReason(counts)
}

export const writeBatchFields = {
  writeBatchId: z.string().trim().min(1).max(64).optional().describe('一次长写入需分批时生成唯一短标识，首段及随后各段复用。同一文件的独立修改省略。仅用于展示进度。'),
  writeBatchFinal: z.boolean().optional().describe('仅在同一 writeBatchId 的最后一段置为 true。'),
}
