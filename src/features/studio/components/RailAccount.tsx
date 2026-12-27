import { useInk } from '@/features/ink-assistant/ink-context'
import { InkIcon } from '@/features/ink-assistant/InkIcon'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ResetCardButton } from '@/features/account/ResetCards'
import { creditMeterColor, formatCreditAmount } from '@/features/account/credit-format'
import AccountDestinationLink from '@/features/account/AccountDestinationLink'
import { membershipQuota } from '@/features/account/membership-usage'
import Avatar from '@/features/community/components/Avatar'
import { useShellStore } from '@/store/useShellStore'
import type { useStudioCredits } from '../hooks/useStudioCredits'
import { studioInert, useStudioPresence } from './use-studio-presence'
import './studio-desktop-shell.css'

export function RailCard({ open, alignTop = false, id, label, className, children }: {
  open: boolean; alignTop?: boolean; id: string; label: string; className: string; children: ReactNode
}) {
  const { rendered, phase } = useStudioPresence(open ? true : null)
  const card = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const popup = card.current
    const button = popup?.previousElementSibling
    if (!rendered || !popup || !button) return
    const position = () => {
      const anchor = button.getBoundingClientRect()
      const rail = button.closest('aside')!.getBoundingClientRect()
      const preferredTop = alignTop ? anchor.top : anchor.bottom - popup.offsetHeight
      const top = Math.max(rail.top + 4, Math.min(preferredTop, window.innerHeight - popup.offsetHeight - 8))
      popup.style.left = Math.min(rail.right + 3, window.innerWidth - popup.offsetWidth - 8) + 'px'
      popup.style.top = top + 'px'
      popup.style.setProperty('--studio-motion-origin', 'left ' + Math.max(0, Math.min(anchor.top + anchor.height / 2 - top, popup.offsetHeight)) + 'px')
    }
    position()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    observer?.observe(popup)
    observer?.observe(button.closest('aside')!)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [alignTop, rendered])

  return rendered ? <section ref={card} id={id} aria-label={label} className={'studio-rail-card ' + className}
    {...studioInert(!open)} data-studio-surface="menu" data-phase={phase}>{children}</section> : null
}


export function RailAccount({ credits, panel, cardId, toggle, onManage, navigateFromRail, children }: {
  credits: ReturnType<typeof useStudioCredits>
  panel: string | null
  cardId: string
  toggle: (panel: 'usage' | 'profile', button: HTMLButtonElement) => void
  onManage?: () => void
  navigateFromRail: () => void
  children: ReactNode
}) {
  const user = useShellStore(state => state.sessionUser)
  const name = user?.nickname ?? '创作者'
  const ink = useInk()
  const summary = credits.data
  const quota = membershipQuota(summary)
  const { fraction, percent } = quota
  const rewards = summary?.formalMembership?.extraRemaining ?? summary?.formalMembership?.bonusRemaining ?? summary?.bonusRemaining
  const exhausted = summary?.formalMembership?.walletExhausted
    ?? (summary?.totalRemaining !== undefined && (summary.balance ?? summary.totalRemaining + (summary.reserved ?? 0)) <= 0)
  const balanceStatus = credits.isError ? '额度暂时无法读取' : '正在读取额度'
  return <div className="studio-rail-account">
      <button type="button" className="studio-rail-button studio-credit-button"
        aria-label="查看剩余额度" aria-expanded={panel === 'usage'} aria-controls={panel === 'usage' ? cardId + '-usage' : undefined}
        onClick={event => toggle('usage', event.currentTarget)}>
        <svg className="studio-credit-ring" viewBox="0 0 28 28" fill="none" aria-hidden="true">
          {exhausted
            ? <g fill="#ef4444"><path d="M13 8.8h2l-.25 6.8h-1.5z" /><circle cx="14" cy="18" r="1.15" /></g>
            : <path d="m14 10.5 3.5 3.5-3.5 3.5-3.5-3.5z" fill="currentColor" />}
          <circle className="studio-ring-track" cx="14" cy="14" r="9.5" />
          {fraction !== null ? <circle className="studio-ring-value" style={{ stroke: creditMeterColor(fraction, 1) }} cx="14" cy="14" r="9.5" pathLength="100" strokeDasharray="101 101" strokeDashoffset={fraction === 1 ? 0 : 101 - fraction * 100} transform="rotate(-90 14 14)" /> : null}
        </svg><span className="rail-caption">剩余额度</span>
      </button>
      <RailCard open={panel === 'usage'} id={cardId + '-usage'} className="studio-credit-card" label="额度概览">
        {summary ? <>
          {exhausted ? <>
            <h2>你的使用额度已用完{quota.resetLabel && <>，将于 <time dateTime={quota.resetsAt ?? undefined}>{quota.resetLabel}</time> 重置</>}</h2>
            <p className="studio-credit-note">{quota.addCredits ? '添加额度' : '升级套餐'}可获得更多创作用量，也可以使用自定义模型继续创作。</p>
            {!!summary?.resetCards?.availableCount && <ResetCardButton wide />}
            <AccountDestinationLink href={quota.addCredits ? '/packs' : '/plan'} className="studio-credit-cta" onClick={navigateFromRail}>
              {quota.addCredits ? '添加额度' : '升级套餐'}
            </AccountDestinationLink>
          </> : <h2 className="studio-credit-source">额度来源 · {quota.menuLabel}{percent === 0 && (rewards ?? 0) > 0 && ' · 正在使用额度'}</h2>}
          <dl className="studio-credit-details" data-exhausted={exhausted}>
            <div title={quota.resetLabel ? quota.resetLabel + ' 重置' : undefined}><dt>{quota.label}</dt><dd>{percent === null ? '未开通' : '剩余 ' + percent + '%'}</dd></div>
            {rewards !== undefined && <div><dt>额度</dt><dd>{formatCreditAmount(rewards)} Credits</dd></div>}
          </dl>
        </> : <div className="studio-credit-details" role="status">{balanceStatus}
          {credits.isError && <button type="button" onClick={() => void credits.refetch()}>重试</button>}
        </div>}
        {onManage ? <button type="button" className="studio-card-action" onClick={onManage}>管理用量</button>
          : <AccountDestinationLink href="/account/usage" className="studio-card-action" onClick={navigateFromRail}>管理用量</AccountDestinationLink>}
      </RailCard>
      <button type="button" className="studio-rail-button studio-avatar-button"
        aria-label={'个人菜单，' + name} aria-expanded={panel === 'profile'} aria-controls={panel === 'profile' ? cardId + '-profile' : undefined}
        onClick={event => toggle('profile', event.currentTarget)}>
        <Avatar name={name} src={user?.avatarUrl} size="sm" className="h-7 w-7" /><span className="rail-caption truncate">{name}</span>
      </button>
      <RailCard open={panel === 'profile'} id={cardId + '-profile'} className="studio-profile-card" label="个人菜单">
        <div className="studio-profile-identity"><Avatar name={name} src={user?.avatarUrl} size="sm" />
          <div><strong>{name}</strong>{user?.emailAuthEnabled && user.email && <span title={user.email}>{user.email}</span>}{quota.menuLabel && <small>{quota.menuLabel}</small>}</div>
        </div>
        {ink && <button type="button" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-[var(--surface-muted)]" onClick={ink.togglePet}>
          <InkIcon size={16}/>{ink.identity?.profile && ink.pet.show ? '隐藏智能伙伴' : '显示智能伙伴'}
        </button>}
        {children}
      </RailCard>
    </div>
}
