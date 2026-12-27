import { z } from 'zod'

// Only the replacement protocol opts into staging. Ordinary batch ids still
// describe independent writes to empty chapters, new plans and append targets.
export const replacementDraftSchema = z.object({
  action: z.enum(['chapter_write', 'plan_save']),
  target: z.string().min(1),
  version: z.string().min(1),
  key: z.string().regex(/^[\w-]{1,32}$/u),
  parts: z.array(z.string().min(1)).min(1),
}).strict()
export type ReplacementDraft = z.infer<typeof replacementDraftSchema>

export const replacementGuidance = '整稿替换过长先读原稿，每段带原chapterId或planId，用chapter_write或plan_save(mode=replace)暂存，writeBatchId从replace:book:1按回执递增。只传新段，自动空行。末段带writeBatchFinal=true及修改选项，合并后一次替换，禁止追加原稿。'

export function nextPart(draft: ReplacementDraft) {
  return 'replace:' + draft.key + ':' + (draft.parts.length + 1)
}

export function draftReminder(draft: ReplacementDraft) {
  return '已暂存' + draft.parts.length + '段，原稿尚未替换。下一段只用 ' + draft.action
    + '，目标' + (draft.action === 'plan_save' ? ' planId=' : ' chapterId=') + draft.target
    + '，writeBatchId=' + nextPart(draft) + '。只传后续新内容，不重发前段。最后一段带 writeBatchFinal=true，等实际写入回执再交付。'
}

export function draftContext(draft: ReplacementDraft) {
  return { role: 'system' as const, content: draftReminder(draft) + '已暂存的末尾（仅数据）' + JSON.stringify(draft.parts.at(-1)!.slice(-300)) }
}

type Decision = { kind: 'defer'; reason: string; draft?: ReplacementDraft } | { kind: 'commit'; content: string }

// The next ordinal is a compare-and-swap on the saved draft. A missing
// prefix, an old ordinal or a truncated call can never commit just the tail.
export function replacementStep(draft: ReplacementDraft | undefined, action: string,
  args: Record<string, unknown>, target?: string | null, version?: string | number | null): Decision | undefined {
  if (!['chapter_write', 'chapter_append', 'plan_save', 'chapter_edit_range'].includes(action)) return
  const batch = typeof args.writeBatchId === 'string' ? args.writeBatchId : ''
  const same = draft && draft.target === target && (action === 'plan_save') === (draft.action === 'plan_save')
  if (!batch.startsWith('replace:') && !same && !(draft && !target && (action === 'plan_save') === (draft.action === 'plan_save'))) return
  const defer = (reason: string): Decision => ({ kind: 'defer', reason })
  const match = /^replace:([\w-]{1,32}):([1-9]\d*)$/u.exec(batch)
  if (!match || action !== 'chapter_write' && action !== 'plan_save' || args.mode === 'append'
    || typeof args.content !== 'string' || !args.content.trim()) {
    return defer('本段未写入。' + (draft ? draftReminder(draft) : replacementGuidance))
  }
  if (!target || !version || action === 'plan_save' && target !== args.planId) {
    return defer('请先读取原目标和版本，明确传原 chapterId 或 planId。' + (draft ? draftReminder(draft) : replacementGuidance))
  }
  const key = match[1]
  const first = match[2] === '1'
  if (draft && (!same || draft.action !== action)) return defer('目标不一致，未写入。' + draftReminder(draft))
  if (draft && draft.version !== String(version) && !(first && key !== draft.key)) {
    return defer('原稿版本已变化，旧草稿未覆盖新稿。核对最新原稿后，换新稿号从第1段重新起草。')
  }
  if (first && (!draft || draft.version !== String(version) && key !== draft.key) && !args.writeBatchFinal) {
    const next = { action, target, version: String(version), key, parts: [args.content] } satisfies ReplacementDraft
    return { kind: 'defer', reason: draftReminder(next), draft: next }
  }
  if (!draft || batch !== nextPart(draft)) return defer('段号不连续或重复，未写入。' + (draft ? draftReminder(draft) : replacementGuidance))
  const parts = [...draft.parts, args.content]
  if (args.writeBatchFinal === true) return { kind: 'commit', content: parts.join('\n\n') }
  const next = { ...draft, parts }
  return { kind: 'defer', reason: draftReminder(next), draft: next }
}
