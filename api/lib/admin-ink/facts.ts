import { Prisma } from '@prisma/client'
import { adminInkKinds, adminInkRetentionDays, inkReplySources, inkTraceErrors, type AdminInkRunsQuery } from '../../../shared/contracts/admin-ink.js'
import { day } from '../ink-assistant/allowance.js'
import { arrayOf, holds, integer, pick } from './sql.js'
import { checkpoint, delegated, notified, progress, returned, task } from './tasks.js'
import { awaitingCards } from './decisions.js'

export function runWindow(q: AdminInkRunsQuery, now: Date) {
  const earliest = +now - adminInkRetentionDays * day
  const from = Math.max(earliest, q.from ? Date.parse(q.from) : q.userId ? earliest : +now - 7 * day)
  const to = Math.min(+now, q.to ? Date.parse(q.to) : +now)
  return { from: new Date(Math.min(from, +now)).toISOString(), to: new Date(Math.max(to, earliest)).toISOString() }
}

export const trace = Prisma.sql`CASE WHEN t.data#>>'{trace,v}'='1' THEN t.data->'trace' END`
export const steps = arrayOf(Prisma.sql`t.data#>'{tools,steps}'`)
export const notes = Prisma.sql`CASE WHEN jsonb_typeof(i.data->'notes')='array'
  THEN jsonb_array_length(i.data->'notes') END`
export const active = Prisma.sql`kind NOT IN ('unknown','notice','result','proactive')`
const phase = Prisma.sql`t.data->>'phase'`
const measured = (field: string) => integer(Prisma.sql`(${trace})->>${field}::text`)
const started = measured('startedAt')
const finished = measured('finishedAt')
const kind = pick(Prisma.sql`(${trace})->>'kind'`, adminInkKinds)
const error = pick(Prisma.sql`(${trace})->>'error'`, inkTraceErrors)
// Never infer the operation from user/model prose. A child cancellation
// controls a different request; the cancelled task itself is not a success.
const effect = Prisma.sql`CASE WHEN t.data#>>'{turn,id}'=t.id::text AND ${phase}='done' THEN
  CASE (${trace})->>'effect'
    WHEN 'card-used' THEN CASE WHEN t.data#>>'{redemption,usedBy}'=t.id::text
      AND t.data#>'{turn,reply,creditsChanged}'='true'::jsonb AND EXISTS (
        SELECT FROM credit_reset_cards c WHERE c.user_id=t.owner AND c.use_key='agent:'||t.id::text
          AND c.id=t.data#>>'{redemption,cardId}' AND c.used_at IS NOT NULL) THEN 'card-used' END
    WHEN 'withdrawn' THEN CASE WHEN t.data#>>'{turn,reply,component,status}'='withdrawn' AND EXISTS (
      SELECT FROM ink_assistant_turns p WHERE p.owner=t.owner AND p.id=CASE WHEN t.data->>'withdrawing'
        ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (t.data->>'withdrawing')::uuid END
        AND p.data#>>'{turn,id}'=p.id::text AND p.data->>'epoch'=t.data->>'epoch' AND p.data->>'phase'='done'
        AND p.data#>>'{turn,reply,component,status}'='withdrawn'
        AND p.data#>'{delivery,target}'=t.data#>'{turn,reply,component,target}') THEN 'withdrawn' END
    WHEN 'pause-requested' THEN CASE WHEN length(t.data#>>'{pause,runId}')>0 THEN 'pause-requested' END
    WHEN 'drawn' THEN CASE WHEN t.data#>>'{turn,reply,component,kind}'='picture'
      AND t.data#>>'{picture,asset,url}'=t.data#>>'{turn,reply,component,url}'
      AND t.data#>>'{picture,asset,url}'='/api/ink-assistant/pictures/'||(t.data#>>'{picture,asset,id}')
      AND length(t.data#>>'{picture,stamp}')>0 AND EXISTS (SELECT FROM ink_assistant_drawings d
        WHERE d.owner=t.owner AND d.request_id=t.id AND d.operation_id=t.data#>>'{picture,operation}'
          AND d.asset_id::text=t.data#>>'{picture,asset,id}' AND d.pixels IS NOT NULL AND NOT d.dismissed) THEN 'drawn' END
    WHEN 'cover-applied' THEN CASE WHEN t.data#>>'{turn,reply,component,kind}'='applied'
      AND length(t.data#>>'{turn,reply,component,novelId}')>0 THEN 'cover-applied' END
  END END`
const terminal = Prisma.sql`CASE
  WHEN t.data->>'outcome'='cancelled' OR NOT t.data ? 'withdrawing'
    AND t.data#>>'{turn,reply,component,status}'='withdrawn' THEN 'cancelled'
  WHEN ${phase}='unknown' OR t.data#>>'{turn,reply,failure}'='unknown' THEN 'unknown'
  WHEN t.data#>>'{turn,reply,delivery}'='not-sent' OR t.data#>>'{turn,reply,failure}' IN ('unavailable','refused','stale','quota')
    OR (${trace})->>'error' IN ('interrupted','commit_failed','timeout','denied','invalid','unavailable','conflict') THEN 'failed'
  WHEN ${phase} IN ('done','pending','queued','cancel-pending') THEN ${phase} ELSE 'unknown' END`

// A settled dispute is historical evidence, not a new pending debit.
// Never join by ID alone. Continuations may have an independent request ID.
export const chargeTurn = Prisma.sql`coalesce(c.data->>'turnId', c.request_id::text)`
export const pending = Prisma.sql`(
  SELECT CASE WHEN bool_or(jsonb_typeof(h->'disputed')='object') THEN 'disputed'
    WHEN count(*)>0 THEN 'pending' END
  FROM jsonb_array_elements(${holds(Prisma.sql`(i.data->'budget')`)} ||
    ${holds(Prisma.sql`(i.data#>'{platform,budget}')`)}) h
  WHERE coalesce(h->>'turnId',h->>'request')=t.id::text
)`
export const abnormal = Prisma.sql`(status IN ('failed','attention','unknown') OR run_state='unknown' OR choice='unknown' OR error IS NOT NULL OR duplicates > 0 OR
  client_failed IS NOT NULL OR problem_step OR memory_error OR dispute OR unresolved)`
export const hasMemory = Prisma.sql`(kind IN ('remember','forget','assistantMemory','global-memory') OR
  read_ms IS NOT NULL OR memory_write IS NOT NULL OR memory_sync IS NOT NULL OR memory_step)`

// Build only scalar projections. Postgres inlines unused fields out of the
// common page/count query. Never return a journal, profile JSON, or ledger.
export function facts(q: AdminInkRunsQuery, window?: { from: string; to: string }, id?: string, now = new Date()) {
  const where = [Prisma.sql`t.data->>'followUp' IS DISTINCT FROM 'true'`,
    Prisma.sql`(t.data#>>'{turn,at}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'`]
  if (q.userId) where.push(Prisma.sql`t.owner=${q.userId}`)
  if (id) where.push(Prisma.sql`t.id=${id}::uuid`)
  // Canonical UTC ISO strings written by the journal, not locale dates.
  if (window) where.push(Prisma.sql`t.data#>>'{turn,at}' >= ${window.from} AND t.data#>>'{turn,at}' < ${window.to}`)
  const filters: Prisma.Sql[] = []
  if (q.kind) filters.push(Prisma.sql`kind=${q.kind}`)
  if (q.status) filters.push(Prisma.sql`status=${q.status}`)
  if (q.tab === 'tools') filters.push(Prisma.sql`tool_count > 0`)
  if (q.tab === 'memory') filters.push(hasMemory)
  if (q.tab === 'errors') filters.push(abnormal)
  if (q.tab === 'tasks') filters.push(Prisma.sql`task`)
  // For cumulative counts and the exceptions filter, aggregate each owner's
  // disputed receipts and reservations once, independently of the turn count.
  const anomalies = !window || q.tab === 'errors'
  const issues = anomalies ? Prisma.sql`issues AS (
    SELECT c.owner, ${chargeTurn} AS turn_id FROM ink_assistant_charges c
      WHERE c.data ? 'disputed' ${q.userId ? Prisma.sql`AND c.owner=${q.userId}` : Prisma.empty}
      GROUP BY 1,2
  ), outstanding AS (
    SELECT i.owner, coalesce(h->>'turnId',h->>'request') AS turn_id FROM ink_assistant_accounts i
      CROSS JOIN LATERAL jsonb_array_elements(${holds(Prisma.sql`(i.data->'budget')`)} ||
        ${holds(Prisma.sql`(i.data#>'{platform,budget}')`)}) h
      WHERE (jsonb_typeof(h->'disputed')='object' OR h->>'phase'='unresolved')
        ${q.userId ? Prisma.sql`AND i.owner=${q.userId}` : Prisma.empty}
      GROUP BY 1,2
  ),` : Prisma.empty
  const controls = Prisma.sql`controls AS MATERIALIZED (${awaitingCards(q, now,
    window?.from ?? new Date(+now - adminInkRetentionDays * day).toISOString(), id)}),`
  return Prisma.sql`${issues} ${controls} base AS NOT MATERIALIZED (
    SELECT t.owner,t.id,t.seq, t.data#>>'{turn,at}' AS at, (${trace}) IS NOT NULL AS traced,
      coalesce(${kind}, CASE WHEN t.data ? 'observation' OR t.data ? 'feedback' THEN 'proactive'
        WHEN t.data ? 'completedRun' THEN 'result' WHEN t.data ? 'notification' AND NOT (t.data ? 'delivery')
          THEN 'notice' ELSE 'unknown' END) AS kind,
      ${terminal} AS run_state, ${error} AS error, ${measured('duplicates')} AS duplicates,
      ${pick(Prisma.sql`(${trace})->>'replySource'`, inkReplySources)} AS reply_source,
      (${trace})#>>'{decision,state}' AS decision_state, (${trace})#>>'{decision,commit}' AS decision_commit,
      (${trace})->>'choice' AS choice,
      (t.owner,t.id) IN (SELECT owner,id FROM controls) AS open_card,
      ${effect} AS effect, t.data ? 'pause' AS pause, t.data ? 'withdrawing' AS withdrawal,
      t.data ? 'picture' AS drawing,
      (t.data->>'createdBook'='true' OR t.data#>>'{turn,reply,messagesChanged}'='true' OR
        t.data#>>'{turn,reply,settingsChanged}' IN ('library','preferences','profile')) AS changed,
      CASE WHEN ${finished} >= ${started} THEN ${finished} - ${started} END AS duration,
      ${measured('firstResponseMs')} AS first_ms, ${measured('receivedAt')} AS received,
      ${measured('appliedAt')} AS applied, ${measured('applyFailedAt')} AS client_failed,
      ${measured('memoryReadMs')} AS read_ms, ${pick(Prisma.sql`(${trace})->>'memoryWrite'`, ['ok','failed'])} AS memory_write,
      ${pick(Prisma.sql`(${trace})->>'memorySync'`, ['ok','failed','pending'])} AS memory_sync,
      ((${trace})->>'memoryWrite'='failed' OR (${trace})->>'memorySync'='failed') AS memory_error,
      EXISTS (SELECT FROM jsonb_array_elements(${steps}) s WHERE s->>'subject'='memory'
        OR s->>'name' IN ('assistant_memory_find','assistant_memory_save','assistant_memory_toggle','assistant_memory_forget')) AS memory_step,
      jsonb_array_length(${steps}) AS tool_count,
      EXISTS (SELECT FROM jsonb_array_elements(${steps}) s WHERE coalesce(s->>'state','unknown') NOT IN ('ok','pending')
        OR s->>'commit'='failed') AS problem_step,
      EXISTS (SELECT FROM jsonb_array_elements(${steps}) s WHERE s->>'state'='pending') AS pending_step,
      ${task} AS task, ${delegated} AS delegated, ${progress} AS progress, ${checkpoint} AS checkpoint,
      ${returned} AS returned, ${notified} AS notified, ${measured('resultPublishedAt')} AS published,
      ${anomalies ? Prisma.sql`issues.owner IS NOT NULL AS dispute, outstanding.owner IS NOT NULL AS unresolved`
        : Prisma.sql`false AS dispute, false AS unresolved`}
    FROM ink_assistant_turns t
    ${anomalies ? Prisma.sql`LEFT JOIN issues ON issues.owner=t.owner AND issues.turn_id=t.id::text
      LEFT JOIN outstanding ON outstanding.owner=t.owner AND outstanding.turn_id=t.id::text` : Prisma.empty}
    WHERE ${Prisma.join(where, ' AND ')}
  ), raw AS NOT MATERIALIZED (
    SELECT base.*, CASE
      WHEN run_state IN ('failed','cancelled') THEN run_state
      WHEN decision_state='denied' OR decision_commit='failed' OR progress IN ('failed','uncreated') THEN 'failed'
      WHEN decision_state='cancelled' OR choice='cancelled' OR kind='actionCancel' AND run_state='done' OR progress='withdrawn' THEN 'cancelled'
      WHEN progress IN ('approval','question') OR progress='attention' AND checkpoint THEN 'awaiting'
      WHEN progress IN ('attention','held','paused','changed') THEN 'attention'
      WHEN run_state='queued' AND progress='running' THEN 'running'
      WHEN run_state='done' AND open_card THEN 'awaiting'
      WHEN run_state='done' AND pause AND effect='pause-requested' THEN 'pending'
      WHEN run_state='done' AND (pause OR (withdrawal OR kind='withdraw') AND effect IS DISTINCT FROM 'withdrawn'
        OR kind='redeem' AND effect IS DISTINCT FROM 'card-used'
        OR (kind='draw' OR drawing) AND effect IS DISTINCT FROM 'drawn'
        OR kind='apply-cover' AND effect IS DISTINCT FROM 'cover-applied'
        OR kind IN ('delegate','search','cover') AND NOT coalesce(delegated,false)
        OR error='no_receipt') THEN 'unknown'
      WHEN run_state='done' AND (choice='unknown' OR choice IS NULL AND kind IN (
        'profileAvatarConfirm','profileAvatarCancel','communitySendConfirm','communitySendCancel',
        'authorModelConfirm','authorModelCancel','global-memory','draftBook','studioConfirm','studioCancel','craftConfirm')
        AND NOT coalesce(task,false) AND (kind='craftConfirm' OR NOT coalesce(changed,false))) THEN 'unknown'
      ELSE run_state END AS status
    FROM base
  ), facts AS NOT MATERIALIZED (SELECT * FROM raw ${filters.length ? Prisma.sql`WHERE ${Prisma.join(filters,' AND ')}` : Prisma.empty})`
}
