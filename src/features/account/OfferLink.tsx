import { useState, type ReactNode } from 'react'
import { SiteLink as Link } from '@/components/EmbeddedRouteLink'
import AuthPromptDialog from '@/components/ui/AuthPromptDialog'
import { useShellStore } from '@/store/useShellStore'

type Props = {
  product: string
  to: string
  className: string
  state?: { origin: string }
  children: ReactNode
}

export default function OfferLink({ product, to, ...props }: Props) {
  const user = useShellStore(s => s.sessionUser)
  const checking = useShellStore(s => s.authStatus === 'checking')
  const [open, setOpen] = useState(false)

  return <>
    <Link {...props} to={to} aria-haspopup={!user && !checking ? 'dialog' : undefined}
      aria-disabled={checking || undefined} onClick={event => {
        if (user && !checking) return
        event.preventDefault()
        if (!checking) setOpen(true)
      }} />
    {open && !user && <AuthPromptDialog open title="登录后继续"
      description={`登录或注册后，就能继续查看${product}的详情。`}
      redirectPath={to} onClose={() => setOpen(false)} />}
  </>
}
