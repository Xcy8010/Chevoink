import type { InkAction } from './contracts/ink-assistant.js'

// A button supplies structured consent. It is never an authored chat message.
export function choiceMessage(action: InkAction) {
  if (action.kind === 'remember' && !action.noteId && action.scope.kind === 'personal' && action.label === '称呼') return action.value
}

export const workLabels = {
  composing: '正在撰写', materials: '正在对照材料', outline: '正在构思大纲',
  attachment: '正在查看附件',
  taskRunning: '创作任务执行中', taskQueued: '创作任务排队中',
  books: '正在查找作品', tasks: '正在检查创作进度', preferences: '正在核对设置',
  recalling: '正在查找记忆', information: '正在整理资料',
  thinking: '正在思考', checking: '正在核对原文', reading: '正在读章节',
  drawing: '正在画图', cover: '正在画封面', searching: '正在查资料',
  writing: '正在写作', organizing: '正在整理线索', assigning: '正在交办任务',
  comparing: '正在核对时间', applying: '正在换封面', confirming: '正在确认结果',
} as const
export type InkWork = keyof typeof workLabels
