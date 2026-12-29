import { Prisma, type PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { exactDelta, readJournalEvent } from '../../api/lib/agent/event-archive-codec.js'
import { inspectEventRun } from './agent-event-eligibility.js'
import { fingerprint, planEventPage, verifyEventChange, type StoredEvent, type Conversion } from './agent-event-page.js'

const identifier = z.string().min(1).max(64).regex(/^[a-zA-Z0-9._:-]+$/)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const options = z.object({
  scope: z.object({ userId: identifier, sessionId: identifier, novelId: identifier, runId: identifier }).strict(),
  action: z.enum(['archive','restore','verify']).default('archive'),
  after: z.number().int().min(0).max(2147483647).default(0),
  confirm: digest.optional(), backupDrill: digest.optional(),
}).strict()
export type ArchiveRequest = z.input<typeof options>
type Tx = Prisma.TransactionClient
const fields = Prisma.sql`e.id, e.run_id AS "runId", e.seq, e.created_at AS "createdAt", e.type, e.payload, pg_column_size(e.payload) AS bytes`
const maxBytes = 4 * 1024 * 1024

// pg_column_size(column) includes TOAST compression. Count the *full* new
// jsonb representation, including all metadata, before touching a row.
async function smallerChanges(tx: Tx, changes: Conversion[]) {
  if (!changes.length) return []
  const sizes = await tx.$queryRaw<{ id: string; bytes: number }[]>`
    SELECT id, pg_column_size(payload) AS bytes FROM jsonb_to_recordset(
      ${JSON.stringify(changes.map(({ row, next }) => ({ id: row.id, payload: next })))}::jsonb
    ) AS changes(id text, payload jsonb)`
  const bytes = new Map(sizes.map(size => [size.id, size.bytes]))
  return changes.filter(({ row }) => (bytes.get(row.id) ?? Infinity) <= row.bytes * 0.9)
}

async function replaceAndVerify(tx: Tx, runId: string, changes: Conversion[], archive: boolean) {
  let storedBytes = 0
  for (let index = 0; index < changes.length; index += 128) {
    const batch = changes.slice(index, index + 128)
    const input = batch.map(({ row, next }) => ({ id: row.id, seq: row.seq, type: row.type, original: row.payload, replacement: next }))
    const count = await tx.$executeRaw`
      UPDATE agent_run_events e SET payload = c.replacement
      FROM jsonb_to_recordset(${JSON.stringify(input)}::jsonb) AS c(id text, seq int, type text, original jsonb, replacement jsonb)
      WHERE e.run_id = ${runId} AND e.id = c.id AND e.seq = c.seq AND e.type = c.type AND e.payload = c.original
        AND e.type IN ('text.delta','reasoning.delta')
        AND NOT EXISTS (SELECT 1 FROM agent_event_projections p WHERE p.event_id = e.id)`
    if (count !== batch.length) throw new Error('事件已变更或受保护。')
    const saved = await tx.$queryRaw<StoredEvent[]>`
      SELECT ${fields} FROM agent_run_events e WHERE e.run_id = ${runId} AND e.seq IN (${Prisma.join(input.map(item => item.seq))}) ORDER BY e.seq`
    for (const [i, change] of batch.entries()) {
      verifyEventChange(change, saved[i])
      if (archive && saved[i].bytes >= change.row.bytes) throw new Error('归档未节省空间。')
      storedBytes += saved[i].bytes
    }
  }
  return storedBytes
}

export async function maintainEventPage(db: PrismaClient, request: ArchiveRequest) {
  const { scope, action, after, confirm, backupDrill } = options.parse(request)
  const { runId } = scope
  const write = Boolean(confirm)
  if (write !== Boolean(backupDrill) || write && action === 'verify') throw new Error('预演和备份演练编号必须成对核对。')
  return db.$transaction(async tx => {
    if (!write) await tx.$executeRaw`SET TRANSACTION READ ONLY`
    await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`
    await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`
    const run = await inspectEventRun(tx, scope, write)
    const [summary] = await tx.$queryRaw<{ rows: number; deltas: number; packed: number; bytes: string; deltaBytes: string;
      toolBytes: string; finalBytes: string; otherBytes: string }[]>`
      SELECT count(*)::int AS rows, count(*) FILTER (WHERE type IN ('text.delta','reasoning.delta'))::int AS deltas,
        count(*) FILTER (WHERE type IN ('text.delta','reasoning.delta') AND jsonb_typeof(payload) = 'array')::int AS packed,
        coalesce(sum(pg_column_size(payload)),0)::text AS bytes,
        coalesce(sum(pg_column_size(payload)) FILTER (WHERE type IN ('text.delta','reasoning.delta')),0)::text AS "deltaBytes",
        coalesce(sum(pg_column_size(payload)) FILTER (WHERE type IN ('tool.call','tool.result')),0)::text AS "toolBytes",
        coalesce(sum(pg_column_size(payload)) FILTER (WHERE type = 'text.final'),0)::text AS "finalBytes",
        coalesce(sum(pg_column_size(payload)) FILTER (WHERE type NOT IN ('text.delta','reasoning.delta','tool.call','tool.result','text.final')),0)::text AS "otherBytes"
      FROM agent_run_events WHERE run_id = ${runId}`
    if (run.hold) return { hold: run.hold, changed: 0, summary }
    const starts = await tx.agentRunEvent.findMany({ where: { runId, seq: { gt: after }, type: 'message.start' },
      select: { seq: true }, orderBy: { seq: 'asc' }, take: 2 })
    if (!starts.length) return { hold: 'end', changed: 0, summary }
    const first = starts[0].seq, end = starts[1]?.seq ?? run.last
    const page = { first, endExclusive: end, nextAfter: starts[1] ? first : null, summary }
    const window = Prisma.sql`e.run_id = ${runId} AND e.seq >= ${first} AND e.seq < ${end}
      AND e.type IN ('message.start','text.delta','reasoning.delta','text.final')`
    const [size] = await tx.$queryRaw<{ rows: number; bytes: bigint; projected: boolean }[]>`
      SELECT count(*)::int AS rows, sum(octet_length(e.payload::text)) AS bytes,
        bool_or(EXISTS (SELECT 1 FROM agent_event_projections p WHERE p.event_id = e.id)) AS projected
      FROM agent_run_events e WHERE ${window}`
    if (size.projected || size.rows > 4096 || size.bytes > BigInt(maxBytes)) {
      return { ...page, hold: size.projected ? 'projection' : 'page-size', changed: 0 }
    }
    const rows = await tx.$queryRaw<StoredEvent[]>`
      SELECT ${fields} FROM agent_run_events e WHERE ${window} ORDER BY e.seq ${write ? Prisma.sql`FOR UPDATE NOWAIT` : Prisma.empty}`
    const start = readJournalEvent(rows[0])
    if (start?.type !== 'message.start' || typeof start.messageId !== 'string') return { ...page, hold: 'message', changed: 0 }
    const [owner] = action === 'verify' ? [] : await tx.$queryRaw<{ id: string; text: string[]; reasoning: string[] }[]>`
      SELECT m.id,
        ARRAY(SELECT v->>'text' FROM jsonb_array_elements(m.parts) v WHERE v->>'type' = 'text') AS text,
        ARRAY(SELECT v->>'text' FROM jsonb_array_elements(m.parts) v WHERE v->>'type' = 'reasoning') AS reasoning
      FROM agent_messages m WHERE m.id = ${start.messageId} AND m.session_id = ${scope.sessionId}
        AND m.run_id = ${runId} AND m.role = 'assistant' AND jsonb_typeof(m.parts) = 'array'
        AND octet_length(m.parts::text) <= ${maxBytes} AND NOT EXISTS (
          SELECT 1 FROM agent_run_events x WHERE x.run_id = m.run_id AND (x.seq < ${first} OR x.seq >= ${end})
            AND x.type IN ('message.start','text.delta','reasoning.delta','text.final')
            AND CASE WHEN jsonb_typeof(x.payload) = 'array' THEN x.payload->>2 ELSE x.payload->>'messageId' END = m.id)
      ${write ? Prisma.sql`FOR SHARE OF m NOWAIT` : Prisma.empty}`
    const plan = planEventPage(rows, owner, action)
    const changes = action === 'archive' ? await smallerChanges(tx, plan.changes) : plan.changes
    const skipped = plan.changes.length - changes.length
    plan.stats.noBenefit += skipped
    plan.stats.retained += skipped
    const original = fingerprint([scope, run.version, run.billingHash, run.last, first, end,
      rows.map(row => [row.id, row.seq, row.type, row.createdAt, fingerprint(exactDelta(row) ?? row.payload)])])
    const manifest = fingerprint([original, action, after, changes.map(({ row, next }) => [row.id, row.payload, next])])
    const report = { ...page, ...plan.stats, hold: null, ...(action === 'verify' ? { original } : { manifest }), candidates: changes.length,
      sourceBytes: changes.reduce((n, { row }) => n + row.bytes, 0) }
    if (!write) return { ...report, changed: 0 }
    if (!changes.length || manifest !== confirm || original !== backupDrill) throw new Error('预演已过期或恢复演练与原事件不一致。')
    const storedBytes = await replaceAndVerify(tx, runId, changes, action === 'archive')
    const current = await inspectEventRun(tx, scope, false)
    if (current.hold || current.last !== run.last || current.billingHash !== run.billingHash
      || current.version.getTime() !== run.version.getTime()) throw new Error('归档期间任务状态变化。')
    return { ...report, changed: changes.length, storedBytes }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 })
}
