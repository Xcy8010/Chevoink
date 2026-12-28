import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { OpenAIToolDefinition } from '../ai-service.js'
import { isBodyDisplayRequest } from '../../../shared/ink-device-settings.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { addressedText, asksAboutWorkCost, recallsWork, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery, RecordEntry } from './store.js'
import type { CatalogItem } from './studio-catalog.js'
import type { StudioBridge } from './workspace.js'
import { resolveWritingDestination } from './writing-destination.js'
import { sensitiveOrder } from './work-orders.js'
import { withoutWorkspace } from './reading.js'
import { confidentialRequest, protectedCopy } from './disclosure.js'

const modes = ['build', 'plan', 'review'] as const
export type StudioMode = typeof modes[number]
const actions = ['catalog', 'prepare'] as const
const name = z.string().trim().min(1).max(160)
const args = z.strictObject({
  action: z.enum(actions), mode: z.enum(modes).default('build'),
  book: name.optional(), session: name.optional(),
  keyword: name.optional(), page: z.int().min(1).max(30).default(1),
})
const field = { type: 'string', maxLength: 160 }
export const studioDiscovery: OpenAIToolDefinition = {
  type: 'function', function: {
    name: 'ink_studio',
    description: '从写作助手真实目录查功能与权限。catalog 按中文关键词或工具名分页。prepare 用确切工具名和用户亲自指定的作品、会话或当前选择，给原请求附一个交办确认按钮。只做准备，用户点击后才排队。不要声称已经执行。',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: actions }, mode: { type: 'string', enum: modes },
      keyword: field, book: field, session: field, page: { type: 'integer', minimum: 1, maximum: 30 },
    } },
  },
}

export function mayNeedStudio(text: string) {
  if (isBodyDisplayRequest(text)) return false
  return /(?:写作|会话|工具|功能|能做什么|能干什么|生成|作品|创作|规划|批量|修订|复查|审校|润色|改稿|导入|导出|总结|整理|目录|正文|细纲|大纲|章节|第.{1,8}[章节卷]|拆章|改名|伏笔|世界观|风格|文笔|设定|技能|角色|人物|资料|封面|世界线|时间线|连续性|人类感|移卷|挪到.{0,5}卷|检索|批改|批注|撤销|回滚|章纲|替换|简报|重排|重命名|改标题|拆分|换卷|合并|移到.{0,5}卷|《|agent|\b[a-z]{2,24}_[a-z][a-z_]{1,40}\b)/iu.test(text)
}

export type StudioOffer = {
  deadline: number
  mode: StudioMode
  tool: string
  target: InkTarget
  newSession?: true
  sender: string
}

function canOffer(prompt: string, sender: string) {
  const text = addressedText(prompt, sender)
  const { masked, quoted } = maskAuthorQuotations(text)
  if (quoted.some(q => !q.closed) || quoted.filter(q => q.kind === 'title').length > 1 ||
      !mayNeedStudio(masked) || !masked.trim() || sensitiveOrder(text) || asksAboutWorkCost(text) || refusesSpending(text) ||
      recallsWork(text) || workOnHold(text) || withoutWorkspace(text) || confidentialRequest(text) ||
      protectedCopy(text) || readCreditResetCardCommand(text) === 'use') return false
  return !/[?？]|(?:如何|怎么|能不能|可不可以|是否|教我|介绍|哪些|举例|解释|只想|只在这里|只看|别动|不要动|不要改|别改|不执行|先不|别写|别做|如果|假设|翻译|引用|发送私信|发帖|发评论|授权|审批|密码|充值|付费|重置卡|云端执行|恢复任务|切换模型|删除作品|发布作品|记住|忘掉)/u.test(masked)
}

function canPrepare(tool: CatalogItem) {
  return !tool.condition && !/^(?:session_rename|task_(?:scope_bind|wait|respond)|ask_user|plan_exit)$/u.test(tool.name)
}

const gone = { 提示: '没有可用的写作会话或当前权限已变，先核对作品与会话。' }
function remember(entry: RecordEntry, novelId: string, sessionId?: string) {
  const refs = entry.dependencies ??= []
  if (sessionId) refs.push({ novelId, sessionId })
  else refs.push({ novelId, book: true })
}

// The model may ask for a list or name a possible operation. It cannot
// supply a task prompt, a grant, an owner ID, a queue ID or a file.
export async function studioLookup(studio: StudioBridge, owner: string, entry: RecordEntry, raw: unknown,
  sender: string, now: number) {
  const parsed = args.safeParse(raw)
  if (!parsed.success || !studio.catalog || !entry.studioFocus || entry.accountContext || entry.turn.replyTo ||
      entry.turn.image || !entry.turn.message || entry.turn.attachmentNames || entry.library?.taskHistory) return gone
  const { action, mode, book, session, keyword, page } = parsed.data
  const prompt = entry.turn.message
  const prepare = action === 'prepare'
  if (prepare && (!canOffer(prompt, sender) || !keyword || !/^[a-z][a-z_]{1,63}$/u.test(keyword) || entry.studioOffer)) {
    return { 提示: '这里只能查看功能。需要交办时先问清作者想处理什么。' }
  }
  const { masked, quoted } = maskAuthorQuotations(prompt)
  const named = quoted.find(q => q.kind === 'title')
  const written = named && prompt.slice(named.contentStart, named.contentEnd).trim()
  const namedSession = quoted.find(q => q.kind === 'quotation' && /(?:会话|对话|交给|让|发给)\s*$/u.test(prompt.slice(0, q.start)))
  const selected = namedSession && prompt.slice(namedSession.contentStart, namedSession.contentEnd).trim()
  if ((book && ((written && written !== book) || !prompt.includes(book))) ||
      (session && ((selected && selected !== session) || !prompt.includes(session)))) {
    return { 提示: '这里需要用户指定的书名或会话名。' }
  }
  const focus = entry.studioFocus
  let target: InkTarget | undefined
  let newSession: true | undefined
  if (prepare || book || session || written || selected) {
    const resolution = await resolveWritingDestination(studio, owner, {
      book: written || book, session: selected || session, prompt, ...focus,
      current: /(?:当前|这个|原来?的?)(?:写作|创作|任务)?(?:会话|窗口)/u.test(masked),
      fresh: /(?:另开|新开|单独开|新建)(?:一?个)?(?:创作|写作|任务)?会话/u.test(masked),
    })
    if ('text' in resolution) return { 提示: resolution.text }
    target = resolution.target
    newSession = resolution.newSession
  }
  const novelId = target?.novelId ?? focus.novelId
  const sessionId = target ? newSession ? undefined : target.sessionId : focus.sessionId
  const catalog = await studio.catalog(owner, { novelId, sessionId, mode })
  if (!catalog) return gone
  if (novelId) remember(entry, novelId, sessionId)
  if (!prepare || !target) {
    const term = keyword?.toLowerCase()
    const hits = catalog.filter(item => !term || item.name.includes(term) || item.title.toLowerCase().includes(term))
    const size = 16
    return { 模式: mode, 匹配: hits.length, 页码: page, 总页数: Math.ceil(hits.length / size),
      条件: '这是当前模式的候选工具，实际授权由任务执行时核对。仅向作者说明功能。',
      工具: hits.slice((page - 1) * size, page * size).map(item =>
        [item.name, item.title, item.approval ? '需确认' : item.read ? '读取' : '操作', ...(item.condition ? [item.condition] : [])]) }
  }
  const match = catalog.find(tool => tool.name === keyword)
  if (!match || !canPrepare(match)) return { 提示: match?.condition ?? '该操作当前不能通过此会话交办。' }
  entry.studioOffer = { deadline: now + 300_000, mode, tool: match.name, target, sender, ...(newSession && { newSession }) }
  return { 状态: '等用户点击交办，尚未执行', 作品: target.novelTitle, 会话: target.title, 功能: match.title,
    说明: '按钮只提交用户这条原话，写作费用走创作区。需要逐项批准的操作仍会等待确认。' }
}

// A prepared action has no execution receipt. Preserve the model's wording
// unless it reports an effect which this pending offer could not have caused.
export function proposalText(offer: StudioOffer, answer: string) {
  const action = answer.replace(/[\s*_]/gu, '')
  const completed = /(?:已经?|刚刚|刚才).{0,24}(?:执行|处理|提交|交给|转交|转给|派发|发送|发给|排队|创建|建好|保存|合并|修订|修改|移到|生成|更新|交办|启动|完成|成功)|(?:交办|发过去|发给|提交|执行|处理|保存|合并|创建|改好|写好|弄好|做完|搞定|完成|开始)(?:好|完|成功)?了|(?:^|[，。！])(?:已完成|搞定|处理好了)|\b(?:done|completed|saved|merged|submitted|dispatched)\b/iu
  if (!completed.test(action)) return answer
  const destination = offer.newSession ? '《' + offer.target.novelTitle + '》的新会话' : '「' + offer.target.title + '」'
  return '要把这条要求发给' + destination + '吗？'
}

export function offerLabel(offer: StudioOffer) {
  const mode = { build: '创作', plan: '规划', review: '复查' }[offer.mode]
  return '交给《' + offer.target.novelTitle + '》的' + (offer.newSession ? '新会话' : '「' + offer.target.title + '」') + ' · ' + mode
}

export async function confirmedStudioDraft(studio: StudioBridge, owner: string, source: RecordEntry, sender: string,
  now: number): Promise<Delivery | undefined> {
  const offer = source.studioOffer
  const prompt = source.turn.message
  if (!studio.catalog || !offer || !prompt || !canOffer(prompt, sender) || offer.sender !== sender ||
      now < Date.parse(source.turn.at) || now >= offer.deadline || offer.deadline > now + 300_000 || source.hidden ||
      source.phase !== 'done' || source.turn.reply.component?.kind !== 'studio' ||
      source.turn.reply.component.label !== offerLabel(offer)) return
  const { mode, target, newSession } = offer
  const current = newSession ? await studio.newTarget(owner, target.novelId, prompt)
    : await studio.target(owner, target.novelId, target.sessionId)
  if (!current || current.novelId !== target.novelId || current.novelTitle !== target.novelTitle ||
      !newSession && (current.sessionId !== target.sessionId || current.title !== target.title)) return
  const allowed = await studio.catalog(owner, { mode, novelId: current.novelId, sessionId: newSession ? undefined : current.sessionId })
  if (!allowed?.some(item => item.name === offer.tool && canPrepare(item))) return
  return { queueId: randomUUID(), target: current, mode: 'delegate', protocol: 1, sender, prompt,
    ...(mode !== 'build' && { execution: mode }), ...(newSession && { newSession }) }
}
