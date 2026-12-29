import type { InkRepeat } from '../../../shared/contracts/ink-assistant.js'
import type { RecordEntry } from './store.js'

const minute = 60_000
const day = minute * 1440
const weekdays = '日一二三四五六'
type Scheduled = { due: number; zone: string; repeat?: InkRepeat }
const chinese = '零一二三四五六七八九'

// A bounded one-off personal reminder is a reversible self-notification,
// not authority to perform its subject or change a work/recurring schedule.
export function oneOffReminderInput(input: unknown) {
  if (!input || typeof input !== 'object') return false
  const x = input as Record<string, unknown>
  return !x.book && !x.source && !x.repeat && (x.oneOff === true || typeof x.afterSeconds === 'number')
}

export const defaultReminderSubject = '时间到啦'
export const maxReminderDelaySeconds = 366 * 24 * 60 * 60

// The turn timestamp is server-authored and stable across retries; never let
// the model supply a current time. A relative delay does not need a civil zone.
export function relativeReminderDue(turnAt: string, afterSeconds: number, deviceZone?: string) {
  const at = Date.parse(turnAt)
  if (!Number.isFinite(at) || !Number.isInteger(afterSeconds) || afterSeconds < 1 || afterSeconds > maxReminderDelaySeconds) return
  const instant = at + afterSeconds * 1000
  if (!Number.isFinite(instant)) return
  return { due: new Date(instant).toISOString(), zone: ianaZone(deviceZone) ?? 'UTC' }
}

// Structured device/tool fields are identifiers, not user language. An
// equal offset today does not make two civil calendars interchangeable.
export function ianaZone(value: unknown) {
  if (typeof value !== 'string' || value.length > 64 ||
      !/^(?:UTC|GMT|[a-z][a-z0-9_+-]*(?:\/[a-z0-9_+-]+)+)$/iu.test(value)) return
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone }
  catch (error) { if (!(error instanceof RangeError)) throw error }
}

// An ISO Z value is an instant. A numeric offset also asserts the local
// clock, which must exist in the selected zone at that very instant.
export function scheduledWall(iso: string, zone: string) {
  const due = Date.parse(iso)
  if (!Number.isFinite(due) || !ianaZone(zone)) return
  const wall = clock(zone)
  const local = wall(due)
  const stamp = new Date(local + due % minute).toISOString()
  if (!iso.endsWith('Z') && iso.slice(0, 16) !== stamp.slice(0, 16)) return
  return { day: stamp.slice(0, 10), time: stamp.slice(11, -1), repeated: instants(local, wall).length > 1 }
}

type TimeQuestion = Extract<RecordEntry['privateQuestion'], { kind: 'time' }>
export function pendingClock(q: TimeQuestion, device?: string) {
  const first = ianaZone(q.deviceZone)
  const current = ianaZone(device)
  const zone = ianaZone(q.zone)
  const explicit = !!zone && !!q.explicitZone && !q.original
  const needsZone = !explicit && (!!q.original || !first || device !== undefined && current !== first || !!zone && first !== zone)
  return { missing: q.localTime ? 'zone' : 'time', day: q.day || undefined, localTime: q.localTime,
    zone, firstDeviceZone: first ?? null, currentDeviceZone: current ?? null, explicit, needsZone,
    repeat: q.repeat, askedAt: new Date(q.original?.askedAt ?? q.askedAt).toISOString() }
}

export function numeric(value: string) {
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

function instants(target: number, wall: ReturnType<typeof clock>) {
  const offsets = new Set([-1, 0, 1].map(n => wall(target + n * day) - (target + n * day)))
  return Array.from(offsets, offset => target - offset).filter(t => wall(t) === target).sort((a, b) => a - b)
}

// Advance dates on the author's calendar, never by a fixed 24-hour timer.
// A skipped local time has no delivery. On a repeated hour, use only its
// first instant. Starting at "after" coalesces missed days in one step.
function upcoming(repeat: InkRepeat, minutes: number, weekday: number | undefined, zone: string, after: number) {
  const wall = clock(zone)
  const today = Math.floor(wall(after) / day) * day
  for (let offset = 0; offset <= 14; offset++) {
    const date = today + offset * day
    const dow = new Date(date).getUTCDay()
    if (repeat === 'weekdays' && (dow === 0 || dow === 6) || repeat === 'weekly' && weekday !== dow) continue
    const [due] = instants(date + minutes * minute, wall)
    if (due > after) return due
  }
}

export function nextReminder(item: Scheduled, after: number) {
  if (!item.repeat) return
  const local = clock(item.zone)(item.due)
  return upcoming(item.repeat, (local % day) / minute, new Date(local).getUTCDay(), item.zone, Math.max(after, item.due))
}

export function repeatLabel(item: Scheduled) {
  if (!item.repeat) return ''
  if (item.repeat === 'daily') return '每天'
  if (item.repeat === 'weekdays') return '工作日'
  return '每周' + weekdays[new Date(clock(item.zone)(item.due)).getUTCDay()]
}

export function recurringTime(raw: string, now: number, zone: string, original?: Scheduled) {
  const time = raw.replace(/\s+/gu, '').replace(/^每晚/u, '每天晚上').replace(/^每早/u, '每天早上')
  const prefix = /^(每天|每日|(?:每个?)?工作日|每(?:周|星期)([一二三四五六日天]))/u.exec(time)
  if (!prefix && !original?.repeat) return
  const absolute = wallTime(time.slice(prefix?.[0].length ?? 0))
  if (absolute?.date) return
  const repeat: InkRepeat = !prefix ? original!.repeat! : prefix[2] ? 'weekly' : prefix[1].endsWith('工作日') ? 'weekdays' : 'daily'
  const weekday = prefix?.[2] ? weekdays.indexOf(prefix[2].replace('天', '日')) :
    repeat === 'weekly' && original ? new Date(clock(original.zone)(original.due)).getUTCDay() : undefined
  return { repeat, due: absolute && upcoming(repeat, absolute.minute, weekday, zone, now) }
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
  const absolute = wallTime(timing)
  if (!absolute) return
  const date = absolute.date ?? '今天'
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
  target += absolute.minute * minute
  const matches = instants(target, wall)
  if (matches.length === 1 && matches[0] > now && matches[0] - now <= 366 * day) return matches[0]
}

// Parse a wall clock separately from choosing a calendar date. Daily
// preferences and one-off reminders use the same hour and minute rules.
export function wallTime(timing: string) {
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
  return { date: absolute[1], minute: hour * 60 + mins }
}

export function localMinute(now: number, zone: string) {
  return (clock(zone)(now) % day) / minute
}

const cities = new Map([
  ['北京', 'Asia/Shanghai'], ['上海', 'Asia/Shanghai'], ['中国标准', 'Asia/Shanghai'], ['香港', 'Asia/Hong_Kong'],
  ['台北', 'Asia/Taipei'], ['东京', 'Asia/Tokyo'], ['新加坡', 'Asia/Singapore'], ['首尔', 'Asia/Seoul'],
  ['纽约', 'America/New_York'], ['洛杉矶', 'America/Los_Angeles'], ['伦敦', 'Europe/London'], ['巴黎', 'Europe/Paris'],
  ['悉尼', 'Australia/Sydney'], ['协调世界时', 'UTC'], ['东八区', 'Asia/Shanghai'],
])

export function timeZone(raw?: string) {
  if (!raw || raw.length > 64) return
  const key = raw.replace(/^(?:按|用|就用|按我的)/u, '').replace(/(?:时间|时区|当地时间)?(?:吧|就好)?$/u, '').trim()
  const offset = /^(?:UTC|GMT)([+-])(\d{1,2})(?::(\d\d))?$/iu.exec(key)
  const zone = offset ? offset[1] + offset[2].padStart(2, '0') + ':' + (offset[3] ?? '00') : cities.get(key) ?? key
  if (!/^(?:UTC|GMT|[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)+|[+-]\d\d:\d\d)$/iu.test(zone)) return
  try { return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone } catch { return }
}
