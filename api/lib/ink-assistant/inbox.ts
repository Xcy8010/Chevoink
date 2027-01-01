import { createHash, randomUUID } from 'node:crypto'
import { inheritAccess } from './history.js'
import { finishTrace } from './run-trace.js'
import { tracePublishedResult } from './trace-evidence.js'
import type { InkInbox, InkReply, InkSource, InkTurn } from '../../../shared/contracts/ink-assistant.js'
import type { ControlAccount, ControlJournal, RecordEntry } from './store.js'

type Mailbox = Pick<ControlAccount, 'epoch' | 'inbox'>

export function userBubble(turn: InkTurn) {
  return Boolean(turn.message || turn.image || turn.attachmentNames?.length)
}

export function snapshot(account?: Mailbox): InkInbox {
  return { epoch: account?.epoch ?? 0, received: account?.inbox?.received ?? 0, seen: account?.inbox?.seen ?? 0 }
}

// A late result can belong to an older turn. Order deliveries under the
// owner's row lock, independently of turn order and memory revisions.
export function delivered(account: ControlAccount) {
  const inbox = account.inbox ??= { received: 0, seen: 0 }
  return ++inbox.received
}

// Only a visible delivery actually committed to the original mailbox can
// supply the foreground notice pointer. A later mirror of the same sequence
// replaces the pointer, not the sequence or its charge.
function latestDelivery(account: ControlAccount, sequence: number, id: string, side: 'ack' | 'ink', at: string) {
  if (account.inbox?.received === sequence) account.inbox.lastDelivery = { sequence, id, side, at }
}

// A late preview must have exactly one authoritative row. Only transfer
// a newly delivered offer across ordinary chat, never across a newer
// decision, cancellation, another card, or a missing history boundary.
async function movePreview(tx: ControlJournal, origin: RecordEntry, next: RecordEntry, at: number) {
  const card = next.turn.reply.component
  if (!card || !['profileAvatar', 'communitySend', 'authorModel', 'global-memory', 'draftBook'].includes(card.kind)) return
  const current = origin.version === tx.account.version && await tx.canMovePreview(origin.turn.id)
  const id = next.turn.id
  const avatar = origin.profileAvatarOffer
  const community = origin.communitySendOffer
  const model = origin.authorModelOffer
  const memory = origin.globalMemory
  const title = origin.confirmBookTitle
  const genre = origin.confirmBookGenre
  delete origin.profileAvatarOffer
  delete origin.communitySendOffer
  delete origin.authorModelOffer
  delete origin.globalMemory
  delete origin.confirmBookTitle
  delete origin.confirmBookGenre
  if (origin.tools) delete origin.tools.presentation
  origin.turn.reply = { text: '' }
  if (current && card.kind === 'profileAvatar' && avatar?.turnId === origin.turn.id && avatar.deadline > at) {
    next.profileAvatarOffer = { ...avatar, turnId: id }
    next.turn.reply = { ...next.turn.reply, component: { ...card, url: '/api/ink-assistant/avatar-previews/' + id } }
  } else if (current && card.kind === 'communitySend' && community?.turnId === origin.turn.id && community.deadline > at) {
    next.communitySendOffer = { ...community, turnId: id }
  } else if (current && card.kind === 'authorModel' && model?.turnId === origin.turn.id && model.deadline > at) {
    next.authorModelOffer = { ...model, turnId: id }
  } else if (current && card.kind === 'global-memory' && memory?.pending?.id === card.id) {
    next.globalMemory = memory
    // The preview owns this stamp. Its decision replaces it with fresh
    // evidence, while any independent ancestor must remain authoritative.
    next.memoryAccess = origin.memoryAccess
    next.inheritedMemory = origin.inheritedMemory
  } else if (current && card.kind === 'draftBook' && title && at >= Date.parse(origin.turn.at) && at - Date.parse(origin.turn.at) <= 300000) {
    next.confirmBookTitle = title
    next.confirmBookGenre = genre
    next.offerCreatedAt = Date.parse(origin.turn.at)
  } else {
    origin.turn.reply = next.turn.reply = { plain: true, text: '确认预览 · 已过期', status: true }
  }
}

// A result received after intervening messages belongs at the tail, even if
// its request is outside this page. Effects and reconciliation stay solely
// on the originating record. A private preview is moved, never duplicated.
export async function followUp(tx: ControlJournal, origin: RecordEntry, reply: InkReply, at: number,
  side: InkSource['side'] | 'result' | null, sequence: number, notification?: 'attention', id: string = randomUUID(), modelMessage = false, quoted?: RecordEntry) {
  const next: RecordEntry = {
    phase: 'done', followUp: true, scope: origin.scope, epoch: origin.epoch, version: origin.version,
    ...(modelMessage && { chatBubbles: true, modelMessageOf: origin.turn.id }),
    ...((side === null || origin.sentMessages && origin.context && side === 'user') && { context: true, memoryRevision: origin.memoryRevision }),
    replySequence: sequence, ...(notification && { notification }), fingerprint: 'reply:' + id,
    turn: {
      id, at: new Date(at).toISOString(), replyAt: new Date(at).toISOString(), reply,
      ...(side && side !== 'result' ? { replyTo: { turnId: origin.turn.id, side } } : quoted && { replyTo: { turnId: quoted.turn.id, side: 'user' as const } }),
      ...(side && side !== 'ink' && { resultOf: origin.turn.id }),
    },
  }
  if (next.turn.replyTo?.side === 'user' && (side === 'user' ? origin : quoted)?.turn.buttonReply) {
    delete next.turn.replyTo
  }
  if (reply.component?.kind === 'passage' && origin.passage) next.passage = origin.passage
  if (reply.component?.kind === 'action' && origin.actionOffer) next.actionOffer = origin.actionOffer
  if (reply.component?.kind === 'studio' && origin.studioOffer) next.studioOffer = origin.studioOffer
  if (origin.verifiedReward && reply === origin.turn.reply) next.verifiedReward = true
  inheritAccess(next, quoted ? [origin, quoted] : [origin])
  if (next.turn.resultOf && reply === origin.turn.reply) await movePreview(tx, origin, next, at)
  await tx.save(next)
  latestDelivery(tx.account, sequence, id, 'ink', next.turn.at)
  if (notification) await tx.notify?.(id)
  return id
}

// Only ordinary chat bubbles are comparable. Cards, links, attachments,
// reactions and side-effect notices always keep their own delivery.
function messageKey(origin: RecordEntry, reply: InkReply, quoted?: RecordEntry) {
  if (!reply.text || Object.keys(reply).some(key => key !== 'text' && key !== 'quickReplies' && key !== 'sticker')) return
  return createHash('sha256').update(JSON.stringify([origin.turn.id, quoted?.turn.id, reply.text, reply.quickReplies])).digest('hex')
}

/** One charged provider receipt and tool-call ID identify one owner-local delivery. */
export async function sendConversationalMessage(tx: ControlJournal, origin: RecordEntry,
  request: string, call: string, reply: InkReply, at: number, quoted?: RecordEntry) {
  const bytes = createHash('sha256').update(JSON.stringify([origin.turn.id, request, call])).digest()
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.subarray(0, 16).toString('hex')
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  if (!await tx.entry(id)) {
    // A model may repeat an already delivered message under a fresh call ID.
    // Preserve the original message ID as the tool receipt, without an unread
    // increment or a new progress signal. The turn's tool limits bound the map.
    const key = messageKey(origin, reply, quoted)
    const previous = key && origin.sentMessageIds?.[key]
    if (previous) return previous
    await followUp(tx, origin, reply, at, null, delivered(tx.account), undefined, id, true, quoted)
    if (key) (origin.sentMessageIds ??= {})[key] = id
  }
  origin.sentMessages = true
  return id
}

export async function publish(tx: ControlJournal, record: RecordEntry, finishedAt?: number, createdAt?: number) {
  const { account } = tx
  if (record.phase === 'done' && record.sentMessageIds) {
    // Suppress an exact final echo only after the service has attached real
    // effects. An already delivered message is not an unanswered request.
    const { statusText, ...spoken } = record.turn.reply
    const key = messageKey(record, spoken)
    if (key && record.sentMessageIds[key]) record.turn.reply = statusText ? { text: statusText, status: true } : { text: '' }
    delete record.sentMessageIds
  }
  if (finishedAt !== undefined) finishTrace(record, finishedAt)
  let notify = false
  if (!record.hidden && account.profile && record.epoch === account.epoch) {
    const at = finishedAt ?? createdAt
    const instant = at === undefined ? record.turn.at : new Date(at).toISOString()
    if (record.turn.acknowledgement && !record.ackSequence) {
      record.ackSequence = delivered(account)
      record.turn.ackAt = instant
      latestDelivery(account, record.ackSequence, record.turn.id, 'ack', instant)
    }
    // A visible status card changes in place. Polling it does not deliver
    // another inbox item or replace the first display time with poll time.
    if ((record.phase === 'queued' || record.phase === 'unknown') &&
        !record.answeredBy && !record.turn.reply.delivery && record.turn.reply.component) {
      record.turn.replyAt ??= instant
    }
    if (record.phase === 'done' && !record.replySequence && !record.turn.reply.delivery &&
        (record.turn.reply.text.trim() || record.turn.reply.component && record.turn.reply.component.kind !== 'applied')) {
      record.replySequence = delivered(account)
      notify = Boolean(record.notification)
      record.turn.replyAt ??= instant
      latestDelivery(account, record.replySequence, record.turn.id, 'ink', instant)
      // A button has an execution ID but no authored message to quote.
      // Mirror only the actual picture or task result, never intermediate
      // status, an offer, or a receipt for an unrelated inline change.
      const card = record.turn.reply.component
      const result = (record.picture && card?.kind === 'picture') || (record.delivery && card?.kind === 'task' && card.status === 'done')
      const side = userBubble(record.turn) ? 'user' : record.turn.acknowledgement ? 'ack' : result ? 'result' : null
      if (finishedAt !== undefined && !record.observation && side) {
        const latest = await tx.latestVisibleId()
        if (latest && latest !== record.turn.id) {
          const adjacentPicture = card?.kind === 'picture' && side === 'user' &&
            account.latestAuthorTurn === record.turn.id && (await tx.entry(latest))?.modelMessageOf === record.turn.id
          record.answeredBy = await followUp(tx, record, record.turn.reply, finishedAt, adjacentPicture ? 'result' : side, record.replySequence)
        }
      }
      if (finishedAt !== undefined) tracePublishedResult(record, finishedAt)
    }
  }
  await tx.save(record)
  if (notify) await tx.notify?.(record.turn.id)
}

export function acknowledgeThrough(account: ControlAccount, epoch: number, through: number) {
  const { inbox } = account
  if (inbox && epoch === account.epoch && through > inbox.seen && through <= inbox.received) {
    inbox.seen = through
  }
  return snapshot(account)
}
