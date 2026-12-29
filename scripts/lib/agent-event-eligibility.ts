import { Prisma } from '@prisma/client'
import { BillingInputError, calculateV1ChargeMilli, calculateV2UserChargeMilli } from '../../api/lib/billing/pricing.js'
import { frozenTokenPriceMatchesModel, tokenPriceSchema } from '../../api/lib/billing/token-price.js'
import { fingerprint } from './agent-event-page.js'

export type ArchiveScope = { runId: string; sessionId: string; userId: string; novelId: string }

type UsageProof = { id: string; settled: boolean; turn: number; price: unknown; tier: string; bps: number
  input: number; output: number; hit: number | null; charged: number }

// A settled charge may have been capped by the original wallet balance.
// Compare with that request's frozen policy only. Never quote today's rate.
function fullySettled(proof: UsageProof) {
  if (!proof.settled) return false
  const parsed = tokenPriceSchema.safeParse(proof.price)
  if (!parsed.success || !frozenTokenPriceMatchesModel(parsed.data, proof.tier, proof.bps)) return false
  const price = parsed.data
  try {
    return proof.charged === (price.version === 'credits-v1-exact'
      ? calculateV1ChargeMilli(proof.input, proof.output, price.multiplierBps)
      : calculateV2UserChargeMilli(proof.input, proof.output, proof.hit, price.rates, price.v1CeilingBps, price.activity))
  } catch (error) {
    if (error instanceof BillingInputError) return false
    throw error
  }
}

// Do not enumerate other runs, accounts or message bodies. A retention hold
// means no storage conversion, even though neither path deletes an event.
export async function inspectEventRun(tx: Prisma.TransactionClient, scope: ArchiveScope, write: boolean) {
  const { runId, sessionId, userId, novelId } = scope
  const [run] = await tx.$queryRaw<{ legacy: boolean; finished: boolean; mature: boolean; version: Date; turns: number }[]>`
    SELECT r.runtime_protocol_version = 0 AND r.task_root_id IS NULL AND r.engine = 'loop' AS legacy,
      r.status = 'completed' AND r.finished_at IS NOT NULL AND r.error_message IS NULL
        AND NOT (coalesce(r.usage,'{}'::jsonb) ?| ARRAY['checkpoint','authorEnded','outcome','deliveryProof']) AS finished,
      greatest(r.finished_at, r.updated_at) <= (now() AT TIME ZONE 'UTC') - interval '30 days' AS mature,
      r.updated_at AS version, r.current_turn AS turns
    FROM agent_runs r
    JOIN agent_sessions s ON s.id = r.session_id AND s.user_id = r.user_id AND s.novel_id = r.novel_id
    JOIN novels n ON n.id = r.novel_id AND n.author_id = r.user_id
    JOIN users u ON u.id = r.user_id AND u.banned_at IS NULL
    WHERE r.id = ${runId} AND r.user_id = ${userId} AND r.session_id = ${sessionId} AND r.novel_id = ${novelId}
    ${write ? Prisma.sql`FOR UPDATE OF r NOWAIT FOR SHARE OF s, n, u NOWAIT` : Prisma.empty}`
  if (!run) throw new Error('归档范围不可用。')
  if (!run.legacy) return { hold: 'protocol' } as const
  if (!run.finished || run.turns < 1) return { hold: 'unfinished-or-recovery' } as const
  const [guards] = await tx.$queryRaw<{ busy: boolean; disputed: boolean; linked: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM agent_runs WHERE session_id = ${sessionId} AND status IN ('queued','running','awaiting_approval','paused'))
      OR EXISTS(SELECT 1 FROM agent_run_leases WHERE run_id = ${runId})
      OR EXISTS(SELECT 1 FROM agent_queued_requests WHERE session_id = ${sessionId} AND status NOT IN ('sent','cancelled'))
      AS busy,
      EXISTS(SELECT 1 FROM "GovernanceCase" WHERE "subjectId" = ${userId} OR "reporterId" = ${userId}
        OR "targetId" IN (${runId}, ${sessionId}, ${novelId}, ${userId}) OR "relatedId" = ${runId})
      OR EXISTS(SELECT 1 FROM agent_safety_events WHERE user_id = ${userId})
      OR EXISTS(SELECT 1 FROM account_restrictions WHERE user_id = ${userId} AND revoked_at IS NULL)
      OR EXISTS(SELECT 1 FROM credit_ledger_entries l JOIN credit_refund_intents f ON f.original_entry_id = l.id
        WHERE l.user_id = ${userId} AND f.settled_at IS NULL) AS disputed,
      EXISTS(SELECT 1 FROM agent_execution_outbox WHERE run_id = ${runId})
      OR EXISTS(SELECT 1 FROM agent_event_projections WHERE run_id = ${runId})
      OR EXISTS(SELECT 1 FROM agent_goal_executions WHERE run_id = ${runId})
      OR EXISTS(SELECT 1 FROM web_tool_calls WHERE run_id = ${runId})
      OR EXISTS(SELECT 1 FROM agent_research_requests WHERE owner_run_id = ${runId})
      OR EXISTS(SELECT 1 FROM agent_subtask_runs WHERE parent_run_id = ${runId})
      OR EXISTS(SELECT 1 FROM agent_subtasks WHERE child_run_id = ${runId}) AS linked`
  if (guards.busy) return { hold: 'busy' } as const
  if (guards.disputed) return { hold: 'evidence' } as const
  if (guards.linked) return { hold: 'linked-work' } as const

  // Exclude ambiguous matching, reservations, estimates, adjustments and
  // unreceipted turns. A status alone does not prove owner or amount.
  const billing = await tx.$queryRaw<UsageProof[]>`
    SELECT a.id, a.turn, a.billing_snapshot AS price, a.model_tier AS tier, a.multiplier_bps AS bps,
      a.request_tokens AS input, a.response_tokens AS output, a.prompt_cache_hit_tokens AS hit, a.credit_charge_milli AS charged,
      coalesce(a.user_id = ${userId} AND a.novel_id = ${novelId} AND a.agent_run_id = ${runId}
        AND a.action = 'agentLoopTurn' AND a.turn BETWEEN 1 AND ${run.turns}
        AND a.target_type = 'agentRun' AND a.target_id = ${runId} AND a.provider_type = 'text'
        AND a.usage_source = 'reported' AND a.billing_retry_at IS NULL AND a.reserved_credit_milli = 0
        AND a.reservation_expires_at IS NULL AND a.request_tokens >= 0 AND a.response_tokens >= 0
        AND ((a.billing_status = 'settled' AND a.credit_charge_milli > 0
          AND l.user_id = a.user_id AND l.reference_id = ${runId} AND l.kind = 'usage' AND l.source_type = 'model_tokens'
          AND l.delta_milli = -a.credit_charge_milli AND l.request_tokens = a.request_tokens AND l.response_tokens = a.response_tokens
          AND l.model_tier = a.model_tier AND l.multiplier_bps = a.multiplier_bps AND f.original_entry_id IS NULL)
          OR (a.billing_status = 'exempt' AND a.model_tier = 'custom' AND a.credit_charge_milli = 0 AND l.id IS NULL)), false) AS settled
    FROM ai_usage_logs a
    LEFT JOIN credit_ledger_entries l ON l.idempotency_key = 'usage:' || a.id
    LEFT JOIN credit_refund_intents f ON f.original_entry_id = l.id
    WHERE a.agent_run_id = ${runId} OR (a.target_type = 'agentRun' AND a.target_id = ${runId})
    ORDER BY a.turn, a.id LIMIT 4097 ${write ? Prisma.sql`FOR SHARE OF a NOWAIT` : Prisma.empty}`
  if (billing.length > 4096 || billing.length !== run.turns || new Set(billing.map(item => item.turn)).size !== run.turns
    || !billing.every(fullySettled)) return { hold: 'settlement' } as const
  // One successful attempt. Unknown event families, tool failures and even
  // resolved approval histories stay in the original tier.
  const [journal] = await tx.$queryRaw<{ ok: boolean; mature: boolean; last: number }[]>`
    SELECT count(*) FILTER (WHERE e.type = 'run.started') = 1
      AND count(*) FILTER (WHERE e.type = 'run.finished') = 1
      AND min(e.seq) FILTER (WHERE e.type = 'run.started') = min(e.seq)
      AND max(e.seq) FILTER (WHERE e.type = 'run.finished') = max(e.seq)
      AND count(*) FILTER (WHERE e.type = 'step.finish') = ${run.turns}
      AND bool_and(CASE WHEN e.type = 'run.finished' THEN coalesce(e.payload->>'status' = 'succeeded'
        AND e.payload->>'runId' = e.run_id AND e.payload->'seq' = to_jsonb(e.seq) AND e.payload->>'type' = e.type
        AND NOT (e.payload ?| ARRAY['authorEnded','outcome']),false)
        WHEN e.type = 'tool.result' THEN coalesce(e.payload->'ok' = 'true'::jsonb AND NOT (e.payload ? 'failureCode'),false)
        WHEN e.type = 'run.started' THEN coalesce(e.payload->>'runId' = e.run_id AND e.payload->'seq' = to_jsonb(e.seq)
          AND e.payload->>'type' = e.type AND NOT (e.payload ? 'authorContinue'),false)
        ELSE e.type IN ('message.start','text.delta','text.final','reasoning.delta','activity.title','step.finish',
          'tool.call','tool.preparation.end','context.usage','context.compaction') END) AS ok,
      max(e.created_at) <= (now() AT TIME ZONE 'UTC') - interval '30 days' AS mature, max(e.seq) AS last
    FROM agent_run_events e WHERE e.run_id = ${runId}`
  if (!journal.ok) return { hold: 'exception-or-approval' } as const
  const unmatched = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM agent_run_events WHERE run_id = ${runId} AND type IN ('tool.call','tool.result')
    GROUP BY payload->>'callId', payload->>'messageId', payload->>'toolName'
    HAVING count(*) <> 2 OR count(*) FILTER (WHERE type = 'tool.call') <> 1
      OR min(seq) FILTER (WHERE type = 'tool.call') >= max(seq) FILTER (WHERE type = 'tool.result')
      OR NOT bool_and(coalesce(payload->>'runId' = run_id AND payload->'seq' = to_jsonb(seq)
        AND payload->>'type' = type AND payload->>'messageId' <> '' AND payload->>'toolName' <> ''
        AND payload->>'callId' <> '' AND NOT (payload ? 'subagentCallId'), false))
    LIMIT 1`
  if (unmatched.length) return { hold: 'tool-evidence' } as const
  if (!run.mature || !journal.mature) return { hold: 'recent' } as const
  return { hold: null, last: journal.last, version: run.version, billingHash: fingerprint(billing) } as const
}
