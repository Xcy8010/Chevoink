import { Router, type Request } from 'express'
import { z } from 'zod'
import { getPublicSessionUserId, requireDeviceIdentity, requireSessionUserId } from '../auth-session.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { hasForegroundSession } from '../live-configuration.js'
import { buildSuccess, createRequestId } from '../http.js'
import { parseBody } from '../parse-body.js'
import { sendRouteError } from '../route-error.js'
import { DataAccessError } from '../prisma.js'
import { inkStorageReady } from './availability.js'
import { inkCommand, inkReaction, inkSeen } from '../../../shared/contracts/ink-assistant.js'
import { noticeWorker } from './worker.js'
import { inkNotices, noticeClaim, noticeSetting } from './notices.js'
import { snapshot } from './inbox.js'
import type { Account } from './store.js'
import { managedInkModel } from './model.js'
import { postgresInkStore } from './store.js'
import { studioBridge } from './workspace.js'
import { directPictures } from './pictures.js'
import { readArt, readUpload } from './private-art.js'
import { createInkService } from './service.js'
import type { PrismaClient } from '@prisma/client'
import type { Policy } from './allowance.js'

// Use the unique enabled platform model or a deployment-pinned row.
// There is no public endpoint to inject a receipt, run reminders or send as
// another user. These methods belong to trusted server consumers only.
export function inkAssistantModule(db: PrismaClient, policy: Policy, approvedModelId?: string, committed?: (owner: string) => void) {
  if (approvedModelId !== undefined && !approvedModelId.trim()) throw Error('A pinned assistant model is required')
  const studio = studioBridge(db)
  const service = createInkService({
    store: postgresInkStore(db, committed), studio, pictures: directPictures(db),
    model: managedInkModel(db, approvedModelId), policy,
  })
  const notices = inkNotices(db, { present: hasForegroundSession,
    allow: owner => assertGovernanceAllowed(owner, 'agent'), decision: service.notification })
  const router = Router()
  router.get('/notifications/worker.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.type('application/javascript').send(noticeWorker)
  })
  router.get('/uploads/:id', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Cross-Origin-Resource-Policy', 'same-site')
    try {
      const owner = requireSessionUserId(req)
      await assertGovernanceAllowed(owner, 'agent')
      if (!await inkStorageReady(db)) { res.status(404).end(); return }
      const path = '/api/ink-assistant/uploads/' + req.params.id
      const body = await readUpload(db, owner, path)
      if (body) { res.type('image/webp').send(body); return }
    } catch { /* do not disclose whether an attachment exists */ }
    res.status(404).end()
  })
  for (const scope of ['pictures', 'covers'] as const) {
    router.get('/' + scope + '/:id', async (req, res) => {
      res.set('Cache-Control', 'private, no-store')
      res.set('X-Content-Type-Options', 'nosniff')
      res.set('Cross-Origin-Resource-Policy', 'same-site')
      try {
        const owner = scope === 'pictures' ? requireSessionUserId(req) : getPublicSessionUserId(req)
        if (!await inkStorageReady(db)) { res.status(404).end(); return }
        if (scope === 'pictures' && owner) await assertGovernanceAllowed(owner, 'agent')
        const body = await readArt(db, owner, req.params.id, scope === 'covers')
        if (body) { res.type('image/webp').send(body); return }
      } catch { /* missing and unauthorized pictures share a response */ }
      res.status(404).end()
    })
  }
  const routes = (method: 'get' | 'post', path: string, read: (owner: string, req: Request) => Promise<unknown>) => {
    router[method](path, async (req, res) => {
      const requestId = createRequestId()
      res.setHeader('Cache-Control', 'private, no-store')
      try {
        const owner = requireSessionUserId(req)
        await assertGovernanceAllowed(owner, 'agent')
        if (!await inkStorageReady(db)) throw new DataAccessError(503, 'INK_UNAVAILABLE', '暂时联系不上小墨，请稍后再试。')
        res.json(buildSuccess(requestId, await read(owner, req)))
      } catch (error) { sendRouteError(res, requestId, error) }
    })
  }
  routes('get', '/', (owner, req) => {
    const query = parseBody(z.strictObject({ before: z.uuid().optional() }), req.query, '未找到这段对话。')
    return service.view(owner, query.before)
  })
  routes('get', '/identity', async owner => {
    const [row] = await db.$queryRaw<Pick<Account, 'profile' | 'epoch' | 'version' | 'inbox' | 'silence'>[]>`
      SELECT data->'profile' AS profile, (data->>'epoch')::int AS epoch, (data->>'version')::int AS version,
        data->'inbox' AS inbox, data->'silence' AS silence FROM ink_assistant_accounts WHERE owner = ${owner}
    `
    return { profile: row?.profile ?? null, epoch: row?.epoch ?? 0, version: row?.version ?? 0, inbox: snapshot(row), silence: row?.silence ?? null }
  })
  routes('get', '/access', async owner => {
    const plan = await studio.plan(owner)
    return { access: !plan ? 'unavailable' : plan === 'free' ? 'trial' : 'included' }
  })
  routes('get', '/notices', (_, req) => notices.preference(requireDeviceIdentity(req)))
  routes('post', '/notices', (_, req) => notices.enroll(requireDeviceIdentity(req),
    parseBody(noticeSetting, req.body, '请检查这台设备的通知设置。')))
  routes('post', '/notices/next', (_, req) => notices.take(requireDeviceIdentity(req),
    parseBody(noticeClaim, req.body, '请检查这台设备的通知设置。').binding))
  routes('get', '/inbox', owner => service.inbox(owner))
  routes('post', '/seen', (owner, req) =>
    service.seen(owner, parseBody(inkSeen, req.body, '未能更新已读状态。')))
  routes('post', '/reactions', (owner, req) =>
    service.react(owner, parseBody(inkReaction, req.body, '表情没有送达，请再试一次。')))
  routes('post', '/commands', (owner, req) =>
    service.execute(owner, parseBody(inkCommand, req.body, '请检查消息内容后再试。')))
  routes('get', '/status/:request', (owner, req) => {
    const request = parseBody(z.uuid(), req.params.request, '未找到这条消息。')
    return service.status(owner, request)
  })
  return { router, service, notices }
}
