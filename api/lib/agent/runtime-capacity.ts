import { hostname } from 'node:os'
import { activePlan } from '../membership-wallet.js'
import { runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { publishWait, reportPersistentWait, serverUnderPressure, waitForAgent } from './runtime-wait.js'

type Ticket = Parameters<typeof activePlan>[0] & {
  runId: string; resource: string; sequence: bigint; queuedAt: Date; now: Date
}

// Two minutes of head start for any active paid plan. This caps overtaking,
// not total wait time. Sequence breaks ties even within one clock tick.
export function firstEligible(rows: Ticket[]) {
  let first: Ticket | undefined
  let best = Infinity
  for (const row of rows) {
    const score = row.queuedAt.getTime() - (activePlan(row, row.now) === 'free' ? 0 : 120000)
    if (score < best || score === best && first && row.sequence < first.sequence) {
      first = row
      best = score
    }
  }
  return first?.runId
}

const server = 'host:' + runtimeJsonHash(hostname())
type Model = { provider: string; modelName: string | null; physicalRouteId?: string | null; customModelId?: string | null }
export function modelPool(model: Model) {
  return 'model:' + runtimeJsonHash([model.provider, model.modelName, model.physicalRouteId ?? null, model.customModelId ?? null])
}

// Shared across workers. Only the latest wait of each live lease participates.
// Old owners, paused tasks and cancelled requests cannot hold the queue.
async function contenders(tx: RuntimeTx, resource: string) {
  return tx.$queryRaw<Ticket[]>`
    SELECT l.run_id AS "runId", w.payload->>'resource' AS resource, w.sequence,
           w.created_at AS "queuedAt", statement_timestamp() AS now,
           COALESCE(c.membership_plan::text, 'free') AS "membershipPlan",
           c.subscription_started_at AS "subscriptionStartedAt", c.subscription_ends_at AS "subscriptionEndsAt",
           c.pending_membership_plan::text AS "pendingMembershipPlan",
           c.pending_subscription_ends_at AS "pendingSubscriptionEndsAt"
      FROM agent_run_leases l
      JOIN agent_runs r ON r.id = l.run_id AND r.status IN ('queued','running')
      JOIN LATERAL (
        SELECT sequence, created_at, payload FROM agent_execution_outbox
         WHERE run_id = l.run_id AND type = 'agent.wait'
         ORDER BY sequence DESC LIMIT 1
      ) w ON w.payload->>'epoch' = l.epoch::text AND w.payload->>'resource' IN (${server}, ${resource})
      LEFT JOIN credit_accounts c ON c.user_id = r.user_id
     WHERE l.enabled AND l.expires_at > statement_timestamp() AND l.owner_id IS NOT NULL`
}

// Check before model dispatch, including fresh requests that arrive while a
// previous batch is waiting. Do not occupy SQL locks or a provider slot in line.
export async function waitForCapacity(lease: RunLeaseToken, signal: AbortSignal, model: Model,
  sequence: number, interruptible: boolean) {
  const pool = modelPool(model)
  const initial = await withRunLease(lease, async tx => {
    const rows = await contenders(tx, pool)
    const source = sequence > 0 && await tx.agentExecutionOutbox.findUnique({
      where: { eventKey: `model-transient-retry:${lease.taskRootId}:exec:${sequence}` },
      select: { runId: true, payload: true },
    })
    return { rows, limited: source && source.runId === lease.runId && (source.payload as { httpStatus?: number })?.httpStatus === 429 }
  })
  let rows = initial.rows
  let needsModel = initial.limited || rows.some(row => row.resource === pool)
  let resource = ''
  let hostAdmitted = false
  const began = Date.now()
  let reported = false
  try {
    for (;;) {
      signal.throwIfAborted()
      const pressure = serverUnderPressure()
      if (pressure) hostAdmitted = false
      const target = pressure || !hostAdmitted && rows.some(row => row.resource === server) ? server
        : needsModel || rows.some(row => row.resource === pool) ? pool : ''
      if (!target) return false
      if (target !== resource) {
        resource = target
        if (target === pool) needsModel = true
        await publishWait(lease, target === server ? 'server' : 'model', target)
      } else if (!pressure && firstEligible(rows.filter(row => row.resource === target)) === lease.runId) {
        if (target === pool) return false
        // After a host queue clears, recheck model contention before dispatch.
        if (!needsModel && !rows.some(row => row.resource === pool)) return false
        needsModel = true
        hostAdmitted = true
        resource = pool
        await publishWait(lease, 'model', pool)
      }
      if (!reported && Date.now() - began > 300000) {
        reported = true
        await reportPersistentWait(lease, 'AGENT_SERVER_BUSY')
      }
      const pause = pressure ? 2000 : Math.min(1500, 300 + rows.length * 30)
      if (await waitForAgent(lease, signal, pause, null, interruptible)) return true
      rows = await withRunLease(lease, tx => contenders(tx, pool))
    }
  } finally {
    if (resource) {
      // A cancelled worker may already have lost its lease. Its old epoch is
      // excluded by the query, and it cannot clear the new owner's ticket.
      if (signal.aborted) await publishWait(lease, null).catch(() => undefined)
      else await publishWait(lease, null)
    }
  }
}
