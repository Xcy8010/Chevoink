import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { expect, it } from 'vitest'
import { cardDecision } from '../../api/lib/ink-assistant/workspace.js'
import { command, credit, fixture, origin } from './ink-assistant.fixture.js'

it('keeps dialogue reviews independent of the writing wallet while respecting account and platform stops', () => {
  const c = credit()
  Object.assign(c.formalMembership!, { spendable: false, walletExhausted: true })
  expect(cardDecision(c, origin)).not.toBeNull()
  expect(cardDecision(c, origin, false, 'dialogue')).toBeNull()
  expect(cardDecision({ ...c, suspended: true }, origin, false, 'dialogue')).not.toBeNull()
  expect(cardDecision({ ...c, globallyPaused: true }, origin, false, 'dialogue')).not.toBeNull()
})

function lowCredit(percent = 9) {
  const c = credit()
  Object.assign(c.formalMembership!, { remainingPercent: percent, spendable: true, walletExhausted: false })
  return c
}

it('only the explicit request may offer the current eligible card before exhaustion', async () => {
  const f = fixture()
  await f.adopt()
  const c = lowCredit()
  expect(cardDecision(c, origin)).toBeNull()
  f.state.limit = cardDecision(c, origin, true)
  const request = command({ kind: 'chat', text: '小墨，帮我使用一张重置卡' })
  queueTools(f, [[discover('reset_card_preview')], [nativeCall('reset_card_preview')]], '请确认。')
  const reply = await f.service.execute('a', request)
  expect(reply.component).toMatchObject({ kind: 'studio-limit', next: ['confirm-card', 'wait'] })
  expect(reply.text).not.toContain('用完了')
  expect(f.studio.check).toHaveBeenCalledWith('a', origin, true)
  expect(f.studio.redeem).not.toHaveBeenCalled()
  const action = { kind: 'redeem', offerId: request.id, confirm: '确认使用一张重置卡' } as const
  const use = command(action)
  for (const id of [use, use]) expect(await f.service.execute('a', id)).toMatchObject({ creditsChanged: true })
  expect((await f.act(action)).creditsChanged).toBeUndefined()
  expect(f.studio.redeem).toHaveBeenCalledOnce()
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('does not authorize by inventory, threshold, quoted text, or stale confirmation', async () => {
  const f = fixture()
  await f.adopt()
  const c = lowCredit()
  c.resetCards!.agentEnabled = false
  expect(cardDecision(c, origin, true)?.offer).toBeUndefined()
  expect(cardDecision(lowCredit(10), origin, true)?.offer).toBeUndefined()
  await f.say('他说：“使用一张重置卡”。')
  expect(f.studio.check).not.toHaveBeenCalled()
  f.state.limit = cardDecision(lowCredit(), origin, true)
  const offer = command({ kind: 'chat', text: '帮我用一张重置卡' })
  queueTools(f, [[discover('reset_card_preview')], [nativeCall('reset_card_preview')]], '请确认。')
  expect((await f.service.execute('a', offer)).component?.kind).toBe('studio-limit')
  f.state.now += 301000
  expect((await f.act({ kind: 'redeem', offerId: offer.id, confirm: '确认使用一张重置卡' })).creditsChanged).toBeUndefined()
  expect(f.studio.redeem).not.toHaveBeenCalled()
})
