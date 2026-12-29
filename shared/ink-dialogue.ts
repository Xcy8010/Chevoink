import type { InkAction } from './contracts/ink-assistant.js'

// Keep the user's explicit choice in the transcript after the control goes
// away. The visible text itself is never sufficient to perform an action.
export function choiceMessage(action: InkAction) {
  switch (action.kind) {
    case 'profileAvatarConfirm': return '确认更换公开头像'
    case 'draftBook': return action.accept ? '确认新建作品' : '取消'
    case 'global-memory': return action.accept ? '确认这次操作' : '取消'
    case 'actionConfirm': return '确认执行'
    case 'actionCancel': return '取消操作'
    case 'studioConfirm': return '确认交办'
    case 'studioCancel': return '取消交办'
    case 'authorModelConfirm': return '确认'
    case 'communitySendConfirm': return '确认发送'
    case 'profileAvatarCancel':
    case 'authorModelCancel':
    case 'communitySendCancel': return '取消'
    case 'choose-book': return '用作封面'
    case 'apply-cover': return '确认更换'
    case 'redeem': return '确认使用一张重置卡'
    case 'remember': if (!action.noteId && action.scope.kind === 'personal' && action.label === '称呼') return '叫我' + action.value + '吧'
  }
}

export const workLabels = {
  books: '正在查找作品', tasks: '正在检查创作进度', preferences: '正在核对设置',
  recalling: '正在查找记忆', information: '正在整理资料',
  thinking: '正在思考', checking: '正在核对原文', reading: '正在读章节',
  drawing: '正在画图', cover: '正在画封面', searching: '正在查资料',
  writing: '正在写作', organizing: '正在整理线索', assigning: '正在交办任务',
  comparing: '正在核对时间', applying: '正在换封面', confirming: '正在确认结果',
} as const
export type InkWork = keyof typeof workLabels
