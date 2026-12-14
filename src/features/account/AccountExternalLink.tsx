import { SiteAnchor } from '@/components/EmbeddedRouteLink'
import type { ComponentPropsWithoutRef } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import { isNativeApp, openExternalUrl } from '@/lib/native-app'
import { isWebClient, newTabTarget } from '@/lib/web-client'

function clientPath(href: string | undefined) {
  if (!href || typeof window === 'undefined' || isWebClient()) return null
  try {
    const url = new URL(href, window.location.href)
    if (!/^https?:$/.test(url.protocol) || url.origin !== window.location.origin || url.username || url.password) return null
    if (url.pathname.startsWith('//')) return null
    return url.pathname + url.search + url.hash
  } catch {
    return null
  }
}

export default function AccountExternalLink({ onClick, href, ...props }: ComponentPropsWithoutRef<'a'>) {
  const routed = useInRouterContext()
  const path = props.download == null || props.download === false ? clientPath(href) : null
  if (path) {
    return routed ? <Link {...props} to={path} target={undefined} onClick={onClick} />
      : <a {...props} href={path} target={undefined} onClick={onClick} />
  }
  return <SiteAnchor {...props} href={href} target={newTabTarget()} rel="noopener noreferrer" onClick={event => {
    onClick?.(event)
    if (!event.defaultPrevented && isNativeApp() && /^https?:$/.test(event.currentTarget.protocol)) {
      event.preventDefault()
      openExternalUrl(event.currentTarget.href)
    }
  }} />
}
