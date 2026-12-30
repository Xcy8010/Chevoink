import { Router, type Request } from 'express'
import { z } from 'zod'
import { getPublicSessionUserId, isDeviceSessionActive, requireDeviceIdentity, requireSessionUserId } from '../auth-session.js'
import { sessionBinding, type DeviceOrigin } from './device-control.js'
import { deviceDecision } from '../../../shared/ink-device-plan.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { hasForegroundSession, notifyInkStudioCommitted } from '../live-configuration.js'
import { buildSuccess, createRequestId } from '../http.js'
import { parseBody } from '../parse-body.js'
import { sendRouteError } from '../route-error.js'
import { DataAccessError } from '../prisma.js'
import { inkStorageReady } from './availability.js'
import { inkApplied, inkCommand, inkHistoryCheck, inkReaction, inkReceived, inkRetry, inkSeen } from '../../../shared/contracts/ink-assistant.js'
import { recordClientTrace } from './trace-store.js'
import { syncTicket } from './run-trace.js'
import { noticeWorker } from './worker.js'
import { inkNotices, noticeClaim, noticeSetting } from './notices.js'
import { snapshot } from './inbox.js'
import type { Account } from './store.js'
import { managedInkModel } from './model.js'
import { postgresInkStore } from './store.js'
import { studioBridge } from './workspace.js'
import { directPictures } from './pictures.js'
import { readArt, readUpload } from './private-art.js'
import { renderForClient } from './client-controls.js'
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
    store: postgresInkStore(db, committed, notifyInkStudioCommitted), studio, pictures: directPictures(db),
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
  router.get('/avatar-previews/:id', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Cross-Origin-Resource-Policy', 'same-site')
    try {
      const owner = requireSessionUserId(req)
      await assertGovernanceAllowed(owner, 'agent')
      if (!await inkStorageReady(db)) { res.status(404).end(); return }
      const body = await (await import('./profile-avatar.js')).readAvatarPreview(db, owner, req.params.id)
      if (body) { res.type('image/webp').send(body); return }
    } catch { /* missing and unauthorized previews share a response */ }
    res.status(404).end()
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
  const render = (req: Request, result: Parameters<typeof renderForClient>[0]) => renderForClient(result, req.get('X-Ink-Controls'))
  function deviceOrigin(req: Request, owner: string): DeviceOrigin {
    const identity = requireDeviceIdentity(req)
    if (identity.userId !== owner) throw new DataAccessError(403, 'INK_SESSION_CHANGED', '登录状态已变化。')
    return { session: sessionBinding(identity), active: () => isDeviceSessionActive(identity, db),
      supportsClaim: req.get('X-Ink-Device') === '1' }
  }
  routes('get', '/', async (owner, req) => {
    const query = parseBody(z.strictObject({ before: z.uuid().optional() }), req.query, '未找到这段对话。')
    const session = !query.before && req.get('X-Ink-Device') === '1' ? deviceOrigin(req, owner).session : undefined
    return render(req, await service.view(owner, query.before, session))
  })
  routes('get', '/memories', (owner, req) => {
    const query = parseBody(z.strictObject({ before: z.uuid().optional() }), req.query, '未找到这段记忆。')
    return service.memories(owner, query.before)
  })
  routes('get', '/identity', async owner => {
    const [row] = await db.$queryRaw<Pick<Account, 'profile' | 'epoch' | 'version' | 'inbox' | 'silence' | 'quietOnce' | 'syncReceipt'>[]>`
      SELECT data->'profile' AS profile, (data->>'epoch')::int AS epoch, (data->>'version')::int AS version,
        data->'syncReceipt' AS "syncReceipt",
        data->'inbox' AS inbox, data->'silence' AS silence, data->'quietOnce' AS "quietOnce" FROM ink_assistant_accounts WHERE owner = ${owner}
    `
    const delivery = row?.inbox?.lastDelivery
    const lastDelivery = delivery && delivery.sequence > (row?.inbox?.seen ?? 0)
      ? await service.lastDelivery(owner, row.epoch, delivery.sequence) : undefined
    return { profile: row?.profile ?? null, epoch: row?.epoch ?? 0, version: row?.version ?? 0, inbox: snapshot(row), silence: row?.silence ?? null,
      serverNow: new Date().toISOString(), ...(lastDelivery && { lastDelivery }),
      profileTicket: row && syncTicket(row, 'profile', Date.now()),
      ...(row?.quietOnce && row.quietOnce.end > Date.now() && { quietOnce: row.quietOnce }) }
  })
  routes('get', '/access', async owner => {
    const plan = await studio.plan(owner)
    return { access: !plan ? 'unavailable' : plan === 'free' ? 'trial' : 'included' }
  })
  routes('get', '/notices', (_, req) => notices.preference(requireDeviceIdentity(req)))
  routes('post', '/notices', (_, req) => notices.enroll(requireDeviceIdentity(req),
    parseBody(noticeSetting, req.body, '请检查这台设备的通知设置。')))
  routes('post', '/notices/next', (_, req) => notices.take(requireDeviceIdentity(req),
    parseBody(noticeClaim, req.body, '请检查这台设备的通知设置。').binding, req.query.results === '1'))
  routes('get', '/inbox', owner => service.inbox(owner))
  routes('post', '/history/check', async (owner, req) =>
    render(req, await service.checkHistory(owner, parseBody(inkHistoryCheck, req.body, '未能核对会话。'))))
  routes('post', '/seen', (owner, req) =>
    service.seen(owner, parseBody(inkSeen, req.body, '未能更新已读状态。')))
  routes('post', '/receipt', async (owner, req) => {
    const receipt = parseBody(z.union([inkApplied, inkReceived]), req.body, '请检查回执。')
    await recordClientTrace(db, owner, receipt, Date.now())
    return { ok: true }
  })
  routes('post', '/reactions', (owner, req) =>
    service.react(owner, parseBody(inkReaction, req.body, '表情没有送达，请再试一次。')))
  routes('post', '/reactions/review', (owner, req) =>
    service.reviewReaction(owner, parseBody(inkReaction, req.body, '请检查这条消息的表情。')))
  routes('post', '/commands', async (owner, req) => {
    const command = parseBody(inkCommand, req.body, '请检查消息内容后再试。')
    const origin = command.action.kind === 'chat' && command.action.device ? deviceOrigin(req, owner) : undefined
    return render(req, await service.execute(owner, command, origin))
  })
  routes('post', '/device', (owner, req) =>
    service.deviceControl(owner, deviceOrigin(req, owner), parseBody(deviceDecision, req.body, '设备操作已变化。')))
  routes('post', '/retry', async (owner, req) =>
    render(req, await service.retry(owner, parseBody(inkRetry, req.body, '请确认要重试的消息。'))))
  routes('get', '/status/:request', async (owner, req) => {
    const request = parseBody(z.uuid(), req.params.request, '未找到这条消息。')
    const epoch = req.query.epoch === undefined ? undefined
      : parseBody(z.coerce.number().int().nonnegative(), req.query.epoch, '请检查当前会话。')
    return render(req, await service.status(owner, request, epoch, deviceOrigin(req, owner).session))
  })
  return { router, service, notices }
}
