import type { Prisma } from '@prisma/client'

type Source = Pick<Prisma.TransactionClient, '$queryRaw'>
const checks = new WeakMap<Source, { until: number; result: Promise<boolean> }>()

// During a rolling upgrade an older Studio database can legitimately have
// no assistant tables yet. Check before touching them: catching 42P01 inside
// an existing PostgreSQL transaction would still leave it aborted.
async function ready(db: Source) {
  const [row] = await db.$queryRaw<{ ready: boolean }[]>`
    SELECT to_regclass('ink_assistant_accounts') IS NOT NULL
       AND to_regclass('ink_assistant_turns') IS NOT NULL
       AND to_regclass('ink_assistant_issued') IS NOT NULL
       AND to_regclass('ink_assistant_charges') IS NOT NULL
       AND to_regclass('ink_assistant_drawings') IS NOT NULL
       AND to_regclass('ink_assistant_devices') IS NOT NULL
       AND to_regclass('ink_assistant_notices') IS NOT NULL AS ready
  `
  return row.ready
}

export function inkStorageReady(db: Source) {
  // A transaction may have its own search_path or in-flight DDL.
  if (!('$connect' in db)) return ready(db)
  const cached = checks.get(db)
  if (cached && cached.until > Date.now()) return cached.result
  const result = ready(db).catch(error => {
    if (checks.get(db)?.result === result) checks.delete(db)
    throw error
  })
  checks.set(db, { until: Date.now() + 15_000, result })
  return result
}
