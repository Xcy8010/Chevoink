import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { Account, Agreement, RecordEntry } from './store.js'
import { when } from './memory.js'
import { numeric, recurringTime, reminderInstant, repeatLabel, timeZone } from './schedule-clock.js'
import { quietRequest, type QuietQuestion } from './quiet-hours.js'

// Server-only clarification state. Keep the operation and candidate identities
// fixed while the author supplies the missing part of their request.
export type ScheduleQuestion =
  | QuietQuestion
  | { kind: 'agreement'; ids: string[]; askedAt: number; zone?: string; change?: string; offset?: number }
  | { kind: 'timezone'; time: string; text: string; askedAt: number; agreementId?: string }

type Choice = Extract<ScheduleQuestion, { kind: 'agreement' }>
type Timezone = Extract<ScheduleQuestion, { kind: 'timezone' }>
type Response = InkAction | (InkReply & { privateQuestion?: RecordEntry['privateQuestion'] })
type Chat = Extract<InkAction, { kind: 'chat' }>
export type ScheduleContext = RecordEntry['privateQuestion'] | { kind: 'last-reminder'; id: string }

function valid(raw: string, max: number) {
  return !!raw.trim() && raw.trim().length <= max && !/[\r\n\0]/u.test(raw)
}

// Missing fields are kept only on a question created here. Only a time may
// complete a time slot. Never concatenate messages and parse the result as
// a command, or read text out of the conversation as an instruction.
const dayOnly = /^(?:今天|明天|后天|大后天|今|明|后|每天|每日|(?:每个?)?工作日|(?:每|下|本|这)?(?:周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}日)?(?:上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)?$/u

function anchoredTime(day: string, answer: string) {
  // Anchor a partial day to the original question even across midnight.
  const period = /(?:上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)$/u
  const local = /^(?:上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)?([零一二三四五六七八九十两\d]{1,3})(?:点|时|[:：])/u.exec(answer)
  const prefix = local && (numeric(local[1]) > 12 || !answer.startsWith(local[1])) ? day.replace(period, '') : day
  const anchored = prefix === '今' ? '今天' : prefix === '明' ? '明天' : prefix === '后' ? '后天' : prefix
  return day && local ? anchored + answer : answer
}

const temporal = /^[\d年月日星期周本这今天明后大每个工作一二三四五六七八九十零两早上中午下晚傍凌晨小时点分半整钟以之:：\s]+$/u
const skip = /^(?:算了|不用了|不用提醒了|先不设了|取消|不设了|不要了|不必了|先不改了|不改了|不取消了|还是算了)(?:吧)?$/u
const unchanged = { text: '这次先不改，原来的约定还在。' }
const ended = { text: '这条约定已经有变化了。要不要先看看现有的提醒和关注？' }

function askTime(day: string, text: string, zone: string, now: number): Response {
  if (!valid(text, 160)) return { text: '想让我哪天、几点提醒你做什么？' }
  const partial = dayOnly.test(day)
  return { text: !partial ? '这个时间没法确定，请再说一下具体日期和时间。' :
    day ? day + '几点提醒你？' : '想让我哪天、几点提醒你？',
    privateQuestion: { kind: 'time', day: partial ? day : '', text: text.trim(), zone, askedAt: now } }
}

// A relative date belongs to the original utterance, including when the
// author supplies a missing timezone after local midnight.
function scheduleTime(q: Timezone, rawZone: string | undefined, account: Account, now: number, novelId?: string): Response {
  const { agreementId, time, askedAt, text } = q
  const original = agreementId ? account.agreements.find(a => a.id === agreementId && (!a.novelId || a.novelId === novelId)) : undefined
  if (agreementId && (original?.kind !== 'remind' || original.due <= now)) return ended
  const zone = timeZone(rawZone)
  if (!zone) return { text: '按哪个时区提醒你？可以说北京时间，或发来所在时区，例如 Asia/Shanghai。', privateQuestion: q }
  const recurring = recurringTime(time, askedAt, zone, original?.kind === 'remind' ? original : undefined)
  const due = recurring ? recurring.due : reminderInstant(time, askedAt, zone)
  const repeat = recurring?.repeat
  if (agreementId) {
    if (!due || due <= now) {
      const day = dayOnly.test(time) ? time : ''
      return { text: (day || '想改到哪天') + '几点？原来的提醒还在。',
        privateQuestion: { kind: 'agreement', ids: [agreementId], change: day, zone, askedAt } }
    }
    return { kind: 'reschedule', agreementId, due: new Date(due).toISOString(), zone, repeat, version: account.version }
  }
  if (!due || due <= now) return askTime(time, text, zone, askedAt)
  if (!text) return { text: '到时要提醒你做什么？', privateQuestion: { kind: 'subject', zone, due, repeat } }
  if (!valid(text, 160)) return { text: '到时要提醒你做什么？一句话就好。' }
  return { kind: 'remind', due: new Date(due).toISOString(), zone, text, novelId, repeat }
}

const pageSize = 10
export function appointmentLabel(a: Agreement) {
  return a.kind === 'watch' ? '持续关注' : (a.repeat ? repeatLabel(a) + ' · 下次 ' : '') + when(a.due, a.zone)
}

function pick(choices: Agreement[], q: Choice): Response {
  // Only offer ordinals for the rows actually shown. Resolve against the
  // original IDs, never against a new ordering after another reminder fires.
  const offset = q.offset ?? 0
  const shown = choices.slice(offset, offset + pageSize)
  const lines = shown.map((a, i) => (offset + i + 1) + '. ' + appointmentLabel(a) + ' · ' + a.text)
  const action = q.change === undefined ? '取消' : '改期'
  const pages = [offset ? '上一页' : '', offset + shown.length < choices.length ? '下一页' : ''].filter(Boolean)
  return { text: '想' + action + '哪一条？告诉我序号或完整内容吧。' +
    (pages.length ? '也可以说「' + pages.join('」或「') + '」。' : '') + '\n\n' + lines.join('\n\n'),
    privateQuestion: { ...q, ids: choices.map(a => a.id) } }
}

function modify(item: Agreement, q: Choice, account: Account, now: number, novelId?: string): Response {
  if (q.change === undefined) return { kind: 'cancel', agreementId: item.id, version: account.version }
  if (item.kind !== 'remind') return ended
  return scheduleTime({ kind: 'timezone', time: q.change, askedAt: q.askedAt, text: '', agreementId: item.id },
    q.zone, account, now, novelId)
}

function answerChoice(s: string, q: Choice, agreements: Agreement[], account: Account, now: number, novelId?: string): Response {
  if (skip.test(s)) return unchanged
  const options = new Map(agreements.map(a => [a.id, a]))
  if (q.ids.some(id => !options.has(id))) return ended
  const choices = q.ids.map(id => options.get(id)!)
  if (choices.length === 1 && q.change !== undefined) {
    const answer = s.replace(/^(?:就|那就|改成|定在|改到)/u, '').replace(/(?:吧|就行|好了)$/u, '').trim()
    return modify(choices[0], { ...q, change: anchoredTime(q.change, answer) }, account, now, novelId)
  }
  const offset = q.offset ?? 0
  if (/^(?:下|上)一页$/u.test(s)) {
    const next = offset + (s === '下一页' ? pageSize : -pageSize)
    return pick(choices, next >= 0 && next < choices.length ? { ...q, offset: next } : q)
  }
  const index = /^(?:选|就选|就)?第?([一二三四五六七八九十\d]{1,4})(?:条|个|项)?(?:吧)?$/u.exec(s)
  const label = s.replace(/(?:那条|那个|这一条|这条)(?:吧)?$/u, '')
  const matches = choices.filter(a => a.text === s || a.text === label)
  const number = index ? numeric(index[1]) - 1 : -1
  const selected = number >= offset && number < offset + pageSize ? choices[number] : matches.length === 1 ? matches[0] : undefined
  return selected ? modify(selected, q, account, now, novelId) : pick(choices, q)
}

export function scheduleRequest(s: string, input: Chat, account: Account, now: number, previous?: ScheduleContext): Response | undefined {
  const { novelId } = input
  if (previous?.kind === 'quiet') return quietRequest(s, input.zone, now, account.version, previous)
  const agreements = account.agreements.filter(a => !a.novelId || a.novelId === novelId)
  if (previous?.kind === 'agreement') return answerChoice(s, previous, agreements, account, now, novelId)
  if (previous?.kind === 'timezone') {
    if (skip.test(s)) return previous.agreementId ? unchanged : { text: '好，这次不设提醒。' }
    return scheduleTime(previous, s, account, now, novelId)
  }
  // Do not alter a supplied reminder subject. Only a recognized, explicit
  // timezone before the time can override the browser clock.
  const prefix = /^(?:按|用)?([\p{Script=Han}]{2,8}?时间|(?:UTC|GMT)[+-]\d{1,2}(?::\d\d)?)[，,\s]*/iu.exec(s)
  const override = prefix && timeZone(prefix[1])
  const zone = override || input.zone
  if (prefix && override && previous?.kind !== 'subject') s = s.slice(prefix[0].length)
  if (previous?.kind === 'time' || previous?.kind === 'subject') {
    if (skip.test(s)) return { text: '好，这次不设提醒。' }
    if (previous.kind === 'subject') {
      if (!valid(s, 160) || /^(?:不要|不用|如果|现在就|我不|不必)/u.test(s)) {
        return { text: '先没设提醒。想约时间的话，把时间和事项一起发给我吧。' }
      }
      return { kind: 'remind', due: new Date(previous.due).toISOString(), zone: previous.zone, text: s, novelId, repeat: previous.repeat }
    }
    const answer = s.replace(/^(?:就|那就|改成|定在)/u, '').replace(/(?:吧|就行|好了)$/u, '').trim()
    if (temporal.test(answer)) {
      const time = anchoredTime(previous.day, answer)
      return scheduleTime({ kind: 'timezone', time, askedAt: time === answer ? now : previous.askedAt, text: previous.text },
        override || previous.zone, account, now, novelId)
    }
  }
  const quiet = quietRequest(s, zone, now, account.version)
  if (quiet) return quiet
  const cancel = /^(?:取消|不用再?|不再|停止|别再?|不要再?)(?:那个|这条|我的|这本书的|之前的)?(提醒|关注|盯着)(?:我)?[：:，,\s]*(.*?)(?:了)?(?:吧)?$/u.exec(s)
  const change = /^(?:把)?(?:那个|这条|之前的)?提醒(?:时间)?(?:改到|改成|改为|挪到|推迟到)(.+?)吧?$/u.exec(s)
  const short = previous?.kind === 'last-reminder' && /^(?:改到|改成|改为|挪到|推迟到)(.+?)吧?$/u.exec(s)
  if (short && !temporal.test(short[1])) return
  if (cancel || change || short) {
    const kind = cancel && cancel[1] !== '提醒' ? 'watch' : 'remind'
    const choices = agreements.filter(a => a.kind === kind && (!cancel?.[2] || a.text === cancel[2]) &&
      (!short || previous?.kind === 'last-reminder' && a.id === previous.id))
    if (!choices.length) return { text: '没找到对应的约定，其他提醒都没动。' }
    const q: Choice = { kind: 'agreement', ids: [], change: change?.[1] ?? (short ? short[1] : undefined), zone, askedAt: now }
    return choices.length === 1 ? modify(choices[0], q, account, now, novelId) : pick(choices, q)
  }
  const remind = /^(?:在)?(.{1,28}?)[，,\s]*(?:提醒我|叫我|喊我|给我发消息)[，,：:\s]*(.*)$/u.exec(s)
  const alternative = /^提醒我[，,：:\s]*((?:今天|今晚|明天|明早|后天|每天|每日|每晚|每早|(?:每个?)?工作日|(?:每|下)?(?:周|星期)[一二三四五六日天])?(?:上午|早上|下午|晚上)?[零一二三四五六七八九十两\d]{1,3}(?:点半|点(?:\d+分|整)?|[:：]\d{2}|分钟后|小时后))[，,\s]*(.*)$/u.exec(s)
  const atTime = remind || alternative
  if (atTime && /\d|[天周时点后晨早晚日月]/u.test(atTime[1]) && !/^(?:你)?(?:以后|今后|从现在起)/u.test(atTime[1]) && !/不要|不用|不必|别|取消|无需|忘记|如果|假设|假如|例如|比如/.test(atTime[1])) {
    const time = atTime[1].trim().replace(/^每晚/u, '每天晚上').replace(/^每早/u, '每天早上')
    const text = atTime[2].trim()
    if (!temporal.test(time)) return
    return scheduleTime({ kind: 'timezone', time, text, askedAt: now }, zone, account, now, novelId)
  }
  if (/^提醒我/.test(s)) {
    const content = s.replace(/^提醒我[，,：:\s]*/u, '')
    const date = /^(今天|明天|后天|大后天|明早|明晚|今晚|每天|每日|(?:每个?)?工作日|(?:每|下|本|这)?(?:周|星期)[一二三四五六日天])(.+)$/u.exec(content)
    return askTime(date?.[1] ?? '', date?.[2] ?? content, zone ?? '', now)
  }
}
