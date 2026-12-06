import { ResetCardButton } from '@/features/account/ResetCards'
import { CircleAlert, Sparkle } from 'lucide-react'
import type { CreditAccountSummary, ReferralPayload } from '../../../../../shared/contracts'
import AccountDestinationLink from '@/features/account/AccountDestinationLink'
import { StudioPresence } from '@/features/studio/components/StudioPresence'
import './agent-credit-limit.css'

type LimitProps = {
  open: boolean
  summary?: Pick<CreditAccountSummary, 'publicBetaEnabled' | 'dailyAllowance' | 'resetsAt' | 'formalMembership' | 'resetCards'> & Partial<Pick<CreditAccountSummary, 'plan'>>
}

type CardProps = LimitProps & {
  referral?: Pick<ReferralPayload, 'successfulInvites' | 'totalEarned'>
  onInvite: () => void
}

const resetDateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function creditResetLabel(summary: LimitProps['summary']) {
  const value = summary?.formalMembership ? summary.formalMembership.resetsAt
    : summary?.publicBetaEnabled && (summary.dailyAllowance ?? 0) > 0 ? summary.resetsAt : null
  if (!value) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? resetDateFormat.format(date) : null
}

export function AgentCreditLimitCard({ open, summary, referral, onInvite }: CardProps) {
  const reset = creditResetLabel(summary)
  const hasCards = Boolean(summary?.resetCards?.availableCount)
  const rewarded = Boolean(referral && referral.successfulInvites > 0 && referral.totalEarned > 0)
  const addCredits = summary?.plan === 'ultra'
  return <StudioPresence kind="fade">{open && <section role="status" aria-label="额度提醒" className="agent-credit-card mb-2 rounded-[20px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)]">
    <div className="agent-credit-card-layout">
      <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-red-500" />
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">本期额度已用完</h2>
        <p className="mt-0.5 text-xs leading-5 text-[var(--text-secondary)]">
          {reset && <>额度将于 {reset} 恢复。</>}
          {hasCards ? '你可以使用重置卡恢复本期额度。' : addCredits ? '你可以添加额度以继续使用。' : rewarded ? '你可以购买额度或升级套餐以继续使用。' : '你可以邀请好友获得额度，或升级套餐以继续使用。'}
        </p>
      </div>
      <div className="agent-credit-actions flex flex-wrap gap-2">
        {hasCards ? <ResetCardButton /> : !addCredits && rewarded ? <AccountDestinationLink href="/packs" className="rounded-full border border-[var(--border-strong)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)]">购买额度</AccountDestinationLink>
          : !rewarded && <button type="button" onClick={onInvite} className="rounded-full border border-[var(--border-strong)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)]">邀请好友</button>}
        <AccountDestinationLink href={addCredits ? '/packs' : '/plan'} className="inline-flex items-center gap-1.5 rounded-full bg-[#dcebf9] px-3.5 py-2 text-xs font-semibold text-[#244f76] hover:bg-[#cfe3f7] dark:bg-[#414c56] dark:text-[#e5f3ff] dark:hover:bg-[#4b5a67]"><Sparkle aria-hidden="true" className="h-3.5 w-3.5 fill-current" />{addCredits ? '添加额度' : '升级套餐'}</AccountDestinationLink>
      </div>
    </div>
  </section>}</StudioPresence>
}

export function AgentCreditLimitNotice({ open, summary }: LimitProps) {
  const reset = creditResetLabel(summary)
  return <StudioPresence kind="fade">{open && <div className="my-4 flex items-center gap-3 text-xs leading-5 text-[var(--text-secondary)]">
    <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-[var(--border-subtle)]" />
    <span className="flex min-w-0 items-start gap-2"><CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><span>你已达到使用上限。{summary?.plan === 'ultra' ? '添加额度以继续' : '升级套餐或充值额度以继续'}{reset ? `，或在 ${reset}后重试。` : '。'}</span></span>
    <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-[var(--border-subtle)]" />
  </div>}</StudioPresence>
}
