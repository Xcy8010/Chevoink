import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { cardDecision, type StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { address, command, credit, fixture, origin, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const draw = { kind: 'draw', prompt: '画一片蓝色海面', shape: 'wide' } as const
const search = { kind: 'search', ...address, query: '海上气候' } as const
const source = { title: '海洋', url: 'https://example.com/ocean' }

async function queued() {
  const f = fixture()
  await f.adopt()
  const order = command(search)
  await f.service.execute('a', order)
  const cancel = command({ kind: 'withdraw', deliveryId: order.id })
  const row = (id: string) => f.store.read().entries.get(id)!
  return { ...f, order, cancel, parent: () => row(order.id), child: () => row(cancel.id) }
}

it.each(['pending', 'queued', 'lost'] as const)('keeps an uncertain withdrawal attached after %s without sending again', async mode => {
  const f = await queued()
  if (mode === 'lost') f.studio.withdraw.mockRejectedValueOnce(Error('disconnected'))
  else f.studio.withdraw.mockResolvedValueOnce(mode)
  await f.service.execute('a', f.cancel)
  expect(f.parent().phase).toBe('cancel-pending')
  expect(f.child()).toMatchObject({ phase: 'unknown', withdrawing: f.order.id,
    trace: { error: 'no_receipt', missingReceiptAt: origin } })
  const restarted = f.boot()
  await restarted.status('b', f.cancel.id)
  await restarted.status('a', f.order.id)
  expect(f.studio.inspect).not.toHaveBeenCalled()
  for (const state of ['pending', 'queued'] as const) {
    f.studio.inspect.mockResolvedValueOnce(state)
    await restarted.status('a', f.cancel.id)
    expect(f.parent().phase).toBe('cancel-pending')
    expect(f.child().phase).toBe('unknown')
  }
  f.state.now += 600000
  f.studio.inspect.mockResolvedValue('withdrawn')
  await Promise.all([restarted.status('a', f.cancel.id), f.boot().status('a', f.cancel.id)])
  await restarted.execute('a', f.cancel)
  await f.act({ kind: 'withdraw', deliveryId: f.order.id })
  expect(f.parent()).toMatchObject({ phase: 'done', trace: { taskStatus: 'withdrawn' } })
  expect(f.child()).toMatchObject({ phase: 'done', trace: { effect: 'withdrawn', missingReceiptAt: origin } })
  expect(f.child().trace?.error).toBeUndefined()
  expect(f.studio.inspect.mock.calls.every(([id, delivery]) => id === 'a' && delivery.queueId === f.parent().delivery?.queueId)).toBe(true)
  expect(f.studio.withdraw).toHaveBeenCalledOnce()
  expect(f.studio.send).toHaveBeenCalledOnce()
  expect(f.store.read().charges).toHaveLength(0)
})

it.each(['running', 'approval', 'done', 'changed'] as const)('a withdrawal racing with %s cannot claim success or lose the original result', async state => {
  const f = await queued()
  f.studio.withdraw.mockResolvedValueOnce('attention')
  f.studio.inspect.mockResolvedValueOnce(state)
  f.studio.result.mockResolvedValue({ sources: [source] })
  await f.service.execute('a', f.cancel)
  expect(f.child()).toMatchObject({ phase: 'done', trace: { error: 'conflict' } })
  expect(f.child().trace?.effect).toBeUndefined()
  expect(f.parent().trace?.taskStatus).toBe(state)
  if (state === 'approval') expect(f.parent().approvalId).toBeTruthy()
  if (state === 'running' || state === 'approval') {
    f.studio.inspect.mockResolvedValueOnce('done')
    await f.boot().status('a', f.order.id)
  }
  if (state !== 'changed') {
    expect(f.parent().trace?.resultPublishedAt).toBe(origin)
    expect(f.parent().replySequence).toBeGreaterThan(0)
  }
  expect(f.studio.withdraw).toHaveBeenCalledOnce()
  expect(f.studio.send).toHaveBeenCalledOnce()
})

it.each(['missing', 'new queue', 'new epoch'] as const)('will not read a different target after a %s parent', async state => {
  const f = await queued()
  f.studio.withdraw.mockResolvedValueOnce('pending')
  await f.service.execute('a', f.cancel)
  await f.store.control('a', async tx => {
    const parent = (await tx.entry(f.order.id))!
    if (state === 'missing') delete parent.delivery
    else if (state === 'new queue') parent.delivery!.queueId = randomUUID()
    else parent.epoch++
    await tx.save(parent)
  })
  await f.boot().status('a', f.cancel.id)
  expect(f.studio.inspect).not.toHaveBeenCalled()
  expect(f.child().trace?.error).toBe('no_receipt')
  expect(f.studio.withdraw).toHaveBeenCalledOnce()
})

it.each(['changed', 'used', 'late'] as const)('binds redemption evidence to the same request after %s', async mode => {
  const f = fixture()
  await f.adopt()
  f.state.limit = cardDecision(credit(), origin)
  const originRequest = command(search)
  await f.service.execute('a', originRequest)
  const redeem = command({ kind: 'redeem', offerId: originRequest.id, confirm: '确认使用一张重置卡' })
  if (mode === 'late') f.studio.redeem.mockRejectedValueOnce(Error('disconnected'))
  else f.studio.redeem.mockResolvedValueOnce(mode)
  await f.service.execute('a', redeem)
  const row = () => f.store.read().entries.get(redeem.id)!
  if (mode === 'late') {
    f.state.now += 900000
    await f.boot().status('a', redeem.id)
    expect(row().trace?.error).toBe('no_receipt')
    f.studio.used.mockResolvedValue(true)
    await f.boot().status('a', redeem.id)
    expect(f.studio.used).toHaveBeenCalledWith('a', redeem.id, expect.objectContaining({ cardId: 'fixture-card', usedBy: redeem.id }))
    expect(row().trace?.missingReceiptAt).toBe(origin)
  }
  expect(row().turn.reply.creditsChanged).toBe(mode === 'changed' ? undefined : true)
  expect(row().trace?.error).toBe(mode === 'changed' ? 'conflict' : undefined)
  expect(row().trace?.effect).toBe(mode === 'changed' ? undefined : 'card-used')
  await f.boot().execute('a', redeem)
  expect(f.studio.redeem).toHaveBeenCalledOnce()
  expect(f.studio.send).not.toHaveBeenCalled()
})

it.each(['accepted', 'changed', 'lost'] as const)('never attributes a later task state to a pause (%s)', async mode => {
  const f = fixture()
  const pauseRun = vi.fn<NonNullable<StudioBridge['pauseRun']>>()
  Object.assign(f.studio, { pauseRun })
  if (mode === 'lost') pauseRun.mockRejectedValueOnce(Error('disconnected'))
  else pauseRun.mockResolvedValueOnce({ stopped: mode === 'accepted' })
  await f.adopt()
  queueTools(f, [[discover('studio_task_manage')], [nativeCall('studio_task_manage', { current: true, action: 'pause' })]], '请查看确认卡。')
  const ask = command({ kind: 'chat', text: '先暂停', ...address })
  await f.service.execute('a', ask)
  const accept = command({ kind: 'actionConfirm', offerId: ask.id })
  await f.service.execute('a', accept)
  f.studio.taskState.mockResolvedValue({ target, runId: 'live', state: 'done' })
  await f.boot().status('a', accept.id)
  const trace = f.store.read().entries.get(accept.id)?.trace
  expect(trace?.effect).toBe(mode === 'accepted' ? 'pause-requested' : undefined)
  expect(trace?.error).toBe(mode === 'changed' ? 'conflict' : mode === 'lost' ? 'no_receipt' : undefined)
  expect(trace?.decision?.commit).not.toBe('ok')
  expect(pauseRun).toHaveBeenCalledExactlyOnceWith('a', 'live')
})

it.each(['set', 'changed', 'unavailable'] as const)('records the actual cover assignment (%s)', async mode => {
  const f = fixture()
  await f.adopt()
  const picture = command(draw)
  const choose = command({ kind: 'choose-book', imageId: picture.id })
  const apply = command({ kind: 'apply-cover', novelId: 'book', offerId: choose.id, confirm: '设为作品封面' })
  f.store.gallery.assign.mockResolvedValueOnce(mode)
  for (const request of [picture, choose, apply, apply]) await f.service.execute('a', request)
  const row = f.store.read().entries.get(apply.id)!
  expect(row.trace?.error).toBe(mode === 'set' ? undefined : mode === 'changed' ? 'conflict' : 'unavailable')
  const image = (await f.boot().view('a')).turns.find(t => t.id === picture.id)?.reply.component
  expect(image?.kind).toBe('picture')
  if (image?.kind === 'picture') {
    expect(image.coverClosed).toBe(mode === 'set' ? true : undefined)
    expect(image.applied).toBeUndefined()
  }
  expect(row.trace?.effect).toBe(mode === 'set' ? 'cover-applied' : undefined)
  expect(row.turn.reply.component?.kind).toBe(mode === 'set' ? 'applied' : undefined)
  expect(f.store.gallery.assign).toHaveBeenCalledOnce()
})

it.each(['denied', 'no offer', 'offer'] as const)('does not claim a draw or delegation when blocked (%s)', async mode => {
  const f = fixture()
  await f.adopt()
  if (mode === 'denied') f.studio.access.mockResolvedValue({ text: '需要验证' })
  else f.state.limit = mode === 'offer' ? cardDecision(credit(), origin) : { reply: { text: '需等候' } }
  for (const request of [command(draw), command(search)]) {
    await f.service.execute('a', request)
    const trace = f.store.read().entries.get(request.id)?.trace
    expect(trace?.effect).toBeUndefined()
    if (mode === 'offer') expect(trace?.choice).toBe('preview')
    else expect(trace?.error).toBe(mode === 'denied' ? 'denied' : 'unavailable')
  }
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.pictures.draw).not.toHaveBeenCalled()
})
