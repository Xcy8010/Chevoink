import { expect, it } from 'vitest'
import { fixture, iso, receipt } from './ink-assistant.fixture.js'

it('remembers only the last actual received delivery pointer, not duplicate text, and returns an authorized bounded unread summary', async () => {
  const f = fixture()
  await f.adopt()
  const text = '这是一条真实回复。'.repeat(35)
  f.state.now += 1000
  f.post.mockResolvedValueOnce(receipt(text))
  await f.say('你好')
  const inbox = await f.service.inbox('a')
  const stamp = f.store.read().account.inbox!.lastDelivery!
  expect(stamp).toMatchObject({ sequence: inbox.received, at: iso(1000), side: 'ink' })
  expect(stamp).not.toHaveProperty('body')
  const before = await f.boot().lastDelivery('a', inbox.epoch, inbox.received)
  expect(before).toMatchObject({ sequence: inbox.received, at: iso(1000), kind: 'message', body: expect.stringContaining('这是一条真实回复') })
  expect(Array.from(before!.body!).length).toBeLessThanOrEqual(181)
  expect(await f.boot().lastDelivery('a', inbox.epoch, inbox.received - 1)).toBeUndefined()
  expect(await f.boot().lastDelivery('b', inbox.epoch, inbox.received)).toBeUndefined()
  await f.service.seen('a', { epoch: inbox.epoch, through: inbox.received })
  expect(await f.boot().lastDelivery('a', inbox.epoch, inbox.received)).toBeUndefined()
  const after = await f.service.inbox('a')
  expect(after).toEqual({ ...inbox, seen: inbox.received })
})

it('never exposes a last-delivery snippet after the original work loses its read permission', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt('只在当前作品内可见。'))
  await f.say('请核对原作品。', 'book')
  const inbox = await f.service.inbox('a')
  expect(await f.service.lastDelivery('a', inbox.epoch, inbox.received)).toMatchObject({ body: '只在当前作品内可见。' })
  f.state.allowed = false
  expect(await f.boot().lastDelivery('a', inbox.epoch, inbox.received)).toBeUndefined()
})
