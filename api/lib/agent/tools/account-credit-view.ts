import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { DataAccessError } from '../../prisma.js'
import { balance, daily, expiredUsagePage, usageNotice } from './account-credit-projection.js'

export async function readCreditView(db: Prisma.TransactionClient, owner: string) {
  const { readAccountInsights } = await import('../../ink-assistant/account-insights.js')
  return balance.parse(await readAccountInsights(db, owner, ['credits', 'cards']))
}

// A cursor carries only a page and a snapshot time. The digest prevents a
// cursor from being confused across users or limits. The actual query always
// uses the authenticated owner, even if the cursor were supplied by a model.
function next(owner: string, now: number, page: number, limit: number) {
  const anchor = now.toString(36) + '.' + page
  const digest = createHash('sha256').update(JSON.stringify([owner, anchor, limit])).digest('base64url')
  return anchor + '.' + digest
}

export async function readCreditActivity(db: Prisma.TransactionClient, owner: string, limit: number, cursor?: string) {
  const { usage, localDate } = await import('../../ink-assistant/usage-insights.js')
  const now = Date.now()
  const [anchor, value] = cursor?.split('.') ?? []
  const at = cursor ? Number.parseInt(anchor, 36) : now
  const page = cursor ? Number(value) : 1
  if (cursor && (!Number.isSafeInteger(at) || at < 0 || at > now || !Number.isSafeInteger(page) || page < 2 || page > 30
    || localDate(new Date(at)) !== localDate(new Date(now)) || next(owner, at, page, limit) !== cursor)) {
    throw new DataAccessError(404, 'TOOL_READ_NOT_FOUND', expiredUsagePage)
  }
  const view = daily.parse(await usage(db, owner, page, new Date(at), ['近30天'], ['day'], limit))
  return {
    北京时间: view.北京时间, 口径: usageNotice,
    entries: view.本页, nextCursor: view.还有下一页 ? next(owner, at, page + 1, limit) : null,
  }
}
