import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma, databaseUrlWithUtcSession } from '../../api/lib/prisma.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { queue } from '../unit/ink-assistant-personal.fixture.js'
import { command, fixture, iso, origin, receipt } from '../unit/ink-assistant.fixture.js'

const owner = randomUUID()
const peer = new PrismaClient({ datasourceUrl: databaseUrlWithUtcSession(process.env.DATABASE_URL) })

beforeAll(async () => {
  await Promise.all([peer.$connect(), prisma.user.create({ data: { id: owner, nickname: 'ink-' + owner.slice(0, 8), passwordHash: 'test-only' } })])
})

afterAll(async () => {
  await peer.$disconnect()
  await prisma.user.deleteMany({ where: { id: owner } })
})

it('keeps cloud work silent across PostgreSQL connections and publishes once after a restart', async ({ onTestFailed }) => {
  let phase = 'prepare'
  onTestFailed(() => console.error('cloud review phase:', phase))
  const f = fixture()
  const events = vi.fn()
  const store = postgresInkStore(prisma, events)
  const primary = createInkService({ ...f, store, now: () => f.state.now })
  const restart = () => createInkService({ ...f, store: postgresInkStore(peer, events), now: () => f.state.now })
  const signal = { novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0, reason: 'watched' as const }
  const pending = Promise.withResolvers<ReturnType<typeof receipt>>()
  const started = Promise.withResolvers<void>()
  f.studio.hasBook.mockImplementation(async (id, novel) => id === owner && novel === 'book')
  const access = await f.studio.readable('a', { books: new Set(), chapters: new Set(), sessions: new Set() })
  f.studio.readable.mockResolvedValue(access)
  await primary.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
  await primary.execute(owner, command({ kind: 'watch', text: '灯塔', novelId: 'book' }))
  await store.control(owner, async tx => { tx.account.quietOnce = { start: origin, end: origin + 30000 } })
  f.post.mockClear()
  events.mockClear()
  f.post.mockImplementationOnce(async () => { started.resolve(); return pending.promise })
  phase = 'background dispatch'
  const run = primary.observe(owner, signal)
  try {
    await Promise.race([started.promise, run.then(() => { throw Error('observation did not dispatch') })])
    phase = 'foreground chat'
    expect(events).not.toHaveBeenCalled()
    f.post.mockResolvedValueOnce(receipt('可以，先说船长。'))
    const turn = command({ kind: 'chat', text: '先讲讲船长吧。' })
    expect(await restart().execute(owner, turn)).toMatchObject({ text: '可以，先说船长。' })
    expect((await primary.view(owner)).turns.at(-1)?.id).toBe(turn.id)
    phase = 'deduplication'
    expect(await restart().observe(owner, signal)).toBeNull()
    events.mockClear()
  } finally {
    pending.resolve(receipt(JSON.stringify({ quote: '圆窗却亮着一束灯光。', note: '塔里还有人吗？', watch: 1 })))
    await run
  }
  phase = 'deferred delivery'
  expect(events).not.toHaveBeenCalled()
  expect(await store.due(origin, 50)).not.toContain(owner)
  f.state.now += 61000
  expect(await store.due(f.state.now, 50)).toContain(owner)
  const arrivals = (await Promise.all([primary.due(), restart().due()])).flat().filter(item => item.owner === owner)
  expect(arrivals).toHaveLength(1)
  expect(events).toHaveBeenCalledExactlyOnceWith(owner)
  expect((await restart().view(owner)).turns.at(-1)).toMatchObject({ id: arrivals[0].turnId, reply: { text: '塔里还有人吗？' } })
  expect(await store.due(f.state.now, 50)).not.toContain(owner)
  expect(f.post).toHaveBeenCalledTimes(2)
})


it('persists an identifier only and leases a new save once across PostgreSQL consumers', async () => {
  const f = fixture()
  const events = vi.fn()
  const boot = (db: PrismaClient) => createInkService({ ...f, store: postgresInkStore(db, events), now: () => f.state.now })
  const id = randomUUID()
  await prisma.user.create({ data: { id, nickname: 'ink-' + id.slice(0, 8), passwordHash: 'test-only' } })
  try {
    f.studio.hasBook.mockImplementation(async (user, novel) => user === id && novel === 'book')
    f.studio.readable.mockResolvedValue(await f.studio.readable('a', { books: new Set(), chapters: new Set(), sessions: new Set() }))
    await boot(prisma).execute(id, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    await boot(prisma).execute(id, command({ kind: 'watch', text: '灯塔', novelId: 'book' }))
    events.mockClear()
    f.post.mockClear()
    f.state.now += 1000
    const saved = { novelId: 'book', chapterId: 'chapter-2', savedAt: f.state.now, epoch: 0, reason: 'revision' as const }
    await boot(prisma).queueObservation(id, saved)
    expect(await postgresInkStore(peer).control(id, async tx => tx.account.queuedObservation?.signal)).toEqual(saved)
    const leases: string[] = []
    const schedule = (user: string, lease: string) => { if (user === id) leases.push(lease) }
    f.state.now += 46000
    await Promise.all([boot(prisma).due(schedule), boot(peer).due(schedule)])
    expect(leases).toHaveLength(1)
    f.post.mockResolvedValueOnce(receipt('null'))
    await Promise.all([boot(prisma).runObservation(id, leases[0]), boot(peer).runObservation(id, leases[0])])
    expect(f.post).toHaveBeenCalledOnce()
    expect(events).not.toHaveBeenCalled()
    expect(await postgresInkStore(peer).control(id, async tx => tx.account.queuedObservation)).toBeUndefined()
  } finally {
    await prisma.user.deleteMany({ where: { id } })
  }
})

it('seals the draft across connections, retries a transient failure and commits one private delivery', async () => {
  const f = fixture()
  const id = randomUUID()
  const events = vi.fn()
  const boot = (db: PrismaClient) => createInkService({ ...f, store: postgresInkStore(db, events), now: () => f.state.now })
  const source = '请为我准备一封三十分钟后才可以拆开的信。'
  const body = '愿下一次潮水带来你今天落笔时的勇气。'
  await prisma.user.create({ data: { id, nickname: 'ink-' + id.slice(0, 8), passwordHash: 'test-only' } })
  try {
    await boot(prisma).execute(id, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    queue(f, 'assistant_letter_prepare', { source, body, instant: iso(1800000), zone: 'UTC' })
    const chat = command({ kind: 'chat', text: source })
    await boot(prisma).execute(id, chat)
    expect(JSON.stringify(await boot(peer).view(id))).not.toContain(body)
    f.post.mockClear()
    await boot(peer).execute(id, command({ kind: 'actionConfirm', offerId: chat.id }))
    const store = postgresInkStore(prisma)
    expect(await store.due(origin + 1799999, 50)).not.toContain(id)
    expect(await store.due(origin + 1800000, 50)).toContain(id)
    events.mockClear()
    f.state.now += 1800000
    f.studio.assertBackgroundAllowed.mockRejectedValueOnce(Error('timeout'))
    await boot(prisma).due()
    expect(await store.due(f.state.now, 50)).not.toContain(id)
    expect(events).not.toHaveBeenCalled()
    f.state.now += 60000
    const arrivals = (await Promise.all([boot(prisma).due(), boot(peer).due()])).flat()
    expect(arrivals.filter(row => row.owner === id)).toHaveLength(1)
    expect(events).toHaveBeenCalledExactlyOnceWith(id)
    expect((await boot(peer).view(id)).turns.filter(row => row.reply.text === body)).toHaveLength(1)
    expect(await store.control(id, async tx => (await tx.entry(chat.id))?.preparedLetter)).toBeUndefined()
    expect(await store.due(f.state.now, 50)).not.toContain(id)
    expect(f.post).not.toHaveBeenCalled()
  } finally {
    await prisma.user.deleteMany({ where: { id } })
  }
})

it('serializes competing simulation reservations without debiting either assistant allowance', async () => {
  const { initialSimulation, propose, exposure } = await import('../../scripts/ink-review-simulation.js')
  const id = randomUUID()
  const date = new Date('2026-12-31T11:01:00Z')
  const caps = { daily: 10, monthly: 10, owner: 10, operation: 10, request: 10 }
  const quote = { id: 'test', model: 'synthetic', routeRevision: 'fixture', input: 1, output: 1, read: 1, shortWrite: 1, hourWrite: 1 }
  const maximum = { input: 7, output: 3, read: 0, shortWrite: 0, hourWrite: 0 }
  await prisma.user.create({ data: { id, nickname: 'ink-' + id.slice(0, 8), passwordHash: 'test-only' } })
  try {
    // The synthetic account is just a transaction boundary for the test.
    // No platform ledger, price or entitlement is created in the application.
    await prisma.$executeRaw`INSERT INTO ink_assistant_accounts (owner, data) VALUES (${id}, ${JSON.stringify(initialSimulation())}::jsonb)`
    const submit = (db: PrismaClient, request: string) => db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{ data: ReturnType<typeof initialSimulation> }[]>`
        SELECT data FROM ink_assistant_accounts WHERE owner = ${id} FOR UPDATE`
      if (!propose(row.data, { owner: request, operation: request, request, quote, maximum, plan: 'plus', deep: false }, caps, date)) return false
      await tx.$executeRaw`UPDATE ink_assistant_accounts SET data = ${JSON.stringify(row.data)}::jsonb WHERE owner = ${id}`
      return true
    })
    const results = await Promise.all([submit(peer, 'one'), submit(prisma, 'two')])
    expect(results.filter(Boolean)).toHaveLength(1)
    const [final] = await peer.$queryRaw<{ data: ReturnType<typeof initialSimulation> }[]>`
      SELECT data FROM ink_assistant_accounts WHERE owner = ${id}`
    expect(exposure(final.data, date, 'one', 'one')).toMatchObject({ daily: 10, monthly: 10, reserved: 10, settled: 0 })
    expect(await prisma.$queryRaw`SELECT 1 FROM ink_assistant_charges WHERE owner = ${id}`).toEqual([])
  } finally {
    await prisma.user.deleteMany({ where: { id } })
  }
})
