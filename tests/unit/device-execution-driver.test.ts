import { nextDeviceEffect, type DeviceTurnSummary } from '../../shared/contracts/agent-device-effect'
import { afterEach, expect, it, vi } from 'vitest'
import { driveDeviceRun } from '../../src/features/studio/agent/device-execution-driver'

afterEach(() => vi.useRealTimers())

const turn: DeviceTurnSummary = { phase: 'idle', pendingOperationId: null, tailRole: 'other', proposalIds: [], answeredIds: [] }

it('keeps one model effect in flight and drops the old grant when renewal is refused', async () => {
  vi.useFakeTimers()
  const abort = new AbortController()
  const failure = new Error('RUNTIME_LEASE_LOST')
  const advance = vi.fn((_grant, _cursor, signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })))
  const renew = vi.fn().mockRejectedValue(failure)
  const release = vi.fn().mockResolvedValue(undefined)
  const grant = vi.fn()
  const outcome = driveDeviceRun({ claim: async () => ({ epoch: '1', cursor: { revision: 0, snapshotHash: 'a', turn } }), advance, readChapter: vi.fn(), readModelWork: vi.fn(), renew, release }, 'run-a', 'claim-a', abort.signal, grant)
    .catch(error => error)

  await vi.advanceTimersByTimeAsync(10_000)
  await expect(outcome).resolves.toBe(failure)
  expect(advance).toHaveBeenCalledOnce()
  expect(renew).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledWith({ runId: 'run-a', claimId: 'claim-a', epoch: '1' })
  expect(grant.mock.calls.map(([, active]) => active)).toEqual([true, false])
})

it('uses the replacement grant from its first effect and waits without replaying an admitted request', async () => {
  vi.useFakeTimers()
  const abort = new AbortController()
  const cursor = { revision: 3, snapshotHash: 'b', turn }
  const advance = vi.fn().mockResolvedValueOnce({ state: 'waiting', cursor }).mockResolvedValueOnce({ state: 'stopped', cursor })
  const renew = vi.fn()
  const release = vi.fn()
  const outcome = driveDeviceRun({ claim: async () => ({ epoch: '2', cursor }), advance, readChapter: vi.fn(), readModelWork: vi.fn(), renew, release }, 'run-a', 'claim-b', abort.signal, vi.fn())

  await vi.advanceTimersByTimeAsync(2_999)
  expect(advance).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  await outcome
  expect(advance.mock.calls.map(([grant]) => grant)).toEqual([
    { runId: 'run-a', claimId: 'claim-b', epoch: '2' }, { runId: 'run-a', claimId: 'claim-b', epoch: '2' },
  ])
  expect(advance.mock.calls.map(([, effect]) => effect)).toEqual([
    { sequence: 1, cursor: { revision: 3, snapshotHash: 'b' }, intent: { kind: 'model' } },
    { sequence: 2, cursor: { revision: 3, snapshotHash: 'b' }, intent: { kind: 'model' } },
  ])
  expect(renew).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()
})

it('chooses the first unanswered tool and reconciles the original operation before any new model call', () => {
  expect(nextDeviceEffect({ ...turn, proposalIds: ['read', 'write', 'review'], answeredIds: ['read'] })).toEqual({ kind: 'tool', callId: 'write' })
  expect(nextDeviceEffect({ ...turn, phase: 'awaiting_operation', pendingOperationId: 'original' })).toEqual({ kind: 'reconcile', operationId: 'original' })
  expect(nextDeviceEffect({ ...turn, tailRole: 'assistant' })).toEqual({ kind: 'finish' })
})
it('runs the frozen chapter append in the replacement device and submits its result under the original operation identity', async () => {
  const cursor = { revision: 4, snapshotHash: 'frame', turn: { ...turn, phase: 'awaiting_operation' as const,
    pendingOperationId: 'chapter-op', chapterWork: true } }
  const readChapter = vi.fn().mockResolvedValue({ operationId: 'chapter-op', inputHash: 'frozen-input',
    before: '她终于回到巷口。  ', effect: 'append', args: { content: '门口的灯还亮着。' }, anchorProtocol: 2 })
  const advance = vi.fn().mockResolvedValue({ state: 'stopped', cursor })
  await driveDeviceRun({ claim: async () => ({ epoch: '5', cursor }), readChapter, advance, readModelWork: vi.fn(),
    renew: vi.fn(), release: vi.fn() }, 'run-a', 'replacement', new AbortController().signal, vi.fn())
  expect(readChapter).toHaveBeenCalledWith({ runId: 'run-a', claimId: 'replacement', epoch: '5' }, 'chapter-op', expect.any(AbortSignal))
  expect(advance).toHaveBeenCalledWith({ runId: 'run-a', claimId: 'replacement', epoch: '5' }, {
    sequence: 1, cursor: { revision: 4, snapshotHash: 'frame' }, intent: { kind: 'reconcile', operationId: 'chapter-op' },
    chapter: { operationId: 'chapter-op', inputHash: 'frozen-input', after: '她终于回到巷口。\n\n门口的灯还亮着。' },
  }, expect.any(AbortSignal))
})


it('chooses the frozen effective tool window in the device before advancing the model', async () => {
  const cursor = { revision: 2, snapshotHash: 'frame', turn: { ...turn, modelToolWork: true } }
  const viewHash = 'c'.repeat(64)
  const readModelWork = vi.fn().mockResolvedValue({ viewHash, focus: 'general', tokenAllowance: 800, requested: ['chapter_write'],
    tools: [{ name: 'chapter_read', estimatedTokens: 390 }, { name: 'chapter_write', estimatedTokens: 420 }, { name: 'execution_context_read', estimatedTokens: 380 }],
  })
  const advance = vi.fn().mockResolvedValue({ state: 'stopped', cursor })
  await driveDeviceRun({ claim: async () => ({ epoch: '4', cursor }), readModelWork, readChapter: vi.fn(), advance, renew: vi.fn(), release: vi.fn() },
    'run', 'worker', new AbortController().signal, vi.fn())
  expect(readModelWork).toHaveBeenCalledWith({ runId: 'run', claimId: 'worker', epoch: '4' }, { revision: 2, snapshotHash: 'frame' }, expect.any(AbortSignal))
  expect(advance).toHaveBeenCalledWith(expect.anything(), {
    sequence: 1, cursor: { revision: 2, snapshotHash: 'frame' }, intent: { kind: 'model' },
    toolWindow: { viewHash, names: ['chapter_write', 'execution_context_read'] },
  }, expect.any(AbortSignal))
})
