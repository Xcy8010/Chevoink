import { MAX_CREDIT_MILLI } from '../../../shared/contracts/admin-credit-adjustment'

/** Admin wallet operations expose the full milli-Credit precision. */
export function formatAdminCredits(value: number): string {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
}

/** Parse the entered decimal once into the wallet's exact integer milli unit. */
export function parseAdminCreditAmount(value: string): number | null {
  if (!/^\d{1,7}(?:\.\d{1,3})?$/.test(value.trim())) return null
  const [whole, fraction = ''] = value.trim().split('.')
  const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))
  return milli <= MAX_CREDIT_MILLI ? milli : null
}
