import { z } from 'zod'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { readableSource } from './history.js'
import type { ToolContext, ToolResult } from './tool-contract.js'

export const page = z.int().min(1).max(99999).optional()
export const label = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u)
export const failed = (reason: string): ToolResult => ({ status: 'failed', data: { reason } })

// Neither a generated continuation, a quoted instruction, an attachment nor
// an earlier tool result is authority to publish or persist an author's text.
export function supplied({ action }: ToolContext, value: string) {
  return suppliedText(action.text, value)
}

export function suppliedText(text: string, value: string) {
  if (!value || value !== value.trim() || value.includes('\0')) return false
  const { masked, quoted } = maskAuthorQuotations(text)
  if (masked.includes(value)) return true
  return quoted.some(span => span.closed && span.kind === 'quotation' &&
    text.slice(span.contentStart, span.contentEnd).trim() === value && !!masked.trim())
}

export async function previous({ prior, tx, studio, owner }: ToolContext) {
  if (prior && prior.epoch === tx.account.epoch && prior.version === tx.account.version &&
    !prior.hidden && prior.phase === 'done' && await readableSource(studio, owner, prior)) return prior
}

// Only the owner sees the projected content. The provider gets an explicit
// disposition, never the private body, links, object identifiers or card.
export function liveOffer(ctx: ToolContext, offer?: { owner: string; turnId: string; deadline: number }) {
  return !!offer && offer.owner === ctx.owner && offer.turnId === ctx.entry.turn.id && offer.deadline > ctx.now
}

export function receipt(reply: InkReply, ok = false, data: Record<string, unknown> = {}, pending = false): ToolResult {
  return { reply: { ...reply, plain: true }, private: true,
    status: pending ? 'pending' : ok ? 'ok' : 'failed',
    data: { ...data, ...(pending && { awaitingUser: true, executed: false }), privateReceipt: true } }
}
