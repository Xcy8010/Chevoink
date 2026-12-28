import type { InkAction } from '../../../shared/contracts/ink-assistant.js'
import { localMinute, reminderInstant, timeZone, wallTime } from './schedule-clock.js'

export type QuietQuestion = { kind: 'quiet'; once: boolean; askedAt: number; zone?: string; start?: string; end?: string }
type Answer = Extract<InkAction, { kind: 'silence' }> | { text: string; privateQuestion?: QuietQuestion }

const invalid = { text: '这段免打扰时间没法确定。请告诉我具体的起止时间，原设置先保留。' }
const restore = /^(?:恢复|改为|改成|重新)?跟随(?:系统|设备)(?:的)?(?:免打扰|勿扰模式|设置|免打扰设置)?$/u
const quiet = /(?:别|不要|请勿|不用|先别)(?:再)?(?:打扰我|发通知给我|给我发通知)|(?:开启|设置)?(?:免打扰|勿扰模式|静音)/u
const after = /(?:以后|之后|开始|起)$/u

function resolve(q: QuietQuestion, now: number, version: number): Answer {
  if (!q.start || !q.end) {
    const text = q.start ? (q.once ? '这次' : '每天') + '免打扰到几点结束？' :
      (q.once ? '今晚' : '每天') + '从几点到几点不打扰你？'
    return { text, privateQuestion: q }
  }
  const fromNow = q.once && q.start === '现在'
  const start = fromNow ? undefined : wallTime(q.start)
  const end = wallTime(q.end)
  if (!end || end.date && !['明', '明天', '今', '今天'].includes(end.date) ||
      !fromNow && (!start || start.date && !['今', '今天'].includes(start.date))) return invalid
  const zone = timeZone(q.zone)
  if (!zone) return { text: '按哪个时区免打扰？可以说北京时间，或告诉我所在时区。', privateQuestion: q }
  const nextDay = end.date === '明天' || end.date === '明'
  if (!q.once) {
    if (!start || start.minute === end.minute || nextDay && start.minute < end.minute) return invalid
    return { kind: 'silence', version, silence: { start: start.minute, end: end.minute, zone } }
  }

  // Resolve both endpoints in the original local calendar. Adding 24 hours
  // to an instant would give a different wall time around a DST change.
  const current = localMinute(q.askedAt, zone)
  const left = start?.minute ?? current
  const from = left <= current ? q.askedAt : reminderInstant(q.start, q.askedAt, zone)
  const right = !end.date && end.minute < left ? '明天' + q.end : q.end
  const until = reminderInstant(right, q.askedAt, zone)
  if (!from || !until || until <= Math.max(from, now) || until - from > 36 * 3600_000) return invalid
  return { kind: 'silence', version, silence: null, once: { start: from, end: until } }
}

export function quietRequest(input: string, zone: string | undefined, now: number, version: number, previous?: QuietQuestion): Answer | undefined {
  const s = input.replace(/\s+/gu, '').replace(/吧$/u, '')
  if (restore.test(s)) return { kind: 'silence', version, silence: null }
  if (previous && /^(?:算了|不用了|取消|先不改了|不改了)$/u.test(s)) return { text: '好，免打扰设置保持原样。' }
  if (previous?.start && previous.end) {
    const answer = timeZone(s)
    return answer ? resolve({ ...previous, zone: answer }, now, version) : invalid
  }
  const marker = quiet.exec(s)
  if (!previous && !marker && !after.test(s)) return
  if (marker && marker.index !== 0 && marker.index + marker[0].length !== s.length) return
  const raw = marker ? s.replace(marker[0], '').replace(/^[，,]|[，,]$/gu, '') : s
  const once = previous?.once ?? /^(?:仅限|就)?(?:今晚|今夜|今天|现在|从现在|这次)/u.test(raw)
  const range = raw.replace(/^(?:每天|每日|这次|仅限|就)/u, '').replace(/^每晚/u, '晚上')
    .replace(/^从/u, '').replace(/(?:第二天|次日)/u, '明天').replace(/^今夜/u, '今晚')
  const q: QuietQuestion = previous ?? { kind: 'quiet', zone, once, askedAt: now }
  if (!range || range === '今晚' || range === '今天') return previous ? invalid : resolve(q, now, version)
  const pair = /^(.*?)(?:到|至|[-–—~～])(.+)$/u.exec(range)
  if (pair) {
    const start = pair[1] || q.start || (once ? '现在' : undefined)
    if (!start || start !== '现在' && !wallTime(start) || !wallTime(pair[2])) return previous || marker ? invalid : undefined
    return resolve({ ...q, start, end: pair[2] }, now, version)
  }
  if (previous?.start) return resolve({ ...q, end: range }, now, version)
  const start = range.replace(after, '')
  if (!wallTime(start)) return previous ? invalid : undefined
  return resolve({ ...q, start }, now, version)
}
