import { customInstructionsStamp } from './custom-instructions.js'
import { chatSurface, concurrentChat, contextFacts, recentActivity, recentDiscussion, type DiscussionBinding } from './context-facts.js'
import { isDeepStrictEqual } from 'node:util'
import type { Plan, Policy } from './allowance.js'
import { continueTools, knownDiscovery, nativeTools } from './tool-loop.js'
import { createHash } from 'node:crypto'
import type { InkAction, InkSource } from '../../../shared/contracts/ink-assistant.js'
import { addressedText } from '../../../shared/ink-work-intent.js'
import { contextRevision, recallable, recallExcerpt } from './archive.js'
import type { LibraryQuery } from './catalog-query.js'
import { sourceFor } from './dialogue.js'
import { legacyGuideFacts } from './guide.js'
import { contextFor, readableSource } from './history.js'
import { replayableSearch, bindLibrary, continueLookup, lookupTools } from './lookup-tools.js'
import { relevantNotes, personalLabels } from './memory-notebook.js'
import { conversationContext, fit, fitCompactChat, fitForeground, messageQuoteTargets, type Draft, type ToolCall } from './model.js'
import { disclosureScope, localText, type Reading } from './reading.js'
import type { Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

type ChatAction = Extract<InkAction, { kind: 'chat' }>

// Save the references selected for this exact question. Do not store assembled
// prompts, model responses, account figures, manuscript excerpts or credentials.
// The author's own file is retained only for this pending/unsent question.
export type ChatRetry = Pick<ChatAction, 'document' | 'surface' | 'situation' | 'locale' | 'zone' | 'sessionId' | 'localOriginals'> & {
  isolatedText?: true
  acknowledgeProfile?: true
  factsAt?: number
  originalBook?: string
  factsDigest?: string
  discussion?: string
  discussionProof?: string
  discussionUnresolved?: true
  active?: string[]
  attempt: string
  retried?: true
  scope?: string
  pageHash?: string
  steps?: { calls: ToolCall[]; proof: string }[]
  question?: string
  history: { id: string; pending?: true }[]
  quoteTargets?: string[]
  notes: string[]
  event?: Parameters<typeof conversationContext>[7]
  quote?: InkSource
  recall?: { ids: string[]; terms: string[] }
  native?: true
  privateOnly?: true
  lookup?: true
  page?: LibraryQuery
  chapter?: Reading
  device?: Record<string, unknown>
  guide?: true
}

export function readDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function toolDigest(draft: Draft) {
  return readDigest(draft.messages.filter(message => message.role === 'tool'))
}

// Keep only validated read parameters and a commitment to the facts. The
// next attempt may repeat a local read, never a charged model or write.
export function rememberLookup(entry: RecordEntry, id: string, calls: ToolCall[], draft: Draft) {
  if (!entry.chatRetry) return
  if (entry.chatRetry.acknowledgeProfile) { entry.chatRetry.attempt = id; return }
  const steps = entry.chatRetry.steps ??= []
  steps.push({ calls, proof: toolDigest(draft) })
  entry.chatRetry.attempt = id
}

async function previousRows(tx: Journal, studio: StudioBridge, owner: string, scope: string | undefined, ids: string[]) {
  if (!ids.length) return []
  const rows = (await tx.entries(ids)).filter(row => recallable(tx.account, row, scope))
  const byId = new Map((await contextFor(studio, owner, rows)).map(row => [row.turn.id, row]))
  if (ids.some(id => !byId.has(id))) return
  return ids.map(id => byId.get(id)!)
}

// Retry only the model read. This path cannot adopt, write a preference,
// redeem a card, deliver an order, apply an image or confer permission.
import { canOfferSearch, publicSearch } from './public-question.js'
export async function rebuildChat(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  tariff: Draft['tariff'], available: number, now: number, policy: Policy, plan: Plan, balance?: object, searchEnabled = false) {
  const { account } = tx
  const { chatRetry: input, turn } = entry
  const scope = input?.scope
  const text = input?.question ?? turn.message
  // A pre-upgrade retry could retain a quote, recall or book binding that
  // was never allowed on this turn. Reject before resolving any such ID.
  if (input && text !== undefined) {
    // Never reopen a pre-upgrade full-page binding as a workspace read.
    // Keep explicit replies distinct from the device's original page.
    if (input.situation) {
      const original = chatSurface({ kind: 'chat', text, novelId: input.originalBook, sessionId: input.sessionId, situation: input.situation })
      if (original.novelId !== input.originalBook || original.sessionId !== input.sessionId ||
          !isDeepStrictEqual(original.situation, input.situation) || !input.quote && scope !== original.novelId) return
    }
    const limit = disclosureScope(turn.message ?? text)
    if (localText(turn.message ?? text) || localText(text)) return
    if ((limit !== 'normal' || disclosureScope(text) !== 'normal') &&
        (!input.native || text !== turn.message || !entry.noArchive || input.history.length || input.notes.length ||
          input.quote || input.quoteTargets?.length || turn.replyTo || input.discussion || input.active?.length || entry.contextRefs?.length ||
          input.recall || input.page || input.chapter || input.event || input.device || input.situation ||
          limit === 'titles' && (input.document || turn.image))) return
  }
  if (!account.profile || !input || text === undefined || !text && !input.document && !turn.image || account.assistantMemoryDisabled && (input.history.length || input.notes.length || input.recall) || contextRevision(account) !== entry.memoryRevision ||
    !await readableSource(studio, owner, entry)) return
  if (entry.readTools?.length && !await studio.accountAllowed(owner, entry.readTools)) return
  if (input.acknowledgeProfile) {
    if (entry.settingsChanged !== 'profile' || !entry.tools?.committed ||
        !entry.tools.steps.some(s => s.name === 'account_profile_update' && s.state === 'ok') ||
        entry.tools.steps.some(s => !['ink_tools', 'account_profile_update'].includes(s.name) || s.state !== 'ok')) return
    const messages = conversationContext(account.profile, text, [], [], undefined, undefined, undefined, undefined,
      { 已完成设置变更: '本次公开账号资料修改已收到成功回执，当前仅补充该次回执的说明，无需再操作。' }, input.surface)
    const draft = fit(messages, tariff, available)
    if (draft) return { draft: { ...draft, clock: { requestedAt: input.factsAt ?? Date.parse(turn.at), zone: input.zone, surface: input.surface } } }
    return
  }
  // A first-call failure may have no steps at all. Recheck access before
  // resolving its sources. A private-only retry can never gain tools.
  if ((input.steps?.length || input.native && !input.privateOnly) && await studio.access(owner)) return
  const quoted = input.quote && await sourceFor(tx, studio, owner, input.quote)
  if (input.quote && !quoted) return
  if (input.situation && input.quote && scope !== (input.originalBook ?? quoted?.row.scope)) return
  const image = turn.image ? await tx.upload?.(turn.image) : undefined
  if (turn.image && !image) return

  const history = await previousRows(tx, studio, owner, scope, input.history.map(item => item.id))
  if (!history) return
  // A reply that arrived later was not part of the original question.
  for (const [i, item] of input.history.entries()) {
    if (item.pending && !concurrentChat(account, history[i])) return
  }
  const notes = input.notes.length
    ? await relevantNotes(studio, owner, account.notes.filter(n => input.notes.includes(n.id)), text, scope, 10, false, true, true) : []
  if (notes.length !== input.notes.length) return

  const source: RecordEntry = { ...entry, scope, library: undefined, historyQuery: undefined, tools: undefined, studioOffer: undefined,
    bookCandidates: undefined, bookReference: undefined,
    dependencies: [...(entry.dependencies ?? [])] }
  let facts: object | undefined
  let binding: DiscussionBinding | undefined
  let chapterText: string | undefined
  if (input.native) {
    if (input.factsAt === undefined || entry.tools?.committed || entry.tools?.private || entry.pendingDevice) return
    const discussion = input.discussion
      ? await recentDiscussion(account, studio, owner, await tx.entry(input.discussion), now, scope) : undefined
    if (input.discussion && (!discussion || discussion.binding.proof !== input.discussionProof)) return
    binding = discussion?.binding
    let active: RecordEntry[] = []
    if (input.active?.length) {
      const byId = new Map((await tx.entries(input.active)).map(row => [row.turn.id, row]))
      if (input.active.some(id => !byId.has(id))) return
      active = await recentActivity(account, studio, owner, input.active.map(id => byId.get(id)!), now, scope)
      if (active.length !== input.active.length) return
    }
    facts = contextFacts(account, { kind: 'chat', text, locale: input.locale, zone: input.zone, situation: input.situation, novelId: input.originalBook,
      sessionId: input.sessionId, localOriginals: input.localOriginals }, history, input.factsAt, scope, undefined, discussion?.hint, active, undefined, input.discussionUnresolved)
    if (image) facts = { ...facts, 直接附图: true }
    if (entry.contextRefs?.length) {
      const refs = await studio.contextRefs?.(owner, text, entry.contextRefs).catch(() => undefined)
      if (!refs || account.assistantMemoryDisabled && entry.contextRefs.some(r => r.kind === 'memory')) return
      facts = { ...facts, 本轮只读引用: refs.data }
    }
    if (readDigest(facts) !== input.factsDigest) return
  } else if (entry.accountContext) {
    const personal = entry.inquiry ? await studio.account(owner, entry.inquiry, now) : undefined
    // Legacy retries can predate the tool ledger. Never pass the raw
    // preferences projection to a provider on this compatibility path.
    const preferences = personal?.facts.创作区个性化
    if (preferences && typeof preferences === 'object' && '回答偏好' in preferences) return
    const guide = input.guide ? legacyGuideFacts(entry.destinations, scope) : undefined
    if (input.guide && !guide) return
    if (personal?.readTools?.some(tool => !entry.readTools?.includes(tool))) return
    facts = { ...guide, ...personal?.facts, ...(input.device && { 当前设备的创作区设置: input.device }),
      ...(balance && { 小墨额度: balance }), ...(entry.settingsChanged && { 已完成设置变更: entry.settingsChanged }) }
  } else if (input.recall) {
    const rows = await previousRows(tx, studio, owner, scope, input.recall.ids)
    if (!rows) return
    facts = { 之前的对话: recallExcerpt(rows, input.recall.terms) }
  } else if (input.page) {
    const page = await studio.library(owner, input.page)
    if (page.changed || page.restricted || readDigest(page.facts) !== input.pageHash) return
    bindLibrary(source, input.page, page)
    facts = page.facts
  } else if (input.chapter) {
    const chapter = await studio.excerpt(owner, scope, input.chapter)
    if (!chapter || 'problem' in chapter || chapter.novelId !== scope || !entry.passage ||
      chapter.chapterId !== entry.passage.chapterId || chapter.savedAt !== entry.passage.savedAt ||
      chapter.readTools?.some(tool => !entry.readTools?.includes(tool))) return
    chapterText = chapter.text
  }
  const quoteTargets = input.quoteTargets && messageQuoteTargets(turn.id, history.filter(row => input.quoteTargets!.includes(row.turn.id)))
  if (quoteTargets && (quoteTargets.length !== input.quoteTargets!.length || quoteTargets.some(target => !input.quoteTargets!.includes(target.id)))) return
  const messages = (verbatim = false) => conversationContext(account.profile!, text, notes, history, chapterText, quoted?.quote,
    input.document, input.event, facts, input.surface,
    disclosureScope(text) === 'normal' && !entry.accountContext ? account.customInstructions ?? '' : undefined,
    disclosureScope(text) === 'normal' && !entry.accountContext ? customInstructionsStamp(account) : undefined, quoteTargets, verbatim)
  const tools = !text ? undefined : input.native ? nativeTools(entry.contextRefs?.filter(r => r.kind === 'tool').map(r => r.id), input.privateOnly) : input.lookup ? lookupTools(addressedText(text, account.profile.name)) : undefined
  const web = searchEnabled && input.native && !input.privateOnly && !entry.noArchive && !entry.accountContext &&
    !input.document && !image && !input.event && !entry.settingsChanged && canOfferSearch({ kind: 'chat', text, contextRefs: entry.contextRefs })
  if (web) tools?.unshift(publicSearch)
  // Only the original plain, no-read turn may regain its first-response
  // option. No historical or partly executed lookup can opt itself in.
  const isolatedText = input.isolatedText && input.native && entry.noArchive && entry.chatBubbles &&
    disclosureScope(text) === 'none' && !input.privateOnly && !input.steps?.length && !entry.tools &&
    !input.localOriginals && !input.document && !image && !scope && !entry.scope && !entry.accountContext &&
    !entry.dependencies?.length && !entry.contextRefs?.length && !entry.referenceSources?.length
  let draft = fitForeground(messages, tariff, available, image, tools, isolatedText,
    !input.privateOnly && disclosureScope(text) === 'normal' && !input.document && !entry.accountContext && !entry.noArchive) ??
    (text && input.native && !input.privateOnly ? fitCompactChat(messages(), tariff, available, image, web ? [publicSearch] : []) : null)
  if (!draft) return
  if (input.native) {
    if (entry.tools && !input.steps?.length) return
    if (!input.privateOnly && text && !input.document && !entry.accountContext) {
      entry.studioFocus = source.studioFocus = { novelId: scope, ...(scope && scope === input.originalBook && { sessionId: input.sessionId }) }
    }
    draft.runtime = { ...(isolatedText && { isolatedText: true }), active: input.active, discussion: binding, discussionUnresolved: input.discussionUnresolved,
      quoteTargets: quoteTargets?.map(target => target.id), ...(input.privateOnly && { privateOnly: true }), action: { kind: 'chat', contextRefs: entry.contextRefs, text,
      novelId: input.situation ? input.originalBook : scope, sessionId: input.sessionId, situation: input.situation,
      surface: input.surface, zone: input.zone, document: input.document, localOriginals: input.localOriginals, replyTo: input.quote }, version: account.version }
    if (!input.privateOnly && !entry.accountContext && disclosureScope(text) === 'normal')
      draft.runtime.personalLabels = personalLabels(notes, account.version)
  }
  if (input.steps?.length) {
    for (const step of input.steps) {
      if (input.native && !step.calls.every(call => replayableSearch(call) || knownDiscovery(call))) return
      const next: Draft | null = input.native
        ? await continueTools({ tx, studio, owner, entry: source, now, policy, plan }, draft, step.calls, available)
        : await continueLookup(tx, studio, owner, source, draft, step.calls, available, now)
      if (!next || toolDigest(next) !== step.proof) return
      draft = next
    }
    if (source.scope !== entry.scope || source.studioOffer?.target.sessionId !== entry.studioOffer?.target.sessionId ||
        source.studioOffer?.target.novelId !== entry.studioOffer?.target.novelId ||
        source.readTools?.some(tool => !entry.readTools?.includes(tool))) return
  }
  if ((entry.inquiry || entry.privateBalance) && facts) draft.studioFigures = { ...facts }
  draft.clock = { requestedAt: input.factsAt ?? Date.parse(turn.at), attemptAt: now, zone: input.zone, surface: input.surface }
  return { draft, previous: history.at(-1)?.turn.message?.slice(-200) }
}
