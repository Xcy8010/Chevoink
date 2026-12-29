import { randomUUID } from 'node:crypto'
import type { InkAction, InkReply, InkScope } from '../../../shared/contracts/ink-assistant.js'
import { containsCredential } from './disclosure.js'
import { repeatLabel } from './schedule-clock.js'
import type { Account, Agreement, Note } from './store.js'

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

export function settings(account: Account, action: InkAction, now: number,
  silenceTarget?: 'daily' | 'once' | 'all'): InkReply | undefined {
  const prior = noteFor(action, account)
  switch (action.kind) {
    case 'adopt':
      if (account.profile) return { text: '我们已经认识了，改名字或换形象就好。' }
      account.observationsAfter = now
      account.adoptedAt = now
      account.profile = { name: action.name, look: action.look }
      account.version++
      return { text: '初次见面，你想让我怎么称呼你？', component: { kind: 'greeting' } }
    case 'profile':
      account.profile = { name: action.name, look: action.look }
      account.version++
      return { text: '好，叫我' + action.name + '就行，叫小墨我也在。' }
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
      if (!prior) return { text: '这条已经不在记忆里了。' }
      account.notes = account.notes.filter(n => n.id !== prior.id)
      account.version++
      return { text: '这条已经忘记了。之前的聊天还在。' }
    case 'silence':
      if (action.once) {
        if (action.once.end <= now || action.once.end <= action.once.start || action.once.end - action.once.start > 36 * 3600_000) {
          return { text: '想让我在哪段时间暂停通知？' }
        }
        account.quietOnce = action.once
        account.version++
        return { text: '这一次我只把消息留在聊天里，平时的免打扰设置不变。' }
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
      return { text: action.silence ? '这段时间我会把消息留在对话里。' : '好，提醒跟随设备的免打扰设置。' }
    case 'watch': {
      if (account.bookAttention?.some(rule => rule.novelId === action.novelId && rule.muted)) {
        return { text: '这本书的主动提醒还关着。想让我留意的话，先说“这本书恢复提醒”。' }
      }
      const entry = account.agreements.find(a => a.kind === 'watch' && !a.follow && a.text === action.text && a.novelId === action.novelId)
        ?? { id: randomUUID(), kind: 'watch' as const, novelId: action.novelId, text: action.text }
      if (!account.agreements.includes(entry)) {
        account.observationsAfter = now
        account.agreements.push(entry)
        account.version++
      }
      return { text: '好，有值得你看一眼的变化，我再告诉你。', component: { kind: 'watch', agreementId: entry.id, text: entry.text } }
    }
    case 'remind':
    case 'reschedule': {
      const due = Date.parse(action.due)
      if (!Number.isFinite(due) || due <= now) return { text: '这个时间已经过了，换个时间吧。' }
      if (!zoneMatches(action.zone, action.due)) return { text: '我还没弄清要按哪里的时间提醒你。' }
      const original = action.kind === 'reschedule' ? account.agreements.find(x => x.id === action.agreementId) : null
      if (action.kind === 'reschedule' && original?.kind !== 'remind') return { text: '之前的提醒已经结束了。' }
      const item: Agreement = { id: original?.id ?? randomUUID(), anchor: original?.anchor, kind: 'remind', due, zone: action.zone,
        repeat: action.repeat ?? (original?.kind === 'remind' ? original.repeat : undefined),
        text: action.kind === 'remind' ? action.text : original!.text, novelId: action.kind === 'remind' ? action.novelId : original?.novelId }
      account.agreements = account.agreements.filter(x => x.id !== item.id).concat(item)
      account.version++
      return { text: (original ? '改好了，' : '好，') + (item.repeat ? repeatLabel(item) + '提醒你' + item.text + '，下次是' + when(due, action.zone) : when(due, action.zone) + ' 提醒你' + item.text) + '。',
        component: { kind: 'reminder', ...(item.repeat && { repeat: item.repeat }), due: new Date(item.due).toISOString(), zone: item.zone, text: item.text, agreementId: item.id } }
    }
    case 'cancel': {
      const prior = account.agreements.find(x => x.id === action.agreementId)
      if (!prior) return { text: '这件事已经结束了。' }
      if (prior.kind === 'watch') account.observationsAfter = now
      account.agreements = account.agreements.filter(a => a.id !== action.agreementId)
      account.version++
      return { text: prior.kind === 'watch' ? '好，不再单独关注这件事了。' : '提醒取消了。' }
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
