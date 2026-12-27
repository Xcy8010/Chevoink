import { AsyncLocalStorage } from 'node:async_hooks'
import type { Prisma, PrismaClient } from '@prisma/client'

// The companion journal owns the transaction. Nested repository reads must
// never borrow a second pool connection while this owner row is locked.
// A distinct root or an operation outside the callback sees its own client.
type Scope = { root: PrismaClient; client: Prisma.TransactionClient }
const journal = new AsyncLocalStorage<Scope>()

export function inJournal<T>(root: PrismaClient, client: Prisma.TransactionClient, work: () => Promise<T>) {
  return journal.run({ root, client }, work)
}

export function reader(db: PrismaClient): Prisma.TransactionClient {
  const scope = journal.getStore()
  return scope?.root === db ? scope.client : db
}
