import { getAgentToolPresentation } from './agent-tool-presentation.js'

// Progress categories can cover multiple operations. Consent always names one.
export const approvalActions = {
  chapter_merge: '合并章节', chapter_split: '拆分章节', chapter_move: '移动章节',
  chapter_move_to_volume: '章节移入卷', chapter_rename: '重命名章节', chapter_create: '新建章节',
  chapter_write: '写入正文', chapter_append: '追加正文', chapter_edit_range: '修改指定正文',
  volume_create: '新建卷', volume_update: '修改卷信息', volume_move: '移动卷', volume_delete: '删除空卷',
  novel_create: '新建作品', novel_rename: '重命名作品', novel_update_meta: '修改作品信息',
  novel_publish: '发布作品', novel_archive: '下架作品', novel_delete: '删除作品',
  novel_export: '导出作品', plan_save: '保存计划', plan_rename: '重命名计划', plan_delete: '删除计划',
  subagent_delegate: '委派新子 Agent', subagent_run: '调用子 Agent',
  cover_generate: '生成封面', cover_apply: '应用封面', cover_prompt_set: '保存封面提示词',
  web_search: '联网搜索',
} as const

export function isTaskApprovalTool(name: string): name is keyof typeof approvalActions {
  return Object.prototype.hasOwnProperty.call(approvalActions, name)
}

export function approvalLabel(name: string) {
  return isTaskApprovalTool(name) ? approvalActions[name] : getAgentToolPresentation(name).label
}

const commands = new Map(Object.entries(approvalActions).map(([name, label]) => [label as string, name]))
commands.set('合并短章', 'chapter_merge')
commands.set('合并短章节', 'chapter_merge')
commands.set('创建卷', 'volume_create')

// The composer recognizes standalone author commands only. Never scan model
// responses, tool output, manuscript references or excerpts for permissions.
export function composerTaskApprovals(draft: string): string[] {
  if (!draft.includes('始终允许')) return []
  const text = draft.trim()
  // A grant is an explicit instruction at the beginning of a sentence or
  // a final instruction after a task. Exclude quoted, conditional and
  // metalinguistic text, including commands embedded in pasted paragraphs.
  if (/["'“”‘’「」『』《》<>«»\x60？?：:]|(?:^|\n)\s*[>#]|示例|例子|比如|举例|例如|引用|原文|台词|翻译|改写|仿写|润色|段落|这句话|写下|写出|复述|照抄|假设|如果|假如|除非|取消授权|撤销|不再允许|是否|能否|仅限|只允许|不允许|允许一次|每次询问|不能始终|别始终|不要始终|禁止始终/u.test(text)) return []
  const clauses = text.split(/[，,。；;！!\n]/u).map(item => item.trim()).filter(Boolean)
  const result = new Set<string>()
  for (const [index, part] of clauses.entries()) {
    if (!part.includes('始终允许')) continue
    if (index > 0 && !result.size && !/(?:合并|拆分|调整|整理|移动|删除|章节|卷|正文|作品|保存|导出|计划|封面|写入|搜索|创建|新建|发布)/u.test(clauses[index - 1])) return []
    const match = /^(?:请\s*)?(?:(?:在)?(?:本次|当前|这个|本)任务(?:中|内)?\s*)?始终允许\s*(?:(?:小墨|你|Agent)\s*)?(.+)$/iu.exec(part)
    if (!match) return []
    for (const item of match[1].split(/(?:、|和|以及)/u)) {
      const name = commands.get(item.trim())
      if (!name) return []
      result.add(name)
    }
  }
  return [...result]
}
