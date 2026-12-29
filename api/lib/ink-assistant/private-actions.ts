import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { StudioBridge } from './workspace.js'
import type { Journal, RecordEntry } from './store.js'
import { openBlankBook } from './blank-book.js'
import type { CommunitySendRequest } from './community-send-request.js'
import { inheritAccess, readableSource } from './history.js'
import { globalMemoryDecision, type GlobalMemoryRequest } from './global-memory-request.js'
import type { AuthorModelRequest } from './author-model-request.js'

type Button = Extract<InkAction, { kind: 'profileAvatarConfirm' | 'profileAvatarCancel' | 'communitySendConfirm' | 'communitySendCancel' | 'draftBook' | 'global-memory' | 'authorModelConfirm' | 'authorModelCancel' }>
type Direct = Extract<InkAction, { kind: 'chat' }>
export type PrivateContext = { tx: Journal; studio: StudioBridge; owner: string; entry: RecordEntry; now: number }
const changed = { text: '这条确认已经失效了。重新告诉我想改哪一项吧。' }

// Only the explicit button request gets a decision. Tool previews can call
// these same helpers during chat and must not mark that whole chat failed.
function blocked(entry: RecordEntry, error: 'conflict' | 'denied' | 'unavailable', reply: InkReply = changed) {
  if (entry.trace && entry.trace.kind !== 'chat') entry.trace.error = error
  return reply
}

// Consume the exact offer and write the next one under the same owner lock.
// A model, a quote or a replay cannot manufacture the action or its arguments.
async function consume(tx: Journal, source: RecordEntry) {
  if (source.tools) delete source.tools.presentation
  delete source.turn.reply.component
  delete source.profileAvatarOffer
  if (source.communitySendOffer?.draft.destination.kind === 'direct' && !source.communitySources?.length) {
    source.turn.reply = { plain: true, text: '这次发送预览已结束。' }
  }
  delete source.studioOffer
  delete source.communitySendOffer
  delete source.confirmBookTitle
  delete source.confirmBookGenre
  delete source.globalMemory
  delete source.authorModelOffer
  await tx.save(source)
}

export async function memory(ctx: PrivateContext, request: GlobalMemoryRequest, source?: RecordEntry): Promise<{ reply: InkReply; enabled?: boolean }> {
  const { studio, owner, entry, tx, now } = ctx
  if (!studio.globalMemory || request.decision && !source) return { reply: blocked(entry, 'unavailable') }
  const denied = await studio.access(owner)
  if (denied) return { reply: blocked(entry, 'denied', denied) }
  const result = await studio.globalMemory(owner, request, now)
  if (source && request.decision) {
    await consume(tx, source)
    if (entry.trace) {
      if (result.error) entry.trace.error = result.error
      else entry.trace.choice = result.choice ?? (result.changed ? 'committed' : result.confirm ? 'preview'
        : result.state?.list || result.enabled !== undefined ? 'read' : 'unknown')
    }
  }
  entry.globalMemory = result.state
  entry.memoryAccess = result.access
  entry.accountContext = entry.noArchive = true
  return { enabled: result.enabled, reply: { text: result.text, plain: true, links: [{ kind: 'settings', page: 'memory' }],
    ...(result.confirm && { component: { kind: 'global-memory', ...result.confirm } }),
    ...(result.changed && { settingsChanged: 'preferences' as const }) } }
}

export async function model(ctx: PrivateContext, request: AuthorModelRequest, action?: Direct, source?: RecordEntry): Promise<{ reply: InkReply; inspected?: boolean }> {
  const { studio, owner, entry, tx, now } = ctx
  if (!studio.authorModel) return { reply: blocked(entry, 'unavailable') }
  const denied = await studio.access(owner)
  if (denied) return { reply: blocked(entry, 'denied', denied) }
  const result = await studio.authorModel(owner, request, { turnId: entry.turn.id,
    novelId: action?.novelId, sessionId: action?.sessionId, now })
  if (source) {
    await consume(tx, source)
    if (entry.trace) {
      if (result.error) entry.trace.error = result.error
      else entry.trace.choice = result.choice ?? (result.reply.settingsChanged === 'library' ? 'committed'
        : result.inspected ? 'read' : result.offer ? 'preview' : 'unknown')
    }
  }
  entry.scope = result.novelId
  entry.bookReference = result.book
  entry.authorModelOffer = result.offer
  entry.accountContext = entry.noArchive = true
  return { inspected: result.inspected, reply: { ...result.reply, plain: true,
    links: [{ kind: 'settings', page: 'model-assignments', novelId: result.novelId }] } }
}

export async function send(ctx: PrivateContext, request: CommunitySendRequest, source?: RecordEntry): Promise<InkReply> {
  const { studio, owner, entry, tx, now } = ctx
  if (!studio.communitySend) return blocked(entry, 'unavailable')
  const denied = await studio.access(owner)
  if (denied) return blocked(entry, 'denied', denied)
  const result = await studio.communitySend(owner, request, { turnId: entry.turn.id, now })
  if (source) {
    await consume(tx, source)
    if (entry.trace) {
      if (result.error) entry.trace.error = result.error
      else entry.trace.choice = result.choice ?? 'unknown'
    }
  }
  entry.communityPrivate = entry.accountContext = entry.noArchive = true
  entry.communitySendOffer = result.offer
  const ref = result.offer?.draft.source?.ref
  if (ref) entry.communitySources = [ref]
  return { ...result.reply, plain: true }
}

export async function privateChoice(ctx: PrivateContext, action: Button): Promise<InkReply> {
  const { tx, studio, owner, entry } = ctx
  if (entry.trace) entry.trace.replySource = 'system'
  const source = await tx.entry(action.offerId)
  const component = source?.turn.reply.component
  if (!source || source.hidden || source.phase !== 'done' || source.epoch !== tx.account.epoch ||
      !await readableSource(studio, owner, source)) {
    return blocked(entry, 'conflict', action.kind === 'communitySendConfirm' ? { text: '目标或权限已变化，没有发送。' } : changed)
  }
  // Global-memory decisions replace their own access stamp with the
  // transaction's fresh result. Preserve all independent source guards.
  inheritAccess(ctx.entry, [action.kind === 'global-memory' ? { ...source, memoryAccess: undefined } : source])
  if (action.kind === 'profileAvatarConfirm' || action.kind === 'profileAvatarCancel') {
    const offer = source.profileAvatarOffer
    if (!offer || !studio.profileAvatar || offer.owner !== owner || offer.deadline <= ctx.now || offer.turnId !== action.offerId ||
        component?.kind !== 'profileAvatar' || await tx.latestVisibleId() !== action.offerId) return blocked(entry, studio.profileAvatar ? 'conflict' : 'unavailable')
    const denied = await studio.access(owner)
    if (denied) return blocked(entry, 'denied', denied)
    const result = await studio.profileAvatar(owner, { kind: action.kind === 'profileAvatarConfirm' ? 'confirm' : 'cancel', offer }, ctx.now)
    ctx.entry.readTools = [...new Set([...(ctx.entry.readTools ?? []), 'account_profile'])]
    if (result.files) tx.avatarFiles?.(result.files)
    await consume(tx, source)
    if (entry.trace) {
      if (result.error) entry.trace.error = result.error
      else entry.trace.choice = result.files ? 'committed' : action.kind === 'profileAvatarCancel' ? 'cancelled' : 'unknown'
    }
    return result.reply
  }
  if (action.kind === 'communitySendConfirm' || action.kind === 'communitySendCancel') {
    const offer = source.communitySendOffer
    if (!offer || !source.communityPrivate || offer.turnId !== action.offerId || offer.owner !== owner ||
        component?.kind !== 'communitySend' || source.turn.reply.plain !== true) return blocked(entry, 'conflict')
    if (offer.deadline <= ctx.now) return blocked(entry, 'conflict', { text: '这次预览已过期。没有发送，请重新预览。', plain: true })
    return send(ctx, { kind: action.kind === 'communitySendConfirm' ? 'confirm' : 'cancel', offer }, source)
  }
  if (action.kind === 'draftBook') {
    const created = source.offerCreatedAt ?? Date.parse(source.turn.at)
    if (!source.confirmBookTitle || component?.kind !== 'draftBook' || !studio.createBlankBook ||
        await tx.latestVisibleId() !== action.offerId || !Number.isFinite(created) || ctx.now < created ||
        ctx.now - created > 300_000) return blocked(entry, studio.createBlankBook ? 'conflict' : 'unavailable')
    const answer = action.accept ? await openBlankBook(ctx, source.confirmBookTitle, true, source.confirmBookGenre) : { text: '好，这本先不建。' }
    await consume(tx, source)
    if (entry.trace && !action.accept) entry.trace.choice = 'cancelled'
    return answer
  }
  if (action.kind === 'global-memory') {
    if (component?.kind !== 'global-memory' || component.id !== action.id ||
        await tx.latestVisibleId() !== action.offerId) return blocked(entry, 'conflict')
    const decision = globalMemoryDecision(source.globalMemory, action.id, action.accept)
    return decision ? (await memory(ctx, decision, source)).reply : blocked(entry, 'conflict')
  }
  if (component?.kind !== 'authorModel' || !source.authorModelOffer ||
      source.authorModelOffer.turnId !== action.offerId || action.kind === 'authorModelCancel' && !component.cancellable) return blocked(entry, 'conflict')
  return (await model(ctx, { kind: action.kind === 'authorModelConfirm' ? 'confirm' : 'cancel', offer: source.authorModelOffer }, undefined, source)).reply
}
