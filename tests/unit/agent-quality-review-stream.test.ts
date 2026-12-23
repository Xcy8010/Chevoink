import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataAccessError } from '../../api/lib/prisma.js'
import { markProviderDispatchedInTransaction } from '../../api/lib/agent/runtime-operations.js'
import { runtimeJson, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { executePreparedQualityWork } from '../../api/lib/agent/tools/durable-quality.js'
import { buildQualityEvidenceSources } from '../../api/lib/agent/quality-evidence.js'
import type { RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'

const mocks = vi.hoisted(() => {
  const findOperation = vi.fn(), findDispatched = vi.fn()
  const tx = {
    agentEffectReceipt: { findUnique: async () => null },
    agentOperation: { findUnique: findOperation },
    agentExecutionOutbox: { findMany: async () => [] },
    agentProviderAttempt: { findFirst: findDispatched, findMany: async () => [{ id: 'original-attempt', attemptKey: '1', operationId: 'child', runId: 'run', status: 'succeeded', dispatchedAt: new Date(), completedAt: new Date(), usageReceipt: { source: 'reported', settlementStatus: 'settled', promptTokens: 20, completionTokens: 4 } }], findUnique: async () => ({ status: 'succeeded',
      usageReceipt: { source: 'reported', settlementStatus: 'settled', promptTokens: 20, completionTokens: 4 } }) },
  }
  return { read: vi.fn(), call: vi.fn(), commit: vi.fn(), fail: vi.fn(), findOperation, findDispatched, tx }
})

vi.mock('../../api/lib/agent/runtime-writing-service.js', async original => ({
  ...await original<object>(), readAdmittedReviewWork: mocks.read,
}))
vi.mock('../../api/lib/agent/runtime-lease.js', async original => ({
  ...await original<object>(), withRunLease: (_lease: unknown, read: (tx: typeof mocks.tx) => unknown) => read(mocks.tx),
}))
vi.mock('../../api/lib/agent/runtime-auxiliary-call.js', async original => ({
  ...await original<object>(), callDurableAuxiliary: mocks.call, waitForDurableReviewReceipt: async () => {},
}))
vi.mock('../../api/lib/agent/runtime-operations.js', async original => ({
  ...await original<object>(), commitOperationEffect: mocks.commit, recordToolFailure: mocks.fail,
}))

vi.mock('../../api/lib/agent/runtime-budget.js', async original => ({
  ...await original<object>(), assertProviderBudget: async () => {},
}))
vi.mock('../../api/lib/agent/runtime-state.js', async original => ({
  ...await original<object>(), assertPendingProviderState: async () => {},
}))
vi.mock('../../api/lib/agent/goal-fence.js', async original => ({
  ...await original<object>(), readGoalExecution: async () => null,
}))

const lease: RunLeaseToken = { userId: 'author', runId: 'run', taskRootId: 'root', ownerId: 'worker', claimId: 'claim', epoch: 1n }
const content = '许舟走到河边，把木牌收入袖中。'
const response = { content: '{"findings":[]}', finishReason: 'stop', toolCalls: [] }
function admitWork(deadlineAt?: number) {
  mocks.read.mockResolvedValue({ operation: { id: 'quality', inputHash: 'fixture' }, input: { work: {
    kind: 'check', version: 14, compiler: null, repairContextComplete: true, repairContext: content, parserVersion: 3,
    formatRecovery: null, deadlineAt, repairSourceReferences: true,
    sources: buildQualityEvidenceSources({ userId: lease.userId, novelId: 'novel', chapterId: 'chapter', chapterRevision: 1 }, content),
    chapter: { id: 'chapter', title: '渡口', revision: 1, content }, contextHash: 'a'.repeat(64), recentContents: [], feedback: [],
    mode: 'balanced', repair: false, criticInput: content, criticSystem: '只输出质量报告', repairSystem: '', cached: null,
    route: { provider: 'fixture', model: 'qwen-local-fixture', baseUrl: 'https://fixture.invalid/v1', maxOutputTokens: 1024 },
    price: { version: 'credits-v1-exact', modelTier: 'custom', multiplierBps: 0 },
  } } })
}
const runReview = (signal = new AbortController().signal) => executePreparedQualityWork({
  userId: lease.userId, runId: lease.runId, novelId: 'novel', callId: 'review', signal,
} as ToolContext, lease, 'quality')

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findOperation.mockResolvedValue({ id: 'child', taskRootId: 'root', status: 'succeeded' })
  mocks.findDispatched.mockResolvedValue({ id: 'original-attempt' })
  mocks.call.mockResolvedValue(response)
  mocks.commit.mockResolvedValue({ result: {}, resultHash: runtimeJson({}).hash })
  mocks.fail.mockImplementation(async (_lease, failure) => {
    const result = { failureCode: failure.code }
    return { result, resultHash: runtimeJson(result).hash }
  })
})
afterEach(() => vi.restoreAllMocks())

describe('prepared chapter review keeps the original model attempt and cancellation', () => {
  it('continues through an old total deadline while the provider is returning data', async () => {
    admitWork(Date.now() + 60_000)
    const owner = new AbortController(), oldDeadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(oldDeadline.signal)
    mocks.call.mockImplementationOnce(async ({ signal }: { signal: AbortSignal }) => {
      await Promise.resolve() // simulate the first streamed frame before the old total deadline
      oldDeadline.abort(new DataAccessError(504, 'AI_PROVIDER_TIMEOUT', 'old total deadline'))
      signal.throwIfAborted() // the original stream is still delivering content
      return response
    })
    await runReview(owner.signal)
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ signal: owner.signal, step: 'quality_critic' }))
    expect(mocks.commit).toHaveBeenCalledOnce()
    expect(mocks.fail).not.toHaveBeenCalled()
  })

  it('admits new review work without a frozen total deadline', async () => {
    admitWork()
    await runReview()
    expect(mocks.call).toHaveBeenCalledOnce()
    expect(mocks.commit).toHaveBeenCalledOnce()
  })

  it('preserves the original withholding of an expired, unsent historical review', async () => {
    admitWork(Date.now() - 1)
    mocks.findDispatched.mockResolvedValue(null)
    expect((await runReview()).result).toMatchObject({ failureCode: 'AI_PROVIDER_TIMEOUT' })
    expect(mocks.call).not.toHaveBeenCalled()
  })

  it('applies the historical admission deadline at the actual dispatch boundary only', async () => {
    const stored = runtimeJson({ input: { work: { kind: 'check', deadlineAt: 2_000 } } })
    const parent = { action: 'quality_analyze', inputSnapshot: stored.value, inputHash: stored.hash }
    const provider = { id: 'child', kind: 'provider', taskRootId: 'root', operationKey: 'aux:quality:quality_critic', action: 'quality_critic', parentOperationId: 'quality', inputSnapshot: stored.value, inputHash: stored.hash }
    const attempt = { id: 'attempt', status: 'prepared', operationId: 'child', runId: lease.runId,
      ownerEpoch: lease.epoch, requestSnapshot: stored.value, requestHash: stored.hash }
    const update = vi.fn()
    const tx = { agentProviderAttempt: { findUnique: async () => attempt, update },
      agentOperation: { findFirst: async ({ where }: { where: { id: string } }) => where.id === 'child' ? provider : parent, update },
      $queryRaw: async () => [{ now: new Date(2_001) }] } as unknown as RuntimeTx
    await expect(markProviderDispatchedInTransaction(tx, lease, attempt.id)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
    expect(update).not.toHaveBeenCalled()
    attempt.status = 'dispatched'
    expect(await markProviderDispatchedInTransaction(tx, lease, attempt.id)).toEqual({ dispatchGranted: false, attempt })
    expect(update).not.toHaveBeenCalled()
  })

  it('reuses a dispatched historical attempt after the frozen deadline without admitting a new request', async () => {
    admitWork(Date.now() - 1)
    await runReview()
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ step: 'quality_critic', parentOperationId: 'quality' }))
    expect(mocks.commit).toHaveBeenCalledOnce()
  })
})
