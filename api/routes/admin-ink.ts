import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { adminInkOwner, adminInkQuotasQuery, adminInkRunsQuery } from '../../shared/contracts/admin-ink.js'
import { getRequestIp, requireAdmin } from '../lib/admin-auth.js'
import { requireAppReleaseCapability } from '../lib/app-releases.js'
import { recordAdminAuditLog } from '../lib/data-access.js'
import { buildSuccess, createRequestId } from '../lib/http.js'
import { parseBody } from '../lib/parse-body.js'
import { DataAccessError, prisma } from '../lib/prisma.js'
import { sendRouteError } from '../lib/route-error.js'
import { readInkQuotas } from '../lib/admin-ink/quotas.js'
import { readInkRun, readInkRuns } from '../lib/admin-ink/runs.js'
import { readInkUser } from '../lib/admin-ink/stats.js'
import type { Reader } from '../lib/admin-ink/sql.js'

const router = Router()
const invalid = '小墨管理查询条件无效。'
const empty = z.strictObject({})

function snapshot<T>(read: (db: Reader, now: Date) => Promise<T>) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    await tx.$executeRaw`SET LOCAL statement_timeout = '4000ms'`
    return read(tx, new Date())
  }, { isolationLevel: 'RepeatableRead', timeout: 8500 })
}

function adminRead(work: (req: Request, adminId: string) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'private, no-store')
    const requestId = createRequestId()
    try {
      const actor = await requireAdmin(req)
      res.json(buildSuccess(requestId, await work(req, actor.id)))
    } catch (error) {
      // Route errors must not log raw SQL, provider details or journal values.
      sendRouteError(res, requestId, error instanceof DataAccessError ? error :
        new DataAccessError(503, 'ADMIN_INK_UNAVAILABLE', '小墨运行数据暂时不可用，请缩短查询时段或稍后重试。'))
    }
  }
}

router.get('/runs', adminRead(async (req, adminId) => {
  const q = parseBody(adminInkRunsQuery, req.query, invalid)
  if (q.tab === 'costs') {
    await requireAppReleaseCapability(req, 'platformGovernance')
    await recordAdminAuditLog({ adminId, action: 'ink.costs.read', targetType: 'ink_costs',
      targetId: q.userId ?? 'all', ip: getRequestIp(req),
      detail: { page: q.page, pageSize: q.pageSize, from: q.from, to: q.to, kind: q.kind, status: q.status } })
  }
  return snapshot((db, now) => readInkRuns(db, q, now))
}))

router.get('/runs/:userId/:id', adminRead(async (req, adminId) => {
  const { userId, id } = parseBody(z.strictObject({ userId: adminInkOwner, id: z.uuid() }), req.params, invalid)
  parseBody(empty, req.query, invalid)
  await recordAdminAuditLog({ adminId, action: 'ink.run.read', targetType: 'ink_turn',
    targetId: id, detail: { userId }, ip: getRequestIp(req) })
  return snapshot((db, now) => readInkRun(db, userId, id, now))
}))

router.get('/users/:userId', adminRead(async (req, adminId) => {
  const userId = parseBody(adminInkOwner, req.params.userId, invalid)
  parseBody(empty, req.query, invalid)
  await recordAdminAuditLog({ adminId, action: 'ink.user.read', targetType: 'ink_account',
    targetId: userId, ip: getRequestIp(req) })
  return snapshot((db, now) => readInkUser(db, userId, now))
}))

router.get('/quotas', adminRead(async req => {
  const { userIds, ...q } = parseBody(adminInkQuotasQuery, req.query, invalid)
  return snapshot((db, now) => userIds ? readInkQuotas(db, q, now, userIds) : readInkQuotas(db, q, now))
}))

export default router
