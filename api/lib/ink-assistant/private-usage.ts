import { allowance, type Budget, type Plan, type Policy } from './allowance.js'
import { localTime } from './usage-insights.js'

export type PrivateUsage = { 剩余: string; 恢复方式: string; 下次恢复时间?: string; 核对中?: true }
export function privateUsage(budget: Budget, plan: Plan, policy: Policy, now: number, minimum: number): PrivateUsage {
  // Calculate the balance and the time to resume separately. A positive
  // balance below the minimum for one answer is still part of the account.
  const current = allowance(budget, plan, policy, now)
  const capacity = allowance(budget, plan, policy, now, false, minimum)
  const percent = current.cap ? Math.min(100, 100 * current.free / current.cap) : 0
  const left = percent > 0 && percent < 1 ? '不足1%' : Math.floor(percent) + '%'
  return {
    剩余: left, 恢复方式: plan === 'free' ? '一次性体验，无每日重置' : '使用后满24小时逐笔恢复',
    ...(capacity.next && plan !== 'free' && { 下次恢复时间: localTime(new Date(capacity.next)) }),
    ...(capacity.awaitingReceipt && { 核对中: true as const }),
  }
}
