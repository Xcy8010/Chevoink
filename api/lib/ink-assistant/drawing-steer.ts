import type { InkDirection, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { drawingStop, imageDirection } from '../../../shared/ink-image-request.js'
import { publish } from './inbox.js'
import { newPicture, type Picture } from './pictures.js'
import type { Plan } from './allowance.js'
import type { ControlJournal, Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

export type PictureJob = { id: string; epoch: number; picture: Picture; plan?: Plan }

export function prepareDrawing(tx: ControlJournal, entry: RecordEntry, picture: Picture) {
  entry.picture = picture
  const direction = entry.turn.drawing ??= { root: entry.turn.id, rank: 0 }
  tx.account.drawing = { request: entry.turn.id, direction, operation: picture.operation, stamp: picture.stamp, preparing: true }
}

async function retire(tx: ControlJournal, entry: RecordEntry) {
  // No provider dispatch took place. Keep the message and any acknowledgement
  // the author already saw, without inventing a new completion.
  delete entry.waitingForPicture
  entry.phase = 'done'
  entry.turn.reply = { text: '' }
  await tx.save(entry)
}

function currentPicture(source: RecordEntry | null, epoch: number, scope: string | undefined, operation: string) {
  return !!source?.picture && !source.picture.sources && source.epoch === epoch && source.scope === scope &&
    source.phase === 'pending' && !source.hidden && source.picture.operation === operation
}

// A stop concerns already accepted work. It does not require a new budget or
// another model call and can name the drawing after an unrelated conversation.
export async function stopDrawing(tx: Journal, text: string, prior: RecordEntry | null | undefined,
  scope: string | undefined, direction?: InkDirection): Promise<InkReply | undefined> {
  const active = tx.account.drawing
  if (!active) return
  const immediate = prior?.turn.id === (active.replacement ?? active.request)
  if (!drawingStop(text, immediate) || direction && (!active.direction || direction.root !== active.direction.root ||
      direction.rank <= active.direction.rank)) return
  const source = await tx.entry(active.request)
  if (!source || !currentPicture(source, tx.account.epoch, scope, active.operation)) return
  if (active.replacement) {
    const next = await tx.entry(active.replacement)
    if (!next || next.waitingForPicture?.parent !== active.request || next.epoch !== source.epoch) return
    await retire(tx, next)
    delete active.replacement
  }
  if (active.preparing) {
    await retire(tx, source)
    delete tx.account.drawing
    return { text: '好，先不画了。' }
  }
  active.direction = direction
  return { text: '已经送去画的那张没法撤回了。我不会再开新图。' }
}

export async function steerDrawing(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  text: string, prior: RecordEntry | null | undefined, plan: Plan, direction: InkDirection) {
  const active = tx.account.drawing
  if (!active?.direction || direction.root !== active.direction.root || direction.rank <= active.direction.rank ||
      prior?.turn.id !== (active.replacement ?? active.request)) return
  const source = active.replacement ? await tx.entry(active.request) : prior
  if (!source?.picture || !currentPicture(source, entry.epoch, entry.scope, active.operation)) return
  const changeRequest = imageDirection(text, prior.picture?.shape ?? source.picture.shape)
  if (changeRequest?.kind !== 'draw') return
  const denied = await studio.access(owner)
  if (denied) return { reply: denied }
  if (active.replacement) {
    if (prior.waitingForPicture?.parent !== active.request) return
    await retire(tx, prior)
    delete active.replacement
  }
  entry.turn.drawing = direction
  active.direction = direction
  const picture = newPicture(changeRequest)
  if (active.preparing) {
    await retire(tx, source)
    prepareDrawing(tx, entry, picture)
    return { send: picture }
  }

  // A provider call already in progress cannot be edited. Keep only the
  // latest explicit instruction; it has no ticket or charge at this point.
  active.replacement = entry.turn.id
  entry.picture = picture
  entry.waitingForPicture = { parent: active.request, plan }
  entry.phase = 'pending'
  const topic = picture.prompt.replace(/^(?:给我|帮我)?(?:画|生成|绘制)(?:一[幅张])?/u, '').replace(/(?:的?(?:图片|照片|插画|图像))?吧?[。！!]?$/u, '').trim()
  const change = /^[\p{L}\p{N} ]{1,16}$/u.test(topic) ? '改画' + topic : '按这次的要求画'
  entry.turn.acknowledgement = prior === source ? '上一张已经送出，' + change + '会另用创作区额度。' : '好，那就' + change + '。'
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
    next.turn.reply = { text: '上一张的结果没能确认，新图还没提交。' }
    await publish(tx, next, at)
    return
  }
  prepareDrawing(tx, next, next.picture)
  await tx.issue(replacement, next.picture.operation)
  await tx.save(next)
  return { id: replacement, epoch: next.epoch, picture: next.picture, plan }
}
