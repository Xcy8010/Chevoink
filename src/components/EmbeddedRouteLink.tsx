import type { ComponentPropsWithoutRef } from 'react'
import { Link, useInRouterContext, useLinkClickHandler, type LinkProps } from 'react-router-dom'
import { isEmbeddedMobileWeb } from '@/lib/web-client'

// Only app-owned routes. Keep files, external URLs and browser protocols native.
function internal(to: LinkProps['to']) {
  return typeof to === 'string' && /^\/(?![/\\])/.test(to) && isEmbeddedMobileWeb()
}

function RouterAction({ to, state, replace, relative, preventScrollReset, viewTransition,
  onClick, onKeyDown, ...props }: LinkProps) {
  const follow = useLinkClickHandler<HTMLAnchorElement>(to, { state, replace, relative, preventScrollReset, viewTransition })
  // Keep anchor styles and keyboard semantics without exposing an href to the host.
  return <a {...props} role="link" tabIndex={props.tabIndex ?? 0} target={undefined}
    onClick={event => {
      onClick?.(event)
      if (!event.defaultPrevented) follow(event)
    }}
    onKeyDown={event => {
      onKeyDown?.(event)
      if (!event.defaultPrevented && event.key === 'Enter') {
        event.preventDefault()
        event.currentTarget.click()
      }
    }} />
}

export function SiteLink(props: LinkProps) {
  return internal(props.to) && (props.download == null || props.download === false) && !props.reloadDocument
    ? <RouterAction {...props} /> : <Link {...props} />
}

export function SiteAnchor({ href, ...props }: ComponentPropsWithoutRef<'a'>) {
  const routed = useInRouterContext()
  return routed && href && internal(href) && (props.download == null || props.download === false)
    ? <RouterAction {...props} to={href} /> : <a {...props} href={href} />
}
