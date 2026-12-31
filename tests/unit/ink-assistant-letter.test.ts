import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { DataAccessError } from '../../api/lib/prisma.js'
import { fixture, iso } from './ink-assistant.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'

const body = '灯塔下那枚黄铜纽扣，愿它陪你记住今天写下的第一行。'
const source = '请准备一封三十分钟后我能在这里收到的惊喜短信。'
const restricted = () => new DataAccessError(403, 'ACCOUNT_FEATURE_RESTRICTED', '功能已停用')
async function prepare(instant = iso(1800000), zone = 'UTC') {
  const f = fixture()
  await f.adopt()
  queue(f, 'assistant_letter_prepare', { source, body, instant, zone })
  await f.say(source)
  const row = [...f.store.read().entries.values()].at(-1)!
  expect(row.actionOffer?.action.kind).toBe('letter')
  expect(JSON.stringify(await f.view())).not.toContain(body)
  expect(f.store.read().account.agreements).toEqual([])
  f.post.mockClear()
  return { f, offerId: row.turn.id }
}

it('delivers only after confirmation, without a second charge, premature disclosure or duplicate', async () => {
  const { f, offerId } = await prepare()
  await f.act({ kind: 'actionConfirm', offerId })
  expect(f.store.read().account.agreements).toHaveLength(1)
  expect(JSON.stringify(await f.boot().view('a'))).not.toContain(body)
  f.state.now += 1799999
  expect(await f.boot().due()).toEqual([])
  f.state.now += 2
  const results = (await Promise.all([f.boot().due(), f.boot().due()])).flat()
  expect(results).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.reply).toMatchObject({ text: body, plain: true })
  expect(f.store.read().entries.get(offerId)?.preparedLetter).toBeUndefined()
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.post).not.toHaveBeenCalled()
})

it.each(['expire', 'cancel', 'withdraw', 'revoke', 'reset'])('prevents late delivery after %s', async reason => {
  const { f, offerId } = await prepare()
  if (reason === 'cancel') await f.act({ kind: 'actionCancel', offerId })
  else if (reason !== 'expire') {
    await f.act({ kind: 'actionConfirm', offerId })
    const a = f.store.read().account
    if (reason === 'withdraw') await f.act({ kind: 'cancel', agreementId: a.agreements[0].id, version: a.version })
    if (reason === 'revoke') f.studio.assertBackgroundAllowed.mockRejectedValueOnce(restricted())
    if (reason === 'reset') await f.act({ kind: 'reset', version: a.version, agreements: 'keep', confirm: '确认重置' })
  }
  f.state.now += 1800001
  expect(await f.boot().due()).toEqual([])
  expect(f.store.read().entries.get(offerId)?.preparedLetter).toBeUndefined()
  expect(JSON.stringify(await f.view())).not.toContain(body)
  expect(f.post).not.toHaveBeenCalled()
})

it('yields the due page even if the only agreement is a temporarily unverifiable letter', async () => {
  const { f, offerId } = await prepare()
  await f.act({ kind: 'actionConfirm', offerId })
  f.state.now += 1800001
  f.studio.assertBackgroundAllowed.mockRejectedValueOnce(Error('timeout'))
  expect(await f.boot().due()).toEqual([])
  expect(await f.store.due(f.state.now, 50)).toEqual([])
  f.state.now += 60000
  expect(await f.boot().due()).toHaveLength(1)
  expect(f.post).not.toHaveBeenCalled()
})

it('retains a sealed letter on a temporary governance failure while delivering other due reminders', async () => {
  const { f, offerId } = await prepare()
  await f.act({ kind: 'actionConfirm', offerId })
  const [letter] = f.store.read().account.agreements
  await f.act({ kind: 'remind', text: '开窗', due: iso(1800000), zone: 'UTC' })
  f.state.now += 1800001
  f.studio.assertBackgroundAllowed.mockRejectedValueOnce(Error('timeout'))
  expect(await f.boot().due()).toHaveLength(1)
  expect(f.store.read().account.agreements).toEqual([{ ...letter, retryAt: f.state.now + 60000 }])
  expect(await f.boot().due()).toEqual([])
  f.state.now += 60000
  expect(f.store.read().entries.get(offerId)?.preparedLetter).toBe(body)
  expect(JSON.stringify(await f.view())).not.toContain(body)
  expect(await f.boot().due()).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.reply.text).toBe(body)
  expect(await f.boot().due()).toEqual([])
  expect(f.post).not.toHaveBeenCalled()
})

it.each(['settings', 'chat'])('cancelling a sibling agreement from %s leaves the letter intact', async channel => {
  const { f, offerId } = await prepare()
  await f.act({ kind: 'actionConfirm', offerId })
  const agreementId = randomUUID()
  await f.store.locked('a', async tx => {
    tx.account.agreements.push({ kind: 'remind', id: agreementId, anchor: offerId, text: '开窗', due: f.state.now + 300000, zone: 'UTC' })
  })
  if (channel === 'settings') await f.act({ kind: 'cancel', agreementId, version: f.store.read().account.version })
  else {
    queue(f, 'agreement_cancel', { agreementId })
    await f.say('取消开窗的提醒。')
  }
  expect(f.store.read().account.agreements).toHaveLength(1)
  expect(f.store.read().entries.get(offerId)?.preparedLetter).toBe(body)
  expect(f.store.read().entries.get(offerId)?.outcome).not.toBe('cancelled')
  f.state.now += 1800001
  expect(await f.boot().due()).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.reply.text).toBe(body)
})

it.each(['append', 'unrelated work', 'personal deletion', 'disable cycle'])('checks memory dependencies on %s', async reason => {
  const { f, offerId } = await prepare()
  await f.act({ kind: 'actionConfirm', offerId })
  const version = () => f.store.read().account.version
  if (reason === 'disable cycle') {
    await f.act({ kind: 'assistantMemory', enabled: false, version: version() })
    await f.act({ kind: 'assistantMemory', enabled: true, version: version() })
  } else {
    const scope = reason === 'unrelated work' ? { kind: 'work' as const, novelId: 'book' } : { kind: 'personal' as const }
    await f.act({ kind: 'remember', scope, label: '颜色', value: '青色', version: version() })
    const noteId = f.store.read().account.notes[0].id
    if (reason !== 'append') await f.act({ kind: 'forget', noteId, manage: true, version: version() })
  }
  f.state.now += 1800001
  const eligible = reason === 'append' || reason === 'unrelated work'
  expect(await f.boot().due()).toHaveLength(eligible ? 1 : 0)
  expect((await f.view()).turns.some(turn => turn.reply.text === body)).toBe(eligible)
  expect(f.store.read().entries.get(offerId)?.preparedLetter).toBeUndefined()
})

it.each(['settings', 'chat'])('refuses a reschedule from %s when the original letter is no longer authorized', async channel => {
  const { f, offerId } = await prepare()
  await f.act({ kind: 'actionConfirm', offerId })
  const { agreements, version } = f.store.read().account
  const args = { agreementId: agreements[0].id, due: iso(3600000), zone: 'UTC' }
  f.studio.assertBackgroundAllowed.mockRejectedValue(restricted())
  if (channel === 'settings') await f.act({ kind: 'reschedule', ...args, version })
  else {
    queue(f, 'reminder_reschedule', args)
    await f.say('把定时信改到一小时后。')
  }
  expect(f.studio.assertBackgroundAllowed).toHaveBeenCalledWith('a')
  expect(f.store.read().account.agreements).toEqual(agreements)
  expect(JSON.stringify(await f.view())).not.toContain(body)
})

it('distinguishes the repeated local hour at confirmation and rescheduling and delivers at the selected instant', async () => {
  const zone = 'America/New_York'
  const earlier = '2027-11-07T01:30:00-04:00'
  const later = '2027-11-07T01:30:00-05:00'
  const { f, offerId } = await prepare(earlier, zone)
  const detail = f.store.read().entries.get(offerId)?.actionOffer?.detail
  expect(detail).toContain('2027')
  expect(detail).toContain('01:30')
  expect(detail).toContain('-04:00')
  await f.act({ kind: 'actionConfirm', offerId })
  const { agreements, version } = f.store.read().account
  const args = { kind: 'reschedule' as const, agreementId: agreements[0].id, version, zone }
  await f.act({ ...args, due: '2027-03-14T02:30:00-05:00' })
  await f.act({ ...args, due: later, repeat: 'weekly' })
  expect(f.store.read().account.agreements).toEqual(agreements)
  await f.act({ ...args, due: later })
  expect((await f.view()).turns.at(-1)?.reply.text).toContain('-05:00')
  f.state.now = Date.parse(earlier)
  expect(await f.boot().due()).toEqual([])
  f.state.now = Date.parse(later)
  expect(await f.boot().due()).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.reply.text).toBe(body)
  expect(f.post).not.toHaveBeenCalled()
})
