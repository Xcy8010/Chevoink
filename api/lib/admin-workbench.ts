import { Prisma } from '@prisma/client'
import { DataAccessError, prisma } from './prisma.js'
import {
  allowedShortcut,
  categories,
  type Category,
  type Workbench,
  type QueueRow,
  type queueQuery,
  type saveShortcuts,
} from '../../shared/contracts/admin-workbench.js'
import type { z } from 'zod'

type Actor = { id: string; isSuperAdmin: boolean }
export async function preferences(admin: Actor) {
  const saved = await prisma.adminShortcuts.findUnique({ where: { adminId: admin.id } })
  return {
    version: saved?.version ?? 0,
    pages: (saved?.pages ?? []).filter((p) => allowedShortcut(p, admin.isSuperAdmin)),
  }
}
export async function updatePreferences(admin: Actor, { pages, version }: z.infer<typeof saveShortcuts>) {
  if (!pages.every((p) => allowedShortcut(p, admin.isSuperAdmin)))
    throw new DataAccessError(403, 'PAGE_DENIED', '无权固定此页面。')
  const adminId = admin.id
  const result =
    version === 0
      ? await prisma.adminShortcuts.createMany({ data: [{ adminId, pages }], skipDuplicates: true })
      : await prisma.adminShortcuts.updateMany({
          where: { adminId, version },
          data: { pages, version: { increment: 1 } },
        })
  if (!result.count) throw new DataAccessError(409, 'SHORTCUT_CONFLICT', '其他设备已修改快捷访问，请核对最新顺序。')
  return { pages, version: version + 1 }
}

const pageSize = 12
const sql = Prisma.sql
// Only read summaries. In particular, never load the order service's reconciling detail.
function source(k: Category, history: boolean) {
  switch (k) {
    case 'feedback':
      return sql`SELECT id, user_id AS uid, created_at AS t,
      CASE WHEN kind='bug' THEN '问题反馈' ELSE '功能建议' END || ' · ' || left(content,40) AS title
      FROM feedbacks WHERE status='pending'`
    case 'refund':
      return sql`SELECT r.id,p.user_id AS uid,r.created_at AS t, p.product || '退款申请' AS title
      FROM billing_payment_refunds r JOIN billing_payments p ON p.id=r.payment_id WHERE r.status='requested'`
    case 'report':
      return sql`SELECT id,NULL::text AS uid,"createdAt" AS t,
      CASE "targetKind" WHEN 'post' THEN '帖子' WHEN 'comment' THEN '评论' WHEN 'novel' THEN '作品' WHEN 'chapter' THEN '章节' ELSE '内容' END || '举报' AS title
      FROM "GovernanceCase" WHERE kind='report' AND status='pending'`
    case 'failure':
      return sql`SELECT id,"userId" AS uid,"createdAt" AS t,stage || ' · ' || reason AS title FROM "CreationFailure"
      WHERE "reviewedAt" IS ${history ? sql`NOT NULL` : sql`NULL`}`
  }
}
type Entry = { id: string; name: string; t: Date; title: string }
export async function workbench({ category, q, cursor, history }: z.infer<typeof queueQuery>): Promise<Workbench> {
  const [at, afterKind, afterId] = cursor?.split('|') ?? []
  if (cursor && (!at || !Number.isFinite(Date.parse(at)) || !categories.some((k) => k === afterKind) || !afterId))
    throw new DataAccessError(400, 'BAD_CURSOR', '无效的分页位置。')
  const counts: Workbench['counts'] = { feedback: null, report: null, refund: null, failure: null }
  const rows: QueueRow[] = []
  const reviewed = category === 'failure' && history === 'yes'
  await Promise.all(
    categories.map(async (k) => {
      const show = !category || category === k
      const after = !cursor
        ? Prisma.empty
        : sql`WHERE (t, id COLLATE "C", ${k}::text COLLATE "C") < (${new Date(at)},${afterId}::text,${afterKind}::text)`
      const filtered = (
        history: boolean,
      ) => sql`SELECT x.*,coalesce(u.nickname,'—') AS name FROM (${source(k, history)}) x
      LEFT JOIN users u ON u.id=x.uid ${q ? sql`WHERE strpos(lower(x.title || ' ' || coalesce(u.nickname,'')),lower(${q}))>0` : Prisma.empty}`
      const base = sql`WITH tasks AS (${filtered(false)})`
      try {
        const data = await prisma.$queryRaw<(Entry & { total: number })[]>(sql`${base}
        SELECT x.*, c.total FROM (SELECT count(*)::int AS total FROM tasks) c LEFT JOIN (
        SELECT * FROM ${reviewed && k === 'failure' ? sql`(${filtered(true)}) h` : sql`tasks`}
        ${after} ORDER BY t DESC,id COLLATE "C" DESC LIMIT ${show ? pageSize + 1 : 0}) x ON true`)
        counts[k] = data[0].total
        for (const row of data)
          if (row.id)
            rows.push({
              category: k,
              id: row.id,
              name: row.name,
              title: row.title,
              createdAt: row.t.toISOString(),
              reviewed,
            })
      } catch (error) {
        if (
          !(
            error instanceof Prisma.PrismaClientKnownRequestError ||
            error instanceof Prisma.PrismaClientInitializationError
          )
        )
          throw error
        // A missing source must never masquerade as a zero count.
      }
    }),
  )
  const desc = (a: string, b: string) => (a === b ? 0 : a > b ? -1 : 1)
  rows.sort((a, b) => desc(a.createdAt, b.createdAt) || desc(a.id, b.id) || desc(a.category, b.category))
  const items = rows.slice(0, pageSize)
  const last = items.at(-1)
  return {
    counts,
    items,
    next: rows.length > pageSize && last ? [last.createdAt, last.category, last.id].join('|') : null,
  }
}

export async function failureDetail(id: string) {
  const row = await prisma.creationFailure.findUnique({ where: { id } })
  if (!row) throw new DataAccessError(404, 'NOT_FOUND', '未找到该创作记录。')
  const person = row.reviewerId
    ? await prisma.user.findUnique({ where: { id: row.reviewerId }, select: { nickname: true } })
    : null
  return { ...row, reviewer: person?.nickname ?? null }
}
export async function reviewFailure(id: string, adminId: string) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.creationFailure.updateMany({
      where: { id, reviewedAt: null },
      data: { reviewedAt: new Date(), reviewerId: adminId },
    })
    if (count)
      await tx.adminAuditLog.create({
        data: { adminId, action: 'creation_failure_review', targetType: 'creationFailure', targetId: id },
      })
  })
  return failureDetail(id)
}
