import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { StudioBridge } from './workspace.js'
import type { Journal, RecordEntry } from './store.js'
import { blankBook, openBlankBook } from './blank-book.js'
import { communitySendRequest, type CommunitySendRequest } from './community-send-request.js'
import { communityReadRequest } from './community-read-request.js'
import { readableSource } from './history.js'
import { globalMemoryDecision, globalMemoryRequest, type GlobalMemoryRequest } from './global-memory-request.js'
import { authorModelRequest, type AuthorModelRequest } from './author-model-request.js'

type Button = Extract<InkAction, { kind: 'profileAvatarConfirm' | 'profileAvatarCancel' | 'communitySendConfirm' | 'communitySendCancel' | 'draftBook' | 'global-memory' | 'authorModelConfirm' | 'authorModelCancel' }>
type Direct = Extract<InkAction, { kind: 'chat' }>
export type PrivateContext = { tx: Journal; studio: StudioBridge; owner: string; entry: RecordEntry; now: number }
const changed = { text: '这条确认已经失效了。重新告诉我想改哪一项吧。' }

// Consume the exact offer and write the next one under the same owner lock.
// A model, a quote or a replay cannot manufacture the action or its arguments.
async function consume(tx: Journal, source: RecordEntry) {
  delete source.turn.reply.component
  delete source.profileAvatarOffer
  if (source.communitySendOffer?.draft.destination.kind === 'direct' && !source.communitySources?.length) {
    source.turn.reply = { plain: true, text: '这次发送预览已结束。' }
  }
  delete source.studioOffer
  delete source.communitySendOffer
  delete source.confirmBookTitle
  delete source.globalMemory
  delete source.authorModelOffer
  await tx.save(source)
}

async function memory(ctx: PrivateContext, request: GlobalMemoryRequest, source?: RecordEntry): Promise<InkReply> {
  const { studio, owner, entry, tx, now } = ctx
  if (!studio.globalMemory || request.decision && !source) return changed
  const denied = await studio.access(owner)
  if (denied) return denied
  const result = await studio.globalMemory(owner, request, now)
  if (source && request.decision) await consume(tx, source)
  entry.globalMemory = result.state
  entry.memoryAccess = result.access
  entry.accountContext = entry.noArchive = true
  return { text: result.text, plain: true, links: [{ kind: 'settings', page: 'memory' }],
    ...(result.confirm && { component: { kind: 'global-memory', ...result.confirm } }),
    ...(result.changed && { settingsChanged: 'preferences' as const }) }
}

async function model(ctx: PrivateContext, request: AuthorModelRequest, action?: Direct, source?: RecordEntry): Promise<InkReply> {
  const { studio, owner, entry, tx, now } = ctx
  if (!studio.authorModel) return changed
  const denied = await studio.access(owner)
  if (denied) return denied
  const result = await studio.authorModel(owner, request, { turnId: entry.turn.id,
    novelId: action?.novelId, sessionId: action?.sessionId, now })
  if (source) await consume(tx, source)
  entry.scope = result.novelId
  entry.bookReference = result.book
  entry.authorModelOffer = result.offer
  entry.accountContext = entry.noArchive = true
  return { ...result.reply, plain: true, links: [{ kind: 'settings', page: 'model-assignments', novelId: result.novelId }] }
}

async function send(ctx: PrivateContext, request: CommunitySendRequest, source?: RecordEntry): Promise<InkReply> {
  const { studio, owner, entry, tx, now } = ctx
  if (!studio.communitySend) return changed
  const denied = await studio.access(owner)
  if (denied) return denied
  const result = await studio.communitySend(owner, request, { turnId: entry.turn.id, now })
  if (source) await consume(tx, source)
  entry.communityPrivate = entry.accountContext = entry.noArchive = true
  entry.communitySendOffer = result.offer
  const ref = result.offer?.draft.source?.ref
  if (ref) entry.communitySources = [ref]
  return { ...result.reply, plain: true }
}

export async function privateChoice(ctx: PrivateContext, action: Button): Promise<InkReply> {
  const { tx, studio, owner } = ctx
  const source = await tx.entry(action.offerId)
  const component = source?.turn.reply.component
  if (!source || source.hidden || source.phase !== 'done' || source.epoch !== tx.account.epoch ||
      !await readableSource(studio, owner, source)) {
    return action.kind === 'communitySendConfirm' ? { text: '目标或权限已变化，没有发送。' } : changed
  }
  if (action.kind === 'profileAvatarConfirm' || action.kind === 'profileAvatarCancel') {
    const offer = source.profileAvatarOffer
    if (!offer || !studio.profileAvatar || offer.owner !== owner || offer.turnId !== action.offerId ||
        component?.kind !== 'profileAvatar' || (await tx.recent(1))[0]?.turn.id !== action.offerId) return changed
    const denied = await studio.access(owner)
    if (denied) return denied
    const result = await studio.profileAvatar(owner, { kind: action.kind === 'profileAvatarConfirm' ? 'confirm' : 'cancel', offer }, ctx.now)
    ctx.entry.readTools = ['account_profile']
    if (result.files) tx.avatarFiles?.(result.files)
    await consume(tx, source)
    return result.reply
  }
  if (action.kind === 'communitySendConfirm' || action.kind === 'communitySendCancel') {
    const offer = source.communitySendOffer
    if (!offer || !source.communityPrivate || offer.turnId !== action.offerId || offer.owner !== owner ||
        component?.kind !== 'communitySend' || source.turn.reply.plain !== true) return changed
    return send(ctx, { kind: action.kind === 'communitySendConfirm' ? 'confirm' : 'cancel', offer }, source)
  }
  if (action.kind === 'draftBook') {
    if (!source.confirmBookTitle || component?.kind !== 'draftBook' || !studio.createBlankBook ||
        (await tx.recent(1))[0]?.turn.id !== action.offerId || ctx.now < Date.parse(source.turn.at) ||
        ctx.now - Date.parse(source.turn.at) > 300_000) return changed
    const answer = action.accept ? await openBlankBook(ctx, source.confirmBookTitle, true) : { text: '好，这本先不建。' }
    await consume(tx, source)
    return answer
  }
  if (action.kind === 'global-memory') {
    if (component?.kind !== 'global-memory' || component.id !== action.id ||
        (await tx.recent(1))[0]?.turn.id !== action.offerId) return changed
    const decision = globalMemoryDecision(source.globalMemory, action.id, action.accept)
    return decision ? memory(ctx, decision, source) : changed
  }
  if (component?.kind !== 'authorModel' || !source.authorModelOffer ||
      source.authorModelOffer.turnId !== action.offerId || action.kind === 'authorModelCancel' && !component.cancellable) return changed
  return model(ctx, { kind: action.kind === 'authorModelConfirm' ? 'confirm' : 'cancel', offer: source.authorModelOffer }, undefined, source)
}

export async function privateCommand(ctx: PrivateContext, action: Direct, text: string, prior?: RecordEntry) {
  if (action.document || action.image || action.replyTo || action.drawing || action.deviceCheck || action.coverQuestionId) return
  const { owner, entry, studio, now } = ctx
  if (prior?.studioOffer && prior.turn.reply.component?.kind === 'studio' &&
      /^(?:请|先|还是)?(?:算了|取消(?:交办|操作|这次交办)?|别做了?|不要(?:做|交办|发给写作助手)了?|不用了?|不交办了?|先别交办|不发了|别发了?|撤回)(?:吧|了)?[。！!]?$/u.test(text.trim())) {
    const source = prior.turn.resultOf && await ctx.tx.entry(prior.turn.resultOf)
    if (source && source.answeredBy === prior.turn.id && source.studioOffer) await consume(ctx.tx, source)
    await consume(ctx.tx, prior)
    return { text: '好，这次不交办。' }
  }
  if (prior?.communitySendOffer && /^(?:请|先|还是)?(?:算了|取消(?:发送|发布|操作)?|不发了|别发了?|不要发(?:送)?了?|先不发|停止发送|撤回)(?:吧|了)?[。！!]?$/u.test(text.trim())) {
    return send(ctx, { kind: 'cancel', offer: prior.communitySendOffer }, prior)
  }
  const blank = studio.createBlankBook && blankBook(text, prior)
  if (blank && await studio.plan(owner)) return openBlankBook(ctx, blank.title)
  const outgoing = studio.communitySend && communitySendRequest(text, prior?.communityRead)
  if (outgoing) return send(ctx, outgoing)
  const community = studio.communityRead && communityReadRequest(text, prior?.communityRead)
  if (community && studio.communityRead) {
    const denied = await studio.access(owner)
    if (denied) return denied
    const receipt = await studio.communityRead(owner, community, now)
    entry.noArchive = entry.accountContext = entry.communityPrivate = true
    entry.communityRead = receipt.state
    return { ...receipt.reply, plain: true as const, ...(receipt.changed && { messagesChanged: true as const }) }
  }
  const memories = ctx.studio.globalMemory && globalMemoryRequest(text, prior?.globalMemory)
  if (memories) return memory(ctx, memories, prior)
  const selection = ctx.studio.authorModel && authorModelRequest(text)
  if (selection) return model(ctx, selection, action)
}
