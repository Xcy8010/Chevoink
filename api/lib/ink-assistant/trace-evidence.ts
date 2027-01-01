import { isDeepStrictEqual } from 'node:util'
import type { InkRunTrace } from '../../../shared/contracts/admin-ink.js'
import type { ActionOffer } from './action-tools.js'
import { hasTaskResult } from './result-content.js'
import type { Journal, RecordEntry } from './store.js'

export type DecisionCommit = NonNullable<InkRunTrace['decision']>['commit']

// Match the recorded tool step under the owner lock. This mapping never
// grants permission to execute or changes the state of an unspent card.
const producers: Record<ActionOffer['action']['kind'], string[]> = {
  renameBook: ['novel_rename'], quiet: ['assistant_silence'], contact: ['assistant_contact_policy'], letter: ['assistant_letter_prepare'], historyDocument: ['ink_find'],
  profile: ['assistant_profile_update'], publicProfile: ['account_profile_update'],
  workbench: ['workbench_confirm'],
  mission: ['mission_start', 'mission_control'],
  submit: ['studio_delegate', 'studio_target_choose', 'studio_task_manage', 'novel_initialize', 'web_search'],
  pause: ['studio_task_manage'], withdraw: ['studio_withdraw'], draw: ['image_prepare'], restore: ['archive_restore_preview'],
}

export function binding(owner: string, entry: RecordEntry, origin: RecordEntry, source: RecordEntry,
  visible: RecordEntry, offerId: string) {
  const { trace } = entry
  const offer = source.actionOffer
  const index = offer?.traceIndex
  if (!trace || trace.decision || !offer || index === undefined || !Number.isSafeInteger(index) || index < 0 ||
      (trace.kind !== 'actionConfirm' && trace.kind !== 'actionCancel') ||
      visible.turn.id !== offerId ||
      (source.answeredBy ?? source.turn.id) !== offerId || origin.followUp ||
      [source, origin, visible].some(row => row.hidden || row.phase !== 'done' ||
        row.epoch !== entry.epoch || row.version !== source.version)) return
  const originId = origin.turn.id
  if (source.actionSource ? !source.followUp || source.actionSource !== originId ||
      source.turn.replyTo?.turnId !== originId : source.turn.id !== originId) return
  if (source.answeredBy && (!visible.followUp || visible.turn.resultOf !== source.turn.id ||
      !isDeepStrictEqual(visible.actionOffer, offer))) return
  const step = origin.tools?.steps[index]
  const action = offer.action
  if (step?.state !== 'pending' || step.source !== 'model' || !producers[action.kind]?.includes(step.name) ||
      (action.kind === 'quiet' || action.kind === 'contact' || action.kind === 'letter' || action.kind === 'historyDocument' || action.kind === 'renameBook' || action.kind === 'mission' || action.kind === 'workbench') && (action.owner !== owner || action.origin !== originId) ||
      action.kind === 'publicProfile' && (action.owner !== owner || action.origin !== originId) ||
      action.kind === 'restore' && (action.owner !== owner || action.originId !== originId)) return
  return { originId, offerId, index, step }
}

export function traceDecision(owner: string, entry: RecordEntry, origin: RecordEntry, source: RecordEntry,
  visible: RecordEntry, offerId: string, commit?: DecisionCommit) {
  const trace = entry.trace
  const match = binding(owner, entry, origin, source, visible, offerId)
  if (!trace || !match || source.actionConsumedBy !== entry.turn.id) return
  const { originId, index, step } = match
  const state = trace.kind === 'actionCancel' ? 'cancelled' : 'confirmed'
  trace.decision = { originId, offerId, index, state }
  if (state !== 'confirmed' || !commit) return
  trace.decision.commit = commit
  // Existing readers project this field from the original card. A child
  // card has no steps of its own and never causes a second origin save.
  if (source === origin && commit === 'ok') step.commit = 'ok'
}

// Never publish a denial or copy the inherited access context into it. The
// command ID remains spent, but a fresh click can still act on the original.
export async function traceRejection(tx: Journal, owner: string, entry: RecordEntry, origin: RecordEntry,
  source: RecordEntry, visible: RecordEntry, offerId: string, error: 'denied' | 'conflict', now: number) {
  const match = binding(owner, entry, origin, source, visible, offerId)
  const { trace, turn, epoch, version, fingerprint } = entry
  const card = visible.turn.reply.component
  const offer = source.actionOffer
  if (!trace || !match || !offer || source.actionConsumedBy || visible.actionConsumedBy || source.turn.resultOf ||
      card?.kind !== 'action' || card.label !== offer.label || card.detail !== offer.detail ||
      epoch !== tx.account.epoch || version !== tx.account.version || source.version > version ||
      origin.trace?.kind !== 'chat' || match.index >= 64 || match.step.commit || match.step.error ||
      !Number.isSafeInteger(match.step.at) || offer.deadline !== match.step.at + 300_000 ||
      !(Date.parse(origin.turn.at) <= match.step.at && match.step.at <= trace.startedAt &&
        Date.parse(visible.turn.at) <= trace.startedAt && trace.startedAt <= now && now < offer.deadline)) return
  await tx.save({ hidden: true, noArchive: true, phase: 'done', fingerprint, epoch, version,
    turn: { id: turn.id, at: turn.at, reply: { text: '' } },
    trace: { ...trace, finishedAt: now, replySource: 'system', error,
      decision: { originId: match.originId, offerId, index: match.index, state: 'denied' } } })
}

// Compare transient copies through the final public projection. A normal
// message split changes layout only. None of these strings enter the trace.
export function traceReply(entry: RecordEntry, generated: string, prose: string, text: string, first: string) {
  const { trace, turn: { reply } } = entry
  if (!trace || entry.hidden) return
  if (reply.delivery) trace.replySource = 'system'
  else if (!text) {
    if (reply.text || reply.component) trace.replySource = 'tool_receipt'
  } else if (!entry.accepted) trace.replySource = 'tool_receipt'
  else trace.replySource = generated === entry.accepted.trim() && text === prose &&
    (reply.reaction ?? reply.text) === first ? 'model' : 'mixed'
}

// Called only when publish has assigned a fresh inbox sequence and saved
// any late, visible tail, within the same transaction as the originating row.
export function tracePublishedResult(entry: RecordEntry, at: number) {
  const { trace, delivery } = entry
  const card = entry.turn.reply.component
  if (trace?.taskStatus !== 'done' || !delivery || card?.kind !== 'task' || card.status !== 'done' ||
      !card.result || !entry.replySequence || at < trace.startedAt) return
  if (hasTaskResult(delivery.mode, card.result)) trace.resultPublishedAt ??= at
}
