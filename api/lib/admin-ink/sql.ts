import { Prisma } from '@prisma/client'
import { containsCredential } from '../../../shared/ink-chat-privacy.js'
import type { Pagination } from '../../../shared/contracts/models.js'
import { DataAccessError } from '../prisma.js'

export type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>

export function displayName(value: string) {
  return containsCredential(value) ? '已隐藏' : value
}

export function pagination(page: number, pageSize: number, total: number): Pagination {
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  return { page: Math.min(page, totalPages), pageSize, total, totalPages, hasMore: page < totalPages }
}

export function missing() {
  return new DataAccessError(404, 'ADMIN_INK_NOT_FOUND', '没有找到可查看的小墨记录。')
}

export function arrayOf(value: Prisma.Sql) {
  return Prisma.sql`CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END`
}

// Keep the held/debited JSON on the database side. Dispatched continuations
// have a separate request ID but still belong to the originating turn.
export function holds(budget: Prisma.Sql) {
  return Prisma.sql`(${arrayOf(Prisma.sql`${budget}->'parallel'`)} ||
    ${arrayOf(Prisma.sql`${budget}->'unresolved'`)} ||
    CASE WHEN jsonb_typeof(${budget}->'hold') = 'object'
      THEN jsonb_build_array(${budget}->'hold') ELSE '[]'::jsonb END)`
}

// Bounded integer literals only. Invalid legacy fields remain unknown.
export function integer(value: Prisma.Sql) {
  return Prisma.sql`CASE WHEN (${value}) ~ '^[0-9]{1,15}$' THEN (${value})::bigint END`
}

export function pick(value: Prisma.Sql, options: readonly string[]) {
  return Prisma.sql`CASE WHEN (${value}) IN (${Prisma.join([...options])}) THEN (${value}) END`
}
