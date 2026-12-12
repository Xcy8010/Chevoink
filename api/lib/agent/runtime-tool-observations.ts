import { Prisma } from '@prisma/client'
import { formatDurableToolObservation, matchesToolObservation, runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { verifySnapshotContent } from './runtime-state.js'

type Observation = {
  sourceRevision: number; operationId: string; callId: string; action: string; output: string; resultHash: string
}
type FrameStamp = {
  revision: number; stamp: string; hash: string; previous: string | null; predecessor: string | null; event: unknown
}

// Only the fact of a verified observation (inline or referenced) survives a
// transaction. Never cache manuscript text, authority, usage, or a "pass" by
// task/revision alone. Every read rechecks both rows' PostgreSQL tuple versions,
// state events, chain links and the input/result receipts in the calling transaction.
const verified = new Map<string, { inline: boolean; until: number }>()
const capacity = 16_384
const lifetime = 5 * 60_000

const stamp = Prisma.sql`concat_ws('/', current_database(), pg_postmaster_start_time()::text,
  pg_relation_filenode(f.tableoid)::text, f.xmin::text, f.ctid::text)`

export async function verifyToolObservations(tx: RuntimeTx, taskRootId: string, observations: Observation[]) {
  const inline = new Set<string>()
  if (!observations.length) return inline
  const revisions = observations.flatMap(item => [item.sourceRevision + 1, item.sourceRevision + 2])
  const rows = await tx.$queryRaw<FrameStamp[]>`
    SELECT f.revision, ${stamp} AS stamp, f.snapshot_hash AS hash, f.previous_hash AS previous,
      p.snapshot_hash AS predecessor, o.payload AS event
    FROM agent_execution_frames f
    JOIN agent_execution_frames p ON p.task_root_id = f.task_root_id AND p.revision = f.revision - 1
    JOIN agent_execution_outbox o ON o.task_root_id = f.task_root_id AND o.type = 'execution.state.saved'
      AND o.event_key = 'state:' || f.task_root_id || ':' || f.revision::text
    WHERE f.task_root_id = ${taskRootId} AND f.revision IN (${Prisma.join(revisions)})`
  const frames = new Map(rows.map(row => [row.revision, row]))
  for (const row of rows) {
    if (row.previous !== row.predecessor || runtimeJsonHash(row.event) !== runtimeJsonHash({
      revision: row.revision, snapshotHash: row.hash, previousHash: row.previous,
    })) return runtimeError('RUNTIME_RECEIPT_INVALID', '工具执行记录与原始快照不一致。')
  }
  const misses: Array<{ item: Observation; key: string }> = []
  for (const item of observations) {
    const pending = frames.get(item.sourceRevision + 1), reduced = frames.get(item.sourceRevision + 2)
    if (!pending || !reduced) return runtimeError('RUNTIME_RECEIPT_INVALID', '缺少工具执行记录。')
    const key = runtimeJsonHash({ taskRootId, pending, reduced, operationId: item.operationId, callId: item.callId,
      action: item.action, resultHash: item.resultHash })
    const match = verified.get(key)
    if (!match || match.until <= Date.now()) misses.push({ item, key })
    else {
      // A continuously running author session should never have to recheck
      // hundreds of snapshots all at once when a fixed five-minute window ends.
      match.until = Date.now() + lifetime
      if (match.inline) inline.add(item.operationId)
    }
  }
  // Bound live memory even when a cold process resumes a book-length task.
  // Fetch JSON as text to avoid Prisma recursively decoding every message twice.
  for (let offset = 0; offset < misses.length; offset += 6) {
    const page = misses.slice(offset, offset + 6)
    const ids = page.flatMap(({ item }) => [item.sourceRevision + 1, item.sourceRevision + 2])
    const snapshots = await tx.$queryRaw<Array<{ revision: number; stamp: string; body: string }>>`
      SELECT f.revision, ${stamp} AS stamp, f.snapshot::text AS body
      FROM agent_execution_frames f WHERE f.task_root_id = ${taskRootId} AND f.revision IN (${Prisma.join(ids)})`
    const states = new Map(snapshots.map(row => {
      const expected = frames.get(row.revision)
      if (!expected || expected.stamp !== row.stamp) return runtimeError('RUNTIME_STATE_CONFLICT', '工具记录已变化，请重新读取。')
      return [row.revision, verifySnapshotContent(JSON.parse(row.body), expected.hash)]
    }))
    for (const { item, key } of page) {
      const pending = states.get(item.sourceRevision + 1), reduced = states.get(item.sourceRevision + 2)
      const message = pending && reduced?.messages[pending.messages.length]
      if (pending?.pendingOperationId !== item.operationId || reduced?.phase !== 'idle' || message?.role !== 'tool'
        || message.toolCallId !== item.callId || !matchesToolObservation(item.action, item.output, message.content, { operationId: item.operationId, resultHash: item.resultHash })) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '工具证据未进入原执行上下文。')
      }
      const full = message.content === formatDurableToolObservation(item.action, item.output)
      if (full) inline.add(item.operationId)
      if (verified.size >= capacity) verified.delete(verified.keys().next().value!)
      verified.set(key, { inline: full, until: Date.now() + lifetime })
    }
  }
  return inline
}
