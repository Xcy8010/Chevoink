import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import { Gift, UserPlus } from 'lucide-react'

import Button from '@/components/ui/Button'
import AccountLayout from './AccountLayout'
import { AccountUsagePanel } from './AccountUsagePanel'
import { fetchReferral } from './credits-api'
import InviteCreditsDialog from './InviteCreditsDialog'

export default function AccountUsagePage() {
  const { hash, key } = useLocation()
  const cardsEntry = hash === '#reset-cards' ? key : undefined
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const autoCopyInviteRef = useRef(false)
  const referral = useQuery({ queryKey: ['credits', 'referral'], queryFn: fetchReferral, staleTime: 60_000, enabled: inviteOpen })

  const copyInviteLink = useCallback(async () => {
    const url = referral.data?.inviteUrl
    if (!url || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch { /* 邀请窗口保留可手动复制的链接。 */ }
  }, [referral.data?.inviteUrl])

  useEffect(() => {
    if (!inviteOpen || !autoCopyInviteRef.current || !referral.data?.inviteUrl) return
    autoCopyInviteRef.current = false
    void copyInviteLink()
  }, [copyInviteLink, inviteOpen, referral.data?.inviteUrl])

  return <AccountLayout active="usage">
    <div className="aw-page">
      <div className="mx-auto max-w-[840px]">
        <header className="aw-page-head"><h1>使用情况</h1></header>
        <AccountUsagePanel key={cardsEntry} cardsEntry={cardsEntry} />
        <section className="membership-usage-invite flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-subtle)] py-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Gift size={17} aria-hidden />邀请好友获得额外额度</h2>
          <Button size="sm" variant="primary" onClick={() => {
            autoCopyInviteRef.current = !referral.data?.inviteUrl
            setInviteOpen(true)
            void copyInviteLink()
          }}><UserPlus size={15} aria-hidden />邀请好友</Button>
        </section>
      </div>
    </div>
    <InviteCreditsDialog open={inviteOpen} referral={referral.data ?? null} copied={copied} onCopy={() => void copyInviteLink()}
      onClose={() => { autoCopyInviteRef.current = false; setInviteOpen(false); setCopied(false) }} />
  </AccountLayout>
}
