import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { openChapterPreview, purgeExpiredChapterPreviews } from '../../api/lib/agent/runtime-chapter-preview.js'
import { readAgentWait } from '../../api/lib/agent/runtime-wait.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

describe.runIf(available)('disposable chapter previews', () => {
  it('limits publication to the owner and removes only expired preview rows after a worker exits', () => fixture(async f => {
    const lease = await claim(f)
    const operationId = randomUUID()
    const operationKey = 'exec:1'
    await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'running' } })
    await prisma.agentOperation.create({ data: { id: operationId, operationKey, originRunId: f.runId, taskRootId: f.rootId,
      kind: 'provider', action: 'workspaceAgent', inputHash: 'a'.repeat(64), status: 'dispatched' } })
    await prisma.agentProviderAttempt.create({ data: { id: randomUUID(), operationId, attemptKey: '1', runId: f.runId, ownerEpoch: lease.epoch,
      provider: 'fixture', model: 'fixture', requestHash: 'b'.repeat(64), status: 'dispatched', dispatchedAt: new Date() } })
    const sink = openChapterPreview(lease, operationKey, 'message', ['chapter_write'], new AbortController().signal)
    const where = { runId: f.runId, type: 'chapter.preview' }
    try {
      sink.onChunk({ type: 'tool-call-start', id: 'c', name: 'chapter_write' })
      sink.onChunk({ type: 'tool-call-arguments-delta', id: 'c', delta: '{"content":"新雪' })
      await vi.waitFor(async () => expect(await prisma.agentExecutionOutbox.count({ where })).toBe(1), { timeout: 5000 })
      const receive = vi.fn()
      await readAgentWait(prisma, f.runId, { userId: 'foreign', receive })
      expect(receive).not.toHaveBeenCalled()
      await readAgentWait(prisma, f.runId, { userId: f.userId, receive })
      expect(receive).toHaveBeenCalledTimes(1)
      const marker = randomUUID()
      const old = new Date(Date.now() - 120_000)
      await prisma.agentExecutionOutbox.create({ data: { id: marker, taskRootId: f.rootId, runId: f.runId, type: 'agent.wait',
        eventKey: 'chapter-preview:' + marker, publishedAt: old, payload: {} } })
      await purgeExpiredChapterPreviews()
      expect(await prisma.agentExecutionOutbox.count({ where })).toBe(1)
      await prisma.agentExecutionOutbox.updateMany({ where, data: { publishedAt: old } })
      await Promise.all([purgeExpiredChapterPreviews(), purgeExpiredChapterPreviews()])
      expect(await prisma.agentExecutionOutbox.count({ where })).toBe(0)
      expect(await prisma.agentExecutionOutbox.count({ where: { id: marker } })).toBe(1)
    } finally { sink.close() }
  }), 20_000)
})
