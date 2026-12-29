import { Prisma } from '@prisma/client'
import { inkTraceErrors, inkTraceSubjects, type AdminInkRun, type AdminInkRuns,
  type AdminInkRunsQuery, type AdminInkStep } from '../../../shared/contracts/admin-ink.js'
import { attachInkCosts } from './costs.js'
import { facts, hasMemory, notes, pending, runWindow, steps } from './facts.js'
import { attachDecisions } from './decisions.js'
import { displayName, integer, missing, pagination, pick, type Reader } from './sql.js'
import { buckets, readInkStats, sampleColumns, type Bucket } from './stats.js'

type Step = Omit<AdminInkStep, 'at'> & { at?: number }
type RunRow = Pick<AdminInkRun, 'id' | 'at' | 'kind' | 'status' | 'traced' | 'error' | 'settlement' | 'duplicates'> & {
  total: number; owner: string; nickname: string; duration: number | null; first_ms: number | null
  received: number | null; applied: number | null; client_failed: number | null; steps: Step[] | null
  reply_source: AdminInkRun['replySource']; published: number | null
  notified: boolean | null; buckets: Bucket[] | null
  task: boolean; mode: NonNullable<AdminInkRun['task']>['mode']; progress: NonNullable<AdminInkRun['task']>['status']
  returned: boolean | null; memory: boolean; notes: number | null; read_ms: number | null
  memory_write: NonNullable<AdminInkRun['memory']>['write']; memory_sync: NonNullable<AdminInkRun['memory']>['sync']
}

function date(value?: number | null) {
  return value == null ? null : new Date(value).toISOString()
}

function toRun(row: RunRow): AdminInkRun {
  return {
    user: { id: row.owner, nickname: displayName(row.nickname) }, id: row.id, at: row.at, kind: row.kind, status: row.status,
    replySource: row.reply_source, decisions: [],
    traced: row.traced, error: row.error, duplicates: row.duplicates, settlement: row.settlement,
    durationMs: row.duration, firstResponseMs: row.first_ms, receivedAt: date(row.received),
    appliedAt: date(row.applied), applyFailedAt: date(row.client_failed),
    steps: row.steps?.map(step => ({ ...step, name: step.name ?? null, at: date(step.at) })) ?? null,
    task: row.task ? { mode: row.mode, status: row.progress, returned: row.returned || null, notified: row.notified || null,
      resultPublishedAt: row.returned ? date(row.published) : null } : null,
    memory: row.memory ? { count: row.notes, readMs: row.read_ms, write: row.memory_write, sync: row.memory_sync } : null,
  }
}

// The model may propose arbitrary names. Only the actual server registry
// and built-in discovery/routing tools are eligible for the admin view.
async function stepProjection() {
  const { toolRegistry } = await import('../ink-assistant/tool-loop.js')
  const names = ['ink_tools', 'ink_find', 'ink_studio', 'unavailable', ...toolRegistry.map(tool => tool.definition.function.name)]
  return Prisma.sql`CASE WHEN jsonb_typeof(t.data#>'{tools,steps}')='array' OR f.traced THEN (
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'name', ${pick(Prisma.sql`s->>'name'`, names)},
      'source', ${pick(Prisma.sql`s->>'source'`, ['model','confirmation'])},
      'readOnly', CASE WHEN jsonb_typeof(s->'readOnly')='boolean' THEN s->'readOnly' END,
      'state', coalesce(${pick(Prisma.sql`s->>'state'`, ['ok','failed','pending','unknown'])},'unknown'),
      'at', ${integer(Prisma.sql`s->>'at'`)}, 'durationMs', ${integer(Prisma.sql`s->>'durationMs'`)},
      'subject', ${pick(Prisma.sql`s->>'subject'`, inkTraceSubjects)},
      'commit', ${pick(Prisma.sql`s->>'commit'`, ['ok','failed'])},
      'error', ${pick(Prisma.sql`s->>'error'`, inkTraceErrors)}
    )) ORDER BY ordinal),'[]'::jsonb)
    FROM jsonb_array_elements(${steps}) WITH ORDINALITY AS entries(s,ordinal) WHERE ordinal <= 64
  ) END`
}

export async function readInkRuns(db: Reader, q: AdminInkRunsQuery, now: Date, id?: string): Promise<AdminInkRuns> {
  if (id && !q.userId) throw missing()
  const window = runWindow(q, now)
  const stats = q.tab === 'users' || q.tab === 'stats'
  const ordered = Prisma.sql`ORDER BY at DESC,owner,id`
  // Keep keys and, for statistics, scalar samples. Expand step metadata and
  // inspect settlement state for the selected page, not every account.
  const rows = await db.$queryRaw<RunRow[]>`WITH ${facts(q, window, id, now)},
    matches AS (SELECT owner,id,at ${stats ? sampleColumns : Prisma.empty} FROM facts),
    counts AS (SELECT count(*)::int AS total FROM matches),
    page AS (SELECT owner,id,at FROM matches ${ordered} LIMIT ${q.pageSize}
      OFFSET (SELECT least(${q.page-1}::bigint,greatest(total-1,0)/${q.pageSize}::bigint)*${q.pageSize} FROM counts)),
    details AS (
      SELECT f.owner,u.nickname,f.id,f.at,f.kind,f.status,f.traced,f.error,f.duration::float8,f.first_ms::float8,
        f.received::float8,f.applied::float8,f.client_failed::float8,f.duplicates::int,
        ${await stepProjection()} AS steps,
        f.reply_source, ${pending} AS settlement,
        f.task, ${pick(Prisma.sql`t.data#>>'{delivery,mode}'`, ['delegate','search','cover'])} AS mode,
        f.progress, f.returned, f.notified, f.published::float8,
        ${hasMemory} AS memory, ${notes} AS notes,f.read_ms::float8,f.memory_write,f.memory_sync
      FROM page p JOIN raw f ON f.owner=p.owner AND f.id=p.id
        JOIN ink_assistant_turns t ON t.owner=p.owner AND t.id=p.id
        JOIN users u ON u.id=p.owner JOIN ink_assistant_accounts i ON i.owner=p.owner
    )
    SELECT total,d.* ${stats ? Prisma.sql`, CASE WHEN row_number() OVER (${ordered})=1 THEN ${buckets(now)} END AS buckets` : Prisma.empty}
    FROM counts LEFT JOIN details d ON true ${ordered}`
  const items = rows.filter(row => row.id).map(toRun)
  await attachDecisions(db, items, now)
  await attachInkCosts(db, items, now, q.tab)
  const summary = stats ? await readInkStats(db, q, now, rows[0].buckets!) : null
  return { ...window, tab: q.tab, snapshotAt: now.toISOString(), items, summary,
    pagination: pagination(q.page, q.pageSize, rows[0].total) }
}

export async function readInkRun(db: Reader, userId: string, id: string, now: Date) {
  const [run] = (await readInkRuns(db, { userId, tab: 'runs', page: 1, pageSize: 1 }, now, id)).items
  if (!run) throw missing()
  return run
}
