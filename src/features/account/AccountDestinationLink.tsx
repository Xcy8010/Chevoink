import type { ComponentPropsWithoutRef } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import AccountExternalLink from './AccountExternalLink'

/** Plan comparisons stay in the current tab; account destinations open separately. */
export default function AccountDestinationLink({
  href,
  ...props
}: ComponentPropsWithoutRef<'a'> & { href: string }) {
  const routed = useInRouterContext()
  if (href === '/plan') return routed ? <Link {...props} to={href} /> : <a {...props} href={href} />
  return <AccountExternalLink {...props} href={href} />
}
