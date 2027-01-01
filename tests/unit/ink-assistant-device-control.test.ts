import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { sessionBinding, type DeviceOrigin } from '../../api/lib/ink-assistant/device-control.js'
import { deviceDecision, type DevicePlan } from '../../shared/ink-device-plan.js'
import { command, fixture } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { nominate } from './ink-assistant-device.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const device = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
  reducedMotion: false, autoFollow: true } as const
const local = (deviceId = 'here', tokenVersion = 1): DeviceOrigin => ({
  session: sessionBinding({ userId: 'a', deviceId, tokenVersion }), supportsClaim: true, active: async () => true,
})
const change = { patch: { theme: 'dark' } } satisfies DevicePlan
const apply = 'device_settings_apply'
const revoke = 'device_settings_cancel'
const chat = (text: string) => command({ kind: 'chat', text, deviceCheck: true, device })

async function reserve(plan: DevicePlan = change) {
  const f = fixture()
  await f.adopt()
  const origin = local()
  const text = plan.modes ? '这次用大胆创作。' : '换成深色主题。'
  const request = chat(text)
  directReview(f, { name: apply, args: plan })
  nominate(f, plan)
  const reply = await f.service.execute('a', request, origin)
  expect(reply.devicePlan).toBeUndefined()
  expect(reply.deviceReady).toBeUndefined()
  expect(reply.deviceOffer).toMatchObject({ request: request.id, epoch: 0 })
  const claim = { kind: 'claim' as const, ...reply.deviceOffer! }
  const cancel = { kind: 'cancel' as const, request: request.id, epoch: 0 }
  const ticket = f.store.read().entries.get(request.id)!.pendingDevice!.ticket
  expect(JSON.stringify(reply)).not.toContain(ticket)
  const finish = command({ kind: 'chat', text, deviceReceipt: ticket, device: { ...device, theme: 'dark', modified: true } }, 0, request.id)
  return { ...f, request, claim, cancel, ticket, finish, origin, text }
}

it('marks an expired unclaimed device change as a service status, distinct from cancellation or an unknown grant', async () => {
  const f = await reserve()
  const initial = f.store.read().charges
  f.state.now += 120001
  const status = await f.boot().status('a', f.request.id, 0, f.origin.session)
  const saved = f.store.read().entries.get(f.request.id)!
  const current = (await f.boot().view('a')).turns.find(t => t.id === f.request.id)!
  expect(current.reply.text).toContain('超时')
  expect(current.reply.text).not.toContain('已取消')
  expect(current.reply.status).toBe(true)
  expect(status.status).toBe(true)
  expect(saved.trace).toMatchObject({ error: 'timeout', replySource: 'system' })
  expect(saved.deviceCancellation).toBeUndefined()
  await f.store.locked('a', async tx => {
    const legacy = (await tx.entry(f.request.id))!
    delete legacy.turn.reply.status
    delete legacy.trace!.replySource
    await tx.save(legacy)
  })
  const legacy = (await f.boot().view('a')).turns.find(t => t.id === f.request.id)!
  expect(legacy.reply).toEqual(current.reply)
  expect(f.store.read().entries.get(f.request.id)!.turn.reply.status).toBeUndefined()
  expect(saved.pendingDevice).toBeUndefined()
  expect(saved.tools?.steps.at(-1)).toMatchObject({ state: 'failed', error: 'timeout' })
  expect(await f.service.deviceControl('a', f.origin, f.claim)).toEqual({ state: 'unavailable' })
  expect(f.store.read().charges).toEqual(initial)
})

it('withdraws an unclaimed plan exactly once without exposing or reissuing it', async () => {
  const f = await reserve()
  const view = await f.service.view('a', undefined, f.origin.session)
  expect(view.cancellableDevice).toBe(f.request.id)
  expect(JSON.stringify(view)).not.toContain(f.claim.nonce)
  expect(JSON.stringify(view)).not.toContain(f.origin.session)
  expect((await f.service.view('a', undefined, local('other').session)).cancellableDevice).toBeUndefined()
  const before = f.store.read().charges
  const responses = await Promise.all([f.cancel, f.claim, f.cancel].map(input => f.boot().deviceControl('a', f.origin, input)))
  expect((await f.view()).turns.find(t => t.id === f.request.id)?.reply.status).toBe(true)
  expect(responses.map(r => r.state)).toEqual(['cancelled', 'cancelled', 'cancelled'])
  const row = f.store.read().entries.get(f.request.id)!
  expect(row.phase).toBe('done')
  expect(row.tools?.steps.at(-1)).toMatchObject({ name: apply, state: 'failed', error: 'interrupted' })
  expect(row.trace?.finishedAt).toBe(f.state.now)
  expect(row.pendingDevice).toBeUndefined()
  expect(f.store.read().account.activeDevice).toBeUndefined()
  expect((await f.service.execute('a', f.request, f.origin)).deviceOffer).toBeUndefined()
  await f.service.execute('a', f.finish, f.origin)
  expect(f.store.read().account.lastSetting).toBeUndefined()
  expect(f.store.read().charges).toEqual(before)
})

it.each(['claim', 'cancel'] as const)('preserves the original reservation when the capability header is lost before %s', async action => {
  const f = await reserve()
  const unmarked = { ...f.origin, supportsClaim: false }
  const before = f.store.read()
  expect(await f.service.deviceControl('a', unmarked, f.claim)).toEqual({ state: 'unavailable' })
  expect(f.store.read()).toEqual(before)
  if (action === 'claim') {
    expect(await f.boot().deviceControl('a', f.origin, f.claim)).toMatchObject({ state: 'granted', grant: { ticket: f.ticket, plan: change } })
    expect(await f.service.deviceControl('a', unmarked, f.claim)).toEqual({ state: 'delivered' })
    expect(await f.service.deviceControl('a', unmarked, f.cancel)).toEqual({ state: 'delivered' })
  } else {
    expect(await f.boot().deviceControl('a', unmarked, f.cancel)).toEqual({ state: 'cancelled' })
    expect(await f.service.deviceControl('a', unmarked, f.claim)).toEqual({ state: 'cancelled' })
    expect(await f.service.deviceControl('a', f.origin, f.claim)).toEqual({ state: 'cancelled' })
  }
  expect(f.store.read().charges).toEqual(before.charges)
})

it('only the original login can collect and acknowledge the exact reservation', async () => {
  const f = await reserve()
  expect(deviceDecision.safeParse({ ...f.claim, session: f.origin.session }).success).toBe(false)
  expect(deviceDecision.safeParse({ ...f.cancel, ticket: f.ticket }).success).toBe(false)
  const inactive = { ...local(), active: async () => false }
  for (const target of [local('elsewhere'), local('here', 2), inactive]) {
    for (const input of [f.claim, f.cancel]) expect((await f.service.deviceControl('a', target, input)).state).toBe('unavailable')
  }
  expect((await f.service.deviceControl('b', f.origin, f.claim)).state).toBe('unavailable')
  expect((await f.service.deviceControl('a', f.origin, { ...f.claim, nonce: randomUUID() })).state).toBe('unavailable')
  expect((await f.service.deviceControl('a', f.origin, { ...f.claim, epoch: 1 })).state).toBe('unavailable')
  await f.service.execute('a', f.finish, f.origin)
  expect(f.store.read().account.lastSetting).toBeUndefined()
  await f.say('今天的任务还剩几件？')
  const [first, next, cancelled] = await Promise.all([f.claim, f.claim, f.cancel].map(input => f.boot().deviceControl('a', f.origin, input)))
  expect(first).toMatchObject({ state: 'granted', grant: { ticket: f.ticket, plan: change } })
  expect(next).toEqual({ state: 'delivered' })
  expect(cancelled).toEqual({ state: 'delivered' })
  expect((await f.service.status('a', f.claim.request, 0, local('elsewhere').session)).deviceReady).toBeUndefined()
  expect(await f.service.status('a', f.claim.request, 0, f.origin.session)).toEqual({ text: '', deviceReady: true })
  await f.service.execute('a', f.finish, local('elsewhere'))
  expect(f.store.read().account.lastSetting).toBeUndefined()
  const result = await f.boot().execute('a', f.finish, f.origin)
  const committed = f.store.read()
  expect(committed.account.lastSetting).toMatchObject({ id: f.request.id, session: f.origin.session })
  expect(await f.boot().execute('a', f.finish, f.origin)).toEqual(result)
  expect(f.store.read().charges).toEqual(committed.charges)
  const undo = command({ kind: 'chat', text: '撤销上次主题修改。', deviceCheck: true, device: { ...device, theme: 'dark', undoOf: f.request.id } })
  directReview(f, { name: apply, args: { undo: {} } })
  nominate(f, { undo: {} })
  expect((await f.service.execute('a', undo, local('elsewhere'))).deviceOffer).toBeUndefined()
  expect(f.store.read().account.lastSetting).toEqual(committed.account.lastSetting)
})

it.each(['approved', 'denied', 'wrong login', 'expired review'] as const)('uses the owner-bound cancellation tool (%s)', async mode => {
  const f = await reserve()
  const origin = mode === 'wrong login' ? local('second') : f.origin
  const request = chat(mode === 'denied' ? '别取消刚才的设置。' : '把刚才没生效的设置撤回。')
  if (mode === 'expired review') f.state.now += 120000
  f.review.mockClear()
  if (mode !== 'denied') queueTools(f, [[discover(revoke)], [nativeCall(revoke)]], '收到。')
  await f.service.execute('a', request, origin)
  const row = f.store.read().entries.get(request.id)!
  if (mode !== 'denied') expect(row.tools?.steps.at(-1)).toMatchObject({ name: revoke, state: mode === 'approved' ? 'ok' : 'failed' })
  else expect(row.tools?.steps).toBeUndefined()
  expect(f.review).not.toHaveBeenCalled()
  expect(!!f.store.read().entries.get(f.request.id)?.deviceCancellation).toBe(mode === 'approved')
  const sent = JSON.stringify(f.model.prepare.mock.calls)
  for (const secret of [f.claim.nonce, f.ticket, f.origin.session]) expect(sent).not.toContain(secret)
  if (mode === 'approved') expect(sent).toContain('cancelled')
  expect((await f.boot().deviceControl('a', f.origin, f.claim)).state).toBe(
    mode === 'approved' ? 'cancelled' : mode === 'expired review' ? 'unavailable' : 'granted')
})

it.each(['last millisecond', 'expired', 'version', 'memory', 'subscription', 'question', 'lost grant'] as const)(
  'rechecks eligibility and never repeats the handoff (%s)', async mode => {
    const f = await reserve()
    const initial = f.store.read().charges
    if (mode === 'last millisecond') f.state.now += 119999
    if (mode === 'expired') f.state.now += 120000
    if (mode === 'subscription') f.studio.plan.mockResolvedValue(null)
    await f.store.locked('a', async ({ account }) => {
      if (mode === 'version') account.version++
      if (mode === 'memory') account.memoryRevision = 12
      if (mode === 'question') account.reminderQuestionId = randomUUID()
    })
    const result = await f.service.deviceControl('a', f.origin, f.claim)
    expect(result.state).toBe(['last millisecond', 'lost grant'].includes(mode) ? 'granted' : 'unavailable')
    if (mode === 'lost grant') {
      expect(await f.boot().deviceControl('a', f.origin, f.claim)).toEqual({ state: 'delivered' })
      f.state.now += 120000
      expect(await f.boot().status('a', f.request.id, 0, f.origin.session)).toMatchObject({ failure: 'unknown' })
    }
    if (mode === 'expired') expect(f.store.read().entries.get(f.request.id)?.tools?.steps.at(-1)).toMatchObject({ state: 'failed' })
    expect(f.store.read().charges).toEqual(initial)
    expect(f.store.read().account.lastSetting).toBeUndefined()
  })

it('retains a missing PATCH receipt as unknown and never treats a readback as a commit', async () => {
  const f = await reserve({ modes: [{ field: 'creativeFreedom', value: 'bold' }] })
  await f.service.deviceControl('a', f.origin, f.claim)
  const before = f.store.read().charges
  const done = command({ kind: 'chat', text: f.text, deviceReceipt: f.ticket,
    device: { ...device, window: { issue: 'unverified', observed: 'requested' } } }, 0, f.request.id)
  const result = await f.service.execute('a', done, f.origin)
  expect(result).toMatchObject({ delivery: 'unanswered', failure: 'unknown' })
  expect(f.store.read().entries.get(f.request.id)?.tools?.steps.at(-1)).toMatchObject({ state: 'unknown', error: 'no_receipt' })
  expect(f.store.read().account.lastSetting).toBeUndefined()
  expect(await f.boot().execute('a', done, f.origin)).toEqual(result)
  expect(f.store.read().charges).toEqual(before)
})

it('does not downgrade unupgraded pages to new unconditional delivery or rescind previously delivered legacy plans', async () => {
  const f = fixture()
  await f.adopt()
  const origin = { ...local(), supportsClaim: false, active: vi.fn(async () => true) }
  const send = async (from?: DeviceOrigin) => {
    directReview(f, { name: apply, args: change })
    nominate(f, change)
    return f.service.execute('a', chat('换成深色主题。'), from)
  }
  const old = await send(origin)
  expect(old.deviceOffer ?? old.devicePlan).toBeUndefined()
  const legacy = await send()
  expect(legacy.deviceReady).toBe(true)
  expect((await f.service.deviceControl('a', local(), { kind: 'cancel', request: legacy.devicePlan!.request, epoch: 0 })).state).toBe('unavailable')
})
