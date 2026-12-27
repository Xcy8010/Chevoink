import { randomUUID } from 'node:crypto'
import type { InkAction, InkReply, InkScope } from '../../../shared/contracts/ink-assistant.js'
import type { Account, Agreement, Note } from './store.js'

export function sameScope(scope: InkScope, novelId?: string): boolean {
  return scope.kind === 'work' && scope.novelId === novelId
}

export function visibleNotes(notes: Note[], novelId?: string, forStudio = false) {
  return notes.filter(n => sameScope(n.scope, novelId) || (!forStudio && n.scope.kind === 'personal'))
}

export function noteFor(action: InkAction, account: Account) {
  if (action.kind === 'forget') return account.notes.find(n => n.id === action.noteId)
  if (action.kind !== 'remember') return
  return account.notes.find(n => n.label === action.label && n.scope.kind === action.scope.kind
    && (action.scope.kind === 'personal' || sameScope(n.scope, action.scope.novelId)))
}

export function when(due: number, zone: string) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'long', day: 'numeric', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23' }).format(due)
}

export function settings(account: Account, action: InkAction, now: number): InkReply | undefined {
  const prior = noteFor(action, account)
  switch (action.kind) {
    case 'adopt':
      if (account.profile) return { text: '我们已经认识了，改名字或换形象就好。' }
      account.observationsAfter = now
      account.profile = { name: action.name, look: action.look }
      account.version++
      return { text: '初次见面，你想让我怎么称呼你？', component: { kind: 'greeting' } }
    case 'profile':
      account.profile = { name: action.name, look: action.look }
      account.version++
      return { text: '好，叫我' + action.name + '就行，叫小墨我也在。' }
    case 'remember': {
      const item = { id: prior?.id ?? randomUUID(), scope: action.scope, label: action.label, value: action.value, updated: now }
      if (prior) Object.assign(prior, item)
      else account.notes.push(item)
      account.version++
      if (action.scope.kind === 'work') return { text: (prior ? '改好了。' : '记下了。') + '已记为这本书的设定，正文没动。' }
      if (action.label === '称呼' && action.value.length <= 20) return { text: (prior ? '改好了，' : '好呀，') + action.value + '。' }
      if (action.label === '交流偏好') return { text: '好，以后我会按你说的方式回复。' }
      return { text: prior ? '改好了。' : '记住了。' }
    }
    case 'forget':
      if (!prior) return { text: '这条已经不在记忆里了。' }
      account.notes = account.notes.filter(n => n.id !== prior.id)
      account.version++
      return { text: '这条已经忘记了。之前的聊天还在。' }
    case 'silence':
      account.silence = action.silence
      account.version++
      return { text: action.silence ? '这段时间我会把消息留在对话里。' : '好，提醒跟随设备的免打扰设置。' }
    case 'watch': {
      const entry = account.agreements.find(a => a.kind === 'watch' && a.text === action.text && a.novelId === action.novelId)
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
        text: action.kind === 'remind' ? action.text : original!.text, novelId: action.kind === 'remind' ? action.novelId : original?.novelId }
      account.agreements = account.agreements.filter(x => x.id !== item.id).concat(item)
      account.version++
      return { text: (original ? '改好了，' : '好，') + when(due, action.zone) + ' 提醒你' + item.text + '。',
        component: { kind: 'reminder', due: new Date(item.due).toISOString(), zone: item.zone, text: item.text, agreementId: item.id } }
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
