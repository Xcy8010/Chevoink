import { Prisma } from '@prisma/client'
import type { AdminInkCost, AdminInkRun, AdminInkRunsQuery } from '../../../shared/contracts/admin-ink.js'
import { chargeTurn } from './facts.js'
import { readInkQuotas } from './quotas.js'
import { integer, type Reader } from './sql.js'

type ReceiptTotals = {
  owner: string; id: string; receipts: number; legacy: boolean
  input: bigint | null; output: bigint | null; read: bigint | null; writes: bigint | null
  price: bigint | null; platform: bigint | null
  dispute?: boolean
}

// Reject partial sums: a malformed value must never become a zero-price
// success. A refund has a known net price but no reliable token breakdown.
function sum(value: Prisma.Sql) {
  return Prisma.sql`CASE WHEN count(${value}) = count(*) THEN sum(${value})::bigint END`
}
function usage(name: string) {
  return Prisma.sql`CASE WHEN NOT (c.data ? 'refundedQuota') THEN
    ${integer(Prisma.sql`(c.data->'usage')->>${name}::text`)} END`
}

export function costRow(row?: ReceiptTotals, settlement: AdminInkRun['settlement'] = 'settled'): AdminInkCost {
  function count(value?: bigint | null) {
    return value != null && value >= 0 && Number.isSafeInteger(Number(value)) ? Number(value) : null
  }
  function cny(value?: bigint | null) {
    const amount = count(value)
    return amount === null ? null : amount / 100_000_000
  }
  const input = row && row.input !== null && row.read !== null && row.writes !== null
    ? count(row.input + row.read + row.writes) : null
  const partial = !!row && (settlement !== 'settled' || row.legacy && row.receipts > 1)
  const subtotal = { costCny: cny(row?.price), platformCny: cny(row?.platform) }
  return {
    receipts: row?.receipts ?? 0, coverage: !row ? 'missing' : partial ? 'partial' : row.legacy ? 'legacy' : 'linked',
    inputTokens: input,
    outputTokens: count(row?.output), cacheReadTokens: count(row?.read), cacheWriteTokens: count(row?.writes),
    ...(partial ? { subtotal, costCny: null, platformCny: null } : subtotal),
  }
}

// One grouped lookup for the page. Ordinary views project only existence
// and dispute flags. Monetary and usage expressions require the gated tab.
export async function attachInkCosts(db: Reader, items: AdminInkRun[], now: Date, tab: AdminInkRunsQuery['tab']) {
  if (!items.length) return
  const ids = Prisma.join(items.map(item => Prisma.sql`(${item.user.id}::text,${item.id}::text)`))
  const price = integer(Prisma.sql`c.data->>'price'`)
  const amounts = tab === 'costs' ? Prisma.sql`, count(*)::int AS receipts, bool_or(NOT (c.data ? 'turnId')) AS legacy,
      ${sum(usage('input'))} AS input, ${sum(usage('output'))} AS output, ${sum(usage('read'))} AS read,
      ${sum(Prisma.sql`(${usage('shortWrite')}) + (${usage('hourWrite')})`)} AS writes,
      ${sum(price)} AS price,
      ${sum(Prisma.sql`CASE WHEN c.data->>'pool'='proactive' THEN ${price}
        WHEN c.data->>'pool' IN ('free','paid') THEN 0 END`)} AS platform` : Prisma.empty
  const rows = await db.$queryRaw<ReceiptTotals[]>`WITH page(owner,id) AS (VALUES ${ids})
    SELECT p.owner,p.id, bool_or(c.data ? 'disputed') AS dispute ${amounts}
    FROM page p JOIN ink_assistant_charges c ON c.owner=p.owner AND ${chargeTurn}=p.id GROUP BY p.owner,p.id`
  const byTurn = new Map(rows.map(row => [row.owner + '/' + row.id, row]))
  for (const item of items) {
    const row = byTurn.get(item.user.id + '/' + item.id)
    if (row?.dispute) item.hadDispute = true
    if (row) item.settlement ??= 'settled'
    if (tab === 'costs') item.cost = costRow(row, item.settlement)
  }
  if (tab !== 'costs') return
  const owners = [...new Set(items.map(item => item.user.id))]
  const quotas = await readInkQuotas(db, { page: 1, pageSize: owners.length }, now, owners)
  for (const item of items) {
    item.quota = quotas.items.find(row => row.user.id === item.user.id)
  }
}
