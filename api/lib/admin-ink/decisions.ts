import { Prisma } from '@prisma/client'
import { adminInkRetentionDays, inkTraceErrors, type AdminInkDecision, type AdminInkRun, type AdminInkRunsQuery } from '../../../shared/contracts/admin-ink.js'
import { day } from '../ink-assistant/allowance.js'
import { adminCreditEffectiveTerm } from '../admin-credit-accounts.js'
import { arrayOf, integer, pick, type Reader } from './sql.js'

type Evidence = {
  owner: string; origin: string; idx: number; consumer: string | null
  consumed: boolean; expired: boolean; outdated: boolean; preview: boolean
  decision: AdminInkDecision['state'] | null; commit: AdminInkDecision['commit']
  error: AdminInkDecision['error']; received: number | null; applied: number | null; failed: number | null
}

function date(ms: number | null) {
  return ms == null ? null : new Date(ms).toISOString()
}

function project(row: Evidence): AdminInkDecision {
  const state = row.decision ?? (row.consumed ? 'unknown' : row.expired ? 'expired'
    : row.outdated ? 'invalidated' : row.preview ? 'awaiting' : 'unknown')
  return {
    originId: row.origin, runId: row.decision ? row.consumer : null, index: row.idx, state,
    commit: state === 'confirmed' ? row.commit : null,
    receivedAt: row.decision ? date(row.received) : null,
    appliedAt: state === 'confirmed' && row.commit === 'ok' ? date(row.applied) : null,
    applyFailedAt: state === 'confirmed' && row.commit === 'ok' ? date(row.failed) : null,
    error: row.decision ? row.error : null,
  }
}

const uuid = (value: Prisma.Sql) => Prisma.sql`CASE WHEN ${value} ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  THEN (${value})::uuid END`
const index = integer(Prisma.sql`s.data#>>'{actionOffer,traceIndex}'`)
const effect = Prisma.sql`s.data#>>'{actionOffer,action,kind}'`
const deadline = integer(Prisma.sql`s.data#>>'{actionOffer,deadline}'`)
const decision = Prisma.sql`d.data#>'{trace,decision}'`
const kind = Prisma.sql`d.data#>>'{trace,kind}'`
const bumped = Prisma.sql`${integer(Prisma.sql`d.data->>'version'`)}=${integer(Prisma.sql`s.data->>'version'`)}+1`
const stamp = (field: string) => Prisma.sql`(${integer(Prisma.sql`(d.data->'trace')->>${field}::text`)})::float8`

// Before decision metadata existed, the server fingerprint bound the
// action kind and the *visible* card id. Verify that exact command shape
// inside PostgreSQL. Neither the hash nor the card contents leave the DB.
const fingerprint = Prisma.sql`d.data->>'fingerprint'=encode(sha256(convert_to('[' || (o.data->>'epoch')
    || ',{"kind":"' || (${kind}) || '","offerId":"' || v.id::text || '"},null]', 'UTF8')), 'hex')`
const binding = Prisma.sql`CASE WHEN ${decision} IS NOT NULL THEN
  (${decision})->>'originId'=o.id::text AND (${decision})->>'offerId'=v.id::text
    AND (${decision})->>'index'=c.idx::text AND (${decision})->>'state'=c.expected
  WHEN ${kind}='chat' THEN c.expected='cancelled'
  ELSE ${fingerprint} END`

// A hidden diagnostic is never a visible or consuming turn. Its independent
// timestamp and command digest must agree with this exact card and step.
const rejection = Prisma.sql`(c.expected='denied' AND s.data->>'actionConsumedBy' IS DISTINCT FROM d.id::text
  AND d.data->>'phase'='done' AND d.data->>'noArchive'='true' AND d.data->>'hidden'='true'
  AND d.data#>>'{trace,error}' IN ('denied','conflict') AND NOT (d.data->'turn' ? 'message')
  AND d.data#>>'{turn,reply,text}'='' AND ${fingerprint}
  AND ${deadline}=${integer(Prisma.sql`step->>'at'`)}+300000
  AND ${stamp('startedAt')} BETWEEN ${deadline}-300000 AND ${stamp('finishedAt')}
  AND ${stamp('finishedAt')} < ${deadline}
  AND v.data#>>'{turn,at}' <= d.data#>>'{turn,at}')`

const actionStep = Prisma.sql`step->>'state'='pending' AND step->>'source'='model'
  AND CASE ${effect}
    WHEN 'quiet' THEN step->>'name'='assistant_silence'
      AND s.data#>>'{actionOffer,action,owner}'=o.owner AND s.data#>>'{actionOffer,action,origin}'=o.id::text
    WHEN 'historyDocument' THEN step->>'name'='ink_find'
      AND s.data#>>'{actionOffer,action,owner}'=o.owner AND s.data#>>'{actionOffer,action,origin}'=o.id::text
    WHEN 'profile' THEN step->>'name'='assistant_profile_update'
    WHEN 'publicProfile' THEN step->>'name'='account_profile_update'
      AND s.data#>>'{actionOffer,action,owner}'=o.owner AND s.data#>>'{actionOffer,action,origin}'=o.id::text
    WHEN 'submit' THEN step->>'name' IN ('studio_delegate','studio_target_choose','studio_task_manage','novel_initialize','web_search')
    WHEN 'pause' THEN step->>'name'='studio_task_manage'
    WHEN 'withdraw' THEN step->>'name'='studio_withdraw'
    WHEN 'draw' THEN step->>'name'='image_prepare'
    WHEN 'restore' THEN step->>'name'='archive_restore_preview'
      AND s.data#>>'{actionOffer,action,owner}'=o.owner AND s.data#>>'{actionOffer,action,originId}'=o.id::text
    ELSE false END`

const preview = (now: Date) => Prisma.sql`(v.data#>>'{turn,reply,component,kind}'='action'
  AND v.data#>>'{turn,reply,component,label}'=s.data#>>'{actionOffer,label}'
  AND v.data#>>'{turn,reply,component,detail}'=s.data#>>'{actionOffer,detail}'
  AND i.data->>'epoch'=s.data->>'epoch' AND i.data->>'version'=s.data->>'version'
  AND ${deadline} BETWEEN ${+now + 1} AND ${+now + 300000})`

// Read-only visibility check. Do not call getCreditSummary (may initialize
// a wallet) or fetch prompts, rules, cover bytes or private card IDs in JS.
function creditPreview(now: Date) {
  const { timestamp, activePlan, activeTerm, pendingTerm } = adminCreditEffectiveTerm(now)
  const start = Prisma.sql`CASE WHEN ${activeTerm} THEN a.subscription_started_at WHEN ${pendingTerm} THEN a.subscription_ends_at END`
  const end = Prisma.sql`CASE WHEN ${activeTerm} THEN a.subscription_ends_at WHEN ${pendingTerm} THEN a.pending_subscription_ends_at END`
  return Prisma.sql`NOT (s.data->'offer') ? 'usedBy'
    AND ${integer(Prisma.sql`s.data#>>'{offer,deadline}'`)} BETWEEN ${+now + 1} AND ${+now + 300000}
    AND v.data#>'{turn,reply,component,next}' @> '["confirm-card"]'::jsonb
    AND EXISTS (SELECT FROM credit_accounts a JOIN users u ON u.id=a.user_id
      JOIN credit_system_settings cfg ON cfg.id='global' AND cfg.formal_membership_at <= ${timestamp}
      JOIN LATERAL (SELECT id FROM credit_reset_cards c WHERE c.user_id=a.user_id AND c.used_at IS NULL
        AND c.expires_at>${timestamp} ORDER BY expires_at,granted_at,id LIMIT 1) card ON true
      JOIN LATERAL (SELECT * FROM membership_windows mw WHERE mw.user_id=a.user_id AND mw.closed_at IS NULL
        AND (mw.started_at<=${timestamp} OR mw.cycle_started_at<=${timestamp})
        AND (mw.cycle_started_at IS NULL OR mw.ends_at>${timestamp}) AND mw.plan=(${activePlan})
        AND (mw.plan='free' OR (${start}) IS NULL OR mw.started_at>=(${start}))
        ORDER BY mw.started_at DESC LIMIT 1) w ON true
      WHERE a.user_id=s.owner AND a.agent_credit_reset_cards_enabled AND u.banned_at IS NULL
        AND (a.suspended_at IS NULL AND NOT cfg.globally_paused OR u.role='admin' AND u.is_super_admin
          OR EXISTS (SELECT FROM tester_entitlements e WHERE e.user_id=u.id AND e.enabled
            AND (e.expires_at IS NULL OR e.expires_at>${timestamp})))
        AND card.id=s.data#>>'{offer,cardId}' AND (w.plan<>'free' OR NOT a.free_daily_withheld)
        AND to_char(w.cycle_started_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')=s.data#>>'{offer,cycle}'
        AND ((${end}) IS NULL OR w.ends_at<=(${end}))
        AND (w.allowance_milli<=0 OR round(100.0*(w.allowance_milli-w.used_milli)/nullif(w.allowance_milli,0))<10)
        AND (s.data#>'{offer,requested}'='true'::jsonb OR w.used_milli>=w.allowance_milli
          AND a.bonus_balance_milli+a.pack_balance_milli=0)
        AND NOT EXISTS (SELECT FROM agent_personalizations p WHERE p.user_id=a.user_id AND
          (jsonb_typeof(p.tool_rules) IS DISTINCT FROM 'array' OR EXISTS (
            SELECT FROM jsonb_array_elements(${arrayOf(Prisma.sql`p.tool_rules`)}) rule
            WHERE rule->>'toolName'='account_credits' AND rule->>'permission' IS DISTINCT FROM 'allow'))))`
}

function coverPreview(now: Date) {
  const books = arrayOf(Prisma.sql`s.data#>'{choice,books}'`)
  const options = arrayOf(Prisma.sql`v.data#>'{turn,reply,component,options}'`)
  return Prisma.sql`i.data->>'coverQuestionId'=s.id::text AND s.data#>>'{choice,used}' IS DISTINCT FROM 'true'
    AND ${integer(Prisma.sql`s.data#>>'{choice,deadline}'`)} BETWEEN ${+now + 1} AND ${+now + 900000}
    AND EXISTS (SELECT FROM ink_assistant_turns image
      JOIN ink_assistant_drawings d ON d.owner=image.owner AND d.request_id=image.id
      WHERE image.owner=s.owner AND image.id=${uuid(Prisma.sql`s.data#>>'{choice,source}'`)}
        AND image.data#>>'{turn,id}'=image.id::text AND image.data->>'epoch'=s.data->>'epoch'
        AND image.data->>'phase'='done' AND image.data->>'hidden' IS DISTINCT FROM 'true'
        AND d.pixels IS NOT NULL AND NOT d.dismissed AND d.operation_id=image.data#>>'{picture,operation}'
        AND d.asset_id::text=image.data#>>'{picture,asset,id}'
        AND image.data#>>'{picture,asset,url}'='/api/ink-assistant/pictures/'||d.asset_id::text
        AND image.data#>>'{picture,asset,url}'=v.data#>>'{turn,reply,component,url}')
    AND jsonb_array_length(${books}) BETWEEN 1 AND 24
    AND jsonb_array_length(${books})=jsonb_array_length(${options})
    AND coalesce(v.data#>'{turn,reply,component,askTitle}','false'::jsonb)=to_jsonb(jsonb_array_length(${books})>1)
    AND NOT EXISTS (SELECT FROM jsonb_array_elements(${books}) WITH ORDINALITY b(book,pos)
      LEFT JOIN novels n ON n.id=book->>'id' AND n.author_id=s.owner AND n.status<>'archived'
      WHERE n.id IS NULL OR book->>'revision' IS DISTINCT FROM to_char(n.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        OR book->>'title' IS DISTINCT FROM coalesce(nullif(n.display_title,''),n.title)
        OR book->>'previous' IS DISTINCT FROM n.cover_asset_id OR NOT book ? 'previous'
        OR book->'public' IS DISTINCT FROM to_jsonb(n.visibility<>'private' AND n.status<>'draft')
        OR (${options})->(pos::int-1) IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object(
          'id',book->'id','title',book->'title','public',book->'public','current',book->'url')))`
}

// Evaluate open controls before filtering and pagination. One set of origin
// keys covers late cards and multiple actions; a past denial never spends one.
export function awaitingCards(q: AdminInkRunsQuery, now: Date, from: string, id?: string) {
  const live = (offer: string, ttl: number) => Prisma.sql`(
    (v.data->${offer}::text)->>'owner'=v.owner AND (v.data->${offer}::text)->>'turnId'=v.id::text
    AND ${integer(Prisma.sql`(v.data->${offer}::text)->>'deadline'`)} BETWEEN ${+now + 1} AND ${+now + ttl})`
  const latest = Prisma.sql`NOT EXISTS (SELECT FROM ink_assistant_turns n WHERE n.owner=v.owner AND n.seq>v.seq
    AND n.data->>'hidden' IS DISTINCT FROM 'true')`
  const created = integer(Prisma.sql`v.data->>'offerCreatedAt'`)
  return Prisma.sql`
    SELECT v.owner,o.id FROM ink_assistant_turns v
      JOIN ink_assistant_accounts i ON i.owner=v.owner
      JOIN ink_assistant_turns s ON s.owner=v.owner AND s.id=${uuid(Prisma.sql`coalesce(v.data#>>'{turn,resultOf}',v.id::text)`)}
      JOIN ink_assistant_turns o ON o.owner=s.owner AND o.id=${uuid(Prisma.sql`coalesce(s.data->>'actionSource',s.id::text)`)}
      CROSS JOIN LATERAL (SELECT (o.data#>'{tools,steps}')->(CASE WHEN ${index} BETWEEN 0 AND 63 THEN (${index})::int END) AS step) original
    WHERE v.data#>>'{turn,at}' >= ${from} AND v.data#>>'{turn,at}' < ${now.toISOString()}
      AND v.data#>>'{turn,reply,component,kind}' IN
      ('action','studio','authorModel','communitySend','profileAvatar','global-memory','draftBook','craft','studio-limit','books')
      ${q.userId ? Prisma.sql`AND v.owner=${q.userId}` : Prisma.empty}
      ${id ? Prisma.sql`AND o.id=${id}::uuid` : Prisma.empty}
      AND v.data->>'phase'='done' AND v.data->>'hidden' IS DISTINCT FROM 'true' AND v.data#>>'{turn,id}'=v.id::text
      AND s.data->>'phase'='done' AND s.data->>'hidden' IS DISTINCT FROM 'true' AND s.data#>>'{turn,id}'=s.id::text
      AND o.data->>'phase'='done' AND o.data->>'hidden' IS DISTINCT FROM 'true' AND o.data#>>'{turn,id}'=o.id::text
      AND o.data->>'followUp' IS DISTINCT FROM 'true'
      AND i.data->>'epoch'=o.data->>'epoch' AND v.data->>'epoch'=s.data->>'epoch' AND o.data->>'epoch'=s.data->>'epoch'
      AND o.data->>'version'=s.data->>'version' AND v.data->>'version'=s.data->>'version'
      AND (s.id=o.id AND NOT s.data ? 'actionSource' OR s.data->>'followUp'='true'
        AND s.data->>'actionSource'=o.id::text AND s.data#>>'{turn,replyTo,turnId}'=o.id::text)
      AND coalesce(s.data->>'answeredBy',s.id::text)=v.id::text
      AND (v.id=s.id OR v.data->>'followUp'='true' AND v.data#>>'{turn,resultOf}'=s.id::text)
      AND CASE v.data#>>'{turn,reply,component,kind}'
        WHEN 'action' THEN NOT s.data ? 'actionConsumedBy' AND v.data->'actionOffer'=s.data->'actionOffer'
          AND ${preview(now)} AND ${actionStep}
        WHEN 'studio' THEN i.data->>'version'=s.data->>'version' AND v.data->'studioOffer'=s.data->'studioOffer'
          AND ${integer(Prisma.sql`s.data#>>'{studioOffer,deadline}'`)} BETWEEN ${+now + 1} AND ${+now + 300000}
        WHEN 'authorModel' THEN ${live('authorModelOffer', 600000)} AND v.data#>>'{authorModelOffer,stage}' IN ('read','apply')
        WHEN 'craft' THEN ${latest} AND s.data#>>'{craftOffer,owner}'=s.owner AND s.data#>>'{craftOffer,turnId}'=s.id::text
          AND s.data#>>'{craftOffer,stage}' IN ('preview','apply')
          AND ${integer(Prisma.sql`s.data#>>'{craftOffer,deadline}'`)} BETWEEN ${+now + 1} AND ${+now + 600000}
          AND s.data#>'{turn,reply,component}'=v.data#>'{turn,reply,component}'
        WHEN 'studio-limit' THEN ${latest} AND s.data#>'{turn,reply,component}'=v.data#>'{turn,reply,component}'
          AND ${creditPreview(now)}
        WHEN 'books' THEN s.data#>'{turn,reply,component}'=v.data#>'{turn,reply,component}' AND ${coverPreview(now)}
        WHEN 'communitySend' THEN ${live('communitySendOffer', 300000)} AND v.data->>'communityPrivate'='true'
          AND v.data#>>'{turn,reply,plain}'='true'
        WHEN 'profileAvatar' THEN ${live('profileAvatarOffer', 300000)} AND ${latest}
        WHEN 'global-memory' THEN v.data#>>'{globalMemory,owner}'=v.owner AND ${latest}
          AND v.data#>>'{globalMemory,pending,id}'=v.data#>>'{turn,reply,component,id}'
          AND ${integer(Prisma.sql`v.data#>>'{globalMemory,pending,at}'`)} BETWEEN ${+now - 299999} AND ${+now}
        WHEN 'draftBook' THEN ${latest} AND length(v.data->>'confirmBookTitle')>0 AND
          CASE WHEN v.data ? 'offerCreatedAt' THEN ${created} BETWEEN ${+now - 300000} AND ${+now}
            ELSE v.data#>>'{turn,at}'>=${new Date(+now - 300000).toISOString()} END
        ELSE false END`
}

// Action cards may live on their own follow-up row (actionSource), and
// an asynchronous reply can place the visible card at a later resultOf.
// Never pair by timestamp, tool name alone, or a globally unique turn id.
export async function attachDecisions(db: Reader, items: AdminInkRun[], now: Date) {
  const page = items.filter(item => item.kind === 'actionConfirm' || item.kind === 'actionCancel' ||
    item.steps?.some(step => step.state === 'pending' || step.name === 'ink_pending_cancel'))
  if (!page.length) return
  const ids = Prisma.join(page.map(item => Prisma.sql`(${item.user.id}::text,${item.id}::uuid)`))
  const floor = new Date(+now - adminInkRetentionDays * day).toISOString()
  const end = now.toISOString()
  const rows = await db.$queryRaw<Evidence[]>`WITH page(owner,id) AS (VALUES ${ids}),
    targets AS (
      SELECT owner,id FROM page UNION
      SELECT p.owner,${uuid(Prisma.sql`d.data#>>'{trace,decision,originId}'`)} FROM page p
        JOIN ink_assistant_turns d ON d.owner=p.owner AND d.id=p.id WHERE d.data#>>'{trace,v}'='1'
    ), cards AS (
      SELECT s.owner,s.id,coalesce(${uuid(Prisma.sql`s.data->>'actionSource'`)},s.id) AS origin,
        CASE WHEN ${index} BETWEEN 0 AND 63 THEN (${index})::int END AS idx,
        ${uuid(Prisma.sql`s.data->>'actionConsumedBy'`)} AS consumer
      FROM ink_assistant_turns s
      WHERE s.owner IN (SELECT owner FROM page) AND s.data ? 'actionOffer'
        AND s.data#>>'{turn,resultOf}' IS NULL AND s.data#>>'{turn,at}' >= ${floor} AND s.data#>>'{turn,at}' < ${end}
        AND (EXISTS (SELECT FROM targets p WHERE p.owner=s.owner
          AND p.id::text=coalesce(s.data->>'actionSource',s.id::text))
          OR EXISTS (SELECT FROM page p WHERE p.owner=s.owner AND p.id::text=s.data->>'actionConsumedBy'))
    ), candidates AS (
      SELECT cards.*, CASE WHEN d.data#>>'{trace,decision,state}'='denied'
          AND d.data#>>'{trace,kind}' IN ('actionConfirm','actionCancel') THEN 'denied'
        WHEN d.data#>>'{trace,kind}'='actionConfirm' THEN 'confirmed'
        WHEN d.data#>>'{trace,kind}'='actionCancel' THEN 'cancelled'
        WHEN d.data#>>'{trace,kind}'='chat' AND EXISTS (SELECT FROM jsonb_array_elements(
          ${arrayOf(Prisma.sql`d.data#>'{tools,steps}'`)}) e WHERE e->>'name'='ink_pending_cancel' AND e->>'state'='ok')
          THEN 'cancelled' END AS expected
      FROM cards LEFT JOIN ink_assistant_turns d ON d.owner=cards.owner AND d.id=cards.consumer
      UNION ALL
      SELECT c.owner,c.id,c.origin,c.idx,d.id,'denied' FROM cards c JOIN ink_assistant_turns d ON d.owner=c.owner
        AND d.id IS DISTINCT FROM c.consumer
        AND d.data#>>'{turn,at}' >= ${floor} AND d.data#>>'{turn,at}' < ${end}
        AND d.data#>>'{trace,decision,state}'='denied' AND d.data#>>'{trace,decision,originId}'=c.origin::text
        AND d.data#>>'{trace,decision,index}'=c.idx::text AND d.data#>>'{trace,kind}' IN ('actionConfirm','actionCancel')
    ), evidence AS (
      SELECT c.owner,c.origin,c.idx,c.consumer,s.data ? 'actionConsumedBy' AS consumed,
        c.consumer::text=s.data->>'actionConsumedBy' AS actual,
        ${deadline} <= ${+now} AS expired,
        (i.data->>'epoch'<>s.data->>'epoch' OR i.data->>'version'<>s.data->>'version') AS outdated,
        ${preview(now)} AS preview,
        CASE WHEN d.data#>>'{trace,v}'='1' AND d.data#>>'{turn,id}'=d.id::text
          AND d.data->>'followUp' IS DISTINCT FROM 'true' AND (d.data->>'hidden' IS DISTINCT FROM 'true' OR ${rejection})
          AND d.data->>'epoch'=s.data->>'epoch' AND d.data#>>'{turn,at}' >= ${floor} AND d.data#>>'{turn,at}' < ${end}
          AND (c.expected='denied' OR s.data->>'actionConsumedBy'=d.id::text)
          AND (c.expected='denied' OR ${kind}='chat' OR d.data->>'version'=s.data->>'version'
            OR c.expected='confirmed' AND ${effect} IN ('profile','quiet') AND ${bumped})
          AND (${binding}) THEN c.expected END AS decision,
        CASE WHEN (${decision})->>'commit' IN ('failed','unchanged') THEN (${decision})->>'commit'
          WHEN d.data->>'phase'='done' AND d.data#>>'{trace,error}' IS DISTINCT FROM 'commit_failed'
            AND (${effect} NOT IN ('profile','quiet') OR ${bumped})
            AND ((${decision})->>'commit'='ok' OR step->>'commit'='ok'
              OR ${effect}='publicProfile' AND d.data#>>'{turn,reply,settingsChanged}'='profile')
          THEN 'ok' END AS commit,
        ${pick(Prisma.sql`d.data#>>'{trace,error}'`, inkTraceErrors)} AS error,
        ${stamp('receivedAt')} AS received,
        CASE WHEN ${effect}='profile' THEN ${stamp('appliedAt')} END AS applied,
        CASE WHEN ${effect}='profile' THEN ${stamp('applyFailedAt')} END AS failed
      FROM candidates c JOIN ink_assistant_accounts i ON i.owner=c.owner
      JOIN ink_assistant_turns s ON s.owner=c.owner AND s.id=c.id
      JOIN ink_assistant_turns o ON o.owner=c.owner AND o.id=c.origin
      JOIN ink_assistant_turns v ON v.owner=c.owner AND v.id=${uuid(Prisma.sql`coalesce(s.data->>'answeredBy',s.id::text)`)}
      LEFT JOIN ink_assistant_turns d ON d.owner=c.owner AND d.id=c.consumer
      CROSS JOIN LATERAL (SELECT (o.data#>'{tools,steps}')->c.idx AS step) original
      WHERE o.data->>'followUp' IS DISTINCT FROM 'true' AND o.data#>>'{turn,id}'=o.id::text
        AND o.data#>>'{turn,at}' >= ${floor} AND o.data#>>'{turn,at}' < ${end}
        AND o.data->>'phase'='done' AND o.data->>'hidden' IS DISTINCT FROM 'true'
        AND s.data#>>'{turn,id}'=s.id::text AND s.data->>'phase'='done' AND s.data->>'hidden' IS DISTINCT FROM 'true'
        AND o.data->>'epoch'=s.data->>'epoch' AND o.data->>'version'=s.data->>'version'
        AND (s.id=o.id AND NOT s.data ? 'actionSource' OR s.data->>'followUp'='true'
          AND s.data->>'actionSource'=o.id::text AND s.data#>>'{turn,replyTo,turnId}'=o.id::text)
        AND v.data#>>'{turn,id}'=v.id::text AND v.data->>'phase'='done' AND v.data->>'hidden' IS DISTINCT FROM 'true'
        AND v.data#>>'{turn,at}' >= ${floor} AND v.data#>>'{turn,at}' < ${end}
        AND v.data->>'epoch'=s.data->>'epoch' AND v.data->>'version'=s.data->>'version'
        AND (v.id=s.id OR v.data->>'followUp'='true' AND v.data#>>'{turn,resultOf}'=s.id::text
          AND v.data->'actionOffer'=s.data->'actionOffer')
        AND ${actionStep}
    ) SELECT * FROM evidence WHERE decision IS NOT NULL OR consumer IS NULL OR actual
      ORDER BY owner,origin,idx,decision='denied' DESC NULLS LAST,consumer`

  // Fail closed on conflicting bindings. A single decision is never a
  // second tool execution, cost, or new step on the consuming run.
  const counts = new Map<string, number>()
  const key = (row: Evidence) => row.owner + '/' + row.consumer
  for (const row of rows) if (row.consumer && row.decision) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1)
  for (const row of rows) {
    if (row.consumer && counts.get(key(row)) !== 1 && row.decision) continue
    const link = project(row)
    for (const item of page) {
      if (item.user.id === row.owner && (item.id === link.originId || item.id === link.runId)) item.decisions.push(link)
    }
  }
}
