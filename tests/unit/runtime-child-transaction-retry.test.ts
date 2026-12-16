import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), delay: vi.fn() }))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.delay }))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: { $transaction: mocks.transaction },
  DataAccessError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message) } },
}))
import { runtimeTransaction } from '../../api/lib/agent/runtime-common.js'
import { parentContentionGate } from '../../api/lib/agent/runtime-parent-contention.js'
const conflict = new Prisma.PrismaClientKnownRequestError('fixture conflict', { code: 'P2034', clientVersion: 'test' })
beforeEach(() => { vi.restoreAllMocks(); mocks.transaction.mockReset(); mocks.delay.mockReset().mockResolvedValue(undefined) })
afterEach(() => { vi.useRealTimers() })

describe('bounded child DB contention timing', () => {
  it('keeps the ordinary transaction bound while permitting the fixed chapter bridge budget', async () => {
    mocks.transaction.mockResolvedValue('committed')
    await runtimeTransaction(async () => undefined, { timeoutMs: 20_000 })
    expect(mocks.transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'Serializable', maxWait: 5000, timeout: 20000 })
    await runtimeTransaction(async () => undefined)
    expect(mocks.transaction.mock.calls[1][1]).toEqual({ isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 })
    expect(mocks.delay).not.toHaveBeenCalled()
  })
  it('shares the original connection allowance with permit waiting and uses an earlier deadline', async () => {
    vi.useFakeTimers()
    const contentionScope = { userId: 'author', parentRootId: 'deadline-root' }
    const held = await parentContentionGate.acquire(contentionScope, { deadline: Date.now() + 5000 })
    mocks.transaction.mockResolvedValue('committed')
    const pending = runtimeTransaction(async () => undefined, { contentionScope })
    await vi.advanceTimersByTimeAsync(2000)
    held.release()
    expect(await pending).toBe('committed')
    expect(mocks.transaction.mock.calls[0][1]).toMatchObject({ maxWait: 3000, timeout: 10000 })
    const stillHeld = await parentContentionGate.acquire(contentionScope, { deadline: Date.now() + 5000 })
    const early = runtimeTransaction(async () => undefined, { contentionScope, deadline: Date.now() + 100 })
    const rejected = expect(early).rejects.toMatchObject({ code: 'RUNTIME_CONTENTION_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    expect(mocks.transaction).toHaveBeenCalledOnce()
    stillHeld.release()
    expect(parentContentionGate.size()).toEqual({ roots: 0, waiting: 0 })
  })
  it('releases the parent-root permit before conflict backoff so a sibling can commit', async () => {
    const contentionScope = { userId: 'author', parentRootId: 'root' }
    let reached!: () => void, release!: () => void
    const waiting = new Promise<void>(resolve => { reached = resolve })
    const resume = new Promise<void>(resolve => { release = resolve })
    mocks.delay.mockImplementationOnce(async () => { reached(); await resume })
    mocks.transaction.mockRejectedValueOnce(conflict).mockResolvedValue('committed')
    const retry = runtimeTransaction(async () => 'original', { contentionScope, contentionBackoff: true })
    await waiting
    expect(await runtimeTransaction(async () => 'sibling', { contentionScope })).toBe('committed')
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    release()
    expect(await retry).toBe('committed')
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
    expect(parentContentionGate.size()).toEqual({ roots: 0, waiting: 0 })
  })
  it('begins same-parent transactions serially while a different parent can begin', async () => {
    let release!: () => void, reached!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const begun = new Promise<void>(resolve => { reached = resolve })
    mocks.transaction.mockImplementationOnce(async () => { reached(); await held; return 'first' }).mockResolvedValue('other')
    const first = runtimeTransaction(async () => undefined, { contentionScope: { userId: 'author', parentRootId: 'root' } })
    await begun
    const sibling = runtimeTransaction(async () => undefined, { contentionScope: { userId: 'author', parentRootId: 'root' } })
    expect(await runtimeTransaction(async () => undefined, { contentionScope: { userId: 'author', parentRootId: 'other-root' } })).toBe('other')
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    release()
    await Promise.all([first, sibling])
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
    expect(parentContentionGate.size()).toEqual({ roots: 0, waiting: 0 })
  })
  it('removes aborted waiters without beginning or retrying and releases after a thrown transaction', async () => {
    const contentionScope = { userId: 'author', parentRootId: 'root' }, controller = new AbortController()
    const held = await parentContentionGate.acquire(contentionScope, { deadline: Date.now() + 5000 })
    const work = vi.fn(async () => undefined)
    const pending = runtimeTransaction(work, { contentionScope, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'RUNTIME_CONTENTION_ABORTED' })
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(work).not.toHaveBeenCalled()
    held.release()
    const error = new Error('business refusal')
    mocks.transaction.mockRejectedValue(error)
    await expect(runtimeTransaction(work, { contentionScope })).rejects.toBe(error)
    expect(parentContentionGate.size()).toEqual({ roots: 0, waiting: 0 })
  })
  it('uses at most the same three Serializable attempts with no more than 450ms total delay', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999)
    mocks.transaction.mockRejectedValue(conflict)
    await expect(runtimeTransaction(async () => undefined, { contentionBackoff: true })).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
    expect(mocks.delay.mock.calls.map(call => call[0])).toEqual([150, 300])
    expect(mocks.transaction.mock.calls.every(call => call[1].isolationLevel === 'Serializable')).toBe(true)
  })
  it('restarts the DB callback from a fresh transaction after a conflict', async () => {
    const work = vi.fn(async () => 'committed')
    mocks.transaction.mockImplementationOnce(async () => { throw conflict }).mockImplementationOnce(async callback => callback({ fresh: true }))
    expect(await runtimeTransaction(work, { contentionBackoff: true })).toBe('committed')
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    expect(work).toHaveBeenCalledOnce()
    expect(mocks.delay).toHaveBeenCalledOnce()
  })
  it('never retries or waits for a non-conflict failure', async () => {
    const error = new Error('business permission denied')
    mocks.transaction.mockRejectedValue(error)
    await expect(runtimeTransaction(async () => undefined, { contentionBackoff: true })).rejects.toBe(error)
    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mocks.delay).not.toHaveBeenCalled()
  })
  it('backs off only after a repeated ordinary serialization collision', async () => {
    mocks.transaction.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict).mockResolvedValueOnce('committed')
    expect(await runtimeTransaction(async () => 'committed')).toBe('committed')
    expect(mocks.delay).toHaveBeenCalledOnce()
    expect(mocks.delay.mock.calls[0][0]).toBeGreaterThanOrEqual(50)
    expect(mocks.delay.mock.calls[0][0]).toBeLessThanOrEqual(150)
  })
  it('leaves the first ordinary parent retry immediate', async () => {
    mocks.transaction.mockRejectedValueOnce(conflict).mockResolvedValueOnce('committed')
    expect(await runtimeTransaction(async () => 'committed')).toBe('committed')
    expect(mocks.delay).not.toHaveBeenCalled()
  })
})

describe('recording a progress proof after a persistent serialization conflict', () => {
  const options = { contentionBackoff: true, stagnationProof: true }
  it('rechecks on a fourth fresh snapshot and never retries beyond it', async () => {
    const work = vi.fn().mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict).mockResolvedValueOnce('saved')
    mocks.transaction.mockImplementation(callback => callback({}))
    await expect(runtimeTransaction(work, options)).resolves.toBe('saved')
    expect(work).toHaveBeenCalledTimes(4)
    expect(mocks.delay.mock.calls[2][0]).toBeGreaterThanOrEqual(500)
    mocks.transaction.mockRejectedValue(conflict)
    await expect(runtimeTransaction(work, options)).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(8)
  })
  it('does not extend unknown commit outcomes, uniqueness errors or elapsed budgets', async () => {
    const unknown = new Prisma.PrismaClientKnownRequestError('unknown', { code: 'P2028', clientVersion: 'test' })
    mocks.transaction.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict)
      .mockImplementationOnce(async callback => { await callback({}); throw unknown })
    await expect(runtimeTransaction(async () => 'done', options)).rejects.toBe(unknown)
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
    const duplicate = new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' })
    mocks.transaction.mockRejectedValue(duplicate)
    await expect(runtimeTransaction(async () => 'done', options)).rejects.toBe(duplicate)
    expect(mocks.transaction).toHaveBeenCalledTimes(6)
    mocks.transaction.mockRejectedValue(conflict)
    await expect(runtimeTransaction(async () => 'done', { ...options, deadline: Date.now() + 450 })).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(9)
  })
  it('does not start another transaction if cancelled during backoff', async () => {
    const controller = new AbortController()
    mocks.delay.mockImplementation(async delay => { if (delay >= 500) controller.abort() })
    mocks.transaction.mockRejectedValue(conflict)
    await expect(runtimeTransaction(async () => 'done', { ...options, signal: controller.signal })).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
  })
})

describe('leased progress retry boundary', () => {
  const options = { contentionBackoff: true, progressRecovery: true }
  it('breaks a repeated collision and reacquires a fresh snapshot', async () => {
    mocks.transaction.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict)
      .mockImplementationOnce(callback => callback({ fresh: true }))
    await expect(runtimeTransaction(async tx => tx, options)).resolves.toEqual({ fresh: true })
    expect(mocks.delay).toHaveBeenCalledTimes(3)
    expect(mocks.delay.mock.calls[2][0]).toBeGreaterThanOrEqual(500)
  })
  it('never exceeds five retries and does not retry a lost commit acknowledgement', async () => {
    mocks.transaction.mockRejectedValue(conflict)
    await expect(runtimeTransaction(async () => undefined, options)).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(6)
    const lost = new Prisma.PrismaClientKnownRequestError('unknown', { code: 'P2028', clientVersion: 'test' })
    mocks.transaction.mockImplementation(async callback => { await callback({}); throw lost })
    await expect(runtimeTransaction(async () => undefined, options)).rejects.toBe(lost)
    expect(mocks.transaction).toHaveBeenCalledTimes(7)
  })
  it('stops before another transaction after cancellation or budget expiry', async () => {
    vi.useFakeTimers()
    mocks.transaction.mockRejectedValue(conflict)
    const controller = new AbortController()
    mocks.delay.mockImplementationOnce(() => controller.abort())
    await expect(runtimeTransaction(async () => undefined, { ...options, signal: controller.signal })).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    mocks.delay.mockImplementationOnce(() => vi.advanceTimersByTime(45_000))
    await expect(runtimeTransaction(async () => undefined, options)).rejects.toBe(conflict)
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
  })
})
