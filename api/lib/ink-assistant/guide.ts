import type { InkLink, InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { StudioOverviewResult } from './studio-overview.js'
import type { RecordEntry } from './store.js'
import type { Inquiry } from './account-context.js'

type Page = Extract<InkLink, { kind: 'settings' }>['page']
type Topic = [Page, string]
// Human-facing destinations only. URLs and navigation remain entirely
// client-side. A help answer has neither an action nor a capability token.
const guides: Topic[] = [
  ['permissions', '创作区的个性化设置里有权限规则。允许 Agent 用卡的开关由账号本人操作，在用量页查看。'],
  ['cards', '在用量页看卡的数量、到期和使用记录。用卡会开始新周期，上一周期的余量不结转，实际使用前要本人确认。'],
  ['subscription', '套餐页可以看当前权益和可选档位。更换前先看生效时间，购买或续费由你本人确认。'],
  ['packs', '额度包在购买额度页，选择后由你本人完成支付。'],
  ['usage', '创作区用量和小墨聊天额度分开计算。联网、画图和交给写作会话的任务走创作区额度，重置卡也只影响创作区。'],
  ['memory', '个性化里的全局记忆用来保存跨作品的写作偏好。作品里的设定和人物关系可以在对应作品的记忆中心核对。'],
  ['styles', '先选作品，在文笔库里挑选要使用的文笔。用私人样章学习时，先选好样章、核对范围，再确认学习。'],
  ['skills', '在作品的技能页查看已安装和已启用的技能。新建技能可以先写清适用场景和示例，测试后再安装启用。'],
  ['model', '在模型设置中管理自定义模型。接入密钥只在设置页填写。'],
  ['model-assignments', '创作会话的模型和思考强度会影响可选能力、用量和等待时间。修改前先核对适用范围和当前选项。'],
  ['appearance', '字号、字体、行距和内容宽度可以在创作区调整。外观和阅读显示跟随当前设备。'],
  ['companion', '在伙伴设置里换形象、调整显示范围和通知。领养后可以在个人菜单里显示或隐藏桌宠。'],
  ['archive', '归档后作品和会话离开当前列表。恢复会话只把它放回列表，不会重新跑之前的任务。'],
  ['security', '账号安全信息和登录方式由你本人管理。'],
  ['profile', '公开昵称、头像和简介会显示在个人资料里。平时我怎么称呼你可以单独设置。'],
  ['personalization', '在个性化设置里调整基础语气、详细程度、表情和排版，也可以把常用要求写进回答偏好。'],
]

// Pre-native retries saved the exact ordered settings destinations. Only
// reconstruct those immutable facts, never re-classify the author's words.
export function legacyGuideFacts(links: InkLink[] | undefined, novelId?: string) {
  if (!links?.length || links.length > 3) return
  const facts: string[] = []
  let last = -1
  for (const link of links) {
    if (link.kind !== 'settings' || link.novelId && link.novelId !== novelId) return
    const index = guides.findIndex(([page]) => page === link.page)
    if (index <= last) return
    facts.push(guides[index][1])
    last = index
  }
  return { 墨域使用说明: facts }
}

export function linksForAccount(inquiry: Inquiry | undefined, changed?: RecordEntry['settingsChanged']) {
  const pages: Page[] = []
  if (inquiry?.sections.includes('cards') || inquiry?.sections.includes('resets')) pages.push('cards')
  if (inquiry?.sections.some(section => ['credits', 'periods', 'usage'].includes(section))) pages.push('usage')
  if (inquiry?.sections.includes('plan')) pages.push('subscription')
  if (inquiry?.sections.includes('profile') || changed === 'profile' || changed === 'both') pages.push('profile')
  if (inquiry?.preferenceFields || changed === 'preferences' || changed === 'both') pages.push('personalization')
  return [...new Set(pages)].map<InkLink>(page => ({ kind: 'settings', page }))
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
