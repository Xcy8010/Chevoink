import type { AgentPersonalizationSettings } from '../../../shared/contracts/agent-personalization.js'
import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { privateAccountValue } from './account-insights.js'

type Preferences = Omit<AgentPersonalizationSettings, 'memoryEnabled'>
type Key = keyof Preferences
export type Profile = { nickname?: string; bio?: string }
export type PreferenceRead = Key[] | 'all'
export type Request = { read?: 'profile' | 'preferences'; field?: Key | keyof Profile; fields?: PreferenceRead;
  previewProfile?: true; expectedProfileVersion?: string; profile?: Profile; preferences?: Partial<Preferences> }

// The same labels and choices as the Studio settings page. Only a literal
// value supplied for one of these fields can become a cloud preference.
export const labels = {
  style: '基础风格和语气', warmth: '亲切程度', enthusiasm: '热情程度', detail: '回答详略',
  emoji: '表情符号', format: '标题与列表', customInstructions: '回答偏好',
} satisfies Record<Key, string>
export const choices = {
  style: { natural: '默认', professional: '专业', direct: '直率', partner: '创作搭档' },
  warmth: { less: '克制', default: '默认', more: '更亲切' },
  enthusiasm: { less: '平稳', default: '默认', more: '更积极' },
  detail: { less: '简短', default: '默认', more: '详细' },
  emoji: { less: '少量', default: '默认', more: '多用' },
  format: { less: '少用', default: '默认', more: '多用' },
} satisfies { [K in Exclude<Key, 'customInstructions'>]: Record<Preferences[K], string> }
export const preferenceKeys = Object.keys(labels) as Key[]
export function privateValue(text: string) {
  return isSensitiveMemory(text) || privateAccountValue(text)
}

// Public profile fields cannot honor audience restrictions. A veto anywhere
// outside the supplied literal cancels the entire edit, including mixed ones.
export function restrictsDisclosure(intent: string) {
  return /(?:别(?!人)|不|勿|莫|拒绝|禁止|无需|避免|没同意).{0,24}(?:公开|公布|公示|展示|显示|发布|分享|披露|泄露|透露|外传|外显|对外|可见|告诉别人)/u.test(intent)
    || /(?:别(?!人)|不|勿|拒绝|禁止|无需).{0,12}(?:他人|别人|外人|其他人|其他用户|所有人|任何人|大家|陌生人|让人).{0,8}(?:看|见|知道|访问|浏览)/u.test(intent)
    || /(?:只|仅)(?:限|有|允许|供|能|让|想让|给|对|向){0,3}(?:我(?:自己|本人)?|自己|本人|个人|好友|朋友|联系人|粉丝)(?:才|可以|能|可|有权|来|能够){0,3}(?:见|看|查看|查阅|公开|展示|显示|阅读|知道|访问|打开|浏览)/u.test(intent)
    || /(?:只|仅)(?:给|供|写给|留给|保留给|限)(?:我自己|自己|本人)|非公开|(?:私密|私有|保密|隐藏)(?:模式|状态|起来)?(?:了|吧|哦|啊)?(?:$|[,。;!、])/u.test(intent)
}
