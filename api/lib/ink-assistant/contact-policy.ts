import { createHash } from 'node:crypto'
import type { Account, ControlAccount } from './store.js'

export type ContactMode = 'standard' | 'paused' | 'adaptive'
export type ContactPreference = {
  mode: ContactMode
  zone?: string
  since: number
  days: { day: number; slots: number }[]
}
export type ContactOffer = {
  kind: 'contact'; owner: string; origin: string; mode: ContactMode; zone?: string; previous?: number
}

export function contactDetail(change: ContactOffer) {
  const description = change.mode === 'paused' ? '暂停主动作品建议，清除已记录的聊天时段。' :
    change.mode === 'standard' ? '恢复普通作品建议，清除已记录的聊天时段。' :
    '按 ' + change.zone + ' 的当地时间，在常用聊天时段提供主动作品建议。只从确认后开始记录本账号近 14 天的站内聊天时段，每段 3 小时，多端合并。不会记录聊天内容或站外行为。可随时要求暂停或恢复普通模式并清除记录。'
  return description + '不更改免打扰、已约定的提醒和任务回执。确认前不生效。'
}

export function applyContact(a: Account, change: ContactOffer, detail: string, at: number) {
  if (change.previous !== a.contact?.since || detail !== contactDetail(change) ||
      change.mode === 'adaptive' && (!change.zone || a.assistantMemoryDisabled)) return false
  a.contact = { mode: change.mode, since: at, days: [], ...(change.mode === 'adaptive' && { zone: change.zone }) }
  a.observationsAfter = at
  delete a.dreams
  delete a.observationBacklog
  delete a.queuedObservation
  delete a.observedEvidence
  if (a.pendingInsight) a.pendingInsight.next = at
  a.version++
  return true
}

// Per-day bitsets count a busy evening once, even with many simultaneous devices.
// Only one user-confirmed IANA zone is used. No text, precise times or device IDs.
function bucket(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit' }).formatToParts(at)
  const value = (name: string) => Number(parts.find(part => part.type === name)?.value)
  const day = Date.UTC(value('year'), value('month') - 1, value('day')) / 86400000
  return { day, slot: 1 << Math.floor(value('hour') / 3) }
}

// Reads enforce the local calendar cutoff immediately. Spread physical
// cleanup over three hours instead of queuing every account at UTC midnight.
export function contactCleanup(pref: ContactPreference, owner: string) {
  const midnight = (pref.days[0].day + 14) * 86400000
  const spread = createHash('sha256').update(owner).digest().readUInt32BE() % 10800000
  if (!pref.zone) return midnight + spread
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: pref.zone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
  let at = midnight
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(parts.formatToParts(at).map(x => [x.type, Number(x.value)]))
    const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
    if (local === midnight) break
    at += midnight - local
  }
  return at + spread
}

export function pruneContact(a: ControlAccount, owner: string, at: number) {
  const pref = a.contact
  if (!pref?.days.length || at < contactCleanup(pref, owner)) return
  const today = pref.zone ? bucket(pref.zone, at).day : Math.floor(at / 86400000)
  pref.days = pref.days.filter(row => row.day > today - 14)
}

// Do not buy an observation when no learned slot can receive it before expiry.
export function contactWindow(a: ControlAccount, now: number) {
  if (a.contact?.mode !== 'adaptive') return canContact(a, now)
  if (a.contact.days.length < 2) return false
  return [0, 2, 4, 6].some(hours => canContact(a, now + hours * 3600000))
}

export function observeChatTime(a: ControlAccount, at: number) {
  const pref = a.contact
  if (pref?.mode !== 'adaptive' || !pref.zone || a.assistantMemoryDisabled || at <= pref.since) return
  const { day, slot } = bucket(pref.zone, at)
  pref.days = pref.days.filter(row => row.day > day - 14 && row.day <= day)
  const today = pref.days.find(row => row.day === day)
  if (today) today.slots |= slot
  else pref.days.push({ day, slots: slot })
}

export function canContact(a: ControlAccount, at: number) {
  const pref = a.contact
  if (!pref || pref.mode === 'standard') return true
  if (pref.mode !== 'adaptive' || !pref.zone || a.assistantMemoryDisabled) return false
  const { day, slot } = bucket(pref.zone, at)
  const weekend = (day: number) => [0, 6].includes(new Date(day * 86400000).getUTCDay())
  const matches = pref.days.filter(row => row.day > day - 14 && row.day < day && weekend(row.day) === weekend(day))
  // A one-off visit, the current chat itself and cold starts are not evidence.
  return matches.length >= 2 && matches.filter(row => row.slots & slot).length >= 2
}
