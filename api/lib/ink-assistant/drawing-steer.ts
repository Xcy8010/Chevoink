import { visibleContext } from './history.js'
import { finishTrace } from './run-trace.js'
import type { InkDirection, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { publish } from './inbox.js'
import { newPicture, type Picture } from './pictures.js'
import type { Plan } from './allowance.js'
import type { ControlJournal, HistoryReader, Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

export type PictureJob = { id: string; epoch: number; picture: Picture; plan?: Plan }

export function prepareDrawing(tx: ControlJournal, entry: RecordEntry, picture: Picture) {
  entry.picture = picture
  const direction = entry.turn.drawing ??= { root: entry.turn.id, rank: 0 }
  tx.account.drawing = { request: entry.turn.id, direction, operation: picture.operation, stamp: picture.stamp, preparing: true }
}

async function retire(tx: ControlJournal, entry: RecordEntry, at: number) {
  // No provider dispatch took place. Keep the message and any acknowledgement
  // the author already saw, without inventing a new completion.
  delete entry.waitingForPicture
  entry.phase = 'done'
  entry.turn.reply = { text: '' }
  entry.outcome = 'cancelled'
  finishTrace(entry, at)
  await tx.save(entry)
}

function currentPicture(source: RecordEntry | null, epoch: number, scope: string | undefined, operation: string) {
  return !!source?.picture && !source.picture.sources && source.epoch === epoch && source.scope === scope &&
    source.phase === 'pending' && !source.hidden && source.picture.operation === operation
}

// A consumed confirmation never becomes actionable again. The separate
// cancellation capability exists only while its exact successor is waiting
// for the in-flight image. Promotion and cancellation share the owner lock.
export async function pendingReplacement(tx: HistoryReader, studio: StudioBridge, owner: string) {
  const { drawing: active, epoch } = tx.account
  if (!active?.replacement || active.preparing || !active.direction) return
  const rows = await tx.entries([active.request, active.replacement])
  const parent = rows.find(row => row.turn.id === active.request)
  const next = rows.find(row => row.turn.id === active.replacement)
  const waiting = next?.waitingForPicture
  if (!next?.picture || !waiting?.source || !waiting.offerId || next.epoch !== epoch || next.hidden ||
      next.phase !== 'pending' || waiting.parent !== active.request || !parent ||
      !currentPicture(parent, epoch, next.scope, active.operation) ||
      next.turn.drawing?.root !== active.direction.root || next.turn.drawing.rank !== active.direction.rank) return
  const cards = await tx.entries([waiting.source, waiting.offerId])
  const source = cards.find(row => row.turn.id === waiting.source)
  const action = source?.actionOffer?.action
  if (!source || !cards.some(row => row.turn.id === waiting.offerId) ||
      cards.some(row => row.epoch !== epoch || row.hidden || row.phase !== 'done') ||
      source.actionConsumedBy !== next.turn.id || source.scope !== next.scope ||
      (source.answeredBy ?? source.turn.id) !== waiting.offerId || action?.kind !== 'draw' ||
      action.direction?.root !== active.direction.root || action.direction.rank !== active.direction.rank) return
  const required = [...rows, ...cards]
  if ((await visibleContext(studio, owner, required)).length !== required.length) return
  return { turnId: next.turn.id, offerId: waiting.offerId }
}

// A stop concerns already accepted work. It does not require a new budget or
// another model call and can name the drawing after an unrelated conversation.
export async function stopDrawing(tx: Journal,
  scope: string | undefined, direction?: InkDirection, at = Date.now()): Promise<InkReply | undefined> {
  const active = tx.account.drawing
  if (!active) return
  if (direction && (!active.direction || direction.root !== active.direction.root ||
      direction.rank <= active.direction.rank)) return
  const source = await tx.entry(active.request)
  if (!source?.picture) return
  // A global stop may cancel the one bound pending application. It never
  // selects a work for writing, or revives a different drawing.
  const cancelApply = !!source.picture.apply && source.picture.coverTarget?.id === source.scope &&
    (!scope || scope === source.scope) && !source.hidden && source.epoch === tx.account.epoch &&
    source.picture.operation === active.operation && (source.phase === 'pending' || source.phase === 'unknown')
  if (!cancelApply && !currentPicture(source, tx.account.epoch, scope, active.operation)) return
  const hadReplacement = !!active.replacement
  if (active.replacement) {
    const next = await tx.entry(active.replacement)
    if (!next || next.waitingForPicture?.parent !== active.request || next.epoch !== source.epoch) return
    await retire(tx, next, at)
    delete active.replacement
  }
  if (active.preparing) {
    await retire(tx, source, at)
    delete tx.account.drawing
    return { text: '图片生成请求已取消，未提交。' }
  }
  if (cancelApply) {
    delete source.picture.apply
    await tx.save(source)
  }
  active.direction = direction
  return { text: '上一张图片的生成请求已提交，无法撤回。' + (hadReplacement ? '待提交的新请求已取消。' : '') + (cancelApply ? '已取消自动更换封面。' : '') }
}

export async function steerDrawing(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  text: string, prior: RecordEntry | null | undefined, plan: Plan, direction: InkDirection, selected: import('./pictures.js').Draw,
  receipt: { source: string; offerId: string }) {
  const active = tx.account.drawing
  if (!active?.direction || direction.root !== active.direction.root || direction.rank <= active.direction.rank ||
      prior?.turn.id !== (active.replacement ?? active.request)) return
  const source = active.replacement ? await tx.entry(active.request) : prior
  if (!source?.picture || !currentPicture(source, entry.epoch, entry.scope, active.operation)) return
  if (selected.prompt !== text) return
  const denied = await studio.access(owner)
  if (denied) return { reply: denied }
  if (active.replacement) {
    if (prior.waitingForPicture?.parent !== active.request) return
    await retire(tx, prior, Date.parse(entry.turn.at))
    delete active.replacement
  }
  entry.turn.drawing = direction
  active.direction = direction
  const picture = newPicture(selected)
  if (active.preparing) {
    await retire(tx, source, Date.parse(entry.turn.at))
    prepareDrawing(tx, entry, picture)
    return { send: picture }
  }

  // A provider call already in progress cannot be edited. Keep only the
  // latest explicit instruction; it has no ticket or charge at this point.
  if (source.picture.apply) {
    delete source.picture.apply
    await tx.save(source)
  }
  active.replacement = entry.turn.id
  entry.picture = picture
  entry.waitingForPicture = { parent: active.request, plan, ...receipt }
  entry.phase = 'pending'
  entry.turn.reply = { text: '' }
  await publish(tx, entry)
  return { queued: true }
}

// Only the live, original send path can promote a fresh direction. A
// status read, restart, unknown result or revoked access can never buy an image.
export async function settleDrawing(tx: ControlJournal, request: string, terminal: boolean, allowNext: boolean, at: number): Promise<PictureJob | undefined> {
  const active = tx.account.drawing
  if (active?.request !== request) return
  if (terminal) delete tx.account.drawing
  const replacement = active.replacement
  if (!replacement) return
  delete active.replacement
  const next = await tx.entry(replacement)
  if (!next?.picture || next.phase !== 'pending' || next.epoch !== tx.account.epoch || next.waitingForPicture?.parent !== request) return
  const { plan } = next.waitingForPicture
  delete next.waitingForPicture
  if (!terminal || !allowNext) {
    next.phase = 'done'
    if (next.trace) next.trace.error = 'interrupted'
    next.turn.reply = { status: true, text: terminal ? '新图未提交。' : '上一张图片的结果尚未确认，新图未提交。' }
    await publish(tx, next, at)
    return
  }
  prepareDrawing(tx, next, next.picture)
  await tx.issue(replacement, next.picture.operation)
  await tx.save(next)
  return { id: replacement, epoch: next.epoch, picture: next.picture, plan }
}
