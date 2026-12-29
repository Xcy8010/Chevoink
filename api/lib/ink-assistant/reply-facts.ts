import { currentMemoryState, type MemoryTurn } from './memory-state.js'
import { syncTicket } from './run-trace.js'
import type { Account, ControlAccount, RecordEntry } from './store.js'
import type { Projection } from './visible-receipt.js'

// Never attached to a journal, model input or trace. The control transaction
// has no notebook. Carry the distinction between a new note and a correction
// only for the life of the original model exchange.
export type ReplyProjection = Projection & {
  beforeName?: string
  sync?: {
    until: number; profile?: string; memory?: string
    fields: { index: number; field: 'name' | 'look'; value: string }[]
    notes: number[]
  }
  savedNote?: { index: number; replaced: boolean; personal: boolean; value: string }
  taskReads?: { index: number; page: boolean; pendingEmpty: boolean }[]
}

export type AddressProof = Pick<Projection, 'owner' | 'turn' | 'version' | 'epoch'> & {
  index: number; ticket: string; value: string
}

// Only the owner transaction can verify the note. The final control
// transaction has no notebook, so it must bind to this exact ticket.
export function addressValue(account: Account, entry: RecordEntry, memory: MemoryTurn | undefined, index: number) {
  const effect = memory?.effects.get(index)
  if (account.assistantMemoryDisabled || !effect || !('id' in effect) || effect.removed ||
      entry.tools?.memoryState?.superseded.includes(index)) return
  const notes = account.notes.filter(n => n.scope.kind === 'personal' && n.label === '称呼')
  if (notes.length === 1 && notes[0].origin === entry.turn.id && notes[0].id === effect.id) return notes[0].value
}

// Called before a new batch and again at settlement. The projection has
// already been scoped to the owner. A ticket alone never proves a field.
export function liveChanges(entry: RecordEntry, account: ControlAccount, now: number, projection?: ReplyProjection) {
  const evidence = projection?.sync
  const prior = account.syncReceipt
  if (!projection || !evidence || !prior || projection.turn !== entry.turn.id || prior.request !== entry.turn.id ||
      projection.epoch !== account.epoch || entry.epoch !== account.epoch || entry.version !== account.version ||
      projection.version !== account.version || prior.until !== evidence.until || entry.phase === 'unknown') return
  const stepAt = (index: number) => {
    const step = entry.tools?.steps[index]
    if (step?.state === 'ok' && step.commit === 'ok' && !step.readOnly) return step
  }
  const fields = evidence.profile && syncTicket(account, 'profile', now) === evidence.profile
    ? evidence.fields.filter(({ index, field, value }) => {
      const step = stepAt(index)
      return step?.name === (field === 'name' ? 'assistant_profile_update' : 'assistant_look_update') &&
        step.profileFields?.includes(field) && account.profile?.[field] === value
    }) : []
  const state = currentMemoryState(entry, account)
  const notes = state && evidence.memory && syncTicket(account, 'memory', now) === evidence.memory
    ? evidence.notes.filter(index => {
      const step = stepAt(index)
      return step && (step.subject === 'userAddress' || step.subject === 'memory') && !state.superseded.includes(index)
    }) : []
  return { fields, notes, until: evidence.until }
}

// Keep task history distinct from companion recall in both the trace and
// the answer. A successful lookup can return only candidates or metadata.
export function taskRead(index: number, data: unknown) {
  const history = data && typeof data === 'object' && '任务历史' in data ? data.任务历史 : undefined
  if (!history || typeof history !== 'object' || !('本页' in history) || !Array.isArray(history.本页) ||
      !('分类' in history)) return { index, page: false, pendingEmpty: false }
  return { index, page: true, pendingEmpty: history.分类 === 'pending' && !history.本页.length }
}

export function finalFacts(entry: RecordEntry, account: ControlAccount, now: number, projection?: ReplyProjection) {
  const steps = entry.tools?.steps ?? []
  const current = entry.epoch === account.epoch && entry.version === account.version && entry.phase !== 'unknown'
  const live = liveChanges(entry, account, now, projection)
  const profile = !!live?.fields.some(item => item.field === 'name')
  const state = currentMemoryState(entry, account)
  const memory = steps.some(s => s.commit === 'ok' && (s.subject === 'memory' || s.subject === 'userAddress')) &&
    !live?.notes.length ? undefined : state
  const note = projection?.savedNote
  const saved = memory?.enabled && note && live?.notes.includes(note.index) && !memory.superseded.includes(note.index) &&
    steps[note.index]?.name === 'assistant_memory_save' && steps[note.index].commit === 'ok' &&
    steps[note.index].state === 'ok' && !steps[note.index].readOnly ? note : undefined
  const card = entry.tools?.presentation?.component
  const reminder = current && card?.kind === 'reminder' &&
    steps.filter(s => s.name === 'reminder_reschedule' || s.name === 'reminder_create').length === 1 &&
    steps.some(s => s.name === 'reminder_reschedule' && s.state === 'ok' && !s.readOnly) &&
    account.agreements.some(a => a.kind === 'remind' && a.id === card.agreementId && a.zone === card.zone &&
      a.due > now && a.due === Date.parse(card.due) && a.text === card.text && a.repeat === card.repeat) ? card : undefined
  const taskReads = projection?.taskReads?.filter(({ index }) =>
    steps[index]?.name === 'ink_find' && steps[index].subject === 'studio' && steps[index].readOnly) ?? []
  return { profile, live, beforeName: profile ? projection?.beforeName : undefined, memory, saved, reminder, taskReads }
}
export type ReplyFacts = ReturnType<typeof finalFacts>
