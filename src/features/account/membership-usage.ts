import type { CreditAccountSummary } from '../../../shared/contracts/credits'
import { plans, planFamily, planFamilyLabels } from '../../../shared/membership'

type QuotaSummary = Pick<CreditAccountSummary, 'formalMembership' | 'plan' | 'planLabel' | 'dailyAllowance' | 'dailyRemaining' | 'publicBetaEnabled' | 'resetsAt'>

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function formatTokenCount(value: number) {
  for (const [base, suffix] of [[1e12, '万亿'], [1e8, '亿'], [1e4, '万']] as const) {
    if (value >= base) return number.format(value / base) + suffix
  }
  return number.format(value)
}

export function shiftUsageDate(dateKey: string, days: number): string {
  return new Date(Date.parse(dateKey + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
}

export function membershipQuota(summary?: QuotaSummary) {
  const formal = summary?.formalMembership
  const plan = summary?.plan
  const product = plan && plan !== 'public_beta' ? plans[plan] : null
  const fraction = formal ? Math.min(1, Math.max(0, formal.remainingPercent / 100))
    : summary?.dailyAllowance && summary.dailyAllowance > 0 && summary.dailyRemaining !== undefined
      ? Math.min(1, Math.max(0, summary.dailyRemaining / summary.dailyAllowance)) : null
  const percent = fraction === null ? null : fraction === 1 ? 100 : Math.min(99, Math.round(fraction * 100))
  const resetsAt = formal ? formal.resetsAt : summary?.publicBetaEnabled && fraction !== null ? summary.resetsAt : null
  const resetDate = resetsAt ? new Date(resetsAt) : null
  return {
    menuLabel: plan && plan !== 'public_beta' ? (planFamily(plan) === 'pro' ? planFamilyLabels.pro : summary?.planLabel) : plan === 'public_beta' ? 'Free' : undefined,
    planLabel: plan === 'public_beta' ? 'Free' : summary?.planLabel,
    price: formal ? product?.price : undefined,
    label: formal ? plan === 'free' ? '每月限额' : '每周限额' : '每日额度',
    fraction,
    percent,
    resetsAt,
    resetLabel: resetDate && Number.isFinite(resetDate.getTime()) ? dateTime.format(resetDate) : null,
    startsOnUse: formal?.awaitingFirstUse ?? false,
    addCredits: plan === 'ultra',
  }
}
