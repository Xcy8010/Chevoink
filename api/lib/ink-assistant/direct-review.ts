import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { displayFields } from '../../../shared/ink-device-settings-undo.js'
import { deviceUndo, recentSetting } from './device-tools.js'
import { contextRevision, recallable } from './archive.js'
import { readableSource } from './history.js'
import { referredWork } from './lookup-tools.js'
import { documentReviewHint } from './task-history-review.js'
import type { Agreement, RecordEntry } from './store.js'
import { privateMemory, noLongTermMemory } from './decisions.js'
import { containsCredential } from './disclosure.js'
import { previous } from './personal-common.js'
import { ianaZone, oneOffReminderInput, pendingClock, scheduledWall } from './schedule-clock.js'
import { withoutWorkspace } from './reading.js'
import type { InkTool, ToolContext } from './tool-contract.js'
import type { ToolCall } from './model.js'

// Policy is about the effect of an already selected tool, never about the
// words in the chat. A native read and a preview cannot grant a later write.
// Only actions still requiring independent semantic review belong here.
// Ordinary owner-bound subscriptions and cancellation of unsubmitted work
// already check real object identity, scope, state, and version in their tools.
const direct = new Set(['assistant_contact_policy', 'image_prepare', 'cover_preview', 'device_settings_apply', 'writing_preferences_update', 'account_settings_undo',
  'reminder_question', 'reminder_time_question', 'reminder_create', 'assistant_silence', 'novel_blank_create',
  'community_mark_read', 'writing_memory_save', 'writing_memory_toggle', 'book_watch'])

export function changesData(name: string, input: unknown) {
  if (!direct.has(name) || !input || typeof input !== 'object') return false
  if (name === 'image_prepare') return 'intent' in input && !!input.intent
  if (name === 'cover_preview' || name === 'assistant_contact_policy') return 'apply' in input && input.apply === true
  if (name === 'book_watch') return 'milestone' in input && input.milestone !== undefined
  // The model may directly create a bounded private one-off reminder or draft.
  // Existing compound, history-bound and recurring actions retain legacy grants.
  if (name === 'reminder_create' && oneOffReminderInput(input)) return false
  if (name === 'novel_blank_create' && ('titleSource' in input || 'genre' in input || !('title' in input))) return false
  if (name === 'device_settings_apply' && 'modes' in input && Array.isArray(input.modes)) {
    return input.modes.some(m => m.value !== undefined)
  }
  if (name === 'assistant_silence' && 'apply' in input && input.apply === true && 'target' in input && input.target !== 'all') return false
  // Disabling Studio memory always presents a separate confirmation.
  if (name === 'writing_memory_toggle') return 'enabled' in input && input.enabled === true
  return true
}

const excerpt = z.string().trim().min(1).max(160)
const timingEvidence = z.strictObject({
  zone: excerpt.optional(), day: excerpt.optional(), time: excerpt.optional(), repeat: excerpt.optional(),
  offset: excerpt.optional(),
})
export type TimingEvidence = z.infer<typeof timingEvidence>
export const operation = z.strictObject({
  name: z.string().max(64), args: z.record(z.string(), z.unknown()),
  source: z.string().min(1).max(6000),
  speech: z.enum(['decision', 'denial', 'withdrawal', 'conditional', 'example', 'question', 'conflict', 'uncertain']),
  effective: z.enum(['now', 'conditional', 'later', 'never', 'unclear']),
  authority: z.enum(['speaker', 'quotation', 'reported', 'unclear']),
  basis: timingEvidence.optional(),
})
type Operation = z.infer<typeof operation>
export type DirectReview = {
  names: string[]; version: number; prior?: string; setting?: string; drawing?: string
  agreements?: string[]; ordinal?: boolean; question?: string; currentBook?: string
  deviceTarget?: string
}
type Grant = { scope: DirectReview; decision: Operation; state?: 'claimed' | 'succeeded' }
export type Decisions = { checked: string[]; items: Grant[] }

export function directTools(ctx: ToolContext, calls: ToolCall[], allowed: Set<string>, registry: Map<string, InkTool>) {
  const names = new Set<string>()
  if (ctx.entry.epoch !== ctx.tx.account.epoch || ctx.entry.version !== ctx.tx.account.version) return []
  for (const { function: { name, arguments: raw } } of calls) {
    const tool = registry.get(name)
    if (!tool || !direct.has(name) || !allowed.has(name) || containsCredential(raw) ||
        ctx.runtime?.evidence?.direct?.checked.includes(name)) continue
    if (tool.source !== 'personal' && withoutWorkspace(ctx.action.text)) continue
    try {
      if (changesData(name, tool.normalize(JSON.parse(raw)))) names.add(name)
    } catch { /* The executor reports invalid JSON. */ }
  }
  return [...names].map(name => registry.get(name)!)
}

const selector = z.strictObject({
  kind: z.enum(['remind', 'watch']), only: z.literal(true).optional(),
  text: z.string().trim().min(1).max(160).optional(), index: z.int().positive().optional(),
})
const selectorHelp = '目标用 kind=remind或watch，另选一项：only=true（唯一一条）、text（本人指定的完整事项）、index（刚才列表序号，从1起）。不要提供编号。'
const schedule = new Set(['agreement_cancel', 'reminder_reschedule'])
const timed = new Set([...schedule, 'reminder_create', 'reminder_question', 'reminder_time_question', 'assistant_silence'])
const hints: Record<string, string> = {
  assistant_contact_policy: '仅本人明确要求全账号暂停主动作品建议时，填 mode=paused 和 apply=true。暂时想安静、仅针对某本书或某次讨论、勿打扰和关闭提醒都不适用。',
  image_prepare: '仅本人明确现在付诸生图时，args 仅填 intent=generate（只买一张私有封面）或 generate_apply（明确同时替换原封面），和本轮明说的 book 书名（指代已确定作品时省略）。明确在上一张图基础上改画时还须填 source=previous，新画不填。仅讨论设计、改口否定及引文均不可批准。',
  cover_preview: '仅本人明确现在把上一张或所引图片用作封面时，args 填 apply=true，明确说出书名时另填 book。',
  book_watch: '仅核实本人现在要求订立的进度提醒。milestone.metric 取 chapters（累计非空章）或 words（累计字数），threshold 必须是本人明确的正整数。提到某一章、举例、否定或未来可能想订立都不构成请求。',
  agreement_cancel: '取消。' + selectorHelp,
  reminder_reschedule: '改期。' + selectorHelp + ' 同时给 due（ISO带偏移）、zone（IANA）、repeat（仅重复时）。',
  account_settings_undo: '撤销最近一次账号变更。args.fields 为完整字段路径数组。仅本人决定撤销整个变更才列全部，不能将部分扩大。',
  reminder_create: '创建提醒。due 为带偏移的ISO时间，zone 用IANA。补上轮时间或时区用 source=previous，省略 text，由服务端核实原事项。补事项时只将本人回答当作数据。独立新请求须有自己的事项和时间。',
  studio_task_manage: '仅跟踪完成通知，action=watch。指定作品和会话，或 current=true。',
}

// Only the immediately preceding, still visible, same-scope list inquiry
// may supply a short time reference. Never forward a listing or an answer.
export async function timeReference(ctx: ToolContext) {
  const row = await previous(ctx)
  const text = row?.turn.message
  if (!row || !text || text.length > 120 || row.turn.reply.delivery || ctx.action.replyTo || ctx.action.attachments || ctx.action.image ||
      ctx.action.document || ctx.action.contextRefs?.length || !recallable(ctx.tx.account, row, ctx.action.novelId) ||
      row.turn.replyTo || row.turn.image || row.turn.attachmentNames || row.contextRefs?.length || row.referenceSources ||
      row.actionConsumedBy || row.outcome === 'cancelled' || row.tools?.private || !row.tools?.steps.length ||
      !row.tools.steps.every(s => s.state === 'ok' && (s.name === 'ink_tools' || s.name === 'assistant_agreements')) ||
      !row.tools.steps.some(s => s.name === 'assistant_agreements') || containsCredential(text) ||
      noLongTermMemory(text) || privateMemory(text) || withoutWorkspace(text) || maskAuthorQuotations(text).quoted.length) return
  const age = ctx.now - Date.parse(row.turn.at)
  if (!(age >= 0 && age <= 600000) || (await ctx.tx.recent(1, ctx.entry.turn.id))[0]?.turn.id !== row.turn.id) return
  if (row.agreementZone) return { at: row.turn.at, zone: row.agreementZone, text }
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function agreementOrder(items: { id: string }[], agreements: Agreement[]) {
  // A filtered result is not an ordinal view of the underlying collection.
  if (items.length !== agreements.length || items.some((a, i) => a.id !== agreements[i].id)) return
  return digest(agreements.map(a => [a.id, a.kind, a.novelId, a.text, ...(a.kind === 'remind'
    ? [a.due, a.zone, a.repeat, a.latestDelivery] : [a.follow?.sessionId, a.follow?.runId])]))
}

// A successful lookup alone is not a displayed choice. Require a distinct
// visible label or clock for every item, in the same order the user saw.
function displayed(text: string, items: Agreement[]) {
  let end = 0
  return items.length > 0 && items.every(item => {
    const labels: string[] = []
    if (items.every(other => item === other || !other.text.includes(item.text))) labels.push(item.text)
    if (item.kind === 'remind') {
      try {
        const clock = new Intl.DateTimeFormat('en-GB', { timeZone: item.zone, hour: '2-digit', minute: '2-digit' })
        const value = clock.format(item.due)
        if (items.every(other => other === item || other.kind !== 'remind' ||
            other.zone === item.zone && clock.format(other.due) !== value)) labels.push(value)
      } catch { return false }
    }
    return labels.some(label => {
      const at = text.indexOf(label)
      if (!label || at < end || at !== text.lastIndexOf(label)) return false
      end = at + label.length
      return true
    })
  })
}

export async function ordinalAllowed(ctx: ToolContext) {
  const { tx, entry, action } = ctx
  const items = tx.account.agreements
  if (action.replyTo || action.contextRefs?.length || action.attachments || action.image || action.document ||
      tx.account.assistantMemoryDisabled || items.some(a => a.kind === 'remind' && !(a.due > ctx.now))) return false
  const rows = await tx.recent(3)
  if (rows.pop()?.turn.id !== entry.turn.id) return false
  for (const row of rows.reverse()) {
    const age = ctx.now - Date.parse(row.turn.at)
    if (row.phase !== 'done' || row.version !== tx.account.version || !(age >= 0 && age <= 600000) ||
        !recallable(tx.account, row, action.novelId) || row.turn.reply.delivery || row.actionConsumedBy ||
        row.turn.replyTo || row.turn.attachmentNames || row.turn.image || row.contextRefs?.length ||
        row.outcome === 'cancelled' || row.notification || row.referenceSources ||
        !await readableSource(ctx.studio, ctx.owner, row)) return false
    const steps = row.tools?.steps
    if (!steps?.length) {
      // Only a literal answer common to every choice can bridge a second
      // clarification (same label, different clocks). Never skip ordinary chat.
      if (!row.turn.message || row.turn.reply.component || !items.every(a => a.text === row.turn.message)) return false
      continue
    }
    return steps.every(s => s.state === 'ok' && ['ink_tools', 'assistant_agreements'].includes(s.name)) &&
      steps.filter(s => s.name === 'assistant_agreements').length === 1 &&
      row.agreementOrder === agreementOrder(items, items) && displayed(row.turn.reply.text, items)
  }
  return false
}

type QuestionContext = Pick<ToolContext, 'owner' | 'studio' | 'tx' | 'action' | 'now'> & { prior?: RecordEntry | null }

// Before submission pendingId comes from the owner's journal. During a
// native continuation it is the id captured by this turn before persist()
// cleared it. Never search for an older question when that id is absent.
export async function eligibleReminderQuestion({ tx, owner, studio, action, now, prior }: QuestionContext,
  pendingId?: string, currentId?: string) {
  const q = prior?.privateQuestion
  if (!pendingId || !prior || prior.turn.id !== pendingId || q?.kind !== 'subject' && q?.kind !== 'time' ||
      !currentId && tx.account.reminderQuestionId !== pendingId ||
      currentId && tx.account.reminderQuestionId && tx.account.reminderQuestionId !== pendingId ||
      prior.phase !== 'done' || prior.actionConsumedBy || prior.outcome === 'cancelled' || prior.notification ||
      prior.turn.reply.delivery || !prior.turn.message || prior.turn.replyTo || prior.turn.image ||
      prior.turn.attachmentNames || prior.contextRefs?.length || prior.referenceSources ||
      action.replyTo && (action.replyTo.turnId !== pendingId || action.replyTo.side !== 'ink' || q.kind !== 'subject') ||
      action.image || action.document || action.attachments || action.contextRefs?.length || withoutWorkspace(action.text) ||
      !recallable(tx.account, prior, action.novelId) || prior.memoryRevision !== contextRevision(tx.account) ||
      prior.version > tx.account.version || q.kind === 'time' && prior.version !== tx.account.version) return
  const expected = q.kind === 'subject' ? 'reminder_question' : q.original ? 'reminder_create' : 'reminder_time_question'
  const steps = prior.tools?.steps.filter(s => s.name === expected && s.state === 'pending')
  if (steps?.length !== 1) return
  const at = steps[0].at
  if (!(at <= now && now - at <= 600000) || q.kind === 'subject' && !(q.due > now && Number.isFinite(q.due)) ||
      q.kind === 'time' && q.askedAt !== at) return
  if (q.kind === 'time') {
    if (q.zone && !ianaZone(q.zone) || q.explicitZone && (!q.zone ||
        !maskAuthorQuotations(prior.turn.message).masked.includes(q.explicitZone))) return
    if (q.original) {
      const { id, binding, askedAt } = q.original
      if (!q.localTime || !q.day || !id || !(askedAt <= at && now - askedAt <= 600000)) return
      const first = await tx.entry(id)
      if (first?.privateQuestion?.kind !== 'time' || first.privateQuestion.original || first.privateQuestion.askedAt !== askedAt ||
          first.privateQuestion.text !== q.text || first.actionConsumedBy !== pendingId || first.phase !== 'done' ||
          first.outcome === 'cancelled' || !first.turn.message || first.version !== prior.version ||
          first.memoryRevision !== prior.memoryRevision || !recallable(tx.account, first, action.novelId) ||
          questionBinding(first) !== binding || !first.tools?.steps.some(s =>
            s.name === 'reminder_time_question' && s.state === 'pending' && s.at === askedAt) ||
          !await readableSource(studio, owner, first)) return
    } else if (!q.text || !maskAuthorQuotations(prior.turn.message).masked.includes(q.text)) return
  }
  // Hidden profile updates preserve the context revision. Automatic notices
  // may arrive without replacing the user's outstanding question.
  const rows = await tx.recent(20)
  if (currentId && rows.pop()?.turn.id !== currentId) return
  const last = rows.reverse().find(row => !row.notification || row.turn.message || row.phase !== 'done')
  if (last?.turn.id !== pendingId || !await readableSource(studio, owner, prior)) return
  return q
}

export function questionBinding(prior: RecordEntry) {
  const q = prior.privateQuestion
  return digest([prior.turn.id, prior.fingerprint, prior.turn.message, prior.scope, prior.epoch, prior.version, prior.memoryRevision, q?.kind,
    ...(q?.kind === 'subject' ? [q.due, q.zone, q.repeat] : q?.kind === 'time' ? [q.day, q.zone, q.text, q.askedAt,
      q.deviceZone, q.explicitZone, q.repeat, q.localTime, q.original?.id, q.original?.binding, q.original?.askedAt] : [])])
}

export function subjectOnly(message: string, subject: string) {
  const at = message.indexOf(subject)
  return at >= 0 && !/[^\s\p{P}]/u.test(message.slice(0, at) + message.slice(at + subject.length))
}

export async function directContext(ctx: ToolContext, tools: InkTool[], document = false) {
  const { action, prior, tx: { account } } = ctx
  const names = tools.map(t => t.definition.function.name)
  if (document) names.push('ink_find')
  const scope: DirectReview = { names, version: account.version, prior: prior?.turn.id,
    setting: account.lastSetting?.id, drawing: account.drawing?.request }
  const facts: Record<string, unknown> = {}
  if (names.includes('book_watch') || names.includes('reminder_create')) {
    const ref = referredWork(await previous(ctx))
    if (!ref.ambiguous) scope.currentBook = ref.id ?? action.novelId
    facts.hasCurrentBook = !!scope.currentBook
  }
  if (names.some(n => timed.has(n))) {
    facts.now = new Date(ctx.now).toISOString()
    facts.zone = ianaZone(action.zone) ?? null
    if (names.includes('assistant_silence')) {
      facts.daily = account.silence
      facts.once = account.quietOnce ?? null
    }
    if (names.some(n => schedule.has(n))) {
      scope.agreements = account.agreements.map(a => a.id)
      scope.ordinal = account.agreements.length > 1 && await ordinalAllowed(ctx)
      facts.ordinalAvailable = scope.ordinal
      if (names.includes('reminder_reschedule')) facts.timeReference = await timeReference(ctx)
    }
    const q = names.includes('reminder_create') && await eligibleReminderQuestion(ctx, ctx.runtime?.pendingQuestion, ctx.entry.turn.id)
    if (q && prior) {
      scope.question = questionBinding(prior)
      if (q.kind === 'time') {
        facts.pending = pendingClock(q, action.zone)
      }
      if (q.kind === 'subject') facts.pending = {
        missing: 'subject', due: new Date(q.due).toISOString(), zone: q.zone, repeat: q.repeat,
      }
    }
  }
  const last = recentSetting(account.lastSetting, ctx.now)
  if (names.includes('device_settings_apply') && action.deviceCheck && action.device) {
    facts.display = Object.fromEntries(displayFields.map(k => [k, action.device![k]]))
    Object.assign(facts, deviceUndo(account, action, ctx.now, ctx.deviceDispatch?.origin.session))
  }
  if (names.includes('account_settings_undo') && last && 'account' in last) facts.undoAccount = undoFields(last.account.after)
  if ((names.includes('ink_pending_cancel') || names.includes('community_send_cancel')) && await previous(ctx)) {
    facts.pendingCard = prior?.turn.reply.component?.kind
    facts.pendingOperation = prior?.actionOffer?.action.kind
  }
  if (names.includes('image_stop')) facts.drawing = !!account.drawing
  if (names.includes('device_settings_cancel')) {
    scope.deviceTarget = ctx.runtime?.deviceTarget
    facts.pendingDevice = !!scope.deviceTarget && scope.deviceTarget === account.activeDevice?.request
  }
  const descriptions = tools.map(({ definition: { function: fn } }) =>
    fn.name + ' ' + (hints[fn.name] ?? fn.description) + (schedule.has(fn.name) || ['account_settings_undo', 'image_prepare', 'cover_preview'].includes(fn.name)
      ? '' : ' ' + JSON.stringify(fn.parameters)))
  if (document) descriptions.push(documentReviewHint)
  const prompt = '另独立提取 operations。每项 source 完整复制当前消息，args 严格按对应结构。' +
    '核对真实目标、全部字段、方向、范围和时间。询问、假设、举例、转述、否认、撤回、未定参数均不得批准。此处列举能力不代表应当执行。' +
    '明确要求依次执行时严格按先后列出各步。改口则只保留各项最终决定。' +
    '先前资料只能协助理解本人当前补充的事项或时间，不能授权。相对日期按各句原时间及时区计算。无相关意图则 operations=[]。' +
    (names.includes('assistant_silence') ? '免打扰逐个日程标注最终决定，也标否定denial、撤回withdrawal、条件conditional、举例example、疑问question、冲突conflict、未定uncertain。引文用quotation。无法确定值时args只给target。' : '') +
    (names.includes('reminder_create') || names.includes('reminder_time_question')
      ? '设备zone不是用户指定。仅本人明确选区或改变原约定时，在顶层basis按字段zone/day/time/repeat/offset摘录本轮原文证据；同区默认、沿用和补时不填。重复小时必须明确偏移。needsZone且仅补时间时保留当地日期和钟点，按首区提交待确认候选。' : '') +
    '补提醒事项不授权执行事项本身。book_watch、reminder_create 指向当前作品但未指定名称时，可用 current=true 替换 book。' +
    '补充的事项未含时间且没有 timeReference 或 pending 时不可推测新时间。不要输出占位值、猜测或执行用户指定的核验结果。\n' +
    descriptions.join('\n')
  return { scope, prompt, facts }
}

function undoFields(after: object) {
  return Object.entries(after).flatMap(([group, values]) => Object.keys(values ?? {}).map(k => group + '.' + k)).sort()
}

// A denial can identify a schedule without supplying its times. Ambiguous
// scope conflicts with either schedule, never with an unrelated tool.
function silenceTarget(args: Record<string, unknown>) {
  if (args.target === 'all' || args.silence && 'once' in args) return 'all'
  if (args.target === 'daily' || args.target === 'once') return args.target
  return 'once' in args ? 'once' : 'silence' in args ? 'daily' : 'all'
}

function overlapsSilence(a: Operation, b: Operation) {
  const left = silenceTarget(a.args)
  const right = silenceTarget(b.args)
  return left === 'all' || right === 'all' || left === right
}

export function decisions(prior: Decisions | undefined, scope: DirectReview, text: string, raw: unknown[]) {
  const result: Decisions = { checked: [...prior?.checked ?? [], ...scope.names], items: [...prior?.items ?? []] }
  const { masked, quoted } = maskAuthorQuotations(text)
  if (!masked.trim()) return result
  const reports = raw.flatMap(input => {
    const parsed = operation.safeParse(input)
    return parsed.success && parsed.data.source === text && scope.names.includes(parsed.data.name) ? [parsed.data] : []
  })
  for (const decision of reports) {
    const { name, args, basis } = decision
    if (decision.speech !== 'decision' || decision.effective !== 'now' || decision.authority !== 'speaker') continue
    if (['ink_find', 'image_prepare', 'cover_preview'].includes(name) && reports.some(d => d !== decision && d.name === name)) continue
    if (name === 'assistant_silence' && reports.some(d => d !== decision && d.name === name && overlapsSilence(d, decision))) continue
    if (basis && (name !== 'reminder_create' && name !== 'reminder_time_question' ||
        Object.values(basis).some(value => !masked.includes(value)))) continue
    // A quoted title, literal reminder subject or instruction value can be
    // data. A nested command cannot serve as the operation itself.
    if (quoted.some(q => !q.closed || q.kind !== 'title' &&
      ![args.title, args.session, args.text, args.book, args.customInstructions, args.peer, name === 'ink_find' && args.file].includes(
        text.slice(q.contentStart, q.contentEnd).trim()) && args.text !== text)) continue
    result.items.push({ scope, decision })
  }
  return result
}

function expected(ctx: ToolContext, scope: DirectReview, { name, args }: Operation) {
  const { account } = ctx.tx
  if (schedule.has(name)) {
    const { kind, only, text, index, ...patch } = args
    const target = selector.safeParse({ kind, only, text, index })
    if (!target.success || Number(!!only) + Number(!!text) + Number(!!index) !== 1) return
    if (!scope.agreements || !isDeepStrictEqual(scope.agreements, account.agreements.map(a => a.id))) return
    const list = account.agreements.filter(a => a.kind === kind && (!text || a.text === text))
    if (typeof text === 'string' && !ctx.action.text.includes(text)) return
    if (target.data.index && !scope.ordinal) return
    const item = target.data.index ? account.agreements[target.data.index - 1] : list.length === 1 && list[0]
    if (!item || item.kind !== kind || 'agreementId' in patch) return
    return { ...patch, agreementId: item.id }
  }
  if (name === 'account_settings_undo') {
    const last = recentSetting(account.lastSetting, ctx.now)
    if (!last || !('account' in last) || scope.setting !== last.id || Object.keys(args).length !== 1 ||
        !Array.isArray(args.fields) || !args.fields.every(f => typeof f === 'string') ||
        !isDeepStrictEqual([...args.fields].sort(), undoFields(last.account.after))) return
    return {}
  }
  if (name === 'device_settings_apply' && args.undo && (scope.setting !== account.lastSetting?.id ||
      !deviceUndo(account, ctx.action, ctx.now, ctx.deviceDispatch?.origin.session))) return
  if (name === 'image_stop' && scope.drawing !== account.drawing?.request) return
  if (name === 'device_settings_cancel' && (!scope.deviceTarget || scope.deviceTarget !== ctx.runtime?.deviceTarget)) return
  if (['ink_pending_cancel', 'community_send_cancel', 'community_mark_read'].includes(name) && scope.prior !== ctx.prior?.turn.id) return
  if (name === 'reminder_create' && (args.source === 'previous' ||
      typeof args.text === 'string' && subjectOnly(ctx.action.text, args.text.trim()))) {
    if (!ctx.prior || scope.question !== questionBinding(ctx.prior)) return
    const q = ctx.prior.privateQuestion
    if (args.source === 'previous') {
      if (q?.kind !== 'time' || args.text !== undefined && args.text !== q.text || subjectOnly(ctx.action.text, q.text)) return
      return { ...args, text: q.text }
    }
    if (q?.kind !== 'subject' || typeof args.due !== 'string' || Date.parse(args.due) !== q.due ||
        args.repeat !== q.repeat || ianaZone(args.zone) !== ianaZone(q.zone)) return
  }
  return args
}

// Sequence the actual write targets, not the whole turn. New reminders,
// new notes and unrelated preference fields can complete independently.
function dependsOn(ctx: ToolContext, earlier: Grant, current: Grant) {
  const a = earlier.decision
  const b = current.decision
  if (schedule.has(a.name) && schedule.has(b.name)) {
    const left = expected(ctx, earlier.scope, a)
    const right = expected(ctx, current.scope, b)
    return !left || !right || !('agreementId' in left) || !('agreementId' in right) || left.agreementId === right.agreementId
  }
  if (a.name === 'account_settings_undo' && b.name === 'writing_preferences_update' ||
      b.name === 'account_settings_undo' && a.name === 'writing_preferences_update') return true
  if (a.name !== b.name) return false
  switch (a.name) {
    case 'assistant_silence': return overlapsSilence(a, b)
    case 'writing_preferences_update': return Object.keys(a.args).some(k => Object.prototype.hasOwnProperty.call(b.args, k))
    case 'book_attention_set': return !!a.args.current || !!b.args.current || a.args.book === b.args.book
    case 'community_mark_read': return a.args.area === b.args.area
    case 'reminder_create':
    case 'novel_blank_create':
    case 'writing_memory_save':
    case 'book_watch':
    case 'studio_task_manage': return false
    default: return true
  }
}

// When devices disagree, two matching civil clocks can authorize a
// *question* only. Different instants must never count as equal for writes.
function samePendingClock(ctx: ToolContext, decision: Operation, input: Record<string, unknown>, raw: unknown, tool: InkTool) {
  const q = ctx.prior?.privateQuestion
  if (decision.name !== 'reminder_create' || decision.args.source !== 'previous' || decision.basis?.zone ||
      q?.kind !== 'time' || !pendingClock(q, ctx.action.zone).needsZone ||
      !raw || typeof raw !== 'object' || !('zone' in raw) || !('due' in raw) ||
      typeof raw.zone !== 'string' || typeof raw.due !== 'string' ||
      typeof input.zone !== 'string' || typeof input.due !== 'string') return false
  const proposed = scheduledWall(raw.due, raw.zone)
  const reviewed = scheduledWall(input.due, input.zone)
  return !!proposed && !!reviewed && proposed.day === reviewed.day && proposed.time === reviewed.time &&
    isDeepStrictEqual(tool.normalize({ ...input, due: raw.due, zone: raw.zone }), tool.normalize(raw))
}

export async function authorizedOperation(ctx: ToolContext, tool: InkTool, normalized: unknown, raw: unknown, grants?: Decisions) {
  const name = tool.definition.function.name
  if (!grants) return
  let match: Grant | undefined
  let approved = raw
  for (const item of grants.items) {
    const { scope, decision } = item
    if (decision.name !== name) continue
    let input = expected(ctx, scope, decision)
    if (!input) continue
    if ((name === 'book_watch' || name === 'reminder_create') && 'current' in input && input.current === true) {
      if ('book' in input || !scope.currentBook || !normalized || typeof normalized !== 'object' ||
          !('book' in normalized) || typeof normalized.book !== 'string' ||
          !await ctx.studio.accountAllowed(ctx.owner, ['account_novels'])) continue
      const ids = await ctx.studio.booksNamed(ctx.owner, normalized.book)
      if (ids.length !== 1 || ids[0] !== scope.currentBook) continue
      const resolved: Record<string, unknown> = { ...input, book: normalized.book }
      delete resolved.current
      input = resolved
    }
    if (name === 'image_prepare' && normalized && typeof normalized === 'object' &&
        'cover' in normalized && normalized.cover && typeof normalized.cover === 'object' && 'book' in normalized.cover &&
        'intent' in normalized && normalized.intent === input.intent) {
      const revision = 'source' in normalized && normalized.source === 'previous'
      if (revision !== (input.source === 'previous') || !revision && 'source' in input) continue
      const title = normalized.cover.book
      const referenced = revision || ctx.runtime?.discussion?.book?.title === title || ctx.action.replyTo?.side === 'ink' ||
        !!ctx.action.novelId && !ctx.runtime?.discussion && !ctx.action.text.includes(String(title))
      if (typeof title !== 'string' || (input.book !== title && !(input.book === undefined && referenced)) ||
          Object.keys(input).some(key => key !== 'book' && key !== 'intent' && key !== 'source')) continue
      // The reviewer verifies effect and target, never authors a second design.
      // planCover independently verifies the original request, identity and revision.
      input = normalized
    }
    const verified = tool.normalize(input)
    if (!verified) continue
    const questionOnly = samePendingClock(ctx, decision, input, raw, tool)
    if (!questionOnly && !isDeepStrictEqual(verified, normalized)) continue
    // Only a complete, one-off request may represent the same instant in
    // UTC. Persist the approved local clock. Clarifications bind both fields.
    if (['reminder_create', 'reminder_reschedule', 'reminder_question'].includes(name) &&
        raw && typeof raw === 'object' && 'zone' in raw) {
      const { text, zone, due, repeat, source } = decision.args
      if (typeof zone !== 'string' || typeof due !== 'string' || !scheduledWall(due, zone) ||
          typeof raw.zone !== 'string' || !('due' in raw) || typeof raw.due !== 'string' || !scheduledWall(raw.due, raw.zone)) continue
      if (!questionOnly && ianaZone(zone) !== ianaZone(raw.zone)) {
        if (name !== 'reminder_create' || source || repeat || typeof text !== 'string' ||
            subjectOnly(ctx.action.text, text.trim()) || ianaZone(raw.zone) !== 'UTC' || !raw.due.endsWith('Z')) continue
        approved = { ...raw, zone, due }
      }
    }
    if (match) return
    match = item
  }
  if (!match || match.state) return
  for (const earlier of grants.items) {
    if (earlier === match) break
    if (earlier.state !== 'succeeded' && dependsOn(ctx, earlier, match)) return
  }
  if (schedule.has(name) && match.decision.args.index && !await ordinalAllowed(ctx)) return
  // A denial/unknown after dispatch is not permission to dispatch again.
  // The existing journal cache owns successful duplicate receipts.
  match.state = 'claimed'
  return { grant: match, input: approved }
}
