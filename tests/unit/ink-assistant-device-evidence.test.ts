import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { command, fixture, origin } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { nominate } from './ink-assistant-device.fixture.js'

const state = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
  reducedMotion: false, autoFollow: true } as const
const change = { fields: ['fontSize', 'lineHeight'] as ('fontSize' | 'lineHeight')[],
  before: { fontSize: 16, lineHeight: 1.8 } as const, after: { fontSize: 18, lineHeight: 2, theme: 'system' } as const }
const apply = 'device_settings_apply'

it.each(['current', 'restart', 'withdrawn', 'expired sync'] as const)(
  'settles a mixed identity and device grant exactly once, %s', async mode => {
    const f = fixture()
    await f.adopt()
    const text = '以后你叫南枝，私下叫我小雪，再把本机主题改成深色。'
    const input = command({ kind: 'chat', text, deviceCheck: true, device: state })
    f.identity({ assistant_name: '南枝', user_address: '小雪' })
    directReview(f, { name: apply, args: { patch: { theme: 'dark' } } })
    const answer = '我的名字现在是南枝。我会私下称呼你小雪。'
    queueTools(f, [[nativeCall('assistant_profile_update', { name: '南枝' }),
      nativeCall('user_address_preference_update', { name: '小雪' }), discover(apply)],
    [nativeCall(apply, { patch: { theme: 'dark' } })]], answer)
    const response = await f.service.execute('a', input)
    expect(response.devicePlan).toMatchObject({ request: input.id, issuedAt: origin, deadline: origin + 120000 })
    const ticket = response.devicePlan!.ticket
    expect(f.store.read().account.profile?.name).toBe('南枝')
    expect(f.store.read().account.notes).toMatchObject([{ label: '称呼', value: '小雪', origin: input.id }])
    expect(f.store.read().account.syncReceipt).toMatchObject({ request: input.id, memory: expect.any(String), profile: expect.any(String) })
    if (mode === 'withdrawn') await f.store.locked('a', async tx => {
      tx.account.notes = []
      tx.account.memoryRevision = ++tx.account.version
    })
    if (mode === 'expired sync') await f.store.locked('a', async tx => { tx.account.syncReceipt!.until = origin })
    const finish = command({ kind: 'chat', text, deviceReceipt: ticket, device: { ...state, theme: 'dark', modified: true } }, 0, input.id)
    const service = mode === 'restart' ? f.boot() : f.service
    const result = await service.execute('a', finish)
    const charges = f.store.read().charges.length
    if (mode === 'current') expect(result.text).toBe(answer)
    else expect(result.text).not.toContain('私下称呼你小雪')
    if (mode === 'withdrawn') expect(f.store.read().account.lastSetting).toBeUndefined()
    else expect(f.store.read().account.lastSetting).toMatchObject({ id: input.id, change: { fields: ['theme'] } })
    expect(await f.boot().execute('a', finish)).toEqual(result)
    expect(f.store.read().charges).toHaveLength(charges)
    expect(f.review).toHaveBeenCalledTimes(2)
    const payload = JSON.stringify(f.model.prepare.mock.calls)
    expect(payload).not.toContain(ticket)
    expect(payload).not.toMatch(/addressProof|syncReceipt|beforeName/u)
    expect(f.studio.account).not.toHaveBeenCalled()
  })

it.each(['future', 'expired', 'different device', 'without snapshot', 'conflict', 'explicit field', 'current'] as const)(
  'limits discovery, review and actual undo to the same changed fields, %s', async mode => {
    const f = fixture()
    await f.adopt()
    const original = randomUUID()
    const at = mode === 'future' ? origin + 1 : mode === 'expired' ? origin - 600001 : origin - 599000
    await f.store.locked('a', async tx => { tx.account.lastSetting = { at, id: original, device: true, change } })
    const conflict = mode === 'conflict' || mode === 'explicit field'
    const device = { ...state, ...change.after, theme: 'dark', fontSize: conflict ? 15 : 18,
      undoOf: mode === 'different device' ? randomUUID() : original } as const
    const text = mode === 'explicit field' ? '只撤销刚才本机行距的变化。' : '撤销刚才本机的变化。'
    const request = command({ kind: 'chat', text, ...(mode !== 'without snapshot' && { deviceCheck: true as const, device }) })
    const undo = mode === 'explicit field' ? { field: 'lineHeight' as const } : {}
    directReview(f, { name: apply, args: { undo } })
    queueTools(f, [[discover(apply, 'device_settings_get')], [nativeCall('device_settings_get')], [nativeCall(apply, { undo })]])
    const reply = await f.service.execute('a', request)
    const messages = f.model.prepare.mock.calls[0][0].messages
    const summary = JSON.parse(messages[1].content.slice('参考资料\n'.length)).墨域资料.本机最近更改
    expect(JSON.stringify(messages)).not.toContain(original)
    if (mode === 'current' || conflict) {
      expect(summary).toMatchObject({ 可申请撤销: conflict ? ['lineHeight'] : ['fontSize', 'lineHeight'],
        已变更不可撤销: conflict ? ['fontSize'] : [] })
      const query = f.model.prepare.mock.calls[2][0].messages.at(-1)!
      expect(JSON.parse(query.content).data).toMatchObject({ undo: summary.可申请撤销, conflict: summary.已变更不可撤销 })
      const review = f.model.prepare.mock.calls.find(([draft]) => draft.tools?.[0]?.function.name === 'report_identity_requests')![0]
      expect(review.messages[1].content).toContain('"undo":' + JSON.stringify(summary.可申请撤销))
    } else expect(summary).toBeUndefined()
    if (mode !== 'current' && mode !== 'explicit field') {
      expect(reply.deviceReady).toBeUndefined()
      expect(f.store.read().account.lastSetting?.id).toBe(original)
      return
    }
    expect(reply.devicePlan).toMatchObject({ plan: { undo }, deadline: origin + 1000 })
    f.state.now += 1000
    expect(await f.boot().status('a', request.id, 0)).toMatchObject({ failure: 'unknown' })
    expect(f.store.read().account.lastSetting?.id).toBe(original)
  })

it('records only actual changes when another proposed field was already equal', async () => {
  const f = fixture()
  await f.adopt()
  const plan = { patch: { fontSize: 18, theme: 'system' } } as const
  const text = '本机字号改成18，主题跟随系统。'
  const request = command({ kind: 'chat', text, device: state, deviceCheck: true })
  directReview(f, { name: apply, args: plan })
  nominate(f, plan)
  const grant = await f.service.execute('a', request)
  await f.service.execute('a', command({ kind: 'chat', text, deviceReceipt: grant.devicePlan!.ticket,
    device: { ...state, fontSize: 18, modified: true } }, 0, request.id))
  expect(f.store.read().account.lastSetting).toEqual({ id: request.id, at: origin, device: true,
    change: { fields: ['fontSize'], before: { fontSize: 16 }, after: { fontSize: 18 } } })
})
