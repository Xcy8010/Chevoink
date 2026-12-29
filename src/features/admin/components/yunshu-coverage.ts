import type { AdminYunshuModelUsage } from '../../../../shared/contracts/admin-yunshu-usage.js'

// A successful log read still reports partial coverage of the wider gateway.
// Only the configured sources in the selected period can be called empty.
export function coversConfiguredPeriod(
  snapshot: Omit<AdminYunshuModelUsage, 'models'> | undefined,
  period: AdminYunshuModelUsage['period'],
  state: AdminYunshuModelUsage['state'] | undefined,
) {
  if (!snapshot?.observedAt || snapshot.period !== period || !snapshot.paginationComplete ||
      (state !== 'ready' && state !== 'partial')) return false
  const { configured, verified, unresolved } = snapshot.sources
  return configured > 0 && verified === configured && unresolved === 0
}
