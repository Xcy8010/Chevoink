import { SiteLink } from '@/components/EmbeddedRouteLink'
import type { ComponentPropsWithoutRef } from 'react'
import { useInRouterContext } from 'react-router-dom'
import AccountExternalLink from './AccountExternalLink'
import { isWebClient } from '@/lib/web-client'

export default function AccountDestinationLink({
  href,
  sameWindow,
  ...props
}: ComponentPropsWithoutRef<'a'> & { href: string; sameWindow?: boolean }) {
  const routed = useInRouterContext()
  if (/^\/plan(?:[?#]|$)/.test(href) || /^\/packs(?:[?#]|$)/.test(href) && (sameWindow || !isWebClient())) {
    return routed ? <SiteLink {...props} to={href} target={undefined} /> : <a {...props} href={href} target={undefined} />
  }
  return <AccountExternalLink {...props} href={href} />
}
