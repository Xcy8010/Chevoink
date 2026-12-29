import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { OpenAIToolDefinition } from '../ai-service.js'
import { addressedText, asksAboutWorkCost, recallsWork, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery, RecordEntry } from './store.js'
import type { CatalogItem } from './studio-catalog.js'
import type { StudioBridge } from './workspace.js'
import { resolveWritingDestination } from './writing-destination.js'
import { authorizedInstruction, sensitiveOrder } from './work-orders.js'
import { withoutWorkspace } from './reading.js'
import { confidentialRequest, containsCredential, protectedCopy } from './disclosure.js'

const modes = ['build', 'plan', 'review'] as const
export type StudioMode = typeof modes[number]
const actions = ['catalog', 'prepare'] as const
const name = z.string().trim().min(1).max(160)
const args = z.strictObject({
  action: z.enum(actions), mode: z.enum(modes).default('build'),
  book: name.optional(), session: name.optional(), current: z.boolean().optional(), fresh: z.boolean().optional(),
  keyword: name.optional(), instruction: z.string().min(1).max(6000).optional(), page: z.int().min(1).max(30).default(1),
})
const field = { type: 'string', minLength: 1, maxLength: 160 }
export const studioDiscovery: OpenAIToolDefinition = {
  type: 'function', function: {
    name: 'ink_studio',
    description: 'catalog 分页查写作助手功能与权限。prepare 仅附交办确认按钮，用户点击才排队，未执行。区分角色、章节、作品、会话，不能改私人助理或账号。',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: actions }, mode: { type: 'string', enum: modes },
      keyword: { ...field, description: 'catalog 可填中文词或工具名。prepare 必填可交办英文工具名及本人指定的 book、session 或 current=true 当前选择。' },
      instruction: { type: 'string', minLength: 1, maxLength: 6000, description: '本人本条待转交连续原文。复合请求仅取对应完整分句及约束。' },
      book: field, session: field, current: { type: 'boolean' }, fresh: { type: 'boolean' }, page: { type: 'integer', minimum: 1, maximum: 30 },
    } },
  },
}

export type StudioOffer = {
  deadline: number
  mode: StudioMode
  tool: string
  refs?: Delivery['contextRefs']
  instruction?: string
  operation?: string
  target: InkTarget
  newSession?: true
  sender: string
}

function canOffer(prompt: string, sender: string) {
  const text = addressedText(prompt, sender)
  return !!text.trim() && !sensitiveOrder(text) && !asksAboutWorkCost(text) && !refusesSpending(text) &&
    !recallsWork(text) && !workOnHold(text) && !withoutWorkspace(text) && !confidentialRequest(text) &&
    !protectedCopy(text) && !containsCredential(text) && readCreditResetCardCommand(text) !== 'use'
}

function canPrepare(tool: CatalogItem) {
  return !tool.condition && !/^(?:task_(?:scope_bind|wait|respond)|ask_user|plan_exit)$/u.test(tool.name)
}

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
  if (!parsed.success) return { 提示: '目录参数无效，请按定义纠正并省略无关字段。', error: 'invalid_arguments',
    fields: parsed.error.issues.slice(0, 6).map(issue => ({ field: issue.path.join('.'), code: issue.code })) }
  if (!studio.catalog) return { 提示: '当前服务未接入写作工具目录，未查询会话或权限。', error: 'catalog_unavailable' }
  if (!entry.studioFocus || entry.accountContext || entry.turn.replyTo ||
      entry.turn.image || !entry.turn.message || entry.turn.attachmentNames ||
      parsed.data.action === 'prepare' && (entry.historyQuery !== undefined || entry.library?.taskHistory)) {
    return { 提示: '本条消息的上下文不支持目录操作，请另发独立文字请求。', error: 'incompatible_context' }
  }
  const { action, mode, book, session, keyword, page } = parsed.data
  const prompt = parsed.data.instruction ?? entry.turn.message
  const prepare = action === 'prepare'
  if (prepare && (!keyword || !/^[a-z][a-z_]{1,63}$/u.test(keyword))) {
    return { 提示: 'prepare 的 keyword 必须是目录中的英文工具名，可先用 catalog 查找。', error: 'invalid_tool_name' }
  }
  if (prepare && entry.studioOffer) return { 提示: '本条消息已有待确认的交办，未再次提交。', error: 'pending_confirmation' }
  if (prepare && (!canOffer(entry.turn.message, sender) || !authorizedInstruction(entry.turn.message, prompt, entry) ||
      !canOffer(prompt, sender))) {
    return { error: 'access_denied', 提示: '这里只能查看功能。需要交办时先问清作者想处理什么。' }
  }
  if (!await studio.accountAllowed(owner, ['account_novels', 'task_context_list'])) return { 提示: '无权查询作品或会话目录。', error: 'access_denied' }
  entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_novels', 'task_context_list'])]
  if (prepare && !book && !session && !parsed.data.current && !parsed.data.fresh) {
    return { 提示: 'prepare 需要作者指定作品、会话或当前选择。', error: 'missing_target' }
  }
  const focus = entry.studioFocus
  let target: InkTarget | undefined
  let newSession: true | undefined
  if (prepare || book || session || parsed.data.current || parsed.data.fresh) {
    const resolution = await resolveWritingDestination(studio, owner, {
      book, session, prompt, ...focus,
      current: !!parsed.data.current, fresh: !!parsed.data.fresh,
    })
    if ('text' in resolution) return { error: 'missing_target', 提示: resolution.text }
    target = resolution.target
    newSession = resolution.newSession
  }
  const novelId = target?.novelId ?? focus.novelId
  const sessionId = target ? newSession ? undefined : target.sessionId : focus.sessionId
  const catalog = await studio.catalog(owner, { novelId, sessionId, mode })
  if (!catalog) return { 提示: '未能核实目标对应的目录，无法判断会话状态。', error: 'catalog_unverified' }
  if (novelId) remember(entry, novelId, sessionId)
  if (!prepare || !target) {
    const term = keyword?.toLowerCase()
    const hits = catalog.filter(item => !term || item.name.includes(term) || item.title.toLowerCase().includes(term))
    const size = 16
    return { 模式: mode, 匹配: hits.length, 页码: page, 总页数: Math.ceil(hits.length / size),
      条件: '这是当前模式的候选工具，实际授权由任务执行时核对。仅向作者说明功能。',
      工具: hits.slice((page - 1) * size, page * size).map(item =>
        [item.name, item.title, item.approval ? '需确认' : item.read ? '读取' : '操作', canPrepare(item) ? '可交办' : '需在对应流程执行', ...(item.condition ? [item.condition] : [])]) }
  }
  const match = catalog.find(tool => tool.name === keyword)
  if (keyword === 'session_rename' && (newSession || !session && !parsed.data.current)) return { error: 'missing_target', 提示: '需要明确指定要改名的现有会话。' }
  if (!match || !canPrepare(match)) return { error: match?.condition ? 'incompatible_context' : 'tool_unavailable',
    提示: match?.condition ?? '该操作当前不能通过此会话交办。' }
  const refs = writingRefs(entry, target.novelId, prompt)
  if (!refs) return { error: 'incompatible_context', 提示: '请指定引用所属作品，并将带引用的完整原文交给独立写作任务。' }
  entry.studioOffer = { ...(refs.length && { refs }), deadline: now + 300_000, mode, tool: match.name, instruction: prompt, operation: match.title, target, sender, ...(newSession && { newSession }) }
  return { 状态: '等用户点击交办，尚未执行', 作品: target.novelTitle, 会话: target.title, 功能: match.title,
    说明: '按钮只提交本人选定的原文，具体工具由写作助手自主选择，写作费用走创作区。需要逐项批准的操作仍会等待确认。' }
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

export function writingRefs(source: RecordEntry, novelId: string, prompt: string) {
  const refs = source.contextRefs?.filter(r => r.kind !== 'tool' && r.kind !== 'web') ?? []
  if (refs.length && (prompt !== source.turn.message || refs.some(r =>
    r.kind !== 'novel' && r.novelId && r.novelId !== novelId))) return
  return refs
}

export function offerDetail(offer: StudioOffer) {
  return offer.instruction && offer.operation
    ? '建议' + offer.operation + '，由写作助手选择工具。确认后使用创作区额度，转交原文「' + offer.instruction + '」' +
      (offer.refs?.length ? '。一并转交选中的 ' + offer.refs.length + ' 项引用' : '') : ''
}

export async function confirmedStudioDraft(studio: StudioBridge, owner: string, source: RecordEntry, sender: string,
  now: number): Promise<Delivery | undefined> {
  const offer = source.studioOffer
  const prompt = offer?.instruction ?? source.turn.message
  if (!studio.catalog || !offer || !prompt || !source.turn.message || !authorizedInstruction(source.turn.message, prompt, source) ||
      !canOffer(source.turn.message, sender) || !canOffer(prompt, sender) || offer.sender !== sender ||
      now < Date.parse(source.turn.at) || now >= offer.deadline || offer.deadline > now + 300_000 || source.hidden ||
      source.phase !== 'done' || source.turn.reply.component?.kind !== 'studio' ||
      source.turn.reply.component.label !== offerLabel(offer) ||
      offer.instruction && (!offerDetail(offer) || !source.turn.reply.text.endsWith(offerDetail(offer)))) return
  const { mode, target, newSession } = offer
  const refs = writingRefs(source, target.novelId, prompt)
  if (!refs || !isDeepStrictEqual(offer.refs ?? [], refs) ||
      refs.length && !await studio.contextRefs?.(owner, prompt, refs).catch(() => null)) return
  const current = newSession ? await studio.newTarget(owner, target.novelId, prompt)
    : await studio.target(owner, target.novelId, target.sessionId)
  if (!current || current.novelId !== target.novelId || current.novelTitle !== target.novelTitle ||
      !newSession && (current.sessionId !== target.sessionId || current.title !== target.title)) return
  const allowed = await studio.catalog(owner, { mode, novelId: current.novelId, sessionId: newSession ? undefined : current.sessionId })
  if (!allowed?.some(item => item.name === offer.tool && (!offer.operation || item.title === offer.operation) && canPrepare(item))) return
  return { ...(refs.length && { contextRefs: refs }), queueId: randomUUID(), target: current, mode: 'delegate', protocol: 1, sender, prompt,
    ...(mode !== 'build' && { execution: mode }), ...(newSession && { newSession }) }
}
