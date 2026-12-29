import { useAccountTrail } from '@/app/navigation-type'
import { SiteLink } from '@/components/EmbeddedRouteLink'
import { useContext, useRef, useState } from 'react'
import { StudioAccountDialogContext } from '@/features/account/studio-phone-access'
import type { PublicSiteContent } from '../../../shared/contracts/site-content'
import StudioAnnouncementDialog from './StudioAnnouncementDialog'
import './announcements.css'
import { dismissalIsActive, dismissalKey, usePublicSiteContent } from './public-api'
import { useAnnouncementInbox } from './announcement-inbox-api'
import { AnnouncementHistoryDialog } from './AnnouncementBell'
import { useStartupPrompt } from './startup-prompt'

const storageKey = 'site-announcement-dismissals'
const readDismissals = (storage: Storage): Record<string, number> => {
  try {
    const value: unknown = JSON.parse(storage.getItem(storageKey) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
      : {}
  } catch {
    return {}
  }
}

type PublicAnnouncement = PublicSiteContent['announcements'][number]
const keyFor = (item: Pick<PublicAnnouncement, 'id' | 'contentVersion'>) => dismissalKey(item.id, item.contentVersion)

export function SiteAnnouncements({ scope, ready = true }: { scope: 'home' | 'studio'; ready?: boolean }) {
  const accountDialog = useContext(StudioAccountDialogContext)
  const { phase, claim } = useStartupPrompt()
  const query = usePublicSiteContent()
  const { query: inbox, read, viewerId } = useAnnouncementInbox()
  const [dismissed, setDismissed] = useState<Record<string, number>>({})
  const [openedKey, setOpenedKey] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const origin = useRef<HTMLElement | null>(null)
  const data = query.data
  const now = data ? Date.parse(data.serverNow) + Date.now() - query.dataUpdatedAt : 0
  const published = data?.announcements ?? []
  const ordered = scope === 'studio' ? [...published].sort((a, b) =>
    b.startsAt.localeCompare(a.startsAt) || (b.versionId ?? b.id).localeCompare(a.versionId ?? a.id)) : published
  const browserDismissals = readDismissals(localStorage)
  const sessionDismissals = readDismissals(sessionStorage)
  const items = ordered.filter(item => {
    const key = keyFor(item)
    const sessionPolicy = item.dismissal.mode === 'session'
    const stored = sessionPolicy ? sessionDismissals : browserDismissals
    return !(sessionPolicy && key in browserDismissals)
      && (item.scope === scope || item.scope === 'both')
      && now >= Date.parse(item.startsAt)
      && (item.endsAt === null || now < Date.parse(item.endsAt))
      && !dismissalIsActive(dismissed[key] ?? stored[key], item.dismissal, now)
  })
  const receipts = new Map((inbox.data?.items ?? []).map(item => [keyFor(item), item]))
  const eligible = new Map(items.map(item => [keyFor(item), item]))
  const newestUnread = scope === 'studio' ? [...receipts].find(([key, item]) => item.unread && eligible.has(key)) : undefined
  const first = (newestUnread && eligible.get(newestUnread[0])) || items.find(item =>
    item.dismissal.mode === 'session' || receipts.get(keyFor(item))?.unread !== false)
  const item = openedKey
    ? eligible.get(openedKey)
    : phase === 'announcement' && ready && !(viewerId && inbox.isPending) ? first : undefined

  function dismiss(item: PublicAnnouncement, stopReminding = false) {
    const key = keyFor(item)
    const storage = item.dismissal.mode === 'session' && !stopReminding ? sessionStorage : localStorage
    const entries = { ...readDismissals(storage), [key]: now }
    try {
      storage.setItem(storageKey, JSON.stringify(Object.fromEntries(Object.entries(entries).sort((a, b) => b[1] - a[1]).slice(0, 100))))
    } catch { /* The current view still dismisses when browser storage is unavailable. */ }
    setDismissed(current => ({ ...current, [key]: now }))
    const receipt = receipts.get(key)
    const versionId = item.versionId ?? receipt?.versionId
    if (viewerId && versionId && receipt?.unread !== false) read.mutate({ viewerId, action: 'one', versionId })
    setOpenedKey(null)
  }

  if (accountDialog) return null
  if (historyOpen) return <AnnouncementHistoryDialog returnFocus={origin.current} onClose={() => setHistoryOpen(false)} />
  if (!item) return null
  const key = keyFor(item)
  const receipt = receipts.get(key)
  return <StudioAnnouncementDialog
    key={key}
    coverTitle={(receipt ? receipt.versionId === inbox.data?.items[0]?.versionId : item === ordered[0]) ? '最新公告' : '公告'}
    item={item} publishedAt={receipt?.publishedAt ?? item.startsAt}
    allowReminderOptOut={item.dismissal.mode === 'session'}
    onBeforeShow={() => {
      if (!claim('announcement')) return false
      origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      return true
    }}
    onShown={() => setOpenedKey(key)}
    onDismiss={stopReminding => dismiss(item, stopReminding)}
    onHistory={() => { dismiss(item); setHistoryOpen(true) }}
  />
}
export function SiteInformation() {
  const trail = useAccountTrail()
  const infoLink = (href: string, label: string) => trail && /^\/account(?:\/|$)/i.test(href)
    ? <SiteLink key={href} to={href}>{label}</SiteLink>
    : <a key={href} href={href}>{label}</a>
  const {data}=usePublicSiteContent()
  const settings=data?.settings
  if (!settings) return null
  return <footer className="space-y-3 border-t border-[var(--border-subtle)] py-6 text-sm text-[var(--text-secondary)]"><div className="flex items-center gap-3">{settings.logoUrl ? <img src={settings.logoUrl} alt="" className="h-8 w-8 object-contain"/> : null}<strong>{settings.name}</strong></div>{settings.about ? <p className="whitespace-pre-wrap">{settings.about}</p> : null}<nav className="flex flex-wrap gap-4">{settings.navigation.map(link=>infoLink(link.url, link.label))}{infoLink("/account/docs", settings.docsLabel)}</nav>{settings.contact.details ? <p className="whitespace-pre-wrap">{settings.contact.details}</p>:null}{settings.contact.url ? <a className="block underline" href={settings.contact.url}>{settings.contact.label || '联系我们'}</a>:null}<p className="whitespace-pre-wrap">{settings.footer}</p></footer>
}
