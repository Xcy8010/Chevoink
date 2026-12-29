import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { CraftCommand, CraftOffer } from './craft-request.js'

export type Book = { tx: Prisma.TransactionClient; owner: string; novelId: string; title: string }
type Commit = { text: string; committed: true } | { text: string; error: 'conflict' | 'unavailable' }
export type PreparedStudy = {
  offerId: string
  stamp: string
  // The ephemeral provider configuration is held only by this closure and
  // cannot become part of the JSON offer, turn, or receipt.
  queue(tx: Prisma.TransactionClient, offer: CraftOffer): Promise<Commit>
}
export type Plan = {
  text: string
  confirm?: {
    label: string
    stamp: string
    commit(offer: CraftOffer, prepared?: PreparedStudy): Promise<Commit>
  }
}

export const stamp = (facts: unknown) => createHash('sha256').update(JSON.stringify(facts)).digest('hex')
export const safeName = (name: string) => name.replace(/[\p{C}<>[\]\x60\\*|_#~]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 160)
export const stale = '作品、权限或版本已变化，这次没有执行。请重新查看后确认。'
export const pending = (owner: string, offer: CraftOffer, now: number) =>
  offer?.version === 1 && offer.owner === owner && offer.deadline > now && offer.deadline <= now + 600_000

type Item = { id: string; name: string; enabled: boolean }

export function shelf<T extends Item>(book: Book, command: Extract<CraftCommand, { kind: 'shelf' }>, items: T[], status: (row: T) => string): Plan {
  const normalize = (name: string) => name.normalize('NFKC').toLowerCase()
  const filtered = items.filter(item => (!command.enabled || item.enabled) &&
    (!command.search || normalize(item.name).includes(normalize(command.search)) || item.id === command.search))
  const subject = '《' + safeName(book.title) + '》' + (command.enabled ? '已启用的' : '的') + (command.shelf === 'style' ? '文笔' : '技能')
  const start = (command.page - 1) * 8
  const page = filtered.slice(start, start + 8)
  if (!page.length) return { text: subject + (start ? '没有这一页。' : command.search ? '里没有匹配项。' : '为空。') }
  const total = filtered.length
  const lines = page.map((item, i) => String(start + i + 1) + '. ' + safeName(item.name) + ' · ' + status(item))
  return { text: [subject + '共 ' + total + ' 项，第 ' + command.page + '/' + Math.ceil(total / 8) + ' 页。', ...lines].join('\n') }
}
