import { Prisma, type PrismaClient } from '@prisma/client'
import { adminInkRetentionDays } from '../../../shared/contracts/admin-ink.js'
import { day } from './allowance.js'

const interval = 60_000
const pageSize = 16
const lifetime = adminInkRetentionDays * day
type Cursor = { owner: string; seq?: bigint }
type Row = { id: string; seq: bigint; revision: string; eligible: boolean | null }

// A positive settlement chain avoids rescanning the owner's entire ledger
// for continuations. Neither the absence of a hold nor phase=done proves it.
// The mandatory first sample doubles as a one-shot guard, without writing
// a tombstone. Keep the terminal stamp: finishTrace uses it to prevent replay.
function eligible(cutoff: number) {
  return Prisma.sql`
    d @> '{"phase":"done","trace":{"v":1,"kind":"chat","timingsRetirable":true,"duplicates":0}}'
    AND tr->>'replySource' IN ('model','mixed','tool_receipt')
    AND NOT tr ?| ARRAY['error','applyFailedAt','taskStatus','resultPublishedAt','decision']
    AND (NOT tr ?| ARRAY['memoryWrite','memorySync'] OR tr @> '{"memoryWrite":"ok","memorySync":"ok"}')
    AND NOT d ?| ARRAY['followUp','hidden','approvalId','approvalKey','actionOffer','actionSource','actionConsumedBy',
      'confirmedAction','delivery','pause','chatRetry','pendingDevice','deviceClaim','resumeOffer','studioOffer',
      'craftOffer','profileAvatarOffer','communitySendOffer','authorModelOffer','globalMemory','waitingForPicture',
      'picture','offer','redemption','withdrawing','resumeReceipt','approvedOrder','accepted','confirmBookTitle','confirmBookGenre']
    AND (NOT d ? 'outcome' OR d->>'outcome'='done')
    AND d#>>'{turn,id}'=id::text AND NOT (d->'turn') ? 'resentAt'
    AND jsonb_typeof(d#>'{turn,reply}')='object'
    AND NOT (d#>'{turn,reply}') ?| ARRAY['delivery','failure','retryAttempt','component','form','deviceReady','absent']
    AND jsonb_typeof(tr->'startedAt')='number' AND tr->'startedAt' > '0'::jsonb
    AND jsonb_typeof(tr->'finishedAt')='number'
    AND tr->'finishedAt' BETWEEN tr->'startedAt' AND to_jsonb(${cutoff - 1}::bigint)
    AND jsonb_typeof(tr->'firstResponseMs')='number'
    AND CASE WHEN tr->>'startedAt' ~ '^[0-9]{1,15}$' AND tr->>'finishedAt' ~ '^[0-9]{1,15}$'
      AND tr->>'firstResponseMs' ~ '^[0-9]{1,15}$' THEN
      (tr->>'startedAt')::bigint + (tr->>'firstResponseMs')::bigint <= (tr->>'finishedAt')::bigint
      AND d#>>'{turn,at}' BETWEEN
        to_char(to_timestamp((tr->>'startedAt')::bigint/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        AND to_char(to_timestamp((tr->>'finishedAt')::bigint/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ELSE false END
    AND d#>>'{turn,at}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    AND d#>>'{turn,at}' < ${new Date(cutoff).toISOString()}
    AND (NOT tr ? 'memoryReadMs' OR jsonb_typeof(tr->'memoryReadMs')='number' AND tr->'memoryReadMs' >= '0'::jsonb)
    AND ((NOT d ? 'clientTicket' AND tr->'receivedAt' BETWEEN tr->'finishedAt' AND to_jsonb(${cutoff - 1}::bigint))
      OR (NOT tr ? 'receivedAt' AND d->>'clientTicket' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
    AND (NOT tr ? 'appliedAt' OR tr->'appliedAt' BETWEEN tr->'startedAt' AND to_jsonb(${cutoff - 1}::bigint))
    AND CASE WHEN NOT d ? 'tools' THEN true WHEN jsonb_typeof(steps)='array' THEN
      NOT EXISTS (SELECT FROM jsonb_array_elements(steps) s WHERE (
        s @> '{"state":"ok","source":"model"}' AND NOT s ? 'error'
        AND s->'at' BETWEEN tr->'startedAt' AND tr->'finishedAt'
        AND jsonb_typeof(s->'durationMs')='number' AND s->'durationMs' >= '0'::jsonb
        AND (s @> '{"readOnly":true}' AND NOT s ? 'commit' OR s @> '{"readOnly":false,"commit":"ok"}')
        AND (s->>'subject' NOT IN ('assistantName','assistantLook') OR NOT s ? 'subject'
          OR s @> '{"readOnly":true}' OR tr ? 'appliedAt')
      ) IS NOT TRUE) ELSE false END`
}

// Call only inside the dispatch transaction, after the existing availability
// check. Scan the scroll index before filtering, so a protected page is
// bounded too. Reverse scans use the opposite end of the same index.
export async function retireTracePage(tx: Prisma.TransactionClient, cursor: Cursor | undefined, now: number, reverse: boolean) {
  const [gate] = await tx.$queryRaw<{ acquired: boolean; clock: bigint }[]>`
    SELECT set_config('lock_timeout','25ms',true) AS wait_limit, set_config('statement_timeout','200ms',true) AS query_limit,
      pg_try_advisory_xact_lock(hashtext('ink-trace-retention')) AS acquired,
      floor(extract(epoch FROM transaction_timestamp())*1000)::bigint AS clock`
  if (!gate.acquired) return cursor
  const cutoff = Math.min(now, Number(gate.clock)) - lifetime
  if (!Number.isSafeInteger(cutoff) || cutoff <= 0 || cutoff > 8_640_000_000_000_000) return cursor
  const direction = reverse ? Prisma.sql`DESC` : Prisma.sql`ASC`
  const comparison = reverse ? Prisma.sql`<` : Prisma.sql`>`
  const owner = cursor?.seq !== undefined ? cursor.owner : (await tx.$queryRaw<{ owner: string }[]>`
    SELECT owner FROM ink_assistant_turns
    ${cursor ? Prisma.sql`WHERE owner ${comparison} ${cursor.owner}` : Prisma.empty}
    ORDER BY owner ${direction} LIMIT 1`)[0]?.owner
  if (owner === undefined) return
  const order = reverse ? Prisma.sql`ASC` : Prisma.sql`DESC`
  const rows = await tx.$queryRaw<Row[]>`
    WITH page AS MATERIALIZED (
      SELECT id,seq,xmin::text AS revision,
        CASE WHEN recheck_at IS NULL AND pg_column_size(data) <= 65536 THEN data END AS d
      FROM ink_assistant_turns WHERE owner=${owner}
        ${cursor?.seq === undefined ? Prisma.empty : Prisma.sql`AND seq ${reverse ? Prisma.sql`>` : Prisma.sql`<`} ${cursor.seq}`}
      ORDER BY seq ${order} LIMIT ${pageSize}
    )
    SELECT id,seq,revision,(${eligible(cutoff)}) AS eligible
    FROM (SELECT *, d->'trace' AS tr, d#>'{tools,steps}' AS steps FROM page) p ORDER BY seq ${order}`
  const next: Cursor = rows.length < pageSize ? { owner } : { owner, seq: rows[rows.length - 1].seq }
  const candidates = rows.filter(r => r.eligible)
  if (!candidates.length) return next

  // Same lock order as business saves and ACKs. If either row changed
  // since selection, leave the new evidence untouched until another pass.
  const [account] = await tx.$queryRaw<{ epoch: number; version: number }[]>`
    SELECT data->'epoch' AS epoch, data->'version' AS version FROM ink_assistant_accounts
    WHERE owner=${owner} AND jsonb_typeof(data->'profile')='object'
      AND NOT data ?| ARRAY['proof','drawing','activeDevice']
      AND jsonb_typeof(data->'budget')='object' AND jsonb_typeof(data#>'{platform,budget}')='object'
      AND NOT (data->'platform') ? 'proof'
      AND NOT (data->'budget') ?| ARRAY['hold','parallel','unresolved']
      AND NOT (data#>'{platform,budget}') ?| ARRAY['hold','parallel','unresolved']
    FOR UPDATE SKIP LOCKED`
  if (!account || !Number.isSafeInteger(account.epoch) || !Number.isSafeInteger(account.version) ||
      account.epoch < 0 || account.version < 0) return next
  const keys = Prisma.join(candidates.map(r => Prisma.sql`(${r.id}::uuid,${r.seq}::bigint,${r.revision}::text)`))
  await tx.$executeRaw`
    WITH targets AS (
      SELECT t.id FROM ink_assistant_turns t JOIN (VALUES ${keys}) p(id,seq,revision)
        ON t.id=p.id AND t.seq=p.seq AND t.xmin::text=p.revision
      WHERE t.owner=${owner} AND t.recheck_at IS NULL
        AND t.data @> '{"phase":"done","trace":{"v":1,"timingsRetirable":true}}'
        AND t.data->'epoch'=to_jsonb(${account.epoch}::bigint)
        AND t.data->>'version' ~ '^[0-9]{1,15}$'
        AND t.data->'version' BETWEEN '0'::jsonb AND to_jsonb(${account.version}::bigint)
      FOR UPDATE OF t SKIP LOCKED
    )
    UPDATE ink_assistant_turns t SET data =
      (t.data - 'clientTicket' #- '{trace,firstResponseMs}' #- '{trace,memoryReadMs}') ||
      CASE WHEN t.data ? 'tools' THEN jsonb_build_object('tools',
        jsonb_set(t.data->'tools','{steps}',(SELECT coalesce(jsonb_agg(s - 'durationMs' ORDER BY n),'[]'::jsonb)
          FROM jsonb_array_elements(t.data#>'{tools,steps}') WITH ORDINALITY AS steps(s,n))))
        ELSE '{}'::jsonb END
    FROM targets WHERE t.owner=${owner} AND t.id=targets.id`
  return next
}

export function createTraceRetention(db: PrismaClient, now: () => number) {
  // Keep only the current index position in process. A restart can repeat
  // reads but not rewrites. Vary the starting end across instances/restarts.
  const reverse = Math.random() < 0.5
  let cursor: Cursor | undefined
  let due = now() + interval
  return async () => {
    const at = now()
    if (!Number.isSafeInteger(at) || at < due) return
    due = at + interval
    cursor = await db.$transaction(tx => retireTracePage(tx, cursor, at, reverse), { maxWait: 100, timeout: 1000 })
    if (!cursor) due = at + 6 * 60 * interval
  }
}
