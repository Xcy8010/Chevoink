import { randomUUID } from 'node:crypto'
import { prisma } from '../prisma.js'
import { chapterPreviewLifetimeMs, chapterPreviewSink, chapterPreviewType, type ChapterSnapshot } from './chapter-preview.js'
import type { RunLeaseToken } from './runtime-lease.js'

const previewPrefix = 'chapter-preview:'

/** Worker exits can bypass close(). Bound the indexed event_key search to
 * this prefix and UUIDs (hex digits only). The row lock skips concurrent
 * refreshes/sweepers. Never touch a journal entry or an unexpired draft. */
export async function purgeExpiredChapterPreviews() {
  return prisma.$executeRaw`
    WITH expired AS (
      SELECT id FROM agent_execution_outbox
      WHERE event_key >= ${previewPrefix} AND event_key < ${previewPrefix + 'g'}
        AND type = ${chapterPreviewType} AND event_key = ${previewPrefix} || id
        AND published_at < NOW() - ${chapterPreviewLifetimeMs} * INTERVAL '1 millisecond'
      ORDER BY event_key LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM agent_execution_outbox target USING expired WHERE target.id = expired.id
  `
}

/** A disposable latest value for the authenticated SSE reader, not a journal
 * entry. An independent API process can follow the same dispatch. This never
 * changes the execution cursor, touches a receipt or schedules an operation. */
export function openChapterPreview(lease: RunLeaseToken, operationKey: string, messageId: string, tools: string[], signal: AbortSignal) {
  const id = randomUUID()
  const eventKey = previewPrefix + id
  let attempted = false
  const sink = chapterPreviewSink(messageId, tools, async (snapshot: ChapterSnapshot) => {
    if (signal.aborted) return
    attempted = true
    const payload = JSON.stringify({ ...snapshot, epoch: String(lease.epoch) })
    // One statement per coalesced batch. The provider read loop does not wait
    // on presentation. Both publication and delivery fence the current lease.
    await prisma.$executeRaw`
      INSERT INTO agent_execution_outbox (id, task_root_id, operation_id, run_id, event_key, type, payload, published_at)
      SELECT ${id}, op.task_root_id, op.id, a.run_id, ${eventKey}, ${chapterPreviewType}, ${payload}::jsonb, NOW()
      FROM agent_operations op
      JOIN agent_provider_attempts a ON a.operation_id = op.id
      JOIN agent_run_leases l ON l.run_id = a.run_id AND l.epoch = a.owner_epoch
      JOIN agent_runs r ON r.id = a.run_id AND r.task_root_id = op.task_root_id
      WHERE op.task_root_id = ${lease.taskRootId} AND op.operation_key = ${operationKey}
        AND op.kind = 'provider' AND op.status = 'dispatched'
        AND a.attempt_key = '1' AND a.status = 'dispatched' AND a.run_id = ${lease.runId}
        AND l.epoch = ${lease.epoch} AND l.owner_id = ${lease.ownerId} AND l.claim_id = ${lease.claimId}
        AND l.enabled AND l.expires_at > NOW() AND r.user_id = ${lease.userId} AND r.status = 'running'
      ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, published_at = EXCLUDED.published_at
      WHERE agent_execution_outbox.event_key = EXCLUDED.event_key AND agent_execution_outbox.type = EXCLUDED.type
    `
  })
  return {
    onChunk: sink.onChunk,
    close() {
      const end = sink.close()
      if (attempted) void Promise.resolve(end).then(() =>
        prisma.agentExecutionOutbox.deleteMany({ where: { id, eventKey, runId: lease.runId, type: chapterPreviewType } })
      ).catch(() => { /* Failed cleanup is inert once its dispatch ends. */ })
    },
  }
}
