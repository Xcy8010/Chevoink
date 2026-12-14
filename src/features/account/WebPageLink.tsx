import { SiteLink } from '@/components/EmbeddedRouteLink'
import { useResolvedPath, type LinkProps } from 'react-router-dom'
import { isWebClient, newTabTarget } from '@/lib/web-client'

const appSections = new Set(['studio', 'discover', 'community', 'rankings', 'search', 'settings'])

export default function WebPageLink({ to, ...props }: LinkProps) {
  const { pathname } = useResolvedPath(to)
  const openApp = isWebClient() && (pathname === '/' || appSections.has(pathname.split('/')[1]))
  // A bare domain visit chooses the landing page by session; this link explicitly opens Home.
  const destination = to === '/' ? '/?view=home' : to
  return <SiteLink {...props} to={destination} target={openApp ? newTabTarget() : undefined}
    rel={openApp ? 'noopener noreferrer' : undefined} />
}
