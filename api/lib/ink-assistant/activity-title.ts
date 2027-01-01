import { visibleAgentActivityTitle } from '../../../shared/agent-activity-title.js'
import type { ActivityKind } from '../../../shared/ink-activity.js'
import type { ActionOffer } from './action-tools.js'
import type { RecordEntry } from './store.js'

// Only check display metadata against an already chosen and admitted action.
// No title is ever used to select a tool, identify a work or prove success.
const reading = /^(?:查看|查阅|阅读|重读|通读|翻阅|查找|检索|核对|核查|检查|对照|梳理|比对|分析|整理|统计|查证|查|读|看).+/u
const writing = /^(?:构思|构建|搭建|设计|安排|撰写|起草|编写|续写|改写|创作|拟定|推演|展开|打磨|润色|补写|推敲|完善|写|拟).+/u
const artwork = /^(?:绘制|绘画|勾勒|绘|画|设计|构思|构图|生成|调整|修改|重绘|描绘|制作).+/u
const lookup = /^(?:查找|整理|查阅|查询|搜集|搜索|搜寻|检索|清点|查看|核对|统计|盘点|计算|查|数).+/u

function matches(kind: ActivityKind, text: string) {
  switch (kind) {
    case 'cover': return artwork.test(text) && /封面|构图|画面|排版/u.test(text)
    case 'drawing': return artwork.test(text) && !text.includes('封面')
    case 'books': return lookup.test(text) && /书|作品|创作环境/u.test(text)
    case 'tasks': return lookup.test(text) && /任务|进度|创作|会话/u.test(text)
    case 'recalling': return lookup.test(text) && /记忆|对话|记录|约定/u.test(text)
    case 'preferences': return lookup.test(text) && /设置|偏好/u.test(text)
    case 'information': case 'searching': return lookup.test(text) || reading.test(text)
    case 'checking': case 'comparing': case 'reading': case 'materials': case 'organizing':
      return reading.test(text) || /^(?:校对|复核|校验|排查|辨析|比照|梳理|还原).+/u.test(text)
    case 'outline': case 'composing': case 'writing': case 'assigning':
      return writing.test(text) || reading.test(text) || /^(?:复核|校对|复查|审阅|规划|铺设|串联|编排|拆解|修改|修订).+/u.test(text)
    default: return false
  }
}

export function activityAction(kind: ActivityKind, title?: string) {
  if (typeof title !== 'string' || title.length > 24) return
  const text = visibleAgentActivityTitle(title)
  if (!text || !/^\p{Script=Han}{3,8}$/u.test(text) ||
    /已|完成|成功|失败|结束|完毕|撤回|确认|授权|支付|密码|口令|密钥|令牌|账号|隐私|私密|私有|凭据|机密|证件|住址|电话|手机号|邮箱|指令|提示词|思考/u.test(text)) return
  if (matches(kind, text)) return text
}

export function workAction(row: RecordEntry, kind: ActivityKind, title?: string) {
  if (row.tools?.private || row.privateReceipt || row.accountContext || row.communityPrivate || row.hidden || row.followUp) return
  return activityAction(kind, title)
}

// Keep a title beside its own proposal. Waiting for permission is not yet
// drawing or running a delegated job, even if both appear in this batch.
export function titleOffer(row: RecordEntry, offer: ActionOffer, title: string) {
  const { action } = offer
  const kind = action.kind === 'draw' ? action.draw.shape === 'jacket' ? 'cover' : 'drawing' :
    action.kind === 'submit' ? action.delivery.mode === 'search' ? 'searching' : action.delivery.mode === 'cover' ? 'cover' : 'assigning' : undefined
  const label = kind && workAction(row, kind, title)
  if (label) offer.workTitle = label
}
