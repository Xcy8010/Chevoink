import { useAccountTrail } from '@/app/navigation-type'
import {AnnouncementInboxControl} from '@/features/site-content/AnnouncementBell'
import {ReleaseInboxControl} from '@/features/site-content/ReleaseInbox'
import {Bell,NotebookText} from 'lucide-react'
import { ResetCardButton } from '@/features/account/ResetCards'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Coins, ExternalLink, Gauge, Gift, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { creditMeterColor, formatCreditAmount } from '@/features/account/credit-format'
import { fetchReferral } from '@/features/account/credits-api'
import AccountDestinationLink from '@/features/account/AccountDestinationLink'
import { membershipQuota } from '@/features/account/membership-usage'
import InviteCreditsDialog from '@/features/account/InviteCreditsDialog'
import Avatar from '@/features/community/components/Avatar'
import StudioAccountLinks from './StudioAccountLinks'
import { useShellStore } from '@/store/useShellStore'
import { useStudioCredits } from '../hooks/useStudioCredits'
import type { FeedbackKind } from '../../../../shared/contracts'
import { planOrder, plans } from '../../../../shared/membership'

/** 固定侧栏底栏的个人信息与可展开的用量、邀请入口。 */
export default function StudioMobileAccountCard({ pocket = false, onManageUsage, onOpenProfile, onFeedback }: {
  pocket?: boolean
  onManageUsage?: () => void
  onOpenProfile?: () => void
  onFeedback?: (kind: FeedbackKind) => void
}) {
  const sessionUser = useShellStore((state) => state.sessionUser)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteCopied, setInviteCopied] = useState(false)
  const autoCopyRef = useRef(false)
  const accountMenu = useRef<HTMLDetailsElement>(null)
  const resume = useAccountTrail()?.resume
  const restoringCard = useRef(false)
  useEffect(() => {
    if (!pocket || !resume?.cardPending.current) return
    // The drawer moves focus to its panel during mount. Restore the current
    // user's disclosure after that focus trap is installed.
    const frame = requestAnimationFrame(() => {
      const root = accountMenu.current
      if (!root) return
      resume.cardPending.current = false
      restoringCard.current = true
      root.open = true
      root.querySelector('summary')?.focus({ preventScroll: true })
      const panel = root.querySelector('.studio-mobile-account-panel')
      if (panel) panel.scrollTop = resume?.scroll.find(item => item.area === '.studio-mobile-account-panel')?.top ?? 0
    })
    return () => cancelAnimationFrame(frame)
  }, [pocket, resume])

  const creditQuery = useStudioCredits()
  const referralQuery = useQuery({ queryKey: ['credits', 'referral'], queryFn: fetchReferral, staleTime: 60_000, enabled: inviteOpen })
  const summary = creditQuery.data
  const quota = membershipQuota(summary)
  const plan = summary?.plan === 'public_beta' ? 'free' : summary?.plan
  const nextPlan = plan && planOrder.at(planOrder.indexOf(plan) + 1)
  const purchaseHref = quota.addCredits ? '/packs' : nextPlan ? '/plan?select=' + nextPlan : '/plan'
  const purchaseLabel = quota.addCredits ? '获取额度' : nextPlan ? '获取' + plans[nextPlan].name.replace(' ', '') : '获取套餐'
  const reward = summary?.formalMembership?.extraRemaining ?? summary?.formalMembership?.bonusRemaining ?? summary?.bonusRemaining

  const copyInvite = useCallback(async () => {
    const url = referralQuery.data?.inviteUrl
    if (!url || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(url)
      setInviteCopied(true)
      window.setTimeout(() => setInviteCopied(false), 1800)
    } catch { /* 显式复制按钮仍可用 */ }
  }, [referralQuery.data?.inviteUrl])
  useEffect(() => {
    if (!inviteOpen || !autoCopyRef.current || !referralQuery.data?.inviteUrl) return
    autoCopyRef.current = false
    void copyInvite()
  }, [copyInvite, inviteOpen, referralQuery.data?.inviteUrl])

  function closeAccountMenu() {
    if (accountMenu.current) accountMenu.current.open = false
  }

  function invite() {
    closeAccountMenu()
    setInviteOpen(true)
    autoCopyRef.current = !referralQuery.data?.inviteUrl
    if (referralQuery.data?.inviteUrl) void copyInvite()
  }

  useEffect(()=>{
    const root=accountMenu.current
    if(!root||!pocket)return
    const dismiss=(event:Event)=>{
      if(root.open && event.target instanceof Node && !root.contains(event.target))root.open=false
    }
    document.addEventListener('pointerdown',dismiss,true)
    document.addEventListener('focusin',dismiss)
    return ()=>{
      document.removeEventListener('pointerdown',dismiss,true)
      document.removeEventListener('focusin',dismiss)
    }
  },[pocket])
  const nickname = sessionUser?.nickname ?? '创作者'
  const portrait=sessionUser?.avatarUrl
    ? <Avatar name={nickname} src={sessionUser.avatarUrl} size="sm" className="ink-account-portrait"/>
    : <span aria-hidden="true" className="ink-account-portrait">{Array.from(nickname.trim())[0]||'创'}</span>
  return <>
    <details ref={accountMenu} data-handheld-account={pocket||undefined}
      onToggle={event=>{if(pocket&&event.currentTarget.open){
        const panel=event.currentTarget.querySelector('.studio-mobile-account-panel')
        if(panel && !restoringCard.current) panel.scrollTop=0
        restoringCard.current=false
      }}} data-studio-disclosure className="min-w-0 flex-1">
      {pocket ? <summary aria-label={nickname+'，账户与用量'} className="ink-account-trigger">{portrait}</summary> :
      <summary aria-label={nickname + '，账户与用量'} className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg pr-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
        <Avatar name={nickname} src={sessionUser?.avatarUrl} size="sm" className="h-9 w-9 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold" title={nickname}>{nickname}</span>
          {sessionUser?.emailAuthEnabled && sessionUser.email && <span className="block truncate text-[11px] text-[var(--text-tertiary)]" title={sessionUser.email}>{sessionUser.email}</span>}
          {quota.menuLabel && <span className="block truncate text-[11px] text-[var(--text-tertiary)]">{quota.menuLabel}</span>}
        </span>
        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
      </summary>}
      <div className="studio-mobile-account-panel max-h-[65dvh] overflow-y-auto absolute inset-x-3 bottom-full z-10 mb-2 rounded-[16px] border border-[var(--border-subtle)] studio-popover-glass p-3 shadow-xl">
      {pocket&&<header className="ink-account-head">
        {portrait}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold" title={nickname}>{nickname}</span>
          {sessionUser?.emailAuthEnabled && sessionUser.email && <span className="block truncate text-[11px] text-[var(--text-tertiary)]" title={sessionUser.email}>{sessionUser.email}</span>}
          {quota.menuLabel && <span className="block truncate text-[11px] text-[var(--text-tertiary)]">{quota.menuLabel}</span>}
        </span>
      </header>}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-[var(--text-primary)]">账户与用量</p>
          <p className="mt-0.5 truncate text-[11px] text-[var(--text-tertiary)]">
            {summary ? quota.label + (quota.percent === null ? '未开通' : '剩余 ' + quota.percent + '%')
              : creditQuery.isError ? '额度暂时无法读取' : '正在读取额度'}
          </p>
        </div>
        <AccountDestinationLink href={purchaseHref} sameWindow onClick={closeAccountMenu}
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 active:opacity-85">
          {quota.addCredits ? <Coins aria-hidden="true" className="h-3.5 w-3.5" /> : <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />}
          {purchaseLabel}
        </AccountDestinationLink>
      </div>
      {quota.fraction !== null ? <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[var(--border-subtle)]">
        <div className="h-full w-full rounded-full bg-emerald-500 origin-left transition-transform duration-500 ease-out motion-reduce:transition-none" style={{ transform: `scaleX(${quota.fraction})`, backgroundColor: creditMeterColor(quota.fraction, 1) }} />
      </div> : null}
      {quota.resetLabel && <p className="mt-1.5 text-[11px] text-[var(--text-secondary)]"><time dateTime={quota.resetsAt ?? undefined}>{quota.resetLabel}</time> 重置</p>}
      {summary?.formalMembership?.walletExhausted && !!summary.resetCards?.availableCount && <ResetCardButton wide />}
      {reward !== undefined && <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">额度 {formatCreditAmount(reward)} Credits</p>}
      <div className="studio-account-links">
        {onManageUsage
          ? <button type="button" onClick={() => { closeAccountMenu(); onManageUsage() }}><Gauge aria-hidden />管理用量</button>
          : <AccountDestinationLink href="/account/usage" onClick={closeAccountMenu}><Gauge aria-hidden />管理用量<ExternalLink aria-hidden /></AccountDestinationLink>}
        <button type="button" aria-haspopup="dialog" onClick={invite}><Gift aria-hidden />邀请好友</button>
      </div>
      {pocket&&<>
        <AnnouncementInboxControl placement="studio-mobile">{ctrl=>
          <button type="button" aria-label="站内通知" className="ink-account-notice" aria-haspopup="dialog" aria-expanded={ctrl.expanded}
            aria-controls={ctrl.expanded?ctrl.dialogId:undefined} onClick={event=>ctrl.open(event.currentTarget)}>
            <Bell aria-hidden/>站内通知{ctrl.hasUnread&&<i aria-label="有未读通知"/>}
          </button>}
        </AnnouncementInboxControl>
        <ReleaseInboxControl placement="studio-mobile">{ctrl=>
          <button type="button" aria-label="更新日志" className="ink-account-notice" aria-haspopup="dialog" aria-expanded={ctrl.expanded}
            aria-controls={ctrl.expanded?ctrl.dialogId:undefined} onClick={event=>ctrl.open(event.currentTarget)}>
            <NotebookText aria-hidden/>更新日志{ctrl.hasUnread&&<i aria-label="有新版本记录"/>}
          </button>}
        </ReleaseInboxControl>
      </>}

      <StudioAccountLinks onOpen={closeAccountMenu} onOpenProfile={onOpenProfile} onFeedback={onFeedback} />
      </div>
    </details>
    <InviteCreditsDialog open={inviteOpen} referral={referralQuery.data ?? null} copied={inviteCopied} onCopy={() => void copyInvite()} onClose={() => { autoCopyRef.current = false; setInviteOpen(false) }} />
  </>
}
