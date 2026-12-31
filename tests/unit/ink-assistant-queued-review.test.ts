import { it, expect, vi } from 'vitest'
import { fixture, origin, receipt } from './ink-assistant.fixture.js'

const save = { reason: 'revision', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 } as const

async function arrange() {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
  f.state.now += 1000
  f.post.mockClear()
  const before = await f.view()
  await f.service.queueObservation('a', { ...save, savedAt: f.state.now })
  expect(await f.view()).toEqual(before)
  return f
}

it('resumes the latest quiet save across restarts without a foreground turn or duplicate inference', async () => {
  const f = await arrange()
  const claim = vi.fn()
  const row = f.store.read().account.queuedObservation!
  expect(row.signal).toEqual({ ...save, savedAt: f.state.now })
  await f.boot().queueObservation('a', save)
  expect(f.store.read().account.queuedObservation?.id).toBe(row.id)
  f.state.now += 44000
  await f.boot().due(claim)
  expect(claim).not.toHaveBeenCalled()
  f.state.now += 1000
  await Promise.all([f.boot().due(claim), f.boot().due(claim)])
  const lease = claim.mock.calls[0][1]
  expect(claim).toHaveBeenCalledExactlyOnceWith('a', lease)
  f.post.mockResolvedValueOnce(receipt('null'))
  await Promise.all([f.boot().runObservation('a', lease), f.boot().runObservation('a', lease)])
  expect(f.post).toHaveBeenCalledOnce()
  expect(f.store.read().account.queuedObservation).toBeUndefined()
  expect((await f.view()).turns.some(turn => turn.pending)).toBe(false)
})

it('does not buy the same evidence again after cooldown but accepts changed prose', async () => {
  const f = await arrange()
  const watch = { ...save, reason: 'watched' as const }
  f.post.mockResolvedValue(receipt('null'))
  await f.service.observe('a', { ...watch, savedAt: f.state.now })
  expect(f.post).toHaveBeenCalledOnce()
  f.state.now += 7 * 3600000
  await f.boot().observe('a', { ...watch, savedAt: f.state.now })
  expect(f.post).toHaveBeenCalledOnce()
  f.state.now += 2000
  f.studio.chapter.mockResolvedValue({ title: '第二章', text: '塔门开了。圆窗却亮着一束灯光。' })
  await f.boot().observe('a', { ...watch, savedAt: f.state.now })
  expect(f.post).toHaveBeenCalledTimes(2)
})

it('rejects the old worker after replacement, cancellation or expiry', async () => {
  const f = await arrange()
  const id = f.store.read().account.queuedObservation!.id
  f.state.now += 47000
  const prior = vi.fn()
  await f.boot().due(prior)
  await f.boot().queueObservation('a', { ...save, savedAt: f.state.now })
  await f.boot().runObservation('a', prior.mock.calls[0][1])
  expect(f.post).not.toHaveBeenCalled()
  expect(f.store.read().account.queuedObservation?.id).not.toBe(id)
  f.state.now += 1800001
  const claim = vi.fn()
  await f.boot().due(claim)
  expect(claim).not.toHaveBeenCalled()
  expect(f.store.read().account.queuedObservation).toBeUndefined()
})

it('never resurrects a cancelled watch after a worker lease was issued', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.service.due(claim)
  const a = f.store.read().account
  await f.act({ kind: 'cancel', agreementId: a.agreements[0].id, version: a.version })
  await f.boot().runObservation('a', claim.mock.calls[0][1])
  expect(f.post).not.toHaveBeenCalled()
  expect(f.store.read().account.queuedObservation).toBeUndefined()
})

it('fences a stale worker and yields to an active foreground request', async () => {
  const f = await arrange()
  const attempts = vi.fn()
  f.state.now += 46000
  await f.boot().due(attempts)
  const first = attempts.mock.calls[0][1]
  const release = Promise.withResolvers<ReturnType<typeof receipt>>()
  const started = Promise.withResolvers<void>()
  f.post.mockImplementationOnce(async () => { started.resolve(); return release.promise })
  const chat = f.say('聊聊故事吧')
  try {
    await started.promise
    f.state.now += 61000
    await f.boot().due(attempts)
    expect(attempts).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledOnce()
  } finally {
    release.resolve(receipt('来聊聊灯塔吧。'))
    await chat
  }
  f.state.now += 61000
  await f.boot().due(attempts)
  expect(attempts).toHaveBeenCalledTimes(2)
  await f.boot().runObservation('a', first)
  expect(f.post).toHaveBeenCalledOnce()
  f.post.mockResolvedValueOnce(receipt('null'))
  await f.boot().runObservation('a', attempts.mock.calls[1][1])
  expect(f.post).toHaveBeenCalledTimes(2)
})

it('does not hold the owner lock while the chapter source is suspended', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.boot().due(claim)
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<null>()
  f.studio.chapter.mockImplementationOnce(async () => { started.resolve(); return resume.promise })
  const held = f.boot().runObservation('a', claim.mock.calls[0][1])
  try {
    await started.promise
    f.post.mockResolvedValueOnce(receipt('我们先说船长。'))
    expect(await f.say('换个话题吧')).toMatchObject({ text: '我们先说船长。' })
  } finally {
    resume.resolve(null)
    await held
  }
  expect(f.post).toHaveBeenCalledOnce()
  expect(f.store.read().account.queuedObservation).toBeUndefined()
})

it('does not send stale text when a source changes between planning and dispatch', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.boot().due(claim)
  f.studio.chapter.mockResolvedValueOnce({ title: '旧版', text: '塔里的一束微光落在来人手上。' })
  await f.boot().runObservation('a', claim.mock.calls[0][1])
  expect(f.post).not.toHaveBeenCalled()
  expect(f.store.read().account.platform.budget.hold).toBeFalsy()
})

it('rejects revoked access under the dispatch lock without imposing a six-hour cooldown', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.boot().due(claim)
  f.studio.chapterCurrent.mockResolvedValueOnce(false)
  await f.boot().runObservation('a', claim.mock.calls[0][1])
  expect(f.post).not.toHaveBeenCalled()
  expect(f.store.read().account.observedAt).toBeUndefined()
  await f.boot().queueObservation('a', { ...save, savedAt: f.state.now })
  expect(f.store.read().account.queuedObservation).toBeDefined()
})

it('does not issue leases without a free worker', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.boot().due(claim, () => false)
  expect(claim).not.toHaveBeenCalled()
  expect(f.store.read().account.queuedObservation?.lease).toBeUndefined()
  f.state.now += 60000
  await f.boot().due(claim)
  expect(claim).toHaveBeenCalledOnce()
})

it('allows chat during reply verification and drops a finding already delivered there', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.boot().due(claim)
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const text = '圆窗却亮着一束灯光。'
  const note = '还有人留在塔里吗？'
  f.studio.chapter.mockResolvedValueOnce({ title: '第二章', text }).mockResolvedValueOnce({ title: '第二章', text })
    .mockImplementationOnce(async () => { started.resolve(); await resume.promise; return { title: '第二章', text } })
  f.post.mockResolvedValueOnce(receipt(JSON.stringify({ quote: text, note })))
  const held = f.boot().runObservation('a', claim.mock.calls[0][1])
  try {
    await Promise.race([started.promise, held.then(() => { throw Error('missing verification') })])
    f.post.mockResolvedValueOnce(receipt(note))
    expect(await f.say('这段有什么矛盾？')).toMatchObject({ text: note })
  } finally {
    resume.resolve()
    await held
  }
  expect((await f.view()).turns.filter(turn => turn.reply.text.includes(note))).toHaveLength(1)
})

it('settles an already paid observation even if the final source is unavailable', async () => {
  const f = await arrange()
  f.state.now += 46000
  const claim = vi.fn()
  await f.boot().due(claim)
  const text = '塔楼的灯亮了一夜。'
  f.studio.chapter.mockResolvedValueOnce({ title: '第二章', text }).mockResolvedValueOnce({ title: '第二章', text })
    .mockRejectedValueOnce(Error('unavailable'))
  f.post.mockResolvedValueOnce(receipt(JSON.stringify({ quote: text, note: '是谁点的灯？' })))
  const before = f.store.read().charges.length
  await f.boot().runObservation('a', claim.mock.calls[0][1])
  expect(f.store.read().charges).toHaveLength(before + 1)
  expect(f.store.read().account.platform.budget.hold).toBeFalsy()
  expect(f.store.read().account.platform.proof).toBeUndefined()
  expect((await f.view()).turns.some(t => t.reply.text.includes('是谁点的灯'))).toBe(false)
})
