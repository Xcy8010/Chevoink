import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { Account, RecordEntry } from './store.js'
import { visibleNotes, when } from './memory.js'
import { refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'

export function addressedText(raw: string, name: string) {
  // Nicknames are untrusted. In particular, a name must never consume a
  // negation, a condition or a quote and turn it into an instruction.
  const reserved = /(?:不|别|禁|勿|取消|停止|先等|等我|假如|如果|例如|比如|举例|假设|无需|暂缓|示例|[「“"『])/u
  for (const alias of ['小墨', name]) {
    if (!alias || !raw.startsWith(alias) || reserved.test(alias) || workOnHold(alias) || refusesSpending(alias)) continue
    const rest = raw.slice(alias.length)
    if (/^[，,、\s]/u.test(rest)) return rest.replace(/^[，,、\s]+/u, '')
    // The fixed wake name also works in ordinary unpunctuated Chinese.
    // Never cut arbitrary custom names out of the start of an author's text.
    if (alias === '小墨' && /^(?:帮我|替我|麻烦你|请你|记住[，,:：]|提醒我|(?:今天|明天|后天|明早|今晚|下周).{0,16}提醒我)/u.test(rest)) return rest
  }
  return raw
}

const minute = 60_000
const day = minute * 1440
const personal = { kind: 'personal' } as const
const chinese = '零一二三四五六七八九'
function numeric(value: string) {
  if (/^\d{1,4}$/u.test(value)) return Number(value)
  if (value === '半') return .5
  if (value === '两') return 2
  if (value.length === 1 && chinese.includes(value)) return chinese.indexOf(value)
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/u.exec(value)
  return tens ? (tens[1] ? chinese.indexOf(tens[1]) : 1) * 10 + (tens[2] ? chinese.indexOf(tens[2]) : 0) : NaN
}

function clock(zone: string) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' })
  return (instant: number) => {
    const parts = Object.fromEntries(fmt.formatToParts(instant).map(p => [p.type, Number(p.value)]))
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  }
}

// Convert a local wall time only when it corresponds to one real instant.
// A daylight saving gap or repeated hour must not silently schedule twice.
export function reminderInstant(input: string, now: number, zone: string): number | undefined {
  const timing = input.replace(/\s+/gu, '')
  let wall: (instant: number) => number
  try { wall = clock(zone) } catch { return }
  const relative = /^(.{1,4}?)(分钟|小时|天)(?:以?后|之后)$/u.exec(timing)
  if (relative) {
    const count = numeric(relative[1])
    const duration = count * (relative[2] === '分钟' ? minute : relative[2] === '小时' ? 60 * minute : day)
    if (duration >= minute && duration <= 366 * day) return now + duration
    return
  }
  const absolute = /^(今天|明天|后天|大后天|今|明|后|(?:下|本|这)?(?:周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}日)?(上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)?([零一二三四五六七八九十两\d]{1,3})(?:点|时|[:：])(?:(半|[零一二三四五六七八九十\d]{1,3})分?|整)?$/u.exec(timing)
  if (!absolute || /[：:]$/u.test(timing)) return
  let hour = numeric(absolute[3])
  const mins = !absolute[4] ? 0 : absolute[4] === '半' ? 30 : numeric(absolute[4])
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(mins) || mins < 0 || mins > 59) return
  const part = absolute[2]
  if (part && (hour > 12 || !hour && part !== '凌晨')) return
  if (part && ['下午', '晚上', '晚', '傍晚', '中午'].includes(part) && hour < 12) hour += 12
  if (part === '凌晨' && hour === 12) hour = 0
  if ((part === '晚' || part === '晚上') && hour === 12) return
  const date = absolute[1] ?? '今天'
  const today = Math.floor(wall(now) / day) * day
  let target = today
  const explicit = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日$/u.exec(date)
  if (explicit) {
    const month = Number(explicit[2]) - 1
    target = Date.UTC(Number(explicit[1] || new Date(today).getUTCFullYear()), month, Number(explicit[3]))
    if (new Date(target).getUTCMonth() !== month || new Date(target).getUTCDate() !== Number(explicit[3])) return
  } else if (/周|星期/u.test(date)) {
    const index = '一二三四五六日'.indexOf(date.replace('天', '日').slice(-1))
    const offset = index - (new Date(today).getUTCDay() + 6) % 7
    target += (offset + (date.startsWith('下') || offset < 0 && !/^[这本]/u.test(date) ? 7 : 0)) * day
  } else target += (date.startsWith('明') ? 1 : date.startsWith('后') ? 2 : date === '大后天' ? 3 : 0) * day
  target += (hour * 60 + mins) * minute
  const offsets = new Set([-1, 0, 1].map(n => wall(target + n * day) - (target + n * day)))
  const matches = Array.from(offsets, offset => target - offset).filter(t => wall(t) === target)
  if (matches.length === 1 && matches[0] > now && matches[0] - now <= 366 * day) return matches[0]
}

type Chat = Extract<InkAction, { kind: 'chat' }>
type FollowUp = RecordEntry['privateQuestion']
type Request = InkAction | (InkReply & { privateQuestion?: FollowUp }) | undefined
function valid(raw: string, max: number) {
  return !!raw.trim() && raw.trim().length <= max && !/[\r\n\0]/u.test(raw)
}

// Missing fields are kept only on a question created here. Only a time may
// complete a time slot. Never concatenate messages and parse the result as
// a command, or read text out of the conversation as an instruction.
const dayOnly = /^(?:今天|明天|后天|大后天|今|明|后|(?:下|本|这)?(?:周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}日)?(?:上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)?$/u

function askTime(day: string, text: string, zone: string, now: number): Request {
  if (!valid(text, 160) || !dayOnly.test(day)) return { text: '想让我哪天、几点提醒你？' }
  return { text: day ? day + '几点提醒你？' : '想让我哪天、几点提醒你？',
    privateQuestion: { kind: 'time', day, text: text.trim(), zone, askedAt: now } }
}

function completeQuestion(s: string, previous: NonNullable<FollowUp>, account: Account, now: number, novelId?: string): Request {
  if (previous.kind === 'name') {
    if (/^(?:先不设置|先不说|跳过|不用称呼|不用啦?|随便|随你)$/u.test(s)) return { text: '好呀，想好再告诉我。' }
    const short = s.replace(/(?:就好|就行|吧)$/u, '').trim()
    // Short, name-like answers only. Ordinary first messages are chat.
    if (/^(?:[阿小老][\p{Script=Han}]{1,2}|[\p{Script=Han}]老师|([一-龥])\1|[A-Z][a-z]{1,15})$/u.test(short)
      && !/^(?:小墨|小伙伴|小助手|小朋友|老师|老实说|谢谢|哈哈|呵呵|嗯嗯|好好|Hi|Hey|Hello|Thanks|Okay|Yes|No)$/iu.test(short)
      && short !== account.profile?.name) {
      return { kind: 'remember', scope: personal, version: account.version, label: '称呼', value: short }
    }
    return
  }
  if (/^(?:算了|不用了|不用提醒了|先不设了|取消|不设了|不要了|不必了)$/u.test(s)) return { text: '好，这次不设提醒。' }
  if (previous.kind === 'subject') {
    if (!valid(s, 160) || /^(?:不要|不用|如果|现在就|我不|不必)/u.test(s)) {
      return { text: '先没设提醒。想约时间的话，把时间和事项一起发给我吧。' }
    }
    return { kind: 'remind', due: new Date(previous.due).toISOString(), zone: previous.zone, text: s, novelId }
  }
  const answer = s.replace(/^(?:就|那就|改成|定在)/u, '').replace(/(?:吧|就行|好了)$/u, '').trim()
  const { zone, day, askedAt, text } = previous
  // Anchor a partial day to the original question even across midnight.
  const period = /(?:上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)$/u
  const local = /^(?:上午|早上|早|中午|下午|傍晚|晚上|晚|凌晨)?([零一二三四五六七八九十两\d]{1,3})(?:点|时|[:：])/u.exec(answer)
  const prefix = local && (numeric(local[1]) > 12 || !answer.startsWith(local[1])) ? day.replace(period, '') : day
  const anchored = prefix === '今' ? '今天' : prefix === '明' ? '明天' : prefix === '后' ? '后天' : prefix
  const due = day && local ? reminderInstant(anchored + answer, askedAt, zone) : reminderInstant(answer, now, zone)
  if (due && due > now) return { kind: 'remind', due: new Date(due).toISOString(), zone, text, novelId }
  if (/^[\d年月日星期周本下这今天明后大一二三四五六七八九十零两早上中午下午晚凌晨时点分半整:：]+$/u.test(answer)) {
    return { text: '这个时间没法确定，请再说一下具体日期和时间。', privateQuestion: { ...previous, day: '' } }
  }
}

// Recognize only a direct instruction authored in the current message.
// No history, manuscript, emoji, assistant text or quoted reply is parsed.
export function privateRequest(input: Chat, account: Account, now: number, previous?: FollowUp): Request {
  const { novelId } = input
  const zone = input.zone ?? 'Asia/Shanghai'
  const version = account.version
  const s = input.text.trim().replace(/^(?:麻烦你|请你|请|帮我)[，,\s]*/u, '').replace(/[。！!~～]+$/u, '').trim()
  if (/[\n\r]/u.test(s) || !s) return
  const agreements = account.agreements.filter(item => !item.novelId || item.novelId === novelId)
  if (/^(?:看下|看看|列出|我(?:还)?有)?(?:哪些|什么|所有|我的)?(?:定时提醒|提醒(?:事项|和关注)?|订好(?:的)?提醒)(?:了|呢|吗|[？?])*$/u.test(s)) {
    const lines = agreements.map(a => (a.kind === 'remind' ? when(a.due, a.zone) : '持续关注') + ' · ' + a.text)
    return { text: lines.length ? lines.join('\n\n') : '目前还没有约好的提醒。' }
  }
  if (/[？?]$/.test(s)) return
  if (previous) {
    const completed = completeQuestion(s, previous, account, now, novelId)
    if (completed) return completed
  }
  const cancel = /^(?:取消|不用再|停止|别再)(?:那个|我的|这本书的|之前的)?(提醒|关注|盯着)(?:我)?[：:，,\s]*(.*?)(?:了)?$/u.exec(s)
  const change = /^(?:把)?(?:那个|之前的)?提醒(?:时间)?(?:改到|改成|改为|挪到)(.+)$/u.exec(s)
  if (cancel || change) {
    const kind = cancel && cancel[1] !== '提醒' ? 'watch' : 'remind'
    const choices = agreements.filter(a => a.kind === kind && (!cancel?.[2] || a.text === cancel[2]))
    if (choices.length !== 1) return { text: choices.length ? '你指的是哪一条？把那条约定的内容告诉我吧。' : '没找到对应的约定，其他提醒都没动。' }
    const agreementId = choices[0].id
    if (!change) return { kind: 'cancel', agreementId, version }
    const date = reminderInstant(change[1], now, zone)
    return date ? { kind: 'reschedule', agreementId, due: new Date(date).toISOString(), zone, version }
      : { text: '想改到哪天几点？原来的提醒还在。' }
  }
  const remind = /^(?:在)?(.{1,28}?)[，,\s]*(?:提醒我|叫我|喊我|给我发消息)[，,：:\s]*(.*)$/u.exec(s)
  const alternative = /^提醒我[，,：:\s]*((?:今天|今晚|明天|明早|后天|周[一二三四五六日天]|下周[一二三四五六日天])?(?:上午|早上|下午|晚上)?[零一二三四五六七八九十两\d]{1,3}(?:点半|点(?:\d+分)?|[:：]\d{2}|分钟后|小时后))[，,\s]*(.*)$/u.exec(s)
  const atTime = remind || alternative
  if (atTime && /\d|[天周时点后晨早晚日月]/u.test(atTime[1]) && !/^(?:以后|今后|从现在起)/u.test(atTime[1]) && !/不要|不用|不必|别|取消|无需|忘记|如果|假设|假如|例如|比如/.test(atTime[1])) {
    const due = reminderInstant(atTime[1], now, zone)
    if (!due) return askTime(atTime[1].trim(), atTime[2], zone, now)
    if (!atTime[2].trim()) return { text: '到时要提醒你做什么？', privateQuestion: { kind: 'subject', zone, due } }
    if (!valid(atTime[2], 160)) return { text: '到时要提醒你做什么？一句话就好。' }
    return { kind: 'remind', due: new Date(due).toISOString(), zone, text: atTime[2].trim(), novelId }
  }
  if (/^提醒我/.test(s)) {
    const content = s.replace(/^提醒我[，,：:\s]*/u, '')
    const date = /^(今天|明天|后天|大后天|明早|明晚|今晚|(?:下|本|这)?(?:周|星期)[一二三四五六日天])(.+)$/u.exec(content)
    return askTime(date?.[1] ?? '', date?.[2] ?? content, zone, now)
  }
  const watch = /^(?:帮我|替我)?(?:盯着|留意一下|盯一下|持续关注|关注一下|留意|关注)(?:这本书|这部作品)?[，,：:\s]*(.+)$/u.exec(s)
  if (watch) {
    if (!novelId) return { text: '要留意哪本书？在那本书里告诉我就行。' }
    return valid(watch[1], 160) ? { kind: 'watch', novelId, text: watch[1].trim() } : { text: '最需要我留意的是哪一点？' }
  }
  const forget = /^(?:忘掉|忘记|不要再记|清除记忆)[，,：:\s]*(?:之前的)?(.+)$/u.exec(s)
  if (forget) {
    const key = forget[1].trim()
    const personalOnly = key.startsWith('我的')
    const matches = visibleNotes(account.notes, novelId).filter(n => {
      if (n.scope.kind === 'work') return !personalOnly && (n.label === key || n.value === key)
      return n.label.replace(/^我的/u, '') === key.replace(/^我的/u, '') || n.value === key
    })
    return matches.length === 1 ? { kind: 'forget', noteId: matches[0].id, version }
      : { text: '要忘掉哪一条？把那句话发给我就行。' }
  }
  const nickname = /^(?:以后|今后|从现在起)?(?:你)?(?:就)?(?:叫我|喊我|称呼我|可以叫我|我叫)\s*([\p{L}\p{N}·_.\- ]{1,20}?)(?:吧|就好|就行)?$/u.exec(s)
  if (nickname && nickname[1].trim() && !/^(?:你|他|她|它|别|不要|去|要|记得|明天|今天|起床|写|改|看|做|准备|帮|把|打开)/u.test(nickname[1])) {
    return { kind: 'remember', scope: personal, version, label: '称呼', value: nickname[1].trim() }
  }
  const style = /^(?:记住[，,：:\s]*)?(?:以后|今后|和我聊天时|跟我说话时|给我汇报时)[，,\s]*(.{1,180})$/u.exec(s)
  if (style && /语气|称呼|跟我说话|回复|先说结论|简短|亲切|幽默|温柔|直接一点|聊天|汇报|口吻/u.test(style[1])) {
    return { kind: 'remember', scope: personal, version, label: '交流偏好', value: style[1] }
  }
  const setting = /^(?:记住|记一下|记下|改一下|更正一下|改个设定)[，,：:\s]*(这本书里|这本书的设定|这本书|本书设定|作品设定|人物关系)?[，,：:\s]*(.+)$/u.exec(s)
  if (!setting || !valid(setting[2], 640)) return
  const fact = setting[2].trim()
  const isPersonal = !setting[1] && /^(?:我喜欢|我不喜欢|我的喜好|我的笔名|我的习惯|我的偏好)/u.test(fact)
  if (isPersonal) {
    const label = fact.match(/^我(?:的)?(?:不?喜欢|喜好|笔名|习惯|偏好)/u)![0]
    return { kind: 'remember', scope: personal, version, label, value: fact }
  }
  if (!novelId) return { text: '这条设定属于哪本书？在那本书里告诉我吧。' }
  const named = /^([^，。：:,\s]{1,24}?)(?:是|在|从|的|[：:])/u.exec(fact)
  const explicit = Boolean(setting[1])
  if (!explicit && !named) return
  const specific = /^(?:他|她|它|他们|她们)$/u.test(named?.[1] ?? '') ? undefined : named?.[1]
  const prior = visibleNotes(account.notes, novelId).filter(note => note.scope.kind === 'work')
  const label = specific ?? (/^改|^更正/u.test(s) && prior.length === 1 ? prior[0].label : fact.slice(0, 24))
  return { kind: 'remember', scope: { kind: 'work', novelId }, label, value: fact, version }
}
