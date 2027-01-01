import { queue } from './ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { inheritAccess, readableSource, readableTurns } from '../../api/lib/ink-assistant/history.js'
import { chatRef, noticeRef } from '../../api/lib/ink-assistant/community-read-projection.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { command, fixture } from './ink-assistant.fixture.js'

const owner = 'a'
const member = chatRef('direct', 'room', 'reader', 'entry', '青松')
const notification = noticeRef('personal', 'note', '活动通知', '周五见', 1500)
function row(text: string, extra: Partial<RecordEntry> = {}): RecordEntry {
  return { turn: { id: randomUUID(), at: '2026-12-01T00:00:00Z', reply: { text } }, fingerprint: '',
    version: 1, epoch: 0, phase: 'done', accountContext: true, noArchive: true, ...extra }
}
function direct() {
  return row('青松的私信', { communityPrivate: true, communityRead: {
    owner, at: 1000, query: { page: 1, area: 'direct' }, refs: [member],
  } })
}

it('keeps the studio response but removes its expired or missing confirmation button', async () => {
  const target = { sessionId: 's', novelId: 'b', title: '校对', novelTitle: '夜航' }
  const request = row('已准备好校对方案', { studioOffer: { deadline: 2000, mode: 'build', tool: 'proofread', target, sender: '小墨' } })
  const card = { kind: 'studio', label: '确认校对' } as const
  request.turn.reply.component = card
  const at = async (now: number) => (await readableTurns({ readable: vi.fn() }, owner, [request], { active: new Set(), now }))[0].reply
  expect((await at(1999)).component).toEqual(card)
  expect(await at(2000)).toEqual({ text: '已准备好校对方案' })
  delete request.studioOffer
  expect(await at(1999)).toEqual({ text: '已准备好校对方案' })
})

it('checks repeated tools and community sources in one batch and masks only the revoked records', async () => {
  const accountAllowed = vi.fn(async (_owner: string, tools: string[]) => !tools.includes('account_profile'))
  const communityReadable = vi.fn(async () => new Set([notification.stamp!]))
  const studio = { readable: vi.fn(), accountAllowed, communityReadable }
  const records = Array.from({ length: 20 }, () => [
    row('公开昵称', { readTools: ['account_profile'] }), row('套餐状态', { readTools: ['account_credits'] }),
    direct(), row('活动通知', { communitySources: [notification] }), row('普通记录'),
  ]).flat()
  const result = await readableTurns(studio, owner, records)
  expect(accountAllowed).toHaveBeenCalledTimes(3)
  expect(communityReadable).toHaveBeenCalledTimes(1)
  expect(communityReadable).toHaveBeenCalledWith(owner, [member, notification])
  expect(studio.readable).not.toHaveBeenCalled()
  expect(result.filter(turn => turn.reply.text.includes('暂时无法查看'))).toHaveLength(40)
  expect(result.filter(turn => turn.reply.text === '活动通知')).toHaveLength(20)
  expect(JSON.stringify(result)).not.toMatch(/公开昵称|青松/u)
  accountAllowed.mockClear()
  accountAllowed.mockResolvedValue(true)
  await readableTurns(studio, owner, records)
  expect(accountAllowed).toHaveBeenCalledOnce()
})

it('refuses unversioned, unavailable or foreign sources and carries versioned references through a consumed preview', async () => {
  const source = direct(), preview = row('回复预览')
  inheritAccess(preview, [source, source])
  expect(preview.communitySources).toEqual([member])
  expect(preview.communityPrivate).toBe(true)
  const studio = { readable: vi.fn(), communityReadable: vi.fn(async () => new Set([member.stamp!])) }
  expect((await readableSource(studio, owner, preview))?.reply.text).toBe('回复预览')
  expect(await readableSource(studio, 'other', source)).toBeUndefined()
  expect(await readableSource({ readable: vi.fn() }, owner, source)).toBeUndefined()
  expect(await readableSource({ readable: vi.fn() }, owner, row('个人设置', { readTools: ['account_profile'] }))).toBeUndefined()
  expect(await readableSource(studio, owner, row('旧版内容', { communitySources: [{ area: 'direct', id: 'old' }] }))).toBeUndefined()
  studio.communityReadable.mockResolvedValue(new Set())
  expect(await readableSource(studio, owner, preview)).toBeUndefined()
  expect(await readableSource(studio, owner, source)).toBeUndefined()
})

it('filters a revoked account query on pagination, identical command replay and client cache validation', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValue({ facts: { 昵称: '白石' }, readTools: ['account_profile'] })
  queue(f, 'account_profile_get', { fields: ['nickname'] }, '你的昵称是白石。')
  const input = command({ kind: 'chat', text: '我的个人资料有哪些？' })
  expect((await f.service.execute(owner, input)).text).toContain('白石')
  const visible = (await f.view()).turns.find(turn => turn.id === input.id)!
  expect(visible.reply.text).toContain('白石')
  f.studio.accountAllowed.mockResolvedValue(false)
  expect(JSON.stringify(await f.view())).not.toContain('白石')
  expect((await f.service.execute(owner, input)).text).not.toContain('白石')
  const delta = await f.service.checkHistory(owner, { epoch: 0, items: [{ id: input.id, stamp: visible.stamp }] })
  expect(delta.changed).toHaveLength(1)
  expect(delta.changed[0].reply.text).toContain('无法查看')
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('revalidates a cached private conversation without passing material to a model', async () => {
  const f = fixture()
  const communityReadable = vi.fn(async () => new Set([member.stamp!]))
  const original = direct()
  const service = createInkService({ ...f, studio: { ...f.studio, communityReadable, communityRead: async () => ({
    reply: { ...original.turn.reply, links: [{ kind: 'message', title: '查看青松', conversationId: member.conversationId }] },
    state: original.communityRead,
  }) } })
  await f.adopt()
  const input = command({ kind: 'chat', text: '查看我的私信' })
  queue(f, 'community_read', { area: 'direct' })
  await service.execute(owner, input)
  const visible = (await service.view(owner)).turns.find(turn => turn.id === input.id)!
  expect(visible.reply.statusText).toContain('青松')
  expect(visible.reply.text).not.toContain('青松')
  communityReadable.mockResolvedValue(new Set())
  const delta = await service.checkHistory(owner, { epoch: 0, items: [{ id: input.id, stamp: visible.stamp }] })
  expect(delta.changed).toHaveLength(1)
  expect(delta.changed[0].reply.links).toBeUndefined()
  expect(JSON.stringify(await service.view(owner))).not.toMatch(/青松|room/u)
  expect((await service.execute(owner, input)).text).toContain('无法查看')
  expect(f.model.prepare).toHaveBeenCalledTimes(3)
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toMatch(/青松|room/u)
})
