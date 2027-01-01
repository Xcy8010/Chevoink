import { isDeepStrictEqual } from 'node:util'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { authorizedInstruction } from './work-orders.js'
import { previous, supplied, suppliedText } from './personal-common.js'
import type { ToolContext, ToolResult } from './tool-contract.js'
import type { RecordEntry } from './store.js'

export function suppliedTitle(ctx: ToolContext, title: string) {
  const { text } = ctx.action
  const { masked, quoted } = maskAuthorQuotations(text)
  return supplied(ctx, title) || !!masked.trim() && quoted.some(q =>
    q.closed && q.kind === 'title' && text.slice(q.contentStart, q.contentEnd).trim() === title)
}

type Order = NonNullable<RecordEntry['targetQuestion']>

export function targetPicker(ctx: ToolContext, options: InkTarget[], order: Order): ToolResult {
  const { entry } = ctx
  if (entry.targetQuestion || ctx.action.localOriginals || ctx.runtime?.originals?.length || entry.actionOffer || entry.studioOffer) {
    return { status: 'failed', data: { reason: '请重新指定唯一的作品和会话，原件不会自动转交。' } }
  }
  entry.targetQuestion = order
  entry.noArchive = true
  ;(entry.dependencies ??= []).push(...options.map(({ novelId, sessionId }) => ({ novelId, sessionId })))
  return { status: 'pending', data: { awaitingUser: true, executed: false,
    options: options.map((t, i) => ({ index: i + 1, book: t.novelTitle, session: t.title })) },
    reply: { text: '', component: { kind: 'target', options } } }
}

// Preserve the order the user actually saw. Never re-run a search and use
// the same ordinal on a filtered, re-ordered or partially inaccessible list.
export async function chooseTarget(ctx: ToolContext, index: number) {
  const prior = await previous(ctx)
  const card = prior?.turn.reply.component
  const order = prior?.targetQuestion
  if (!prior || !order || card?.kind !== 'target' ||
      !prior.turn.message || (order.kind === 'delegate'
        ? order.inspectOnly || !authorizedInstruction(prior.turn.message, order.text, prior, 'delegate')
        : prior.scope !== ctx.action.novelId || !!ctx.action.replyTo || !!ctx.action.image || !!ctx.action.document ||
          !!ctx.action.attachments || !suppliedText(prior.turn.message, order.query)) || prior.actionConsumedBy || prior.targetFrom ||
      ctx.action.localOriginals || ctx.runtime?.originals?.length || ctx.entry.actionOffer || ctx.entry.studioOffer ||
      ctx.now - Date.parse(prior.turn.at) >= 300000 || Date.parse(prior.turn.at) > ctx.now ||
      !await ctx.studio.accountAllowed(ctx.owner, ['account_novels', 'task_context_list'])) return
  const target = card.options[index - 1]
  if (!target || !isDeepStrictEqual(target, await ctx.studio.target(ctx.owner, target.novelId, target.sessionId))) return
  return { prior, order, target }
}
