import { replacementGuidance } from './replacement-draft.js'
import { z } from 'zod'

export const writeCutoffCounts = z.object({
  plan: z.number().int().min(0).max(3),
  chapter: z.number().int().min(0).max(3),
  planChars: z.number().int().nonnegative().optional(),
  chapterChars: z.number().int().nonnegative().optional(),
}).strict()
export type WriteFamily = 'plan' | 'chapter'

// Only pre-adaptive checkpoints used 3 to record a pause. Never resurrect a paused run.
export function stalledWriteReason(counts: z.infer<typeof writeCutoffCounts>) {
  const family = counts.plan === 3 ? '计划' : counts.chapter === 3 ? '章节' : undefined
  return family && `模型连续三轮未能为${family}生成完整写入参数，分段重试已暂停。此前成功保存的部分仍可继续。`
}

export function writeFamily(name: string): WriteFamily | undefined {
  if (name === 'plan_save') return 'plan'
  if (name === 'chapter_write' || name === 'chapter_append') return 'chapter'
}

const PRE_DRAFT_BATCH_GUIDANCE = '同一次长写入的首段与所有追加沿用同一writeBatchId。仅最后一段设置writeBatchFinal=true，前面各段省略。对同一文件的独立修改不沿用该标识。'
const BATCH_GUIDANCE = '新建和续写沿用同一writeBatchId。仅最后一段设置writeBatchFinal=true，前面各段省略。对同一文件的独立修改不沿用该标识。'
export const TODO_UPDATE_GUIDANCE = '待办单独调用，只传简短工作标签与必要字段，正文进写入工具。首次建表至少两项真实工作，省略id；更新只传有变化的项及回执原id，其余原项会保留。'
export const LEGACY_PLAN_CONTENT_DESCRIPTION = 'Markdown正文。长计划分完整小节写入，每次建议不超过2000字符且只调用一次plan_save；首次保存首节，后续mode=append追加，不能缩短原目标或把首节说成全文完成。禁止占位文本'
export const LEGACY_PLAN_MODE_DESCRIPTION = '默认replace替换全文；长计划用append逐节追加，每次等待回执再写下一节'
export const planPlaceholder = (text: string) => /^(placeholder|todo|tbd|n\/a|待补充|待填充|待完善|占位|暂无|略)[\s.。…]*$/i.test(text.trim())
export const PLAN_CONTENT_GUIDANCE = '大纲写主线、转折与结局；细纲落实本章行动、冲突、结果和章末承接。'
export const PLAN_SAVE_GUIDANCE = '创作计划优先一次保存完整稿。按可用输出余量合并相邻完整小节，截断时缩到一个未保存小节，成功后恢复批量，保留原篇幅，不与待办同轮。新建大纲或细纲只传标题、正文及必要类型和关联，省略planId和版本，不猜值。细纲关联已查看的父大纲及chapterId或future全书章号。修订复用原planId和回执版本，续写已有计划只读需要的尾段，追加用mode=append。' + replacementGuidance
export const WRITE_SECTION_GUIDANCE = '正文章节需分段时，每轮只生成一次完整写入。新建并确认空章时chapter_write写首组自然段，其余用chapter_append追加到同一章。已有稿件按任务读取需要的范围，局部修改用chapter_edit_range。对非空计划或章节的整体替换必须一次完整、原子写入。' + BATCH_GUIDANCE + PLAN_SAVE_GUIDANCE

export function planWriteRecoveryMaxChars(receivedChars: number, repeated: boolean) {
  return Math.min(repeated ? 125 : 500, Math.max(1, Math.floor(receivedChars / (repeated ? 4 : 2))))
}

export function incompleteWriteGuidance(name: string, receivedChars: number, repeated = false, previous: boolean | 'preDraft' = false): string | undefined {
  if (name === 'todo_write') {
    return '待办参数被截断，本轮未更新清单。若计划也被截断，先单独恢复一个计划小节，随后再处理确有变化的待办。' + TODO_UPDATE_GUIDANCE
  }
  if (name === 'chapter_edit_range') {
    return '本批片段没有写入。先用 chapter_read 核对目标章当前原文；每处使用最短且唯一的连续原文作为 oldText，保留完整 newText 和原修订范围，重新生成完整参数。互相依赖的替换仍在同一批提交；无法完整提交时保留原稿并说明。'
  }
  const family = writeFamily(name)
  if (!family) return undefined
  const target = planWriteRecoveryMaxChars(receivedChars, repeated)
  const size = target >= 100 ? `下一次正文控制在${target}字符以内` : '下一次仅生成一个完整短段'
  const route = family === 'plan'
    ? previous === true ? '已有计划先plan_read核对。新计划首节保存后或明确续写时，用同一planId、mode=append及回执contentHash作为expectedContentHash追加。'
      : '下一次写入请求只调用一次plan_save，只写尚未保存的一个完整小节。暂停同轮待办和其他工具调用。新建大纲只传 title、planKind 和 content，禁止猜测 planId 或哈希。仅追加已有计划时用回执的同一planId、mode=append，最近回执的contentHash可作expectedContentHash。无可核对的旧版本才先plan_read读取所需尾段。'
    : '先chapter_read核对目标章。新建且已确认空章时chapter_write写首段；后续或明确续写时用chapter_append追加到同一章。已有正文的局部修订用chapter_edit_range。'
  const end = previous ? `无法完整替换时保留原稿并报告；禁止先覆盖首段、擅自改为续写或补括号执行残文。保留原交付总量。${PRE_DRAFT_BATCH_GUIDANCE}`
    : `禁止先覆盖首段或补括号执行残文。保留原交付总量。${BATCH_GUIDANCE}${replacementGuidance}`
  return `本次写入因供应商输出上限未执行。${route}分段时${size}，每轮一个完整片段，等回执再写尚缺部分。非空稿件的整份替换必须一次完整、原子写入，${end}`
}

export function partialReplacement(original: string, args: { writeBatchId?: string; writeBatchFinal?: boolean }, assembled = false) {
  if (args.writeBatchId?.startsWith('replace:')) return !assembled || !args.writeBatchFinal
  return Boolean(original.trim() && (args.writeBatchFinal !== undefined || args.writeBatchId))
}

export const partialChapterNotice = '该章已有正文，不能用分段首稿覆盖。未写入。若要续写请用 chapter_append，局部修改用 chapter_edit_range，整章重写可一次提交完整新稿。' + replacementGuidance

export function recordWriteCutoff(cutoffs: Map<WriteFamily, number>, family: WriteFamily, chars: number) {
  cutoffs.set(family, Math.min(cutoffs.get(family) ?? chars, chars))
}

// Preserve the old receipt format. New windows only distinguish first and
// repeated failures for the existing tool observation. Size isn't progress.
export function updateWriteCutoffs(counts: z.infer<typeof writeCutoffCounts>, cutoffs: Map<WriteFamily, number>, saved: Set<WriteFamily>) {
  for (const family of saved) {
    counts[family] = 0
    delete counts[`${family}Chars`]
  }
  for (const [family, chars] of cutoffs) {
    if (saved.has(family)) continue
    const sizeKey = `${family}Chars` as const
    const previous = counts[sizeKey]
    const shorter = previous !== undefined && chars < previous
    counts[family] = shorter || !counts[family] ? 1 : 2
    if (previous === undefined || shorter) counts[sizeKey] = chars
  }
}

export const writeBatchFields = {
  writeBatchId: z.string().trim().min(1).max(64).optional().describe('新建或续写的分批进度标识保持不变。整稿替换分段暂存时用 replace:稿号:段号，从 1 递增，最终段才合并替换。'),
  writeBatchFinal: z.boolean().optional().describe('仅在同一 writeBatchId 的最后一段置为 true。'),
}
