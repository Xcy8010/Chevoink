import { isDeepStrictEqual } from 'node:util'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'

// Storage only. Neither cursors nor receipts use the hash of the envelope.
// A frame always refers directly to a full checkpoint in its own block.
export const frameBlockSize = 16
const position = z.number().int().nonnegative().max(2147483647)
const deltaSchema = z.object({
  version: z.literal(1), taskRootId: z.string().min(1).max(64), revision: position,
  baseRevision: position, baseHash: z.string().regex(/^[a-f0-9]{64}$/),
  messages: position, signatures: position,
}).strict()

type Delta = z.infer<typeof deltaSchema>
type Arrays = { messages: unknown[]; successfulToolSignatures: string[] }
export const storageDelta = Symbol('verified execution frame delta')
type Previous = { revision: number; snapshotHash: string; state: Arrays; [storageDelta]?: Delta }

function invalid(): never {
  return runtimeError('RUNTIME_RECEIPT_INVALID', '执行快照检查点或增量无效。')
}

export function writeDeltaEnabled(taskRootId: string, percent = process.env.AGENT_FRAME_DELTA_PERCENT ?? '0') {
  if (percent === '100') return true
  if (!/^[1-9]\d?$/.test(percent)) return false
  return parseInt(runtimeJsonHash({ taskRootId }).slice(0, 8), 16) % 100 < Number(percent)
}

function commonPrefix(previous: unknown[], current: unknown[], inherited = previous.length) {
  const limit = Math.min(inherited, current.length)
  let n = 0
  while (n < limit && isDeepStrictEqual(previous[n], current[n])) n++
  return n
}

/** A replacement is a shorter retained prefix plus the entire new tail.
 * Only the prefix inherited from the checkpoint can be reused on the next
 * write, so no intermediate delta or cached manuscript is needed to decode. */
export function encodeFrame(taskRootId: string, revision: number, full: Prisma.InputJsonValue,
  state: Arrays, previous?: Previous): Prisma.InputJsonValue {
  if (!previous || revision % frameBlockSize === 0 || !writeDeltaEnabled(taskRootId)) return full
  const size = Buffer.byteLength(JSON.stringify(full))
  if (size < 16 * 1024) return full
  const parent = previous[storageDelta]
  const messages = commonPrefix(previous.state.messages, state.messages, parent?.messages)
  const signatures = commonPrefix(previous.state.successfulToolSignatures, state.successfulToolSignatures, parent?.signatures)
  if (!messages && !signatures) return full
  const value = full as Prisma.InputJsonObject
  const encoded = { ...value,
    messages: (value.messages as Prisma.InputJsonArray).slice(messages),
    successfulToolSignatures: (value.successfulToolSignatures as Prisma.InputJsonArray).slice(signatures),
    frameDelta: { version: 1, taskRootId, revision, baseRevision: parent?.baseRevision ?? previous.revision,
      baseHash: parent?.baseHash ?? previous.snapshotHash, messages, signatures } satisfies Delta,
  }
  return Buffer.byteLength(JSON.stringify(encoded)) <= size * 0.75 ? encoded : full
}

export function frameDelta(taskRootId: string, revision: number, snapshot: unknown) {
  if (!snapshot || typeof snapshot !== 'object' || !Object.prototype.hasOwnProperty.call(snapshot, 'frameDelta')) return
  const parsed = deltaSchema.safeParse((snapshot as { frameDelta: unknown }).frameDelta)
  if (!parsed.success) return invalid()
  const delta = parsed.data
  if (delta.taskRootId !== taskRootId || delta.revision !== revision || delta.baseRevision >= revision
    || delta.baseRevision < revision - revision % frameBlockSize || (!delta.messages && !delta.signatures)) return invalid()
  return delta
}

type Base = { revision: number; snapshotHash: string; state: Arrays }
export function expandFrame(snapshot: unknown, delta: Delta, base?: Base) {
  if (!base || base.revision !== delta.baseRevision || base.snapshotHash !== delta.baseHash
    || base.state.messages.length < delta.messages || base.state.successfulToolSignatures.length < delta.signatures
    || !snapshot || typeof snapshot !== 'object' || Object.getPrototypeOf(snapshot) !== Object.prototype) return invalid()
  const { frameDelta: marker, messages, successfulToolSignatures, ...fields } = snapshot as Record<string, unknown>
  if (!isDeepStrictEqual(marker, delta) || !Array.isArray(messages) || !Array.isArray(successfulToolSignatures)
    || Object.prototype.hasOwnProperty.call(fields, '__proto__')) return invalid()
  return { ...fields, messages: base.state.messages.slice(0, delta.messages).concat(messages),
    successfulToolSignatures: base.state.successfulToolSignatures.slice(0, delta.signatures).concat(successfulToolSignatures) }
}

export const frameStamp = Prisma.sql`concat_ws('/', current_database(), pg_postmaster_start_time()::text,
  pg_relation_filenode(f.tableoid)::text, f.xmin::text, f.ctid::text)`

type BaseRow = { revision: number; snapshotHash: string; previousHash: string | null; predecessor: string | null
  stamp: string; body: string | null; event: unknown }

export function frameRange(start: number, end: number) {
  if (start > end || end - start >= frameBlockSize) return invalid()
  return Array.from({ length: end - start + 1 }, (_, i) => start + i)
}

/** One query for a bounded page of distinct checkpoints. Require the original
 * state receipt, owner and predecessor even when a target was already checked. */
export async function loadFrameBases(tx: Pick<RuntimeTx, '$queryRaw'>, taskRootId: string,
  deltas: Delta[], verify: (snapshot: unknown, hash: string) => Arrays) {
  const bases = new Map<number, Base & { stamp: string }>()
  if (!deltas.length) return bases
  const ids = [...new Set(deltas.map(delta => delta.baseRevision))]
  const links = [...new Set(deltas.flatMap(delta => frameRange(delta.baseRevision, delta.revision - 1)))]
  const rows = await tx.$queryRaw<BaseRow[]>`
    SELECT f.revision, f.snapshot_hash AS "snapshotHash", f.previous_hash AS "previousHash",
      p.snapshot_hash AS predecessor, ${frameStamp} AS stamp, o.payload AS event,
      CASE WHEN f.revision IN (${Prisma.join(ids)}) THEN f.snapshot::text END AS body
    FROM agent_execution_frames f
    LEFT JOIN agent_execution_frames p ON p.task_root_id = f.task_root_id AND p.revision = f.revision - 1
    JOIN agent_execution_outbox o ON o.task_root_id = f.task_root_id AND o.run_id = f.origin_run_id
      AND o.type = 'execution.state.saved' AND o.event_key = 'state:' || f.task_root_id || ':' || f.revision::text
    WHERE f.task_root_id = ${taskRootId} AND f.revision IN (${Prisma.join(links)})`
  if (rows.length !== links.length) return invalid()
  for (const { revision, snapshotHash, previousHash, predecessor, body, stamp, event } of rows) {
    if ((revision > 0 ? !predecessor || predecessor !== previousHash : previousHash !== null)
      || runtimeJsonHash(event) !== runtimeJsonHash({ revision, snapshotHash, previousHash })) return invalid()
    if (body === null) continue
    const snapshot: unknown = JSON.parse(body)
    if (frameDelta(taskRootId, revision, snapshot)) return invalid()
    bases.set(revision, { revision, snapshotHash, stamp, state: verify(snapshot, snapshotHash) })
  }
  if (bases.size !== ids.length) return invalid()
  return bases
}
