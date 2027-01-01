import express from 'express'
import request from 'supertest'
import { beforeEach, expect, it, vi } from 'vitest'
import { adminInkTabs } from '../../shared/contracts/admin-ink.js'
import { DataAccessError } from '../../api/lib/prisma.js'

const mocks = vi.hoisted(() => ({
  conversation: vi.fn(), auth: vi.fn(), gate: vi.fn(), audit: vi.fn(), transaction: vi.fn(), execute: vi.fn(),
  list: vi.fn(), detail: vi.fn(), quotas: vi.fn(), user: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', async original => ({
  ...await original<object>(), prisma: { $transaction: mocks.transaction },
}))
vi.mock('../../api/lib/admin-auth.js', () => ({ requireAdmin: mocks.auth, getRequestIp: () => null }))
vi.mock('../../api/lib/app-releases.js', () => ({ requireAppReleaseCapability: mocks.gate }))
vi.mock('../../api/lib/data-access.js', () => ({ recordAdminAuditLog: mocks.audit }))
vi.mock('../../api/lib/admin-ink/runs.js', () => ({ readInkRuns: mocks.list, readInkRun: mocks.detail }))
vi.mock('../../api/lib/admin-ink/quotas.js', () => ({ readInkQuotas: mocks.quotas }))
vi.mock('../../api/lib/admin-ink/stats.js', () => ({ readInkUser: mocks.user }))
vi.mock('../../api/lib/admin-ink/conversations.js', () => ({ readConversation: mocks.conversation }))
import router from '../../api/routes/admin-ink.js'

const app = express().use('/api/admin/ink', router)
const get = (path: string) => request(app).get('/api/admin/ink/' + path)
const id = '2ea292fd-e98e-4826-887f-f78a6cc1e51a'
beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ id: 'synthetic-admin' })
  mocks.transaction.mockImplementation(work => work({ $executeRaw: mocks.execute }))
  for (const fn of [mocks.list, mocks.detail, mocks.quotas, mocks.user]) fn.mockResolvedValue({ ok: true })
})

it('requires elevated access for conversations and adjustments and audits before reading any chat', async () => {
  const path = 'users/owner/conversations'
  expect((await get(path)).status).toBe(403)
  expect((await get('users/owner/adjustments')).status).toBe(403)
  expect((await request(app).post('/api/admin/ink/users/owner/adjustments')).status).toBe(403)
  mocks.auth.mockResolvedValue({ id: 'admin', isSuperAdmin: true })
  expect((await get(path + '?date=2026-02-30')).status).toBe(400)
  expect((await get(path + '?includeHidden=true')).status).toBe(400)
  expect(mocks.audit).not.toHaveBeenCalled()
  mocks.audit.mockRejectedValueOnce(new Error('unavailable'))
  expect((await get(path)).status).toBe(503)
  expect(mocks.transaction).not.toHaveBeenCalled()
  expect(mocks.conversation).not.toHaveBeenCalled()
  mocks.conversation.mockResolvedValue({ messages: [] })
  const response = await get(path + '?date=2026-12-30')
  expect(response.status).toBe(200)
  expect(response.headers['cache-control']).toContain('no-store')
  expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({
    adminId: 'admin', action: 'ink.conversation.read', targetId: 'owner', detail: { date: '2026-12-30', older: false },
  }))
  expect(mocks.conversation).toHaveBeenCalledWith(expect.anything(), 'admin', 'owner', { date: '2026-12-30' }, expect.any(Date))
})

it('authenticates every route before even malformed filters, audit or data access', async () => {
  mocks.auth.mockRejectedValue(new DataAccessError(403, 'ADMIN_REQUIRED', '无权限'))
  for (const path of ['runs?page=0', 'runs?tab=costs', 'runs/a/bad', 'users/a?extra=true', 'quotas?state=bad']) {
    expect((await get(path)).status).toBe(403)
  }
  for (const fn of [mocks.gate, mocks.transaction, mocks.audit]) expect(fn).not.toHaveBeenCalled()
})

it('rejects duplicates, invalid calendars, accidental widening and unsupported detail flags', async () => {
  for (const query of ['page=1&page=2', 'pageSize=51', 'page=0', 'page=1.5', 'page=1e2', 'status=nope',
    'kind=invalid', 'userId=', 'userId=a&userId=b', 'from=2026-01-01T00:00:00Z',
    'from=2026-02-30T00:00:00Z&to=2026-03-02T00:00:00Z', 'from=2026-12-01T00:00:00Z&to=2026-01-01T00:00:00Z',
    'from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z', 'tab=costs&tab=runs', 'includePrivate=true']) {
    expect((await get('runs?' + query)).status, query).toBe(400)
  }
  for (const path of ['users/a?includeText=true', 'runs/a/' + id + '?tab=costs', 'runs/a/bad',
    'quotas?plan=free,free', 'quotas?state=bad', 'quotas?activeWithinDays=366',
    'quotas?registeredSince=2026-12-01&registeredBefore=2026-11-01']) {
    expect((await get(path)).status, path).toBe(400)
  }
  expect(mocks.transaction).not.toHaveBeenCalled()
  expect(mocks.audit).not.toHaveBeenCalled()
})

it('reads one bounded credits page by owner and never widens malformed lists', async () => {
  const owners = Array.from({ length: 20 }, (_, index) => 'user-' + index)
  for (const query of ['', ',a', 'a,', 'a,,b', 'a,a', 'a&userIds=b', 'a&userId=b', 'a,%20b', 'a,%2F',
    'a,b&pageSize=1', 'a&page=2', 'x'.repeat(65), owners.join(',') + ',overflow']) {
    expect((await get('quotas?userIds=' + query)).status, query).toBe(400)
  }
  expect(mocks.transaction).not.toHaveBeenCalled()
  expect((await get('quotas?pageSize=20&userIds=' + owners.join('%2C'))).status).toBe(200)
  expect(mocks.quotas).toHaveBeenCalledWith(expect.anything(), { page: 1, pageSize: 20 }, expect.any(Date), owners)
})

it('uses a capability and a successful audit as prerequisites to a cost read', async () => {
  mocks.gate.mockRejectedValueOnce(new DataAccessError(403, 'APP_RELEASE_CAPABILITY_DISABLED', '未启用'))
  expect((await get('runs?tab=costs')).status).toBe(403)
  expect(mocks.audit).not.toHaveBeenCalled()
  mocks.audit.mockRejectedValueOnce(new Error('raw SQL and private data'))
  const blocked = await get('runs?tab=costs')
  expect(blocked.status).toBe(503)
  expect(blocked.text).not.toContain('raw SQL')
  expect(mocks.transaction).not.toHaveBeenCalled()
  const response = await get('runs?tab=costs&userId=owner&page=2&pageSize=10')
  expect(response.status).toBe(200)
  expect(mocks.gate).toHaveBeenLastCalledWith(expect.anything(), 'platformGovernance')
  expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({
    adminId: 'synthetic-admin', targetId: 'owner', action: 'ink.costs.read', detail: expect.objectContaining({ page: 2 }),
  }))
  expect(mocks.list).toHaveBeenCalledTimes(1)
  expect(mocks.list).toHaveBeenCalledWith(expect.anything(), { tab: 'costs', userId: 'owner', page: 2, pageSize: 10 }, expect.any(Date))
})

it('serves the eight tabs and both detail routes under a read-only snapshot with no HTTP caching', async () => {
  for (const tab of adminInkTabs) {
    const response = await get('runs?tab=' + tab + '&userId=owner&kind=chat&status=done')
    expect(response.headers['cache-control']).toContain('no-store')
    expect(response.body).toMatchObject({ success: true, data: { ok: true } })
    expect(mocks.list).toHaveBeenLastCalledWith(expect.anything(),
      { tab, userId: 'owner', kind: 'chat', status: 'done', page: 1, pageSize: 20 }, expect.any(Date))
  }
  expect(mocks.gate).toHaveBeenCalledTimes(1)
  expect((await get('users/owner')).status).toBe(200)
  expect(mocks.user).toHaveBeenCalledWith(expect.anything(), 'owner', expect.any(Date))
  expect((await get('runs/owner/' + id)).status).toBe(200)
  expect(mocks.detail).toHaveBeenCalledWith(expect.anything(), 'owner', id, expect.any(Date))
  expect((await get('quotas?plan=free,pro69&state=trialEnded&search=%20test%20')).status).toBe(200)
  expect(mocks.quotas).toHaveBeenCalledWith(expect.anything(),
    { plan: ['free', 'pro69'], state: 'trialEnded', page: 1, pageSize: 20, search: 'test' }, expect.any(Date))
  expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'RepeatableRead' }))
  expect(mocks.execute.mock.calls[0][0].join('')).toContain('SET TRANSACTION READ ONLY')
})
