import type { LibraryQuery } from './catalog-query.js'
import type { LibraryPage } from './library.js'

export const taskViews = ['summary', 'messages', 'instructions', 'attachments', 'tools', 'changes', 'failures', 'todos', 'pending'] as const
export type TaskHistoryView = typeof taskViews[number]
export type TaskChoice = { novelId: string; session?: string }
export type TaskHistory = {
  view: TaskHistoryView
  item?: number
  attachmentText?: boolean
  // These pins are issued by the catalog. Neither tool parameters nor free
  // text can specify a database identity or select an unseen same-name row.
  choices?: TaskChoice[]
  picked?: boolean
  pins?: { index: number; key: string; option?: string }[]
  fileList?: { issued: number; proof: string }
}

export function canSwitchView(view: TaskHistoryView) {
  return view === 'summary' || view === 'messages'
}

// A resolved name, a list of candidates and a history page are different
// evidence. Describe only the projection returned to this particular call.
export function historyEvidence(query: LibraryQuery, page: LibraryPage) {
  const { view, item } = query.taskHistory!
  const { facts, choices } = page
  if (choices?.length) return { ...facts, 范围: '仅同名候选，尚未查历史。等作者选定后再传 choice。' }
  if (facts.作品查询 || facts.会话查询) return { ...facts, 范围: '未定位唯一目标，未查历史。可用 sessions 核实会话名称，不能猜选。' }

  const history = facts.任务历史
  // Some reads resolve only metadata or an excerpt. Preserve that evidence
  // without interpreting the missing section as an empty result set.
  if (history === undefined && Object.keys(facts).length) {
    return { ...facts, 范围: '仅取得所列字段，缺少任务历史页，不能推断没有记录或已查遍。' }
  }
  if (!history || typeof history !== 'object' || !('分类' in history) || !('本页' in history) || !Array.isArray(history.本页)) {
    return { error: 'tool_unavailable', 提示: '未取得所需分类的历史页，无法核实。不要按空页回答或重复查询。' }
  }
  if (history.分类 !== view) return { error: 'incompatible_context', 提示: '返回的分类与本次请求不一致，不能引用。' }
  if (query.taskHistory?.attachmentText) {
    if (!history.本页.length) return { error: 'missing_target', 提示: '未找到可读取的同名附件。请核实完整文件名和会话。' }
    const [row] = history.本页
    if (typeof row?.正文 === 'string') return { error: 'tool_unavailable', 提示: row.正文 }
  }
  const target = query.session || query.title ? '指定会话' : query.novelId || query.titles?.length ? '指定作品' : '本人可查会话'
  const scope = target + (query.keyword ? '、原关键词' : '') + (item ? '、指定记录' : '') +
    (item || !canSwitchView(view) ? '，已限定 ' + view : '')
  const limit = view === 'changes' ? '仅含部分工具的变更记录，需核实是否应用，不能据此断言正文没改过。' :
    view === 'pending' ? '仅待授权和待回答事项，不能判定任务是否完成。' :
      view === 'todos' ? '仅最新清单，不能代表实际完成情况。' : '不能据此断言已查遍或作者从未提过。'
  return { ...facts, 范围: scope + '。' + (history.本页.length === 0 ? '本页无可展示的匹配。' : '仅本页可见内容。') + limit }
}
