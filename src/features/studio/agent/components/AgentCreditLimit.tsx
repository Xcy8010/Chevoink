import { CircleAlert, Sparkle } from 'lucide-react'
import type { CreditAccountSummary, ReferralPayload } from '../../../../../shared/contracts'
import { StudioPresence } from '@/features/studio/components/StudioPresence'
import './agent-credit-limit.css'

type LimitProps = {
  open: boolean
  summary?: Pick<CreditAccountSummary, 'publicBetaEnabled' | 'dailyAllowance' | 'resetsAt'>
}

type CardProps = LimitProps & {
  referral?: Pick<ReferralPayload, 'successfulInvites' | 'totalEarned'>
  onInvite: () => void
  onUnavailable: () => void
}

const resetDateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function creditResetLabel(summary: LimitProps['summary']) {
  if (!summary?.publicBetaEnabled || !(summary.dailyAllowance > 0)) return null
  const date = new Date(summary.resetsAt)
  return Number.isFinite(date.getTime()) ? resetDateFormat.format(date) : null
}

export function AgentCreditLimitCard({ open, summary, referral, onInvite, onUnavailable }: CardProps) {
  const reset = creditResetLabel(summary)
  const rewarded = Boolean(referral && referral.successfulInvites > 0 && referral.totalEarned > 0)
  return <StudioPresence kind="fade">{open && <section role="status" aria-label="额度提醒" className="agent-credit-card mb-2 rounded-[20px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)]">
    <div className="agent-credit-card-layout">
      <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-red-500" />
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">本期额度已用完</h2>
        <p className="mt-0.5 text-xs leading-5 text-[var(--text-secondary)]">
          {reset && <>额度将于 {reset} 恢复。</>}
          {rewarded ? '你可以购买额度或升级套餐以继续使用。' : '你可以邀请好友获得额度，或升级套餐以继续使用。'}
        </p>
      </div>
      <div className="agent-credit-actions flex flex-wrap gap-2">
        <button type="button" onClick={rewarded ? onUnavailable : onInvite} className="rounded-full border border-[var(--border-strong)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)]">{rewarded ? '购买额度' : '邀请好友'}</button>
        <button type="button" onClick={onUnavailable} className="inline-flex items-center gap-1.5 rounded-full bg-[#dcebf9] px-3.5 py-2 text-xs font-semibold text-[#244f76] hover:bg-[#cfe3f7] dark:bg-[#414c56] dark:text-[#e5f3ff] dark:hover:bg-[#4b5a67]"><Sparkle aria-hidden="true" className="h-3.5 w-3.5 fill-current" />升级套餐</button>
      </div>
    </div>
  </section>}</StudioPresence>
}

export function AgentCreditLimitNotice({ open, summary }: LimitProps) {
  const reset = creditResetLabel(summary)
  return <StudioPresence kind="fade">{open && <div className="my-4 flex items-center gap-3 text-xs leading-5 text-[var(--text-secondary)]">
    <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-[var(--border-subtle)]" />
    <span className="flex min-w-0 items-start gap-2"><CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><span>你已达到使用上限。升级套餐或充值额度以继续{reset ? `，或在 ${reset}后重试。` : '。'}</span></span>
    <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-[var(--border-subtle)]" />
  </div>}</StudioPresence>
}
