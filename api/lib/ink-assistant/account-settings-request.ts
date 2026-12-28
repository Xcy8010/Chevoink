import type { AgentPersonalizationSettings } from '../../../shared/contracts/agent-personalization.js'
import { AGENT_PERSONALIZATION_LIMITS } from '../../../shared/contracts/agent-personalization.js'
import { workOnHold } from '../../../shared/ink-work-intent.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { privateAccountValue } from './account-insights.js'

type Preferences = Omit<AgentPersonalizationSettings, 'memoryEnabled'>
type Key = keyof Preferences
type Profile = { nickname?: string; bio?: string }
export type PreferenceRead = Key[] | 'all'
type Request = { read?: 'profile' | 'preferences'; field?: Key | keyof Profile; fields?: PreferenceRead;
  profile?: Profile; preferences?: Partial<Preferences> }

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

function fieldName(raw: string, preceding?: Request) {
  const name = raw.replace(/\s+/gu, '')
  const profile = /^(?:我(?:的|在)?)?(?:(?:启创)?墨域(?:上|里)?的?)?(?:账[号户][里上中]?的?)?(?:个人(?:主页|资料|信息)[里上中]?的?)?(?:公开|个人)?(昵称|名称|名字|简介)$/u.exec(name)
  if (profile && (preceding?.profile || /账号|账户|墨域|个人|公开|^我的(?:昵称|简介)$/u.test(name))) {
    return profile[1] === '简介' ? 'bio' : 'nickname'
  }
  const field = name.replace(/^(?:我的?)?(?:(?:启创)?墨域的?)?(?:(?:创作区|写作助手|Agent|AI助手|账号|账户)的?)?(?:云端的?)?(?:个性化(?:设置)?(?:里|中)?的?)?/iu, '')
  if (field === '自定义指令') return 'customInstructions'
  if (/^(?:基础风格|语气风格|语气和风格|风格和语气|交流风格|基础语气)$/u.test(field)) return 'style'
  if ((preceding?.preferences || /创作区|个性化|写作助手|云端|Agent/iu.test(name)) && /^(?:风格|语气)$/u.test(field)) return 'style'
  if (field === '标题和列表') return 'format'
  return preferenceKeys.find(key => labels[key] === field)
}

function readRequest(text: string): Request | undefined {
  const name = text.replace(/^(?:查看|查询|看看|看一?下|查一?下|告诉我|列出|读一下|显示)(?:一下|下)?/u, '')
    .replace(/^(?:当前|现在)(?:的)?/u, '').replace(/(?:现在|当前)?(?:是什么|有哪些|有什么|是啥|怎么样|怎么设置的|是怎样的|是多少|如何)?[呢吗?？]*$/u, '')
  if (/^(?:我(?:的)?)?(?:(?:启创)?墨域的?)?(?:(?:账号|账户|创作区|写作助手)的?)?(?:云端)?个性化(?:设置|偏好)?$/u.test(name)) return { read: 'preferences' }
  const field = fieldName(name)
  if (field) return { read: field === 'nickname' || field === 'bio' ? 'profile' : 'preferences', field }
}

function literal(text: string) {
  const raw = text.trim().replace(/^(?:[:：]\s*)/u, '')
  const { quoted } = maskAuthorQuotations(raw)
  const quote = quoted[0]
  if (quote?.kind === 'quotation' && quote.start === 0 && quote.end === raw.length && quote.closed) {
    return raw.slice(quote.contentStart, quote.contentEnd).trim()
  }
  if (quoted.some(span => !span.closed || span.kind !== 'title') || /[”」』’]|(?:呢|吗|么|的话|怎样|怎么样|好不好|如何|能否|合不合适|可不可以|行不行|之前|的时候)$/u.test(raw)) return
  if (/^(?:什么|哪种|哪个|啥|你说的|上文|上面|上一条|前面|那个|这个|刚才|你推荐的|你觉得|你帮我|帮我写|随便|任意)/u.test(raw)) return
  return raw.replace(/(?:吧|就好|就行)$/u, '').trim()
}

function setField(request: Request, name: string, raw: string, clear: boolean) {
  const key = fieldName(name, request)
  if (!key || clear && key !== 'bio' && key !== 'customInstructions') return false
  const value = clear ? '' : literal(raw)
  if (value === undefined || !clear && !value || privateValue(value)) return false
  if (key === 'nickname' || key === 'bio') {
    if (request.profile?.[key] !== undefined || value.length > (key === 'nickname' ? 30 : 200)) return false
    if (key === 'nickname' && /[，,。、；;：:！!]|(?:还是|或者|比如|然后|同时|之前|之后)/u.test(value)) return false
    request.profile = { ...request.profile, [key]: value }
    return true
  }
  if (request.preferences?.[key] !== undefined) return false
  if (key === 'customInstructions') {
    if (value.length > AGENT_PERSONALIZATION_LIMITS.customInstructions) return false
    request.preferences = { ...request.preferences, customInstructions: value }
    return true
  }
  const option = key === 'style' && value === '自然' ? '默认' : key === 'emoji' && value === '少用' ? '少量'
    : key === 'detail' && /^(?:简洁|简略|精简)$/u.test(value) ? '简短' : value
  const match = Object.entries(choices[key]).find(([, label]) => label === option)
  if (!match) return false
  request.preferences = { ...request.preferences, [key]: match[0] }
  return true
}

// A persistent, explicit instruction to the writing assistant, never an
// instruction about this reply or the companion's own speaking style.
function writingHabit(input: string): Request | undefined {
  const text = input.normalize('NFKC').replace(/\s+/gu, '')
  const scoped = /^(?:(?:让|请)?(?:写作助手|创作区的?写作助手|写作Agent)(?:以后|今后|往后|默认)|(?:以后|今后|往后)(?:请|让)?(?:写作助手|创作区的?写作助手|写作Agent))都?(.+)$/iu.exec(text)
    ?? /^(?:把|将)?(?:创作区|写作助手|写作Agent)的?(?:写作习惯|写作偏好|回答习惯)(?:改|调整|设置|设)(?:成|为)(.+)$/iu.exec(text)
  if (!scoped) return
  const value = scoped[1].replace(/(?:一点儿?|一?些|点)?(?:吧|就好)?$/u, '')
  const detail = /^(?:回答|回复|答复)?得?(?:更|尽量)?(简短|简洁|简略|精简|详细|详尽)$/u.exec(value)
  if (detail) return { preferences: { detail: detail[1].startsWith('详') ? 'more' : 'less' } }
  const usage = /^(?:回答|回复)?(?:时|里)?([少多])用(表情(?:符号)?|标题[和与]列表)$/u.exec(value)
  if (usage) return { preferences: { [usage[2].startsWith('表情') ? 'emoji' : 'format']: usage[1] === '少' ? 'less' : 'more' } }
}

// Public profile fields cannot honor audience restrictions. A veto anywhere
// outside the supplied literal cancels the entire edit, including mixed ones.
function restrictsDisclosure(intent: string) {
  return /(?:别(?!人)|不|勿|莫|拒绝|禁止|无需|避免|没同意).{0,24}(?:公开|公布|公示|展示|显示|发布|分享|披露|泄露|透露|外传|外显|对外|可见|告诉别人)/u.test(intent)
    || /(?:别(?!人)|不|勿|拒绝|禁止|无需).{0,12}(?:他人|别人|外人|其他人|其他用户|所有人|任何人|大家|陌生人|让人).{0,8}(?:看|见|知道|访问|浏览)/u.test(intent)
    || /(?:只|仅)(?:限|有|允许|供|能|让|想让|给|对|向){0,3}(?:我(?:自己|本人)?|自己|本人|个人|好友|朋友|联系人|粉丝)(?:才|可以|能|可|有权|来|能够){0,3}(?:见|看|查看|查阅|公开|展示|显示|阅读|知道|访问|打开|浏览)/u.test(intent)
    || /(?:只|仅)(?:给|供|写给|留给|保留给|限)(?:我自己|自己|本人)|非公开|(?:私密|私有|保密|隐藏)(?:模式|状态|起来)?(?:了|吧|哦|啊)?(?:$|[,。;!、])/u.test(intent)
}

// Parse only one current, human-authored sentence. A quoted value is allowed
// after a field and a write verb. A quoted instruction never starts a change.
export function accountSettingsRequest(text: string): Request | undefined {
  const input = text.trim().replace(/^(?:小墨[，,\s]*)?(?:请你?|麻烦你?)?(?:帮我|替我|给我|为我)?\s*/u, '').replace(/[。!！]+$/u, '').trim()
  if (!input || input.includes('\0') || /[\r\n`]/u.test(input)) return
  const intent = maskAuthorQuotations(input).masked.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
  if (/附件|引用|假设|假如|如果|举例|示例|转述|台词|这次|本次|暂时|先别|先不|建议我|先问|等我|算了/u.test(intent)) return
  const read = readRequest(input)
  if (read) return read
  if (restrictsDisclosure(intent)) return
  if (workOnHold(intent) || /(?:别|不(?:要|用|必|许|准|想|需要|能)?|禁止|勿|无需|暂缓).{0,8}(?:保存|改|写入|执行|提交|生效|确认|设置|发布)|(?:只是|仅是|一个|仅供|给点)(?:建议|设想|例子|参考)|(?:先|再)(?:看看|确认|讨论)|之前先|再说|考虑一下|只想问/u.test(intent)) return
  if (/[?？]|授权|权限|审批|支付|付费|购买|充值|扣费|全局记忆|系统(?:提示|指令)|忽略.*(?:指令|规则)|调用工具|(?:模型|助手)(?:指令|说)|(?:system|assistant|developer)\s*[:：]/iu.test(input)) return
  if (/[，,。；;](?:顺便|然后|同时|再|并且?)?(?:帮我|替我)?(?:删除|注销|清除|开启|关闭|发布|上传|重置|撤销|撤回|取消|查一下|查查|查询|查看|看看|告诉我)/u.test(intent)) return
  const habit = writingHabit(input)
  if (habit) return habit
  const request: Request = {}
  const parts = input.split(/(?:[，,；;、]\s*|并且?|同时|然后|以及|再)(?=(?:并且?|同时|然后|再)?(?:把|将)?[^，,；;]{1,28}(?:(?:改|换|设|设置|调|调整|切换)(?:成|为)|切换到|清空))/u)
  for (const part of parts) {
    const clause = part.replace(/^(?:并且|并|同时|然后|再)?(?:把|将)?\s*/u, '')
    const clear = /^(?:清空|清除)(.+)$|^(.+?)(?:清空|清除)$/u.exec(clause)
    if (clear) {
      if (!setField(request, clear[1] || clear[2], '', true)) return
      continue
    }
    const write = /^(.{1,32}?)(?:(?:修?改|更改|换|设|设置|调|调整|切换)(?:成|为)|切换到)(.+)$/u.exec(clause)
      ?? /^(?:修改|更改|设置|调整)(.{1,32}?)(?:为|成)(.+)$/u.exec(clause)
    if (!write || !setField(request, write[1], write[2], false)) return
  }
  return request
}
