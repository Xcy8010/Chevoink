import { Prisma } from '@prisma/client'
import { inkTaskStatuses } from '../../../shared/contracts/admin-ink.js'
import { arrayOf, integer, pick } from './sql.js'

const card = Prisma.sql`t.data#>'{turn,reply,component}'`
const recorded = Prisma.sql`CASE WHEN t.data#>>'{trace,v}'='1' THEN t.data#>>'{trace,taskStatus}' END`
const result = Prisma.sql`t.data#>'{turn,reply,component,result}'`
const sequence = integer(Prisma.sql`t.data->>'replySequence'`)
export const delegated = Prisma.sql`jsonb_typeof(t.data->'delivery')='object'`
export const task = Prisma.sql`(NOT t.data ? 'withdrawing' AND (${delegated} OR t.data ? 'completedRun' OR (${card})->>'kind'='task'
  OR (${recorded}) IS NOT NULL))`

// Legacy attention cards collapse several distinct states. Only a live
// question/approval checkpoint proves that the request is waiting on input.
export const progress = Prisma.sql`CASE WHEN NOT t.data ? 'withdrawing' THEN coalesce(${pick(recorded, inkTaskStatuses)}, CASE
  WHEN (${card})->>'kind'='task' THEN
    ${pick(Prisma.sql`(${card})->>'status'`, ['queued','withdrawn','running','done','pending','attention'])}
  WHEN t.data ? 'completedRun' AND t.data->>'notification'='result' THEN 'done' END) END`
export const checkpoint = Prisma.sql`(t.data->>'phase'='queued' AND t.data->>'approvalId'=t.data->>'answeredBy'
  AND t.data ? 'approvalKey')`

// Inbox publication, receipt by a client, and receipt of a usable result
// are three different facts. A late result must exist on the visible tail.
const visible = Prisma.sql`(t.data->>'phase'='done' AND t.data->>'hidden' IS DISTINCT FROM 'true'
  AND ${sequence} > 0 AND (NOT t.data ? 'answeredBy' OR EXISTS (
    SELECT FROM ink_assistant_turns tail WHERE tail.owner=t.owner
      AND tail.id=CASE WHEN t.data->>'answeredBy' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        THEN (t.data->>'answeredBy')::uuid END
      AND tail.data#>>'{turn,id}'=tail.id::text AND tail.data->>'followUp'='true'
      AND tail.data->>'hidden' IS DISTINCT FROM 'true' AND tail.data->>'phase'='done'
      AND tail.data#>>'{turn,resultOf}'=t.id::text AND tail.data->>'epoch'=t.data->>'epoch'
      AND tail.data->>'version'=t.data->>'version' AND tail.data->>'replySequence'=t.data->>'replySequence'
      AND tail.data#>'{turn,reply,component}'=${card})))`
export const notified = Prisma.sql`CASE WHEN t.data->>'notification'='result' AND ${visible} THEN true END`
export const returned = Prisma.sql`CASE WHEN (${card})->>'kind'='task' AND (${card})->>'status'='done'
    AND coalesce(${recorded},'done')='done' AND ${visible} THEN CASE t.data#>>'{delivery,mode}'
      WHEN 'search' THEN EXISTS (SELECT FROM jsonb_array_elements(${arrayOf(Prisma.sql`(${result})->'sources'`)}) src
        WHERE jsonb_typeof(src->'title')='string' AND src->>'url' ~ '^https?://[^/[:space:]]+' AND length(trim(src->>'title'))>0)
      WHEN 'cover' THEN EXISTS (SELECT FROM jsonb_array_elements_text(${arrayOf(Prisma.sql`(${result})->'covers'`)}) url
        WHERE url ~ '^/api/uploads/novel-covers/[a-zA-Z0-9_-]{1,200}[.](png|webp|jpe?g)$')
      WHEN 'delegate' THEN jsonb_typeof((${result})->'summary')='string' AND length(trim((${result})->>'summary'))>0
    END
  END`
