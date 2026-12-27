import { randomUUID } from 'node:crypto'
import { inheritAccess } from './history.js'
import type { InkInbox, InkReply, InkSource } from '../../../shared/contracts/ink-assistant.js'
import type { Account, Journal, RecordEntry } from './store.js'

type Mailbox = Pick<Account, 'epoch' | 'inbox'>

export function snapshot(account?: Mailbox): InkInbox {
  return { epoch: account?.epoch ?? 0, received: account?.inbox?.received ?? 0, seen: account?.inbox?.seen ?? 0 }
}

// A late result can belong to an older turn. Order deliveries under the
// owner's row lock, independently of turn order and memory revisions.
export function delivered(account: Account) {
  const inbox = account.inbox ??= { received: 0, seen: 0 }
  return ++inbox.received
}

// A result received after intervening messages belongs at the tail, even if
// its request is outside this page. Effects and reconciliation stay solely
// on the originating record. Neither quoted text nor capabilities are copied.
export async function followUp(tx: Journal, origin: RecordEntry, reply: InkReply, at: number,
  side: InkSource['side'], sequence: number, notification?: 'attention') {
  const id = randomUUID()
  const next: RecordEntry = {
    phase: 'done', followUp: true, scope: origin.scope, epoch: origin.epoch, version: origin.version,
    replySequence: sequence, ...(notification && { notification }), fingerprint: 'reply:' + id,
    turn: {
      id, at: new Date(at).toISOString(), reply,
      replyTo: { turnId: origin.turn.id, side },
      ...(side !== 'ink' && { resultOf: origin.turn.id }),
    },
  }
  if (reply.component?.kind === 'passage' && origin.passage) next.passage = origin.passage
  inheritAccess(next, [origin])
  await tx.save(next)
  if (notification) await tx.notify?.(id)
  return id
}

export async function publish(tx: Journal, record: RecordEntry, finishedAt?: number) {
  const { account } = tx
  let notify = false
  if (!record.hidden && account.profile && record.epoch === account.epoch) {
    if (record.turn.acknowledgement && !record.ackSequence) record.ackSequence = delivered(account)
    if (record.phase === 'done' && !record.replySequence &&
        (record.turn.reply.text.trim() || record.turn.reply.component)) {
      record.replySequence = delivered(account)
      notify = Boolean(record.notification)
      if (finishedAt !== undefined && !record.observation && (record.turn.message || record.turn.acknowledgement)) {
        const [latest] = await tx.recent(1)
        if (latest && latest.turn.id !== record.turn.id) {
          record.answeredBy = await followUp(tx, record, record.turn.reply, finishedAt,
            record.turn.message ? 'user' : 'ack', record.replySequence)
        }
      }
    }
  }
  await tx.save(record)
  if (notify) await tx.notify?.(record.turn.id)
}

export function acknowledgeThrough(account: Account, epoch: number, through: number) {
  const { inbox } = account
  if (inbox && epoch === account.epoch && through > inbox.seen && through <= inbox.received) {
    inbox.seen = through
  }
  return snapshot(account)
}
