import { describe, expect, it, vi } from 'vitest'
import { missingReviewEvidence, pendingReviewBoundary } from '../../api/lib/agent/runtime-missing-review.js'
import { runtimeJsonHash, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import type { RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'

const original = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/agent/original-request.js', async importOriginal => ({
  ...await importOriginal<object>(), readOriginalTaskRequest: original,
}))
vi.mock('../../api/lib/agent/runtime-observed-baseline.js', async importOriginal => ({
  ...await importOriginal<object>(), readObservedBaseline: async () => ({ kind: 'chapter', revision: 2 }),
}))
vi.mock('../../api/lib/agent/writing-scope.js', async importOriginal => ({
  ...await importOriginal<object>(), readWritingScope: async () => ({ writing: { kind: 'bounded', targets: [{ chapterId: 'c46' }] } }),
  readRecoveredChapterDelivery: async () => ({ text: '正文已保存。', chapters: [{ id: 'c46', title: '归灯', revision: 2, contentHash: 'a'.repeat(64) }] }),
}))

function fixture(required = false, late = false) {
  const prompt = required ? '必须复查第45章通过后才能交付' : '继续写第46章'
  const spec = buildTaskSpec({ runId: 'run', novelId: 'book', chapterId: 'c45', prompt })
  const specSnapshot = JSON.parse(JSON.stringify(spec)) as unknown
  original.mockResolvedValue({ taskId: spec.id, sourceRunId: 'run', prompt })
  const inputSnapshot = { input: { novelId: 'book', callId: 'call-45', args: {}, work: { kind: 'continuityReview', chapterId: 'c45', revision: 4 } } }
  const result = { code: 'AI_PROVIDER_TIMEOUT' }
  const resultHash = runtimeJsonHash(result)
  const body = { model: 'mock' }
  const completed = { outcome: 'succeeded', result: { content: '{"findings":[]}' } }
  const completedHash = runtimeJsonHash(completed)
  const observation = { call: { compilationId: null, chapterId: 'c45', revision: 4, toolName: 'continuity_validate',
    callId: 'call-45', sourceId: 'review-45' }, operationIds: ['review-45', 'critic'], attemptId: 'one', resultHash }
  const marker = { operationId: 'review-45', eventKey: 'missing-review:review-45', taskRootId: spec.id, type: 'writing.review.pending',
    payload: { sourceHash: 'saved-frame', observation } }
  const charged = { attemptId: 'one', status: 'unknown', resultHash }
  const originalCheck = {
    id: 'review-45', taskRootId: spec.id, originRunId: 'run', action: 'continuity_validate', inputSnapshot, inputHash: runtimeJsonHash(inputSnapshot),
    children: [{ id: 'critic', taskRootId: spec.id, originRunId: 'run', events: [], action: 'continuity_critic', kind: 'provider', status: late ? 'succeeded' : 'unknown',
      operationKey: 'aux:review-45:continuity_critic', inputSnapshot: body, inputHash: runtimeJsonHash(body),
      attempts: [{ id: 'one', operationId: 'critic', runId: 'run', attemptKey: '1', completedAt: null, usageReceipt: null, status: 'unknown', dispatchedAt: new Date(1), requestSnapshot: body, requestHash: runtimeJsonHash(body), result, resultHash }] }],
  }
  const tx = {
    agentExecutionOutbox: {
      findFirst: async () => marker,
      findMany: async () => [marker],
      findUnique: async ({ where: { eventKey } }: { where: { eventKey: string } }) => {
        if (eventKey === 'missing-review:review-45') return marker
        return { operationId: 'critic', taskRootId: spec.id, type: 'provider.result.recorded',
          payload: eventKey === `result:one:${completedHash}` ? { attemptId: 'one', status: 'succeeded', resultHash: completedHash } : charged }
      },
    },
    agentRun: { findFirst: async () => ({ taskRoot: { id: spec.id, novelId: 'book', specSnapshot } }) },
    agentTaskRoot: { findUniqueOrThrow: async () => ({ id: spec.id, novelId: 'book', specSnapshot }) },
    agentOperation: { findFirst: async () => originalCheck },
    agentProviderAttempt: { findFirst: async () => late ? { id: 'one', operationId: 'critic', result: completed,
      resultHash: completedHash, usageReceipt: { settlementStatus: 'settled' } } : null },
    chapter: { findFirst: async () => ({ revision: 2 }) },
  } as unknown as RuntimeTx
  const lease = { runId: 'run', userId: 'author', taskRootId: spec.id } as RunLeaseToken
  return { tx, lease }
}

describe('durable pending review scope during resumed work', () => {
  it('defers another review of the unresolved chapter and lets the scheduled next chapter proceed', async () => {
    const { tx, lease } = fixture()
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'continuity_validate', arguments: '{"chapterId":"c45"}' }))
      .toMatchObject({ deferProposal: expect.any(String) })
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'quality_analyze', arguments: '{"chapterId":"c45"}' }))
      .toMatchObject({ deferProposal: expect.any(String) })
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'chapter_create', arguments: '{"title":"归灯"}' })).toBeNull()
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'chapter_write', arguments: '{"chapterId":"c46"}' })).toBeNull()
  })

  it('lets an older detached optional check continue after its exact receipt arrives and settles', async () => {
    const { tx, lease } = fixture(false, true)
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'chapter_write', arguments: '{"chapterId":"c46"}' })).toBeNull()
    expect(await pendingReviewBoundary(tx, lease, 26)).toBeNull()
  })

  it('keeps the historical observation without counting a settled attempt as unresolved at completion', async () => {
    const { tx, lease } = fixture(false, true)
    expect(await missingReviewEvidence(tx, { runId: lease.runId, userId: lease.userId, novelId: 'book' }))
      .toMatchObject({ operationIds: ['review-45', 'critic'], attemptIds: [], proof: { text: '正文已保存。\n\n连续性检查未完成。' } })
  })

  it('keeps the required check obligation while allowing independent work', async () => {
    const { tx, lease } = fixture(true)
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'chapter_read', arguments: '{"chapterId":"c46"}' })).toBeNull()
    expect(await pendingReviewBoundary(tx, lease, 25, { name: 'chapter_write', arguments: '{"chapterId":"c45"}' }))
      .toMatchObject({ pauseReason: 'review_receipt_pending' })
    expect(await pendingReviewBoundary(tx, lease, 25)).toMatchObject({ pauseReason: 'review_retry_decision' })
  })
})
