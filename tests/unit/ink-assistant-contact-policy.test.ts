import { expect, it } from 'vitest'
import { contactCleanup, contactWindow, pruneContact, canContact, observeChatTime, type ContactMode } from '../../api/lib/ink-assistant/contact-policy.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'
import { fixture, origin } from './ink-assistant.fixture.js'

it.each([true, false])('applies only an independently verified request to pause suggestions, verified=%s', async verified => {
  const f = fixture()
  await f.adopt()
  const name = 'assistant_contact_policy'
  const args = { mode: 'paused', apply: true }
  queue(f, name, args, '这一阵由你来开话头。')
  directReview(f, ...verified ? [{ name, args }] : [])
  const result = await f.say(verified ? '把你主动发的作品建议暂停，提醒还照旧。' : '书里的台词是“暂停主动建议”。')
  expect(f.store.read().account.contact?.mode).toBe(verified ? 'paused' : undefined)
  expect(result.component?.kind).not.toBe('action')
  expect(f.store.read().account.silence).toBeFalsy()
})

const day = 86400000
async function choose(f: ReturnType<typeof fixture>, mode: ContactMode, cancel = false) {
  const prior = f.store.read().account.contact?.mode
  queue(f, 'assistant_contact_policy', { mode })
  await f.say('请调整主动建议的时段设置')
  expect(f.store.read().account.contact?.mode).toBe(prior)
  const row = [...f.store.read().entries.values()].at(-1)!
  expect(row.actionOffer?.action.kind).toBe('contact')
  const count = f.post.mock.calls.length
  await f.act({ kind: cancel ? 'actionCancel' : 'actionConfirm', offerId: row.turn.id })
  expect(f.post).toHaveBeenCalledTimes(count)
}

it('only learns after a user-confirmed choice, forgets on pause and leaves reminders alone', async () => {
  const f = fixture()
  await f.adopt()
  await choose(f, 'adaptive', true)
  expect(f.store.read().account.contact).toBeUndefined()
  await choose(f, 'adaptive')
  expect(f.store.read().account.contact).toMatchObject({ mode: 'adaptive', zone: 'Asia/Shanghai', days: [] })
  f.state.now += 1000
  await f.say('聊聊主角。')
  await f.say('再说说配角。')
  expect(f.store.read().account.contact?.days).toEqual([{ day: expect.any(Number), slots: 8 }])
  await choose(f, 'paused')
  expect(f.store.read().account.contact).toMatchObject({ mode: 'paused', days: [] })
  await f.store.locked('a', async tx => {
    tx.account.agreements.push({ id: 'promise', kind: 'remind', text: '约定', due: f.state.now, zone: 'Asia/Shanghai' })
  })
  expect(await f.boot().due()).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.reply.text).toContain('约定')
})

it('separates weekdays from weekends and never treats a current visit as past evidence', async () => {
  const f = fixture()
  await f.adopt()
  const a = f.store.read().account
  a.contact = { mode: 'adaptive', since: origin - day, zone: 'Asia/Shanghai', days: [] }
  observeChatTime(a, origin)
  expect(contactWindow(a, origin)).toBe(false)
  observeChatTime(a, origin + 1000)
  expect(canContact(a, origin + 3 * day)).toBe(false)
  observeChatTime(a, origin + 3 * day)
  expect(canContact(a, origin + 3 * day)).toBe(false)
  expect(contactWindow(a, origin + 4 * day - 4 * 3600000)).toBe(true)
  expect(canContact(a, origin + 4 * day)).toBe(true)
  const expiry = contactCleanup(a.contact, 'a')
  expect(expiry).not.toBe(contactCleanup(a.contact, 'b'))
  const midnight = (a.contact.days[0].day + 14) * day - 8 * 3600000
  expect(expiry).toBeGreaterThanOrEqual(midnight)
  expect(expiry).toBeLessThan(midnight + 3 * 3600000)
  const copy = structuredClone(a)
  pruneContact(copy, 'a', expiry - 1)
  expect(copy.contact?.days).toHaveLength(2)
  pruneContact(copy, 'a', expiry)
  expect(copy.contact?.days).toEqual(a.contact.days.slice(1))
  expect(canContact(a, origin + 4 * day + 6 * 3600000)).toBe(false)
  expect(canContact(a, origin + 8 * day)).toBe(false)
  expect(canContact(a, origin + 20 * day)).toBe(false)
  observeChatTime(a, origin + 20 * day)
  expect(a.contact.days).toHaveLength(1)
})
