import { Prisma } from '@prisma/client'
import { runtimeJsonHash } from '../../api/lib/agent/runtime-common.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ operation: vi.fn(), manuscript: vi.fn(), ordinary: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: { agentOperation: { findFirst: mocks.operation } },
  DataAccessError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message) } },
}))
vi.mock('../../api/lib/agent/runtime-lease.js', () => ({ withManuscriptRunLease: mocks.manuscript, withRunLease: mocks.ordinary }))
import { commitOperationEffect } from '../../api/lib/agent/runtime-operations.js'
const lease = { userId: 'owner', runId: 'run', taskRootId: 'root', ownerId: 'worker', claimId: 'claim', epoch: 1n }
beforeEach(() => { vi.resetAllMocks(); mocks.manuscript.mockResolvedValue('manuscript-fence'); mocks.ordinary.mockResolvedValue('ordinary-fence') })
describe('real effect routing retains bounded source authentication budgets', () => {
  it.each(['chapter_merge', 'chapter_split', 'chapter_move', 'chapter_write', 'chapter_append', 'chapter_edit_range', 'quality_analyze', 'continuity_validate', 'chapter_bridge_get', 'chapter_bridge_commit'])(
    '%s selects the existing manuscript/lease fence with the local 20s budget', async action => {
      mocks.operation.mockResolvedValue({ action })
      const effect = vi.fn()
      expect(await commitOperationEffect(lease, 'operation', 'original-hash', effect)).toBe('manuscript-fence')
      expect(mocks.operation).toHaveBeenCalledExactlyOnceWith({ where: { id: 'operation', taskRootId: 'root' }, select: { action: true } })
      expect(mocks.manuscript).toHaveBeenCalledExactlyOnceWith(lease, expect.any(Function), { timeoutMs: 20_000 })
      expect(mocks.ordinary).not.toHaveBeenCalled()
      // Selection does not execute outside the unchanged owner/policy/receipt fence.
      expect(effect).not.toHaveBeenCalled()
    })
  it.each(['chapter_rename', 'chapter_create', 'creative_critique', 'research_dossier_build'])(
    '%s retains the ordinary manuscript transaction allowance', async action => {
      mocks.operation.mockResolvedValue({ action })
      await commitOperationEffect(lease, 'operation', 'original-hash', vi.fn())
      expect(mocks.manuscript).toHaveBeenCalledExactlyOnceWith(lease, expect.any(Function))
      expect(mocks.ordinary).not.toHaveBeenCalled()
    })
  it('keeps a non-manuscript effect on its existing root lease route', async () => {
    mocks.operation.mockResolvedValue({ action: 'todo_write' })
    expect(await commitOperationEffect(lease, 'operation', 'original-hash', vi.fn())).toBe('ordinary-fence')
    expect(mocks.ordinary).toHaveBeenCalledExactlyOnceWith(lease, expect.any(Function))
    expect(mocks.manuscript).not.toHaveBeenCalled()
  })
})

describe('confirmed database rollback becomes an observation for the agent', () => {
  const inputSnapshot = { input: { callId: 'merge', args: { sourceChapterId: 'a', targetChapterId: 'b' } } }
  const inputHash = runtimeJsonHash(inputSnapshot)
  const operation = { id: 'operation', taskRootId: 'root', action: 'chapter_merge', kind: 'tool', inputSnapshot, inputHash }
  const conflict = new Prisma.PrismaClientKnownRequestError('rollback', { code: 'P2034', clientVersion: 'test' })
  const signal = new AbortController().signal
  function fixture(status: string) {
    const tx = {
      agentOperation: { findFirst: vi.fn().mockResolvedValue({ ...operation, status }), update: vi.fn() },
      agentEffectReceipt: { findUnique: vi.fn(), create: vi.fn().mockImplementation(({ data }) => data) },
      agentExecutionOutbox: { create: vi.fn() },
    }
    mocks.operation.mockResolvedValue(operation)
    mocks.manuscript.mockRejectedValue(conflict)
    mocks.ordinary.mockImplementation((_lease, work) => work(tx))
    return tx
  }
  it('records an authenticated non-effect and leaves the next tool available', async () => {
    const tx = fixture('prepared')
    const result = await commitOperationEffect(lease, operation.id, inputHash, vi.fn(), signal)
    expect(result.result).toMatchObject({ outcome: 'failed', effectApplied: false, code: 'TOOL_WRITE_ROLLED_BACK' })
    expect(tx.agentExecutionOutbox.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      eventKey: 'observation:operation', type: 'tool.observation.recorded',
    }) })
    expect(tx.agentOperation.update).toHaveBeenCalledWith({ where: { id: operation.id }, data: { status: 'failed' } })
  })
  it('can hand a query timeout back to the model only if it escaped the DB callback', async () => {
    const tx = fixture('prepared')
    const timeout = new Prisma.PrismaClientKnownRequestError('expired inside query', { code: 'P2028', clientVersion: 'test' })
    tx.agentEffectReceipt.findUnique.mockRejectedValueOnce(timeout)
    mocks.manuscript.mockImplementationOnce((_lease, effect) => effect(tx))
    const receipt = await commitOperationEffect(lease, operation.id, inputHash, vi.fn(), signal)
    expect(receipt.result).toMatchObject({ outcome: 'failed', effectApplied: false, code: 'TOOL_WRITE_ROLLED_BACK' })
    expect(tx.agentEffectReceipt.findUnique).toHaveBeenCalledTimes(2)
  })
  it('preserves a concurrent confirmed success', async () => {
    const tx = fixture('succeeded')
    const result = { toolResult: { output: 'saved' } }
    const receipt = { result, resultHash: runtimeJsonHash(result) }
    tx.agentEffectReceipt.findUnique.mockResolvedValue(receipt)
    await expect(commitOperationEffect(lease, operation.id, inputHash, vi.fn(), signal)).resolves.toBe(receipt)
    expect(tx.agentEffectReceipt.create).not.toHaveBeenCalled()
    expect(tx.agentOperation.update).not.toHaveBeenCalled()
  })
  it('never invents a failure for an unknown commit, non-opted operation or cancelled task', async () => {
    fixture('prepared')
    const timeout = new Prisma.PrismaClientKnownRequestError('commit reply lost', { code: 'P2028', clientVersion: 'test' })
    mocks.manuscript.mockRejectedValueOnce(timeout)
    await expect(commitOperationEffect(lease, operation.id, inputHash, vi.fn(), signal)).rejects.toBe(timeout)
    await expect(commitOperationEffect(lease, operation.id, inputHash, vi.fn())).rejects.toBe(conflict)
    await expect(commitOperationEffect(lease, operation.id, inputHash, vi.fn(), AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(mocks.ordinary).not.toHaveBeenCalled()
  })
})
