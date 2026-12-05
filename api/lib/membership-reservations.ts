import { Prisma, type CreditAccount } from '@prisma/client'

type Hold = { legacy: boolean; windowId: string | null; heldMilli: bigint; planRemainingMilli: number }
type Scope = { legacy: boolean; windowId?: string | null; planRemainingMilli: number; sharedMilli: number }

/** Other periods can reserve shared funds, but never another period's entitlement. */
export function scopeMembershipReservations(holds: Hold[], scope: Scope) {
  let planMilli = scope.planRemainingMilli
  let sharedHeldMilli = 0
  for (const hold of holds) {
    const samePlan = hold.legacy === scope.legacy && (scope.legacy || hold.windowId === scope.windowId)
    const held = Number(hold.heldMilli)
    if (samePlan) {
      sharedHeldMilli += Math.max(0, held - planMilli)
      planMilli = Math.max(0, planMilli - held)
    } else sharedHeldMilli += Math.max(0, held - hold.planRemainingMilli)
  }
  return { planMilli, totalMilli: planMilli + Math.max(0, scope.sharedMilli - sharedHeldMilli) }
}

export async function membershipSpendable(
  tx: Prisma.TransactionClient,
  account: CreditAccount,
  scope: Omit<Scope, 'sharedMilli'>,
  exclusions?: { usageId?: string; attemptId?: string },
) {
  const now = new Date().toISOString()
  const holds = await tx.$queryRaw<Hold[]>(Prisma.sql`
    WITH holds AS (
      SELECT membership_booked_at IS NULL AS legacy, membership_window_id AS window_id, reserved_credit_milli AS held
      FROM ai_usage_logs
      WHERE user_id = ${account.userId} AND reserved_credit_milli > 0 AND reservation_expires_at > ${now}::timestamp
        AND id IS DISTINCT FROM ${exclusions?.usageId ?? null}::text
      UNION ALL
      SELECT false, a.membership_window_id, a.membership_reserved_milli
      FROM agent_provider_attempts a JOIN agent_operations o ON o.id = a.operation_id JOIN agent_task_roots r ON r.id = o.task_root_id
      WHERE r.user_id = ${account.userId} AND a.membership_reserved_milli > 0 AND a.membership_reservation_expires_at > ${now}::timestamp
        AND a.id IS DISTINCT FROM ${exclusions?.attemptId ?? null}::text
    )
    SELECT h.legacy, h.window_id AS "windowId", SUM(h.held)::bigint AS "heldMilli",
      CASE WHEN h.legacy THEN ${Math.max(0, account.dailyAllowanceMilli - account.dailyUsedMilli)}
        ELSE COALESCE(MAX(w.allowance_milli - w.used_milli), 0) END::integer AS "planRemainingMilli"
    FROM holds h LEFT JOIN membership_windows w ON w.id = h.window_id AND w.user_id = ${account.userId}
    GROUP BY h.legacy, h.window_id
  `)
  return scopeMembershipReservations(holds, { ...scope,
    sharedMilli: account.bonusBalanceMilli + (scope.legacy ? 0 : account.packBalanceMilli) })
}
