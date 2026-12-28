import { createHash } from 'node:crypto'
import type { InkAction, InkSource } from '../../../shared/contracts/ink-assistant.js'
import type { deviceFacts } from '../../../shared/ink-device-settings.js'
import { addressedText } from '../../../shared/ink-work-intent.js'
import { contextRevision, recallable, recallExcerpt } from './archive.js'
import type { LibraryQuery } from './catalog-query.js'
import { sourceFor } from './dialogue.js'
import { guideFor } from './guide.js'
import { contextFor, readableSource } from './history.js'
import { bindLibrary, continueLookup, lookupTools } from './lookup-tools.js'
import { relevantNotes } from './memory-notebook.js'
import { conversationContext, fit, type Draft, type ToolCall } from './model.js'
import type { Reading } from './reading.js'
import type { Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

type ChatAction = Extract<InkAction, { kind: 'chat' }>

// Save the references selected for this exact question. Do not store assembled
// prompts, model responses, account figures, manuscript excerpts or credentials.
// The author's own file is retained only for this pending/unsent question.
export type ChatRetry = Pick<ChatAction, 'document' | 'surface'> & {
  attempt: string
  retried?: true
  scope?: string
  pageHash?: string
  steps?: { calls: ToolCall[]; proof: string }[]
  question?: string
  history: { id: string; pending?: true }[]
  notes: string[]
  event?: Parameters<typeof conversationContext>[7]
  quote?: InkSource
  recall?: { ids: string[]; terms: string[] }
  lookup?: true
  page?: LibraryQuery
  chapter?: Reading
  device?: ReturnType<typeof deviceFacts>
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
export async function rebuildChat(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  tariff: Draft['tariff'], available: number, now: number, balance?: object) {
  const { account } = tx
  const { chatRetry: input, turn } = entry
  const scope = input?.scope
  const text = input?.question ?? turn.message
  if (!account.profile || !input || !text || contextRevision(account) !== entry.memoryRevision ||
    !await readableSource(studio, owner, entry)) return
  if (entry.readTools?.length && !await studio.accountAllowed(owner, entry.readTools)) return
  const quoted = input.quote && await sourceFor(tx, studio, owner, input.quote)
  if (input.quote && !quoted) return
  const image = turn.image ? await tx.upload?.(turn.image) : undefined
  if (turn.image && !image) return

  const history = await previousRows(tx, studio, owner, scope, input.history.map(item => item.id))
  if (!history) return
  // A reply that arrived later was not part of the original question.
  for (const [i, item] of input.history.entries()) {
    if (item.pending) history[i] = { ...history[i], phase: 'pending' }
  }
  const notes = await relevantNotes(studio, owner, account.notes.filter(n => input.notes.includes(n.id)), text, scope)
  if (notes.length !== input.notes.length) return

  const source: RecordEntry = { ...entry, scope, library: undefined, studioOffer: undefined,
    dependencies: [...(entry.dependencies ?? [])] }
  let facts: object | undefined
  let chapterText: string | undefined
  if (entry.accountContext) {
    const personal = entry.inquiry ? await studio.account(owner, entry.inquiry, now) : undefined
    const guide = input.guide ? guideFor(addressedText(text, account.profile.name), scope) : undefined
    if (personal?.readTools?.some(tool => !entry.readTools?.includes(tool))) return
    facts = { ...guide?.facts, ...personal?.facts, ...(input.device && { 当前设备的创作区设置: input.device }),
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
  const messages = conversationContext(account.profile, text, notes, history, chapterText, quoted?.quote,
    input.document, input.event, facts, input.surface)
  const tools = input.lookup ? lookupTools(addressedText(text, account.profile.name)) : undefined
  let draft = fit(messages, tariff, available, image, tools)
  if (!draft) return
  if (input.steps?.length) {
    if (await studio.access(owner)) return
    for (const step of input.steps) {
      const next = await continueLookup(tx, studio, owner, source, draft, step.calls, available, now)
      if (!next || toolDigest(next) !== step.proof) return
      draft = next
    }
    if (source.scope !== entry.scope || source.studioOffer?.target.sessionId !== entry.studioOffer?.target.sessionId ||
        source.studioOffer?.target.novelId !== entry.studioOffer?.target.novelId ||
        source.readTools?.some(tool => !entry.readTools?.includes(tool))) return
  }
  if ((entry.inquiry || entry.privateBalance) && facts) draft.studioFigures = { ...facts }
  return { draft, previous: history.at(-1)?.turn.message?.slice(-200) }
}
