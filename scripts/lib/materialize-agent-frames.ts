import { z } from 'zod'
import { runtimeJsonHash } from '../../api/lib/agent/runtime-common.js'
import { expandFrame, frameDelta } from '../../api/lib/agent/runtime-frame-storage.js'
import { verifySnapshotContent } from '../../api/lib/agent/runtime-state.js'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const position = z.number().int().nonnegative().max(2147483647)
const identity = z.string().min(1).max(64)
const rowSchema = z.object({
  taskRootId: identity, originRunId: identity, revision: position, head: position, previousHash: hash.nullable(),
  snapshotHash: hash, snapshot: z.unknown(), event: z.object({
    taskRootId: identity, runId: identity, type: z.literal('execution.state.saved'), eventKey: z.string(), payload: z.unknown(),
  }).strict(),
}).strict()

// An offline, ordered export only. No database connection or replay. The
// staging transaction must also compare row counts and every target identity.
export async function* materializeExecutionFrames(lines: AsyncIterable<string>) {
  let root = '', head = -1, revision = -1, lastHash: string | null = null
  let base: { revision: number; snapshotHash: string; state: ReturnType<typeof verifySnapshotContent> } | undefined
  for await (const line of lines) {
    const row = rowSchema.parse(JSON.parse(line))
    if (row.taskRootId !== root) {
      if (revision !== head || Buffer.compare(Buffer.from(row.taskRootId), Buffer.from(root)) <= 0) throw new Error('frame order')
      root = row.taskRootId
      head = row.head
      revision = -1
      lastHash = null
      base = undefined
    }
    revision++
    if (head !== row.head || revision !== row.revision || row.previousHash !== lastHash || revision > head
      || row.event.taskRootId !== root || row.event.runId !== row.originRunId || row.event.eventKey !== 'state:' + root + ':' + revision
      || runtimeJsonHash(row.event.payload) !== runtimeJsonHash({ revision, previousHash: lastHash, snapshotHash: row.snapshotHash })) {
      throw new Error('frame receipt')
    }
    const delta = frameDelta(root, revision, row.snapshot)
    const full = delta ? expandFrame(row.snapshot, delta, base) : row.snapshot
    const state = verifySnapshotContent(full, row.snapshotHash)
    lastHash = row.snapshotHash
    if (!delta) base = { revision, snapshotHash: lastHash, state }
    else yield JSON.stringify({ taskRootId: root, revision, snapshotHash: lastHash, snapshot: state })
  }
  if (revision !== head || !root) throw new Error('incomplete frame export')
}
