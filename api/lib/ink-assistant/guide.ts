import type { InkLink, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import type { StudioOverviewResult } from './studio-overview.js'
import type { RecordEntry } from './store.js'
import type { Inquiry } from './account-context.js'

type Page = Extract<InkLink, { kind: 'settings' }>['page']
type Topic = [Page, RegExp, string]
// Human-facing destinations only. URLs and navigation remain entirely
// client-side. A help answer has neither an action nor a capability token.
const guides: Topic[] = [
  ['permissions', /权限|授权|审批|自动批准|自动用卡|允许.{0,8}用卡|允许.{0,8}重置卡/iu,
    '创作区的个性化设置里有权限规则。允许 Agent 用卡的开关由账号本人操作，在用量页查看。'],
  ['cards', /重置卡|用卡|重置记录/u,
    '在用量页看卡的数量、到期和使用记录。用卡会开始新周期，上一周期的余量不结转，实际使用前要本人确认。'],
  ['subscription', /订阅|套餐|会员|升级|续费/u,
    '套餐页可以看当前权益和可选档位。更换前先看生效时间，购买或续费由你本人确认。'],
  ['packs', /额度包|购买额度|加购额度|充值/u, '额度包在购买额度页，选择后由你本人完成支付。'],
  ['usage', /创作区额度|用量|剩余|奖励额度|额度明细/u,
    '创作区用量和小墨聊天额度分开计算。联网、画图和交给写作会话的任务走创作区额度，重置卡也只影响创作区。'],
  ['memory', /全局记忆|记忆中心|已保存的记忆|已保存记忆|跨作品记忆|记忆管理/u,
    '个性化里的全局记忆用来保存跨作品的写作偏好。作品里的设定和人物关系可以在对应作品的记忆中心核对。'],
  ['styles', /文笔库|样章|私人文笔|风格库|学习文笔|学习风格/u,
    '先选作品，在文笔库里挑选要使用的文笔。用私人样章学习时，先选好样章、核对范围，再确认学习。'],
  ['skills', /技能(?:库|目录|管理)?|skill/iu,
    '在作品的技能页查看已安装和已启用的技能。新建技能可以先写清适用场景和示例，测试后再安装启用。'],
  ['model', /自定义模型|模型设置/u, '在模型设置中管理自定义模型。接入密钥只在设置页填写。'],
  ['model-assignments', /默认模型|写作模型|任务模型|模型分工|模型选择|切换模型|思考强度/u,
    '创作会话的模型和思考强度会影响可选能力、用量和等待时间。修改前先核对适用范围和当前选项。'],
  ['appearance', /字体|字号|行距|宽度|主题|外观|动画|自动追踪|全屏/u,
    '字号、字体、行距和内容宽度可以在创作区调整。外观和阅读显示跟随当前设备。'],
  ['companion', /小墨设置|伙伴设置|桌宠|免打扰|消息通知|隐藏伙伴|显示伙伴/u,
    '在伙伴设置里换形象、调整显示范围和通知。领养后可以在个人菜单里显示或隐藏桌宠。'],
  ['archive', /归档|已归档/u,
    '归档后作品和会话离开当前列表。恢复会话只把它放回列表，不会重新跑之前的任务。'],
  ['security', /账号安全|登录安全|改密码|换绑/u, '账号安全信息和登录方式由你本人管理。'],
  ['profile', /个人资料|账号信息|公开昵称|头像|个人简介/u,
    '公开昵称、头像和简介会显示在个人资料里。平时我怎么称呼你可以单独设置。'],
  ['personalization', /个性化|创作偏好|回答偏好|语气|详略|自定义指令/u,
    '在个性化设置里调整基础语气、详细程度、表情和排版，也可以把常用要求写进回答偏好。'],
]

function destinations(pages: Page[], novelId?: string): InkLink[] {
  return [...new Set(pages)].map(page => ({ kind: 'settings', page,
    ...(novelId && (page === 'skills' || page === 'styles' || page === 'memory') && { novelId }) }))
}

export function guideFor(text: string, novelId?: string) {
  const { masked, quoted } = maskAuthorQuotations(text)
  if (quoted.length || text.length > 240 || /[\r\n]/u.test(text)) return
  const direct = masked.normalize('NFKC').replace(/[\p{Cf}\s]/gu, '')
  if (!/(?:怎么|怎样|哪儿|哪里|在哪|入口|如何|步骤|打开|带我去|去看|带我到|跳转|前往|链接|会不会自动)/u.test(direct) ||
      /(?:不要|不用|不许|请别|禁止|示例|举例|翻译|台词|写一|写个|续写|改写|创作一|告诉读者|他说|她说|别人的|执行完|然后帮我|再帮我)/u.test(direct)) return
  const topics = guides.filter(([, pattern]) => pattern.test(direct))
  if (!topics.length) return
  const pages = topics.slice(0, 3).map(([page]) => page)
  if (pages.includes('permissions') && /用卡|重置卡/u.test(direct) && !pages.includes('cards')) pages.push('cards')
  const book = /全局记忆/u.test(direct) ? undefined : novelId
  return { facts: { 墨域使用说明: topics.slice(0, 3).map(([, , fact]) => fact) }, links: destinations(pages, book) }
}

export function linksForAccount(inquiry: Inquiry | undefined, changed?: RecordEntry['settingsChanged']) {
  const pages: Page[] = []
  if (inquiry?.sections.includes('cards') || inquiry?.sections.includes('resets')) pages.push('cards')
  if (inquiry?.sections.some(section => ['credits', 'periods', 'usage'].includes(section))) pages.push('usage')
  if (inquiry?.sections.includes('plan')) pages.push('subscription')
  if (inquiry?.sections.includes('profile') || changed === 'profile' || changed === 'both') pages.push('profile')
  if (inquiry?.preferenceFields || changed === 'preferences' || changed === 'both') pages.push('personalization')
  return destinations(pages)
}

export function overviewReply(entry: RecordEntry, answer: StudioOverviewResult): InkReply {
  entry.overview = answer.state
  entry.noArchive = entry.accountContext = true
  delete entry.scope
  const links = (answer.links ?? []).map<InkLink>(({ novelId, sessionId, chapterId, title }) =>
    sessionId ? { kind: 'session', novelId, sessionId, title } : chapterId
      ? { kind: 'chapter', novelId, chapterId, title } : { kind: 'book', novelId, title })
  if (!links.length && answer.state?.area === 'archive') links.push({ kind: 'settings', page: 'archive' })
  return { text: answer.text, ...(links.length && { links }), ...(answer.changed && { settingsChanged: 'library' as const }) }
}

export function referenceBinding(source?: RecordEntry) {
  const targets = source?.overview?.bindings
  if (targets?.length === 1) return targets[0]
  if (source?.sessionReference) return source.sessionReference
  if (source?.bookReference) return { novelId: source.bookReference.novelId }
}
