import { casualReaction } from '../../../shared/ink-dialogue.js'
import type { InkReaction, InkSource, InkTag } from '../../../shared/contracts/ink-assistant.js'
import { readableSource } from './history.js'
import { snapshot } from './inbox.js'
import { hasActiveRequest } from './allowance.js'
import { quietNow } from './attention.js'
import type { ControlJournal, RecordEntry } from './store.js'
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
  const text = row.memoryAccess || row.globalMemory ? '创作区全局记忆操作' :
    row.communityPrivate && source.side !== 'user' ? '站内消息' :
    source.side === 'user' ? turn.message || (turn.image ? '图片' : '') : source.side === 'ack' ? turn.acknowledgement :
    row.phase === 'done' ? turn.reply.text || (picture ? '图片' : '') : ''
  if (!text) return
  const quote: Quote = { side: source.side, text: text.slice(0, 1200) }
  const card = turn.reply.component
  if (card?.kind === 'task') {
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
  const review = !row.memoryAccess && !row.globalMemory && !row.communityPrivate && side !== 'user' && !!tag.emoji && !row.asked && !account.drawing && !hasActiveRequest(account.budget) &&
    !quietNow(account.silence, now, false, account.quietOnce) && now - (account.feedbackAt ?? -Infinity) >= 90000
  if (review) {
    account.reactionOffer = { target: input.target, revision: tag.revision, at: now,
      version: account.version, received: snapshot(account).received, latest: (await tx.recent(1))[0]?.turn.id }
  } else if (account.reactionOffer?.target.turnId === row.turn.id && account.reactionOffer.target.side === side) {
    delete account.reactionOffer
  }
  row.turn.reactions = { ...row.turn.reactions, [side]: tag }
  await tx.save(row)
  return { ok: true, tag, ...(review && { review: true }) } as const
}

// Small talk gives the assistant room to offer something specific. This
// is context for one model turn, never an extra request or a canned answer.
export function canOfferHelp(question: string, recent: RecordEntry[], now: number) {
  if (question.length > 64) return false
  const topic = question.replace(/^(?:你好|嗨|请问)[，,\s]*/u, '').replace(/[呀啦啊呢嘛吗吧\s?？!！。~～]+$/u, '')
  if (!/^(?:你(?:到底|平时|现在|主要|一般|还)?(?:都)?(?:可以|能|会)?(?:帮我)?(?:是(?:谁|干什么的|做什么的)|有空|在|忙|在干嘛|有(?:什么|哪些|啥)(?:用|功能|本事|能力)|(?:干|做)?(?:什么|啥))|介绍(?:一下|下)?你自己|自我介绍(?:一下)?)$/u.test(topic)) return false
  return !recent.some(row => row.phase === 'pending' || row.phase === 'queued' || row.phase === 'cancel-pending'
    || (row.delivery && !row.outcome && row.turn.reply.component?.kind === 'task')
    || now - Date.parse(row.turn.at) < 10 * 60_000 && (row.offeredHelp ||
      /(?:不用了|不需要|别问了|不用问|别再问|别打扰|不用帮|先不|算了|不必了)/u.test(row.turn.message ?? '')))
}

export function separateOffer(answer: string) {
  if (answer.includes('```')) return
  // An offer may end with a concrete example after the question. Keep
  // that example with the invitation, including punctuation and emoji.
  const example = /\n+[ \t]*((?:要不|想不想|需要|你想|要我|我可以|不如|你要|我来|你希望)[^\n。？！?!]{1,95}[？?][ \t]*(?:比如说?|例如|比方说|像是)[^\n]{1,100})$/u.exec(answer)
  const tail = example ?? /(?:\n+|(?<=[。！？!?])\s*)((?:要不|想|需|你想|要我|我可以|不如|现在|有没|你有|那你|你要|有哪|我来|你最近|最近在|这会儿|今天|有什么|你希望)[^\n。？！?!]{1,95}[？?][^\p{L}\p{N}\n]{0,10})$/u.exec(answer)
  if (!tail) return
  const first = answer.slice(0, tail.index).trim()
  if (first) return { first, next: tail[1].trim() }
}

// Blank lines can express a short burst in a chat. Keep a manuscript,
// formatted block, quotation or long answer together as one document.
export function conversationalParts(message: string, answer: string) {
  if (!answer.includes('\n') || answer.length > 360 || /(?:写(?!完|好|不|过|了|累|得|的|作|到)|译|改稿|改编|改成|修改|拟|润色|列出|核对|字以内|排版|文案|邮件|正文|台词|诗|段落|原文|一条消息|不要拆|别分开)/u.test(message)) return [answer]
  const parts = answer.split(/\r?\n[ \t]*\r?\n+/u).map(part => part.trim())
  const conversational = parts.some(part => /(?:[你您咱]|\p{Extended_Pictographic}|[呀呢嘛啦哇喽][。？！~～…]|^我(?:来|去|想|在|还|会|帮|可以|查|刚))/u.test(part))
  return conversational && parts.length >= 2 && parts.length <= 4 && parts.every(part =>
    part.length > 0 && part.length <= 120 && !/[\r\n`|]|^(?:[#>“「『*+-]|\d+[.、)]|[一二三四五六七八九十]+、)|[:：]$/u.test(part))
    ? parts : [answer]
}

export function acknowledge(previous: RecordEntry | undefined, text: string) {
  if (!previous || previous.phase !== 'done' || previous.imageQuestion || previous.offer ||
      previous.hidden || !previous.turn.reply.text || /[?？]\s*$/u.test(previous.turn.reply.text) ||
      previous.turn.reply.component || previous.turn.reply.form) return
  return casualReaction(text)
}
