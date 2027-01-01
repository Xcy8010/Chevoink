import { randomUUID } from 'node:crypto'
import type { InkRunTrace, InkTraceError, InkTraceStep } from '../../../shared/contracts/admin-ink.js'
import type { InkApplied } from '../../../shared/contracts/ink-assistant.js'
import type { Account, RecordEntry } from './store.js'

export function startTrace(kind: InkRunTrace['kind'], startedAt: number): InkRunTrace {
  return { v: 1, kind, startedAt, duplicates: 0 }
}

// Only an actual model response counts. A gateway dispatch ID, status poll,
// refund or settlement recovery is not a response from the model.
export function firstResponse(entry: RecordEntry, at: number) {
  const t = entry.trace
  if (t && at >= t.startedAt) t.firstResponseMs ??= at - t.startedAt
}

// Only call from the operation's own validated receipt path. In particular
// a task status read is not evidence that a pause caused that status.
export function actionReceipt(entry: RecordEntry, effect: NonNullable<InkRunTrace['effect']> | 'task-result') {
  const t = entry.trace
  if (!t) return
  if (effect !== 'task-result') t.effect = effect
  if (effect === 'pause-requested') return
  if (t.error === 'no_receipt' && t.missingReceiptAt !== undefined) delete t.error
  if (t.decision?.state === 'confirmed') t.decision.commit ??= 'ok'
}

export function actionFailure(entry: RecordEntry, error: 'conflict' | 'unavailable' | 'denied') {
  const t = entry.trace
  if (!t) return
  if (!t.error || t.error === 'no_receipt') t.error = error
  if (t.decision?.state === 'confirmed') t.decision.commit ??= 'failed'
}

export function finishTrace(entry: RecordEntry, at: number) {
  if (entry.phase === 'done') delete entry.workTitle
  const t = entry.trace
  if (!t || entry.followUp || t.finishedAt !== undefined) return
  if (entry.phase === 'unknown') {
    t.error ??= 'no_receipt'
    if (t.error === 'no_receipt' && at >= t.startedAt) t.missingReceiptAt ??= at
  }
  if (entry.phase !== 'done') return
  if (at >= t.startedAt) t.finishedAt = at
  if (!entry.hidden && entry.outcome !== 'cancelled' && !t.receivedAt) entry.clientTicket = randomUUID()
  const { failure, delivery } = entry.turn.reply
  if (delivery && !entry.hidden) t.replySource = 'system'
  if (delivery === 'not-sent') t.error ??= failure === 'stale' ? 'conflict' : 'unavailable'
  if (delivery === 'unanswered') t.error ??= failure === 'unknown' ? 'no_receipt' : 'interrupted'
}

export function memoryRead(entry: RecordEntry, durationMs: number) {
  if (entry.trace) entry.trace.memoryReadMs = (entry.trace.memoryReadMs ?? 0) + durationMs
}

// One short-lived marker per account version. Only the opaque ticket leaves
// the server. It grants no read access and has no relationship to inbox.seen.
export function bindSync(account: Account, entry: RecordEntry, surface: InkApplied['surface'], at: number, until?: number) {
  if (!entry.trace || !account.profile || entry.epoch !== account.epoch || entry.version !== account.version) return
  if (until !== undefined && until <= at) return
  const prior = account.syncReceipt
  if (prior?.request !== entry.turn.id || prior.version !== account.version || prior.epoch !== account.epoch) {
    // An acknowledgement for the previous profile revision cannot satisfy
    // the fresh ticket, even if the changed field survived this round.
    if (surface === 'profile' && prior?.profile && prior.request === entry.turn.id &&
        prior.epoch === entry.epoch && prior.version < entry.version) delete entry.trace.appliedAt
    account.syncReceipt = { request: entry.turn.id, epoch: account.epoch,
      version: account.version, until: Math.min(at + 86_400_000, until ?? Infinity) }
  }
  account.syncReceipt![surface] ??= randomUUID()
  if (surface === 'memory') {
    entry.trace.memoryWrite = 'ok'
    entry.trace.memorySync = 'pending'
  }
}

export function syncTicket(account: Pick<Account, 'syncReceipt' | 'epoch' | 'version'> & { profile: Account['profile'] | boolean },
  surface: InkApplied['surface'], now: number) {
  const receipt = account.syncReceipt
  if (account.profile && receipt?.[surface] && receipt.epoch === account.epoch &&
    receipt.version === account.version && receipt.until > now) return receipt[surface]
}

export function toolSubject(name: string, args: unknown): InkTraceStep['subject'] {
  const fields = args && typeof args === 'object' ? args : {}
  switch (name) {
    case 'assistant_look_update': return 'assistantLook'
    case 'assistant_profile_update': return 'name' in fields ? 'assistantName' : 'look' in fields ? 'assistantLook' : undefined
    case 'account_profile_update': return 'nickname' in fields ? 'accountName' : 'accountProfile'
    case 'account_profile_get':
    case 'account_avatar_preview': return 'accountProfile'
    case 'user_address_preference_update': return 'userAddress'
    case 'chapter_read': return 'chapter'
    case 'ink_find': return 'area' in fields && fields.area === 'chapters' ? 'chapter' : 'studio'
    case 'account_books_count':
    case 'ink_studio':
    case 'studio_delegate':
    case 'studio_task_manage': return 'studio'
    case 'assistant_memory_save':
    case 'assistant_memory_forget':
    case 'assistant_memory_toggle':
    case 'assistant_memory_find': return 'memory'
  }
}

export function stepError(state: string, data: unknown): InkTraceError | undefined {
  if (state === 'unknown') return 'no_receipt'
  if (state !== 'failed') return
  const code = data && typeof data === 'object' && 'error' in data ? data.error : undefined
  switch (code) {
    case 'invalid_json': case 'invalid_arguments': case 'invalid_tool_name': case 'missing_target': return 'invalid'
    case 'private_scope': case 'private_arguments': case 'access_denied': return 'denied'
    case 'version_changed': case 'receipt_version_changed': case 'pending_confirmation':
    case 'protected_receipt_pending': case 'incompatible_context': return 'conflict'
    case 'tool_not_loaded': case 'tool_unavailable': case 'catalog_unavailable': return 'unavailable'
    case 'catalog_unverified': return 'unknown'
    case 'reconcile_original_first': return 'no_receipt'
    default: return 'unknown'
  }
}
