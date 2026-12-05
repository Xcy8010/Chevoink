import { StudioPresence } from '@/features/studio/components/StudioPresence'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, Bug, ChevronDown, Gauge, Gift, Lightbulb, MoreHorizontal, Settings } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { formatCreditAmount } from '@/features/account/credit-format'
import { fetchReferral } from '@/features/account/credits-api'
import AccountDestinationLink from '@/features/account/AccountDestinationLink'
import { membershipQuota } from '@/features/account/membership-usage'
import InviteCreditsDialog from '@/features/account/InviteCreditsDialog'
import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import { cn } from '@/lib/utils'
import type { FeedbackKind } from '../../../../shared/contracts/index.js'
import { useStudioCredits } from '../hooks/useStudioCredits'

export type StudioSettingsSection = 'general' | 'models' | 'operations' | 'archives'

type Props = {
  onOpenStudioSettings?: (section?: StudioSettingsSection) => void
}

/**
 * IDE 顶栏「…」菜单：Work 视图的账户菜单在 IDE 下没有落点，
 * 这里把用量、邀请、创作区设置与反馈入口收纳到返回首页左侧。
 */
export default function StudioMoreMenu(props: Props) {
  const [open, setOpen] = useState(false)
  const [usageExpanded, setUsageExpanded] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteCopied, setInviteCopied] = useState(false)
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const autoCopyRef = useRef(false)

  const creditQuery = useStudioCredits(60_000)
  const referralQuery = useQuery({ queryKey: ['credits', 'referral'], queryFn: fetchReferral, staleTime: 60_000, enabled: inviteOpen })
  const summary = creditQuery.data
  const quota = membershipQuota(summary)
  const reward = summary?.formalMembership?.extraRemaining ?? summary?.formalMembership?.bonusRemaining ?? summary?.bonusRemaining

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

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

  function openInvite() {
    setOpen(false)
    setInviteOpen(true)
    autoCopyRef.current = true
    if (referralQuery.data?.inviteUrl) { autoCopyRef.current = false; void copyInvite() }
  }

  const item = 'flex h-9 w-full items-center gap-2 rounded-[8px] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--surface-muted)]'

  return <>
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="更多"
        title="更多"
        className={cn(
          'inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] transition-colors',
          open ? 'bg-[var(--surface-muted)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]',
        )}
      ><MoreHorizontal className="h-4 w-4" /></button>
      <StudioPresence kind="menu">{open ? <div className="absolute right-0 top-[calc(100%+7px)] z-[70] [--studio-motion-origin:top_right] w-[268px] overflow-hidden rounded-[14px] border border-[var(--border-subtle)] studio-popover-glass p-1.5 shadow-[0_20px_55px_rgba(15,23,42,.22)] motion-safe:origin-top-right motion-safe:animate-[agent-menu-in_150ms_cubic-bezier(.2,.8,.2,1)]">
        <button type="button" aria-expanded={usageExpanded} onClick={() => setUsageExpanded((value) => !value)} className={cn(item, 'font-medium')}>
          <Gauge className="h-3.5 w-3.5" />
          <span className="flex-1">剩余用量</span>
          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', usageExpanded && 'rotate-180')} />
        </button>
        <StudioPresence kind="fade">{usageExpanded ? <div className="mx-1 mb-1 rounded-[10px] bg-[var(--surface-muted)] px-3 py-2.5 text-[11px]">
          {summary ? <>
            <p className="text-sm font-semibold">{quota.menuLabel}</p>
            <div className="mt-2 flex items-center justify-between"><span>{quota.label}</span><strong>{quota.percent === null ? '未开通' : '剩余 ' + quota.percent + '%'}</strong></div>
            {quota.resetLabel && <p className="mt-1 text-[var(--text-secondary)]"><time dateTime={quota.resetsAt ?? undefined}>{quota.resetLabel}</time> 重置</p>}
            {reward !== undefined && <div className="mt-2 flex items-center justify-between"><span>额度</span><strong>{formatCreditAmount(reward)} Credits</strong></div>}
          </> : <p role="status">{creditQuery.isError ? '额度暂时无法读取' : '正在读取额度'}</p>}
          <div className="mt-3 flex flex-wrap justify-between gap-2">
            <AccountDestinationLink href={quota.addCredits ? '/packs' : '/plan'} className="inline-flex items-center gap-1 hover:underline">{quota.addCredits ? '添加额度' : '升级套餐'}{quota.addCredits && <ExternalLink size={12} aria-hidden />}</AccountDestinationLink>
            <AccountDestinationLink href="/account/usage" className="inline-flex items-center gap-1 hover:underline">管理用量<ExternalLink size={12} aria-hidden /></AccountDestinationLink>
          </div>
        </div> : null}</StudioPresence>
        <button type="button" onClick={openInvite} className={item}><Gift className="h-3.5 w-3.5" />邀请好友</button>
        {props.onOpenStudioSettings ? <button type="button" onClick={() => { setOpen(false); props.onOpenStudioSettings?.('general') }} className={item}><Settings className="h-3.5 w-3.5" />创作区设置</button> : null}
        <button type="button" onClick={() => { setOpen(false); setFeedbackKind('suggestion') }} className={item}><Lightbulb className="h-3.5 w-3.5" />提交建议</button>
        <button type="button" onClick={() => { setOpen(false); setFeedbackKind('bug') }} className={item}><Bug className="h-3.5 w-3.5" />问题反馈</button>
      </div> : null}</StudioPresence>
    </div>
    <InviteCreditsDialog open={inviteOpen} referral={referralQuery.data ?? null} copied={inviteCopied} onCopy={() => void copyInvite()} onClose={() => { autoCopyRef.current = false; setInviteOpen(false) }} />
    <FeedbackDialog open={feedbackKind !== null} kind={feedbackKind ?? 'bug'} source="studio-ide" onClose={() => setFeedbackKind(null)} />
  </>
}
