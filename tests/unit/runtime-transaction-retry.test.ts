import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ transaction: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: { $transaction: mocks.transaction },
  DataAccessError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message) } },
}))
import { runtimeFailureDetail, runtimeTransaction } from '../../api/lib/agent/runtime-common.js'

beforeEach(() => { mocks.transaction.mockReset() })
const known = (code: string, sqlState?: string) => new Prisma.PrismaClientKnownRequestError('fixture failure', { code, clientVersion: 'test', meta: { code: sqlState } })

describe('DB-only runtime transaction retries', () => {
  it.each([['P2034', undefined], ['P2002', undefined], ['P2010', '40001'], ['P2010', '40P01']])('retries %s / %s with a fresh transaction', async (code, sqlState) => {
    mocks.transaction.mockRejectedValueOnce(known(code!, sqlState)).mockResolvedValueOnce('committed')
    expect(await runtimeTransaction(async () => 'committed')).toBe('committed')
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    expect(mocks.transaction.mock.calls[1][1]).toMatchObject({ isolationLevel: 'Serializable', timeout: 10000 })
  })
  it.each([known('P2010', '42501'), known('P2010', '23514'), known('P2010', '57014'), new Error('40001 serialization failed'), { code: 'P2010', meta: { code: '40001' } }])('does not retry other errors %#', async error => {
    mocks.transaction.mockRejectedValue(error)
    await expect(runtimeTransaction(async () => undefined)).rejects.toBe(error)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })
  it('retries pool acquisition only once and only before the callback starts', async () => {
    const timeout = known('P2024')
    const work = vi.fn().mockResolvedValue('success')
    mocks.transaction.mockRejectedValueOnce(timeout).mockImplementationOnce(callback => callback({}))
    await expect(runtimeTransaction(work)).resolves.toBe('success')
    expect(work).toHaveBeenCalledOnce()
    mocks.transaction.mockRejectedValue(timeout)
    await expect(runtimeTransaction(work)).rejects.toBe(timeout)
    expect(mocks.transaction).toHaveBeenCalledTimes(4)
    mocks.transaction.mockImplementation(async callback => { await callback({}); throw timeout })
    await expect(runtimeTransaction(work)).rejects.toBe(timeout)
    expect(work).toHaveBeenCalledTimes(2)
    expect(mocks.transaction).toHaveBeenCalledTimes(5)
  })
  it('records only a safe error class and source location', () => {
    const timeout = known('P2028')
    timeout.stack = 'Error: private text here\n    at readEvidence (D:/private/api/lib/agent/runtime-evidence.ts:36:22)'
    expect(runtimeFailureDetail(timeout)).toEqual({ code: 'P2028', site: 'runtime-evidence.ts:36:22' })
    timeout.stack = 'Error: private text here\n    at runtimeError (/api/lib/agent/runtime-common.ts:14:9)\n    at execute (/api/lib/agent/runtime-tool-step.ts:256:7)'
    expect(runtimeFailureDetail(timeout)).toEqual({ code: 'P2028', site: 'runtime-tool-step.ts:256:7' })
    expect(runtimeFailureDetail({ code: 'P2028', message: 'manuscript' })).toEqual({ code: 'UNEXPECTED_RUNTIME_ERROR' })
  })
  it('recovers a rolled-back query timeout, but never repeats an unknown commit', async () => {
    const timeout = known('P2028')
    const work = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValue('finished')
    mocks.transaction.mockImplementation(callback => callback({}))
    await expect(runtimeTransaction(work)).resolves.toBe('finished')
    expect(work).toHaveBeenCalledTimes(2)
    mocks.transaction.mockImplementation(async callback => { await callback({}); throw timeout })
    await expect(runtimeTransaction(work)).rejects.toBe(timeout)
    expect(work).toHaveBeenCalledTimes(3)
  })
  it('respects a history deadline and cancellation during recovery', async () => {
    const timeout = known('P2028')
    const work = vi.fn().mockRejectedValue(timeout)
    mocks.transaction.mockImplementation(callback => callback({}))
    await expect(runtimeTransaction(work, { transactionDeadline: Date.now() + 500 })).rejects.toBe(timeout)
    await expect(runtimeTransaction(work, { signal: AbortSignal.abort() })).rejects.toBe(timeout)
    expect(work).toHaveBeenCalledTimes(2)
  })
  it('stops after three conflict attempts without claiming a commit', async () => {
    const error = known('P2010', '40001')
    mocks.transaction.mockRejectedValue(error)
    await expect(runtimeTransaction(async () => undefined)).rejects.toBe(error)
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
  })
})
