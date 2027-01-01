// Only describe work that the caller has actually accepted. These labels
// never authorize a tool, open a task, or change its state.
const descriptions = {
  composing: ['撰写长答', '正在撰写', '已回复'],
  materials: ['对照材料', '正在对照材料', '已回复'],
  outline: ['构思大纲', '正在构思大纲', '已回复'],
  attachment: ['查看附件', '正在查看附件', '已回复附件问题'],
  thinking: ['正在思考', '正在思考', '已回复'],
  books: ['查找作品', '正在查找作品', '已核对作品列表'],
  tasks: ['检查创作进度', '正在检查创作进度', '已核对创作进度'],
  preferences: ['核对设置', '正在核对设置', '已核对设置'],
  recalling: ['查找记忆', '正在查找记忆', '已核对记忆'],
  information: ['整理资料', '正在整理资料', '已整理资料'],
  confirming: ['核对结果', '正在确认结果', '已核对结果'],
  reading: ['查阅作品', '正在查阅作品', '已回复查阅请求'],
  checking: ['核对章节细节', '对照原文和设定', '已核对原文'],
  drawing: ['绘制插图', '正在画图', '插图已发到对话'],
  cover: ['绘制作品封面', '正在画封面', '封面已发到对话'],
  assigning: ['交办创作任务', '等待创作会话回复', '已收到会话回复'],
  comparing: ['核对故事时间线', '核对日期和顺序', '已对照时间线'],
  searching: ['查找写作资料', '正在查资料', '已找到相关资料'],
  organizing: ['整理故事线索', '对照章节里的线索', '已整理线索'],
  writing: ['修改章节', '正在整理文字', '已写好修改建议'],
  applying: ['更新作品封面', '确认使用的图片', '已换好封面'],
  reminder: ['定时提醒', '等到约定时间提醒你', '已发出提醒'],
  watch: ['持续关注', '正在留意变化', '关注已结束'],
} as const

export type ActivityKind = keyof typeof descriptions
export type ActivityState = 'running' | 'attention' | 'done' | 'cancelled'
export type InkActivity = {
  kind: ActivityKind
  title: string
  summary: string
  /** Optional, validated label for the currently running action only. */
  workTitle?: string
  /** Original author turn, only when both sides of a confirmed operation are readable. */
  requestId?: string
  /** Already linked model reply for a confirmed delegation. */
  responseId?: string
  /** Current, verified request for input from the delegated session. */
  needsInput?: 'question' | 'approval'
  state: ActivityState
  steps: Array<{ side: 'user' | 'ack' | 'ink'; title: string; state: ActivityState; summary?: string; nonNavigable?: true }>
}

export function activityName(kind: ActivityKind, message?: string) {
  if (!message) return descriptions[kind][0]
  const book = /《[^《》\n]{1,36}》/u.exec(message)?.[0] || ''
  const target = /「[^「」\n]{1,40}」/u.exec(message)?.[0]
  const part = /第[一二三四五六七八九十百零两0-9]{1,6}[章节卷]/u.exec(message)?.[0]
  const subject = book || part || ''
  switch (kind) {
    case 'checking':
      if (/寄信人|悬念|泄露|泄底/u.test(message)) return subject ? '核对' + (part || book) + '的悬念' : '核对开篇悬念'
      if (/潮汐|涨潮|退潮/u.test(message)) return '核对离港时的潮汐'
      if (subject) return '核对' + subject + '细节'
      break
    case 'drawing':
      if (/扉页/u.test(message)) return '绘制' + book + '扉页插图'
      if (/江景|红帆|小船/u.test(message)) return '绘制江景插图'
      break
    case 'cover': return '绘制' + (book || '作品') + '封面'
    case 'applying': return '更新' + (book || '作品') + '封面'
    case 'assigning': if (target) return '交给' + target; break
    case 'reading': if (book) return '查找' + book + '写作进度'; break
    case 'writing': if (subject) return '修改' + subject + (/结尾|最后|末尾/u.test(message) ? '结尾' : '正文'); break
    case 'searching': if (/平潮|潮汐|憩流/u.test(message)) return '查阅潮汐资料'; break
    case 'organizing': if (subject) return '整理' + subject + '线索'; break
    case 'reminder': if (/航海日志/u.test(message)) return '提醒核对航海日志'; break
    case 'watch': if (/渡船/u.test(message)) return '留意渡船的时间'; break
  }
  return descriptions[kind][0]
}

export function activityStep(kind: ActivityKind, state: ActivityState) {
  if (state === 'cancelled') return '已取消'
  if (state === 'attention') return '需要关注'
  return descriptions[kind][state === 'done' ? 2 : 1]
}

export function activityCopy(text: string) {
  return Array.from(text.replace(/\[([^\]\n]+)\]\([^)]+\)/gu, '$1').replace(/^[#>*\s-]+|\*\*|__|`/gu, '')
    .split(/\n|\s*\|/u)[0].replace(/\s+/gu, ' ').trim()).slice(0, 105).join('')
}
