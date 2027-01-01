import { randomUUID } from 'node:crypto'
import type { InkAction, InkReply, InkScope } from '../../../shared/contracts/ink-assistant.js'
import { containsCredential } from './disclosure.js'
import { maxReminderDelaySeconds, repeatLabel, scheduledWall } from './schedule-clock.js'
import type { Account, Agreement, ControlJournal, Note } from './store.js'

export function sameScope(scope: InkScope, novelId?: string): boolean {
  return scope.kind === 'work' && scope.novelId === novelId
}

export function visibleNotes(notes: Note[], novelId?: string, forStudio = false) {
  return notes.filter(n => (sameScope(n.scope, novelId) || (!forStudio && n.scope.kind === 'personal')) &&
    !containsCredential(n.label + ' ' + n.value))
}

export function noteFor(action: InkAction, account: Account) {
  if (action.kind === 'forget') return account.notes.find(n => n.id === action.noteId)
  if (action.kind !== 'remember') return
  // A displayed chapter name cannot identify the reader's source. Two
  // observations on different passages are independent decisions.
  const basisId = 'basisId' in action && action.basisId
  return account.notes.find(n => n.scope.kind === action.scope.kind &&
    (action.scope.kind === 'personal' || sameScope(n.scope, action.scope.novelId)) &&
    (action.noteId ? n.id === action.noteId && n.label === action.label :
      basisId ? n.basis?.source === basisId : !n.basis?.source && n.label === action.label))
}

export function when(due: number, zone: string) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'long', day: 'numeric', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23' }).format(due)
}

// A one-off delivery is bound to an instant. A repeated local hour has
// two distinct UTC offsets, even with the same IANA zone and calendar date.
export function letterTime(due: number, zone: string) {
  const stamp = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, timeZoneName: 'longOffset',
    year: 'numeric', month: 'long', day: 'numeric', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
    ...(due % 60000 && { second: '2-digit' as const }), ...(due % 1000 && { fractionalSecondDigits: 3 as const }),
  }).format(due)
  return stamp + '（' + zone + '）'
}

export async function cancelAgreementSource(tx: ControlJournal, item: Agreement) {
  if (!item.anchor) return
  const source = await tx.entry(item.anchor)
  if (!source || source.epoch !== tx.account.epoch) return
  // An anchor identifies the originating turn, not a unique agreement.
  if (item.kind === 'remind' && item.letter) delete source.preparedLetter
  else if (source.preparedLetter) return
  if (!tx.account.agreements.some(a => a.anchor === item.anchor)) source.outcome = 'cancelled'
  await tx.save(source)
}

// The same interactive name question opens each fresh conversation.
export function greeting(name: string): InkReply {
  return { text: '', component: { kind: 'greeting', name } }
}

export function settings(account: Account, action: InkAction, now: number,
  silenceTarget?: 'daily' | 'once' | 'all'): InkReply | undefined {
  const prior = noteFor(action, account)
  switch (action.kind) {
    case 'adopt':
      if (account.profile) return { text: '私人助理已启用。可在设置中修改名称和形象。' }
      account.observationsAfter = now
      account.adoptedAt = now
      account.profile = { name: action.name, look: action.look }
      account.version++
      return greeting(action.name)
    case 'profile':
      account.profile = { name: action.name, look: action.look }
      account.version++
      return { text: '私人助理资料已更新。' }
    case 'remember': {
      if (containsCredential(action.label + ' ' + action.value)) return { text: '这条内容可能含有私密凭据，没有保存。' }
      const item = { id: prior?.id ?? randomUUID(), scope: action.scope, label: action.label, value: action.value, updated: now,
        ...(prior?.preference && { preference: prior.preference }) }
      // Keep a stable newest-last tie break for decisions made in one turn
      // or corrected within the same millisecond.
      if (prior) account.notes.splice(account.notes.indexOf(prior), 1)
      account.notes.push(item)
      account.version++
      return { text: '' }
    }
    case 'forget':
      if (!prior) return { text: '记忆条目不存在。' }
      account.notes = account.notes.filter(n => n.id !== prior.id)
      account.version++
      return { text: '记忆已删除。原聊天记录已保留。' }
    case 'silence':
      if (action.once) {
        if (action.once.end <= now || action.once.end <= action.once.start || action.once.end - action.once.start > 36 * 3600_000) {
          return { text: '免打扰时段无效。' }
        }
        account.quietOnce = action.once
        account.version++
        return { text: '临时免打扰已启用，日常设置不变。' }
      }
      // A settings-page save intentionally replaces both schedules. A
      // conversational edit carries the independently approved target.
      if (silenceTarget !== 'daily') delete account.quietOnce
      if (silenceTarget === 'once') {
        account.version++
        return { text: '' }
      }
      account.silence = action.silence
      account.version++
      return { text: action.silence ? '每日免打扰已启用。' : '免打扰已改为跟随设备。' }
    case 'watch': {
      if (!action.milestone && account.bookAttention?.some(rule => rule.novelId === action.novelId && rule.muted)) {
        return { text: '本作品的主动提醒已关闭。' }
      }
      const entry = account.agreements.find(a => a.kind === 'watch' && !a.follow && a.text === action.text && a.novelId === action.novelId &&
        a.milestone?.metric === action.milestone?.metric && a.milestone?.threshold === action.milestone?.threshold)
        ?? { id: randomUUID(), kind: 'watch' as const, novelId: action.novelId, text: action.text,
          ...(action.milestone && { milestone: { ...action.milestone, next: now } }) }
      if (!account.agreements.includes(entry)) {
        account.observationsAfter = now
        account.agreements.push(entry)
        account.version++
      }
      return { text: action.milestone ? '已设置一次性进度提醒。' : '已关注作品变化。', component: { kind: 'watch', agreementId: entry.id, text: entry.text } }
    }
    case 'remind':
    case 'reschedule': {
      const due = Date.parse(action.due)
      if (!Number.isFinite(due) || due <= now) return { text: '提醒时间无效或已过期。' }
      if (!zoneMatches(action.zone, action.due)) return { text: '提醒时间与时区不一致。' }
      const original = action.kind === 'reschedule' ? account.agreements.find(x => x.id === action.agreementId) : null
      if (action.kind === 'reschedule' && original?.kind !== 'remind') return { text: '提醒已结束。' }
      if (original?.kind === 'remind' && original.letter) {
        if (action.repeat) return { text: '这封信只能投递一次。' }
        if (due - now > maxReminderDelaySeconds * 1000 || !scheduledWall(action.due, action.zone))
          return { text: '请核对定时信的时间和时区，最远可安排到 366 天后。' }
      }
      const item: Agreement = { ...(original?.kind === 'remind' && original.letter && { letter: original.letter }), id: original?.id ?? randomUUID(), anchor: original?.anchor, kind: 'remind', due, zone: action.zone,
        repeat: action.repeat ?? (original?.kind === 'remind' ? original.repeat : undefined),
        text: action.kind === 'remind' ? action.text : original!.text, novelId: action.kind === 'remind' ? action.novelId : original?.novelId }
      account.agreements = account.agreements.filter(x => x.id !== item.id).concat(item)
      account.version++
      return { plain: true, text: item.letter ? '信件已改到 ' + letterTime(due, action.zone) + ' 投递。' :
        (original ? '提醒已改期。' : '提醒已设置。') + item.text + '（' +
        (item.repeat ? repeatLabel(item) + '，下次提醒 ' : '') + when(due, action.zone) + '）',
        component: { kind: 'reminder', ...(item.repeat && { repeat: item.repeat }), due: new Date(item.due).toISOString(), zone: item.zone, text: item.text, agreementId: item.id } }
    }
    case 'cancel': {
      const prior = account.agreements.find(x => x.id === action.agreementId)
      if (!prior) return { text: '约定已结束。' }
      if (prior.kind === 'watch') account.observationsAfter = now
      account.agreements = account.agreements.filter(a => a.id !== action.agreementId)
      account.version++
      return { text: prior.kind === 'watch' ? '关注已取消。' : '提醒已取消。' }
    }
  }
}

function zoneMatches(zone: string, iso: string) {
  try {
    // Z denotes a resolved UTC instant from a timezone-aware time picker.
    const date = new Date(iso)
    const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' })
    return iso.endsWith('Z') || formatter.format(date).replace(' ', 'T') === iso.slice(0, 16)
  } catch (error) {
    if (error instanceof RangeError) return false
    throw error
  }
}
