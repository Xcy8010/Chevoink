import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { applyAccountSettings } from '../../api/lib/ink-assistant/account-settings.js'
import { modelReply } from '../../api/lib/ink-assistant/model.js'
import { queuePayload, studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { address, command, fixture, origin, receipt, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

// Script the provider, not the decision, journal, projection or inbox.
const nickname = () => nativeCall('account_profile_update', { nickname: '阿夏' })
const confirm = (offerId: string) => command({ kind: 'actionConfirm', offerId })
const delegate = () => command({ kind: 'delegate', ...address, text: '核对章节' })
async function publicPreview() {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: new Date(origin).toISOString() })
  queueTools(f, [[nickname()]], '请确认。')
  const input = command({ kind: 'chat', text: '把我账号昵称改成阿夏。' })
  expect((await f.service.execute('a', input)).component?.kind).toBe('action')
  return { f, id: input.id }
}

it('links a prior-turn public nickname approval to one verified write and preserves its trace across restarts', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt('公开账号昵称可以选星野或阿夏。'))
  await f.say('我的公开账号昵称选哪个比较好？')
  const before = { nickname: '旧昵称', bio: null, updatedAt: new Date(origin), bannedAt: null }
  let current = before
  const updateMany = vi.fn(async ({ data }: { data: { nickname: string } }) => {
    current = { ...current, nickname: data.nickname, updatedAt: new Date(origin + 1) }
    return { count: 1 }
  })
  const db = { user: { findUnique: vi.fn(async () => current), findFirst: vi.fn(async () => null), updateMany },
    $queryRaw: vi.fn(async () => [{ tool_rules: [] }]), $executeRaw: vi.fn() } as unknown as Prisma.TransactionClient
  f.studio.account.mockImplementation(async (owner, intent) => {
    if (!('settings' in intent)) throw Error('unexpected account intent')
    return applyAccountSettings(db, owner, intent.settings)
  })
  queueTools(f, [[nickname()]], '请确认。')
  const chat = command({ kind: 'chat', text: '对，就是第二个阿夏。把我的公开账号昵称改成阿夏。' })
  const offered = await f.service.execute('a', chat)
  expect(offered.component?.kind).toBe('action')
  expect(updateMany).not.toHaveBeenCalled()
  const request = confirm(chat.id)
  const first = await f.service.execute('a', request)
  expect(first.settingsChanged).toBe('profile')
  expect(await f.boot().execute('a', request)).toEqual(first)
  await f.service.execute('a', confirm(chat.id))
  const { entries, account } = f.store.read()
  const consumer = entries.get(request.id)!
  expect(consumer.trace?.decision).toEqual({ originId: chat.id, offerId: chat.id, index: 0, state: 'confirmed', commit: 'ok' })
  expect(consumer.tools).toBeUndefined()
  expect(entries.get(chat.id)?.tools?.steps[0]).toMatchObject({ name: 'account_profile_update', state: 'pending', commit: 'ok' })
  expect([...entries.values()].filter(row => row.trace?.decision)).toHaveLength(1)
  expect(updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 'a', bannedAt: null, updatedAt: before.updatedAt }, data: { nickname: '阿夏' } })
  expect(current.nickname).toBe('阿夏')
  expect(f.studio.account).toHaveBeenCalledTimes(2) // preview + single verified commit
  expect(account.profile?.name).toBe('小墨') // public nickname is not the companion name
  expect(account.syncReceipt?.request).not.toBe(request.id)
  expect(consumer.trace?.appliedAt).toBeUndefined()
  expect(consumer.trace?.applyFailedAt).toBeUndefined()
  expect(JSON.stringify(consumer.trace)).not.toMatch(/阿夏|旧昵称/u)
})

it('binds a directly chosen low-risk companion name to the real profile sync receipt, without inventing a confirmation trace', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt('可以选星野，或者Nova。'))
  await f.say('你觉得换个什么名字好？')
  const text = '对，就是第二个。'
  queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova', source: text })]], '好，那以后就叫我Nova。')
  const chat = command({ kind: 'chat', text })
  const first = await f.service.execute('a', chat)
  expect(first.component).toBeUndefined()
  expect(await f.boot().execute('a', chat)).toEqual(first)
  const { entries, account } = f.store.read()
  const row = entries.get(chat.id)!
  expect(row.trace?.decision).toBeUndefined()
  expect(row.tools?.steps[0]).toMatchObject({ name: 'assistant_profile_update', state: 'ok', commit: 'ok', profileFields: ['name'] })
  expect([...entries.values()].filter(item => item.trace?.decision)).toHaveLength(0)
  expect(account.profile?.name).toBe('Nova')
  expect(account.syncReceipt).toMatchObject({ version: row.version, request: chat.id, profile: expect.any(String) })
  expect(row.trace?.appliedAt).toBeUndefined()
  expect(row.trace?.applyFailedAt).toBeUndefined()
  expect(f.review).not.toHaveBeenCalled()
  expect(f.studio.account).not.toHaveBeenCalled()
  expect(JSON.stringify(row.trace)).not.toContain('Nova')
})
it('uses the visible late card, never an earlier hidden copy, and records cancellation without committing', async () => {
  const f = fixture()
  await f.adopt()
  const chat = command({ kind: 'chat', text: '把我账号昵称改成阿夏。' })
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'version' })
  queueTools(f, [[nickname()]])
  f.post.mockImplementationOnce(async () => {
    await f.boot().execute('a', delegate())
    return receipt('请确认。')
  })
  await f.service.execute('a', chat)
  const tail = f.store.read().entries.get(chat.id)!.answeredBy!
  expect(tail).toBeTruthy()
  const wrong = confirm(chat.id)
  await f.service.execute('a', wrong)
  const cancel = command({ kind: 'actionCancel', offerId: tail })
  await f.service.execute('a', cancel)
  const { entries } = f.store.read()
  expect(entries.has(wrong.id)).toBe(false)
  expect(entries.get(cancel.id)?.trace?.decision).toEqual({ originId: chat.id, offerId: tail, index: 0, state: 'cancelled' })
  expect(entries.get(chat.id)?.actionConsumedBy).toBe(cancel.id)
  expect(entries.get(chat.id)?.tools?.steps[0].commit).toBeUndefined()
  expect(f.studio.account).toHaveBeenCalledOnce()
})

it('binds a second card to its actual model step without consuming the first or adding tool executions', async () => {
  const f = fixture()
  await f.adopt()
  const chat = command({ kind: 'chat', ...address, text: '请接手当前会话整理大纲，顺便把我账号昵称改成阿夏。' })
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'revision' })
    .mockResolvedValueOnce({ facts: {}, changed: 'profile' })
  queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', {
    current: true, instruction: '请接手当前会话整理大纲',
  })], [nickname()]], '请确认。')
  await f.service.execute('a', chat)
  const child = [...f.store.read().entries.values()].find(row => row.actionSource === chat.id)!
  expect(child?.actionOffer?.action.kind).toBe('publicProfile')
  const input = confirm(child.turn.id)
  await f.service.execute('a', input)
  const { entries } = f.store.read()
  expect(entries.get(input.id)?.trace?.decision).toEqual({
    originId: chat.id, offerId: child.turn.id, index: 2, state: 'confirmed', commit: 'ok',
  })
  expect(entries.get(chat.id)?.tools?.steps).toHaveLength(3)
  expect(entries.get(chat.id)?.actionConsumedBy).toBeUndefined()
  expect(entries.get(input.id)?.tools).toBeUndefined()
  expect(entries.get(child.turn.id)?.actionConsumedBy).toBe(input.id)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect((await f.view()).profileTicket).toBeUndefined()
})

it.each(['expired', 'denied', 'other owner', 'foreign card', 'mismatched origin'])('does not invent a decision for %s', async mode => {
  const { f, id } = await publicPreview()
  if (mode === 'expired') f.state.now += 300001
  if (mode === 'denied') f.studio.accountAllowed.mockResolvedValue(false)
  if (mode === 'other owner') await f.adopt('b')
  if (mode === 'mismatched origin') await f.store.locked('a', async tx => {
    const row = (await tx.entry(id))!
    const effect = row.actionOffer!.action
    if (effect.kind !== 'publicProfile') throw Error('wrong card')
    effect.origin = randomUUID()
    await tx.save(row)
  })
  const request = confirm(mode === 'foreign card' ? randomUUID() : id)
  const owner = mode === 'other owner' ? 'b' : 'a'
  await f.service.execute(owner, request)
  expect(f.store.read(owner).entries.has(request.id)).toBe(false)
  expect(f.store.read().entries.get(id)?.actionConsumedBy).toBeUndefined()
  expect(f.studio.account).toHaveBeenCalledOnce()
})

it.each(['unchanged', 'failed'] as const)('distinguishes an unchanged value from an actual stale revision (%s)', async outcome => {
  const { f, id } = await publicPreview()
  const user = { findUnique: vi.fn().mockResolvedValue({ nickname: '阿夏', updatedAt: new Date(origin + Number(outcome === 'failed')) }),
    updateMany: vi.fn() }
  const db = { user, $queryRaw: vi.fn(async () => [{ tool_rules: [] }]) } as unknown as Prisma.TransactionClient
  f.studio.account.mockImplementationOnce(async (owner, intent) => {
    if (!('settings' in intent)) throw Error('unexpected account intent')
    return applyAccountSettings(db, owner, intent.settings)
  })
  const input = confirm(id)
  const reply = await f.service.execute('a', input)
  expect(user.updateMany).not.toHaveBeenCalled()
  expect(reply.settingsChanged).toBeUndefined()
  expect(f.store.read().entries.get(input.id)?.trace?.decision).toEqual({
    state: 'confirmed', index: 0, originId: id, offerId: id, commit: outcome,
  })
  expect(f.store.read().entries.get(id)?.tools?.steps[0].commit).toBeUndefined()
})

it('retains no consumer or commit on rollback, and no binding when a legacy step index is missing', async () => {
  const { f, id } = await publicPreview()
  const input = confirm(id)
  f.studio.account.mockRejectedValueOnce(Error('fixture rollback'))
  await expect(f.service.execute('a', input)).rejects.toThrow('fixture rollback')
  expect(f.store.read().entries.has(input.id)).toBe(false)
  expect(f.store.read().entries.get(id)?.actionConsumedBy).toBeUndefined()
  await f.store.locked('a', async tx => {
    const row = (await tx.entry(id))!
    delete row.actionOffer!.traceIndex
    await tx.save(row)
  })
  const cancel = command({ kind: 'actionCancel', offerId: id })
  await f.service.execute('a', cancel)
  expect(f.store.read().entries.get(cancel.id)?.trace?.decision).toBeUndefined()
  expect(f.store.read().entries.get(id)?.actionConsumedBy).toBe(cancel.id)
})

it.each(['model', 'mixed', 'tool_receipt', 'system'] as const)('records the final public reply source as %s', async source => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '你以后叫Nova吧' })
  f.identity({ assistant_name: 'Nova' })
  queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova' })]])
  const answer = source === 'model' ? '以后听你叫 Nova，我就应。'
    : source === 'mixed' ? '好，已经帮你把名字改成 Nova 了。以后听你叫 Nova，我就应。' : ''
  f.post.mockResolvedValueOnce(modelReply({ id: 'isolated', usage: { prompt_tokens: 17, completion_tokens: 21 },
    choices: [{ message: { content: answer }, finish_reason: source === 'system' ? 'length' : 'stop' }] }, false))
  const reply = await f.service.execute('a', input)
  const row = f.store.read().entries.get(input.id)!
  expect(row.trace?.replySource).toBe(source)
  expect(row.accepted).toBeUndefined()
  expect(JSON.stringify(row.trace)).not.toMatch(/Nova|我的名字|没生成|听你叫/)
  expect((await f.view()).turns.find(t => t.id === input.id)?.reply.text).toBe(reply.text)
  if (source === 'model') expect(reply.text).toBe(answer)
  if (source === 'mixed') {
    expect(reply.text).toContain('以后听你叫 Nova，我就应。')
    expect(reply.text).not.toContain('帮你把名字')
  }
  if (source === 'tool_receipt') expect(reply.text).toContain('Nova')
  if (source === 'system') expect(reply.delivery).toBe('unanswered')
})

it.each(['failed', 'paused'] as const)('preserves %s from the owned Studio run while the task card stays attention', async status => {
  const f = fixture()
  await f.adopt()
  const input = delegate()
  await f.service.execute('a', input)
  const delivery = f.store.read().entries.get(input.id)!.delivery!
  const payload = { ...queuePayload(delivery), inkOrigin: { name: delivery.sender, version: 1 } }
  const findFirst = vi.fn(async () => ({ status }))
  const studio = studioBridge({
    agentSession: { findFirst: async () => ({ id: target.sessionId, title: target.title, novelId: target.novelId,
      novel: { title: target.novelTitle } }) },
    agentQueuedRequest: { findFirst: async () => ({ sessionId: target.sessionId, runId: 'run', revision: 1, payload }) },
    agentRun: { findFirst },
  } as unknown as PrismaClient)
  f.studio.inspect.mockImplementation(studio.inspect)
  const result = await f.service.status('a', input.id)
  expect(result.component).toMatchObject({ kind: 'task', status: 'attention' })
  expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'a', ...address, id: 'run' }) }))
  const row = f.store.read().entries.get(input.id)!
  expect(row.trace?.taskStatus).toBe(status)
  expect(row.trace?.resultPublishedAt).toBeUndefined()
  expect(f.studio.send).toHaveBeenCalledOnce()
})

it.each(['held', 'question', 'approval', 'attention', 'changed'] as const)('preserves %s separately from public task status', async state => {
  const f = fixture()
  await f.adopt()
  const input = delegate()
  f.state.status = state
  await f.service.execute('a', input)
  const row = f.store.read().entries.get(input.id)!
  expect(row.trace?.taskStatus).toBe(state)
  expect(row.trace?.resultPublishedAt).toBeUndefined()
  expect(row.turn.reply.component).toMatchObject({ kind: 'task', status: 'attention' })
  expect(row.phase).toBe(state === 'question' || state === 'approval' ? 'queued' : 'done')
})

it.each(['cover', 'search', 'delegate'] as const)('requires an actual %s result, separate from a done card or notification', async mode => {
  const f = fixture()
  await f.adopt()
  const input = mode === 'cover' ? command({ kind: 'cover', ...address, brief: '灯塔' })
    : mode === 'search' ? command({ kind: 'search', ...address, query: '潮汐' }) : delegate()
  f.state.status = 'done'
  f.studio.result.mockResolvedValue({ summary: mode === 'delegate' ? ' ' : '处理结束', covers: [], sources: [] })
  await f.service.execute('a', input)
  const row = f.store.read().entries.get(input.id)!
  expect(row.trace?.taskStatus).toBe('done')
  expect(row.trace?.resultPublishedAt).toBeUndefined()
  if (mode === 'delegate') expect(row.notification).toBe('result')
})

it('publishes a late result on its visible tail only once, independent of a delivery ACK', async () => {
  const f = fixture()
  await f.adopt()
  const work = delegate()
  await f.service.execute('a', work)
  await f.say('我还有哪些提醒？')
  f.state.now += 1300
  f.state.status = 'done'
  f.studio.result.mockResolvedValue({ summary: '已核对第六章。' })
  await f.service.status('a', work.id)
  f.state.now += 10
  await f.boot().status('a', work.id)
  const { entries } = f.store.read()
  const row = entries.get(work.id)!
  expect(row.trace).toMatchObject({ taskStatus: 'done', resultPublishedAt: origin + 1300 })
  expect(row.trace?.receivedAt).toBeUndefined()
  expect(JSON.stringify(row.trace)).not.toContain('第六章')
  const tail = entries.get(row.answeredBy!)!
  expect(tail.replySequence).toBe(row.replySequence)
  expect(tail.turn.resultOf).toBe(work.id)
  expect(tail.trace).toBeUndefined()
  const page = await f.view()
  expect(page.turns.at(-1)?.reply.component).toMatchObject({ kind: 'task', result: { summary: '已核对第六章。' } })
  expect(JSON.stringify(page)).not.toMatch(/taskStatus|resultPublishedAt|replySource/)
  expect(f.studio.send).toHaveBeenCalledOnce()
})
