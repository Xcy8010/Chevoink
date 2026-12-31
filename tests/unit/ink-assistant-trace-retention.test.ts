import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { createInkDispatch } from '../../api/lib/ink-assistant/dispatch.js'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { createTraceRetention } from '../../api/lib/ink-assistant/trace-retention.js'
import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const chat = () => command({ kind: 'chat', text: '我写的作品里有信件吗？' })
const books = () => nativeCall('ink_find', { area: 'books', keyword: '信' })

describe('settlement evidence for retiring optional measurements', () => {
  it('links a normal continuation to the original charge and keeps the private flag out of view', async () => {
    const f = fixture()
    await f.adopt()
    const input = chat()
    queueTools(f, [[books()]], '看过了。')
    await f.service.execute('a', input)
    const { charges, entries } = f.store.read()
    expect(charges.map(row => row.turnId)).toEqual([input.id, input.id])
    expect(charges[1].request).not.toBe(input.id)
    expect(entries.get(input.id)?.trace).toMatchObject({ timingsRetirable: true, firstResponseMs: 0 })
    expect(JSON.stringify(await f.view())).not.toContain('timingsRetirable')
    expect(f.store.read('b').charges).toHaveLength(0)
  })

  it.each([undefined, false])('does not infer a clean original from a later charge (%s)', async evidence => {
    const f = fixture()
    await f.adopt()
    const input = chat()
    queueTools(f, [[books()]])
    f.post.mockImplementationOnce(async () => {
      await f.store.locked('a', async tx => {
        const entry = (await tx.entry(input.id))!
        entry.trace!.timingsRetirable = evidence
        await tx.save(entry)
      })
      return receipt('看过了。')
    })
    await f.service.execute('a', input)
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.store.read().entries.get(input.id)?.trace?.timingsRetirable).toBe(false)
  })

  it.each(['unknown','disputed','refund'] as const)('protects %s even after reconciliation', async kind => {
    const f = fixture()
    await f.adopt()
    const input = chat()
    const id = '1'.repeat(23) + 'x'.repeat(16)
    const usage = { input: 3, output: 4, read: 0, shortWrite: 0, hourWrite: 0 }
    f.post.mockImplementationOnce(async link => {
      await link?.(id)
      if (kind === 'disputed') return { ...receipt(), usage: { ...usage, input: 90_000_000 } }
      throw Error('lost response')
    })
    await f.service.execute('a', input)
    expect(f.store.read().charges).toHaveLength(0)
    f.state.now += 130_000
    f.model.recover.mockResolvedValue(kind === 'refund'
      ? { kind: 'refunded', id, quota: 91 } : { kind: 'usage', id, usage, quota: 91 })
    await f.boot().review('a')
    const { charges, entries } = f.store.read()
    expect(charges).toHaveLength(1)
    expect(charges[0].price).toBe(kind === 'refund' ? 0 : 460)
    expect(!!charges[0].disputed).toBe(kind === 'disputed')
    expect(entries.get(input.id)?.trace?.timingsRetirable).toBe(false)
    expect(f.post).toHaveBeenCalledOnce()
  })

  it('protects a crashed continuation even when the durable usage proof settles after restart', async () => {
    const f = fixture()
    await f.adopt()
    const input = chat()
    f.post.mockImplementationOnce(async () => {
      const original = receipt('')
      await f.store.locked('a', async tx => {
        tx.account.proof = { request: input.id, receipt: original.receipt, usage: original.usage,
          receivedAt: f.state.now, continuing: true }
        const entry = (await tx.entry(input.id))!
        entry.trace!.firstResponseMs = 0
        await tx.save(entry)
      })
      f.state.now += 130_000
      await f.boot().review('a')
      return original
    })
    await f.service.execute('a', input)
    const { charges, entries } = f.store.read()
    expect(charges).toHaveLength(1)
    expect(entries.get(input.id)?.trace?.timingsRetirable).toBe(false)
    expect(f.post).toHaveBeenCalledOnce()
  })

  it('keeps protection when a retry clears the earlier error and finishes normally', async () => {
    const f = fixture()
    await f.adopt()
    const input = chat()
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    await f.service.execute('a', input)
    expect(f.store.read().entries.get(input.id)?.trace?.error).toBeDefined()
    await f.boot().retry('a', { request: input.id, attempt: input.id, epoch: 0 })
    const { entries, charges } = f.store.read()
    expect(charges).toHaveLength(1)
    expect(entries.get(input.id)?.trace?.error).toBeUndefined()
    expect(entries.get(input.id)?.trace?.timingsRetirable).toBe(false)
  })
})

describe('dispatch cadence and availability', () => {
  it.each(['recovery', 'unknown', ''])('holds all consumers during restore (%s) until a fresh start', async mode => {
    const db = { $queryRaw: vi.fn(), $transaction: vi.fn() }
    const work = { observe: vi.fn(), review: vi.fn(), status: vi.fn(), due: vi.fn() }
    const notices = vi.fn()
    vi.stubEnv('INK_DISPATCH_MODE', mode)
    try {
      const dispatch = createInkDispatch(db as unknown as PrismaClient, work, vi.fn(), () => origin, notices)
      dispatch.saved('owner', 'book', 'chapter', 5)
      await dispatch.tick()
      vi.stubEnv('INK_DISPATCH_MODE', 'live')
      await dispatch.tick()
      for (const fn of [...Object.values(db), ...Object.values(work), notices]) expect(fn).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('does not open a retention transaction before schema readiness or after stop', async () => {
    const db = { $queryRaw: vi.fn().mockResolvedValue([{ ready: false }]), $transaction: vi.fn() }
    let now = origin
    const dispatch = createInkDispatch(db as unknown as PrismaClient,
      { observe: vi.fn(), review: vi.fn(), status: vi.fn(), due: vi.fn() }, vi.fn(), () => now)
    now += 60_000
    await dispatch.tick()
    dispatch.stop()
    await dispatch.tick()
    expect(db.$queryRaw).toHaveBeenCalledOnce()
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('paces an unavailable database, ignores invalid/backwards clocks and rests after a full pass', async () => {
    const db = { $transaction: vi.fn().mockRejectedValueOnce(Error('timeout')).mockResolvedValue(undefined) }
    let now = origin
    const retain = createTraceRetention(db as unknown as PrismaClient, () => now)
    await retain()
    now = Number.NaN
    await retain()
    now = origin - 60_000
    await retain()
    expect(db.$transaction).not.toHaveBeenCalled()
    now = origin + 60_000
    await expect(retain()).rejects.toThrow('timeout')
    await retain()
    expect(db.$transaction).toHaveBeenCalledOnce()
    now += 60_000
    await retain()
    now += 60_000
    await retain()
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(db.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { maxWait: 100, timeout: 1000 })
    now += 6 * 3_600_000
    await retain()
    expect(db.$transaction).toHaveBeenCalledTimes(3)
  })
})
