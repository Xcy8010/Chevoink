import type { AdminInkQuota, AdminInkRun, AdminInkStep, AdminInkTab, InkTraceError } from '../../../../shared/contracts/admin-ink'

export const tabs: Record<AdminInkTab, string> = {
  runs: '运行记录', users: '用户统计', tools: '工具调用', costs: '额度与成本',
  tasks: '任务联动', memory: '记忆管理', errors: '异常记录', stats: '运行统计',
}

export const kinds: Record<AdminInkRun['kind'], string> = {
  adopt: '领养', profile: '伙伴设置', chat: '对话', remember: '记忆写入', assistantMemory: '记忆设置',
  forget: '记忆删除', delegate: '任务交办', search: '搜索', draw: '绘图', 'choose-book': '选择作品',
  'apply-cover': '应用封面', cover: '封面', profileAvatarConfirm: '确认头像', profileAvatarCancel: '取消头像',
  draftBook: '新建作品', revokePictureGrant: '撤回本书生图授权', actionConfirm: '确认操作', actionCancel: '取消操作', studioConfirm: '确认创作',
  studioCancel: '取消创作', craftConfirm: '确认文笔操作', communitySendConfirm: '确认发送', communitySendCancel: '取消发送',
  authorModelConfirm: '确认模型设置', authorModelCancel: '取消模型设置', 'global-memory': '全局记忆',
  redeem: '兑换', withdraw: '撤回', remind: '提醒', watch: '关注', reschedule: '调整时间', cancel: '取消',
  silence: '免打扰', reset: '重置', notice: '通知', result: '任务结果', proactive: '主动消息', unknown: '未知',
}

export const statuses: Record<AdminInkRun['status'], string> = {
  done: '运行结束', pending: '处理中', queued: '排队中', running: '运行中', 'cancel-pending': '取消中',
  attention: '需处理', awaiting: '等待用户操作',
  unknown: '未知', failed: '运行失败', cancelled: '已取消',
}
export const quotaStates: Record<AdminInkQuota['state'], string> = {
  normal: '正常', exhausted: '已耗尽', trialEnded: 'Free 一次性体验结束', unadopted: '未领养',
  disputed: '异常消耗', pending: '待结算', unknown: '未知',
}
export const errors: Record<InkTraceError, string> = {
  timeout: '超时', no_receipt: '未收到回执', denied: '权限不足', invalid: '参数无效', unavailable: '服务不可用',
  conflict: '冲突', interrupted: '中断', commit_failed: '落库失败', client_failed: '客户端应用失败', unknown: '未知',
}
export const subjects: Record<NonNullable<AdminInkStep['subject']>, string> = {
  chapter: '作品章节', assistantName: '伙伴名称', assistantLook: '伙伴形象', accountName: '账号昵称',
  accountProfile: '账号资料', userAddress: '私人称呼', memory: '记忆', studio: '创作区',
}

const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
})
export function time(value: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)) : '未知'
}
export function metric(value?: number | null, unit = '', precision = 2) {
  if (value == null || !Number.isFinite(value)) return '未知'
  const rounded = value.toLocaleString('zh-CN', { maximumFractionDigits: precision })
  if (value > 0 && rounded === '0') return '<' + (10 ** -precision).toFixed(precision) + unit
  return rounded + unit
}
export function recovery(q: AdminInkQuota) {
  if (q.state === 'unadopted') return '不适用'
  if (q.plan === 'free') return '一次性体验，无每日重置'
  return time(q.recoversAt)
}
export function runsLink(userId: string, tab: AdminInkTab = 'runs') {
  return '/admin/ink-runs?' + new URLSearchParams({ tab, userId })
}
export function profileLink(userId: string) {
  return '/admin/users/' + encodeURIComponent(userId) + '?tab=ink'
}

export function inkAccountLink(userId: string) {
  return '/admin/ink-runs?' + new URLSearchParams({ view: 'adopters', userId })
}

export function inkChatLink(userId: string) {
  return '/admin/ink-runs?' + new URLSearchParams({ view: 'chats', chat: userId })
}
