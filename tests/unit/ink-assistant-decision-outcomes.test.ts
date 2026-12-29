import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { verificationRequired, type StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { address, command, fixture, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

async function preview() {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'synthetic' })
  queueTools(f, [[nativeCall('account_profile_update', { nickname: '阿夏' })]], '请确认。')
  const chat = command({ kind: 'chat', text: '把我账号昵称改成阿夏。' })
  expect((await f.service.execute('a', chat)).component?.kind).toBe('action')
  return { ...f, offerId: chat.id, click: command({ kind: 'actionConfirm', offerId: chat.id }) }
}

it.each(['cancel', 'confirm'])('keeps one private denial and a separate later %s on the same card', async next => {
  const f = await preview()
  const before = f.store.read()
  f.studio.access.mockResolvedValueOnce({ text: verificationRequired })
  const reply = await f.service.execute('a', f.click)
  expect(reply).toEqual({ text: verificationRequired })
  expect(await f.boot().execute('a', f.click)).toEqual(reply)
  const clash = command({ kind: 'actionCancel', offerId: f.offerId }, 0, f.click.id)
  expect(await f.service.execute('a', clash)).not.toEqual(reply)
  const { account, entries, charges, issued } = f.store.read()
  expect(account).toEqual(before.account)
  expect(charges).toEqual(before.charges)
  expect(issued).toEqual(before.issued)
  expect(entries.get(f.offerId)).toEqual(before.entries.get(f.offerId))
  const event = entries.get(f.click.id)!
  expect(event).toMatchObject({ hidden: true, noArchive: true, trace: { error: 'denied',
    decision: { state: 'denied', originId: f.offerId, offerId: f.offerId, index: 0 } } })
  expect(event.turn).toEqual({ id: f.click.id, at: event.turn.at, reply: { text: '' } })
  expect(JSON.stringify(event)).not.toMatch(/阿夏|验证手机号|clientTicket|readTools|dependencies/u)
  expect((await f.view()).turns.some(turn => turn.id === f.click.id)).toBe(false)
  const command2 = command({ kind: next === 'cancel' ? 'actionCancel' : 'actionConfirm', offerId: f.offerId })
  f.studio.account.mockResolvedValueOnce({ facts: {}, changed: 'profile' })
  await f.service.execute('a', command2)
  expect(await f.service.execute('a', f.click)).toEqual(reply)
  const after = f.store.read()
  expect(after.entries.get(command2.id)?.trace?.decision?.state).toBe(next === 'cancel' ? 'cancelled' : 'confirmed')
  expect(after.entries.get(f.offerId)?.actionConsumedBy).toBe(command2.id)
  expect(after.charges).toEqual(charges)
  expect(f.studio.account).toHaveBeenCalledTimes(next === 'cancel' ? 1 : 2)
})

it.each(['expired','bad deadline','wrong step','wrong owner','wrong epoch','wrong origin','no read','stale and unreadable','wrong label'])(
  'refuses to associate a denial without trustworthy card evidence (%s)', async mode => {
    const f = await preview()
    if (mode === 'expired') f.state.now += 300_000
    if (mode === 'no read' || mode === 'stale and unreadable') f.studio.accountAllowed.mockResolvedValue(false)
    await f.store.locked('a', async tx => {
      const row = (await tx.entry(f.offerId))!
      const offer = row.actionOffer!
      if (offer.action.kind !== 'publicProfile') throw Error('missing profile preview')
      if (mode === 'bad deadline') offer.deadline--
      if (mode === 'wrong step') offer.traceIndex = 1
      if (mode === 'wrong owner') offer.action.owner = 'other'
      if (mode === 'wrong epoch') row.epoch++
      if (mode === 'stale and unreadable') tx.account.version++
      if (mode === 'wrong origin') offer.action.origin = randomUUID()
      if (mode === 'wrong label') offer.label = 'changed'
      await tx.save(row)
    })
    f.studio.access.mockResolvedValue({ text: verificationRequired })
    await f.service.execute('a', f.click)
    expect(f.store.read().entries.has(f.click.id)).toBe(false)
    expect(f.store.read().entries.get(f.offerId)?.actionConsumedBy).toBeUndefined()
    expect(f.studio.account).toHaveBeenCalledOnce()
  })

it('does not turn a pending subscription or missing receipt into a denial, but records a changed target', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { current: true })]], '请确认。')
  const chat = command({ kind: 'chat', text: '请接手当前会话整理大纲', ...address })
  expect((await f.service.execute('a', chat)).component?.kind).toBe('action')
  const click = command({ kind: 'actionConfirm', offerId: chat.id })
  f.state.plan = null
  await f.service.execute('a', click)
  expect(f.store.read().entries.has(click.id)).toBe(false)
  f.state.plan = 'plus'
  f.studio.target.mockResolvedValue({ ...target, title: '已经改名' })
  await f.service.execute('a', click)
  expect(f.store.read().entries.get(click.id)?.trace).toMatchObject({ decision: { state: 'denied', originId: chat.id }, error: 'conflict' })
  expect(f.studio.send).not.toHaveBeenCalled()
})

it.each(['studioCancel', 'studioConfirm'] as const)('records %s without reporting a successful handoff', async kind => {
  const f = fixture()
  const catalog = vi.fn<NonNullable<StudioBridge['catalog']>>().mockResolvedValue([
    { name: 'chapter_merge', title: '合并章节', read: false, approval: true },
  ])
  Object.assign(f.studio, { catalog })
  await f.adopt()
  queueTools(f, [[nativeCall('ink_studio', { action: 'prepare', keyword: 'chapter_merge', current: true })]], '可以交给写作助手处理。')
  const chat = command({ kind: 'chat', text: '请写作助手合并两个小节。', ...address })
  expect((await f.service.execute('a', chat)).component?.kind).toBe('studio')
  catalog.mockResolvedValue([])
  const click = command({ kind, offerId: chat.id })
  await f.service.execute('a', click)
  expect(f.store.read().entries.get(click.id)?.trace).toMatchObject(kind === 'studioCancel'
    ? { choice: 'cancelled' } : { error: 'conflict' })
  expect(f.studio.send).not.toHaveBeenCalled()
})

it.each(['profileAvatarConfirm','communitySendConfirm','draftBook','global-memory','authorModelConfirm'] as const)(
  'marks invalid private %s clicks with a structural conflict, never a business success', async kind => {
    const f = fixture()
    await f.adopt()
    const offerId = randomUUID()
    const click = command(kind === 'draftBook' ? { kind, offerId, accept: true }
      : kind === 'global-memory' ? { kind, offerId, id: randomUUID(), accept: true } : { kind, offerId })
    await f.service.execute('a', click)
    expect(f.store.read().entries.get(click.id)?.trace).toMatchObject({ error: 'conflict', replySource: 'system' })
    expect(f.post).not.toHaveBeenCalled()
  })
