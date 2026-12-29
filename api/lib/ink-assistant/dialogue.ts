import type { InkReaction, InkSource, InkTag } from '../../../shared/contracts/ink-assistant.js'
import { privateReceipt, readableSource } from './history.js'
import { snapshot } from './inbox.js'
import { hasActiveRequest } from './allowance.js'
import { quietNow } from './attention.js'
import type { ControlJournal } from './store.js'
import type { StudioBridge } from './workspace.js'

export type Quote = { side: InkSource['side']; text: string; assignment?: { book: string; conversation: string } }

// Resolve the original under the owner's lock. The client cannot supply
// either the quote's text or its author.
export async function sourceFor(tx: ControlJournal, studio: StudioBridge, owner: string, source: InkSource) {
  const row = await tx.entry(source.turnId)
  if (!row || row.epoch !== tx.account.epoch || row.hidden || !tx.account.profile) return
  if (row.readTools?.length && !await studio.accountAllowed(owner, row.readTools)) return
  const turn = await readableSource(studio, owner, row)
  if (!turn) return
  const picture = source.side === 'ink' && turn.reply.component?.kind === 'picture'
  // Preserve the reply anchor, but keep the contents of private inbox items out of subsequent model prompts.
  const restricted = privateReceipt(row)
  const text = row.memoryAccess || row.globalMemory || row.globalMemoryPrivate ? '创作区全局记忆操作' :
    row.communityPrivate && source.side !== 'user' ? '站内消息' :
    restricted ? '仅本人可见的回执' :
    source.side === 'user' ? turn.message || (turn.image ? '图片' : turn.attachmentNames?.length ? '文件' : '') : source.side === 'ack' ? turn.acknowledgement :
    row.phase === 'done' ? turn.reply.text || (picture ? '图片' : '') : ''
  if (!text) return
  const quote: Quote = { side: source.side, text: text.slice(0, 1200) }
  const card = turn.reply.component
  if (!restricted && card?.kind === 'task') {
    quote.assignment = { book: card.target.novelTitle, conversation: card.target.title }
  }
  return { row, quote, picture }
}

export async function reactToTurn(tx: ControlJournal, studio: StudioBridge, owner: string, input: InkReaction, now: number) {
  const { account } = tx
  if (!account.profile || input.epoch !== account.epoch) return { ok: false } as const
  const source = await sourceFor(tx, studio, owner, input.target)
  if (!source) return { ok: false } as const
  const { row } = source
  const { side } = input.target
  const previous = row.turn.reactions?.[side] ?? { revision: 0, emoji: null }
  if (previous.emoji === input.emoji) return { ok: true, tag: previous } as const
  if (input.revision !== previous.revision) return { ok: false, tag: previous } as const
  // A removal leaves a revision tombstone. A stale device cannot revive it.
  const tag: InkTag = { revision: previous.revision + 1, emoji: input.emoji }
  const review = !privateReceipt(row) && !row.globalMemoryPrivate && !row.memoryAccess && !row.globalMemory && !row.communityPrivate && side !== 'user' && !!tag.emoji && !row.asked && !account.drawing && !hasActiveRequest(account.budget) &&
    !quietNow(account.silence, now, false, account.quietOnce) && now - (account.feedbackAt ?? -Infinity) >= 90000
  if (review) {
    account.reactionOffer = { target: input.target, revision: tag.revision, at: now,
      version: account.version, received: snapshot(account).received, latest: await tx.latestVisibleId() }
  } else if (account.reactionOffer?.target.turnId === row.turn.id && account.reactionOffer.target.side === side) {
    delete account.reactionOffer
  }
  row.turn.reactions = { ...row.turn.reactions, [side]: tag }
  await tx.save(row)
  return { ok: true, tag, ...(review && { review: true }) } as const
}

// Paragraphs belong to the same message. Only an explicit, standalone
// boundary in the model reply requests another delivery.
export function conversationalParts(answer: string) {
  if (!answer.includes('[[下一条]]')) return [answer]
  const parts: string[] = []
  let start = 0
  let fence = ''
  for (const line of answer.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$|^[ \t]*\[\[下一条\]\][ \t]*$/gmu)) {
    if (line[1]) {
      if (!fence) fence = line[1]
      else if (line[1].startsWith(fence) && !line[2].trim()) fence = ''
    } else if (!fence) {
      const part = answer.slice(start, line.index).trim()
      if (part) parts.push(part)
      start = line.index + line[0].length
    }
  }
  const tail = answer.slice(start).trim()
  if (tail || !parts.length) parts.push(tail)
  return parts
}
