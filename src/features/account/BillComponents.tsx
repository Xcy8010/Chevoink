import { Headphones, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { effectiveSiteSettings } from '@/features/site-content/defaults'
import { usePublicSiteContent } from '@/features/site-content/public-api'
import { isNativeApp } from '@/lib/native-app'
import { useShellStore } from '@/store/useShellStore'
import AccountExternalLink from './AccountExternalLink'

import { PaymentLoading } from './PaymentLoading'

export function BillDialog({ title, close, children, loading }: { title: string; close?: () => void; children: ReactNode; loading?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    if (heading.current?.hasAttribute('tabindex')) heading.current.focus({ preventScroll: true })
    return () => element.close()
  }, [])
  return <dialog className="order-dialog" ref={dialog} aria-label={title} data-native-commerce={isNativeApp() || undefined}
    closedby={close ? undefined : 'none'}
    onKeyDownCapture={event => {
      // Older browsers ignore closedby and may force-close on repeated Escape.
      if (!close && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
    }}
    onCancel={event => { event.preventDefault(); close?.() }}>
    <div className="order-title"><h2 ref={heading} tabIndex={close ? undefined : -1}>{loading ? <PaymentLoading>{title}</PaymentLoading> : title}</h2>
      {close && <button type="button" aria-label="关闭" onClick={close}><X size={19} /></button>}
    </div>
    {children}
  </dialog>
}

export function SupportButton() {
  const content = usePublicSiteContent()
  const contact = effectiveSiteSettings(content.data?.settings).contact
  const [open, setOpen] = useState(false)
  const label = <><Headphones size={16} aria-hidden />联系客服</>
  return contact.url
    ? <AccountExternalLink className="bill-link order-support" href={contact.url}>{label}</AccountExternalLink>
    : <>
      <button type="button" className="bill-link order-support" onClick={() => setOpen(true)}>{label}</button>
      {open && <BillDialog title="联系客服" close={() => setOpen(false)}>
        <p>{contact.details || '请在创作区的帮助菜单提交反馈。'}</p>
      </BillDialog>}
    </>
}

export function Buyer() {
  const user = useShellStore(s => s.sessionUser)
  const login = user?.phone ? user.phone.slice(0, 3) + '****' + user.phone.slice(-4)
    : user?.email?.replace(/^(.).*@/, '$1***@')
  return <span>{user?.nickname || '当前账户'}{login && <span className="order-login">{login}</span>}</span>
}
