import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Bell, CheckCheck, ChevronRight, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { studioInert, useStudioDismiss } from '@/features/studio/components/use-studio-presence'
import type { AnnouncementNotification, PersonalNotification } from '../../../shared/contracts/site-content'
import { useAnnouncementInbox } from './announcement-inbox-api'
import StudioAnnouncementDialog from './StudioAnnouncementDialog'
import { useDesktopNoticeLayer } from './desktop-notice-layer'
import { useDialogFocusTrap } from '@/features/studio/components/use-dialog-focus-trap'
import './announcements.css'

type Placement = 'site' | 'studio' | 'studio-mobile' | 'studio-rail' | 'admin'
type InboxAnchor = { top: number; right: number; bottom: number; left?: number }
type InboxControl = {
  hasUnread: boolean
  open: (trigger: HTMLButtonElement) => void
  expanded: boolean
  dialogId: string
}
type InboxItem = PersonalNotification & { type: 'announcement' | 'personal' }
const announcementItem = (item: AnnouncementNotification): InboxItem => ({ ...item, type: 'announcement', id: item.versionId })
const itemKey = (item: InboxItem) => item.type + ':' + item.id
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Shanghai',
})

function PublishedTime({ value }: { value: string }) {
  return <time dateTime={value} title="北京时间（UTC+8）">{dateFormat.format(new Date(value))}</time>
}

export function AnnouncementInboxControl({ placement, viewerId: adminViewerId, children, destination }: {
  placement: Placement
  viewerId?: string
  destination?: { preview?: boolean; source: 'personal' | 'announcement'; id?: string; close: () => void }
  children: (control: InboxControl) => ReactNode
}) {
  const [anchor, setAnchor] = useState<InboxAnchor | null>(destination ? { top: 12, bottom: 12, right: 12 } : null)
  const { query, read, viewerId } = useAnnouncementInbox(true, anchor !== null, adminViewerId)
  const dialogId = useId()
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const announcements = query.data?.items ?? []
  const refetch = query.refetch
  const linked = !!destination
  useEffect(() => {
    if (linked && viewerId) void refetch({ cancelRefetch: false })
  }, [linked, viewerId, refetch])
  const personal = query.data?.personalItems ?? []
  const hasUnread = announcements.some(item => item.unread) || personal.some(item => item.unread)
  const items: InboxItem[] = anchor ? [
    ...announcements.map(announcementItem),
    ...personal.map((item): InboxItem => ({ ...item, type: 'personal' })),
  ].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || itemKey(b).localeCompare(itemKey(a))) : []
  function open(trigger: HTMLButtonElement) {
    returnFocus.current = trigger
    const rect = trigger.getBoundingClientRect()
    setAnchor({
      top: placement === 'studio-rail' ? rect.top : rect.bottom + 8,
      right: Math.max(12, window.innerWidth - rect.right),
      bottom: window.innerHeight - rect.top + 8,
      left: placement === 'studio-rail' ? (trigger.closest('aside')?.getBoundingClientRect().right ?? rect.right) + 3 : undefined,
    })
    read.reset()
    if (viewerId) void query.refetch()
  }

  return <>
    {children({ hasUnread, open, expanded: anchor !== null, dialogId })}
    {anchor && <InboxDialog
      key={viewerId}
      id={dialogId}
      returnFocus={returnFocus.current}
      placement={placement}
      requested={destination?.id ? destination.source + ':' + destination.id : undefined}
      centered={!!destination}
      anchor={anchor}
      items={items}
      viewerId={viewerId}
      loading={query.isFetching && (!query.data || !!destination)}
      loadError={query.isError && !query.data}
      readPending={read.isPending}
      readError={read.isError}
      onRetry={() => { void query.refetch() }}
      onClose={() => { setAnchor(null); destination?.close() }}
      onMarkAll={action => { if (viewerId) read.mutate({ viewerId, action }) }}
      onMarkRead={item => {
        if (viewerId && !destination?.preview) read.mutate(item.type === 'personal'
          ? { viewerId, action: 'personal', notificationId: item.id }
          : { viewerId, action: 'one', versionId: item.id })
      }}
    />}
  </>
}

export default function AnnouncementBell({ placement, viewerId }: { placement: Placement; viewerId?: string }) {
  return <AnnouncementInboxControl placement={placement} viewerId={viewerId}>{({ hasUnread, open, expanded, dialogId }) => {
    const label = hasUnread ? '未读通知' : '通知中心'
    return <button type="button" title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={expanded}
      aria-controls={expanded ? dialogId : undefined} onClick={event => open(event.currentTarget)}
      className={cn('site-announcement-bell',
        (placement === 'studio' || placement === 'admin') && 'site-announcement-bell--compact',
        placement === 'studio-mobile' && 'site-announcement-bell--plain')}>
      <span className="relative inline-flex">
        <Bell aria-hidden="true" size={18} />
        {hasUnread && <span aria-hidden="true" className="site-announcement-bell-dot" />}
      </span>
    </button>
  }}</AnnouncementInboxControl>
}

export function AnnouncementHistoryDialog({ returnFocus, onClose }: {
  returnFocus: HTMLElement | null
  onClose: () => void
}) {
  const id = useId()
  const { query, read, viewerId } = useAnnouncementInbox(true, true)
  const items = (query.data?.items ?? []).map(announcementItem)
  return <InboxDialog
    key={viewerId}
    id={id}
    returnFocus={returnFocus}
    placement="history"
    items={items}
    viewerId={viewerId}
    loading={query.isPending}
    loadError={query.isError && !query.data}
    readPending={read.isPending}
    readError={read.isError}
    onRetry={() => { void query.refetch() }}
    onClose={onClose}
    onMarkAll={() => { if (viewerId) read.mutate({ viewerId, action: 'all' }) }}
    onMarkRead={item => { if (viewerId) read.mutate({ viewerId, action: 'one', versionId: item.id }) }}
  />
}

type InboxDialogProps = {
  id: string
  requested?: string
  centered?: boolean
  returnFocus: HTMLElement | null
  placement: Placement | 'history'
  anchor?: InboxAnchor
  items: InboxItem[]
  viewerId: string | null
  loading: boolean
  loadError: boolean
  readPending: boolean
  readError: boolean
  onRetry: () => void
  onClose: () => void
  onExitStart?: () => void
  onMarkAll: (action: 'all' | 'allNotifications') => void
  onMarkRead: (item: InboxItem) => void
}

function InboxDialog(props: InboxDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const lastRow = useRef<HTMLButtonElement | null>(null)
  const requestedRow = useRef<HTMLButtonElement | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const titleId = useId()
  const [archive, setArchive] = useState(false)
  const [returning, setReturning] = useState(false)
  const isHistory = props.placement === 'history'
  const items = isHistory ? props.items.filter(item => item.type === 'announcement') : props.items
  const unread = items.filter(item => item.unread).length
  const selectedItem = items.find(item => itemKey(item) === selected)
  const visited = useRef(false)
  const requested = !isHistory && props.requested
  const available = requested && items.some(item => itemKey(item) === requested)
  useEffect(() => {
    if (!requested || visited.current || props.loading || props.loadError) return
    visited.current = true
    // A linked detail is invoked from the already-open inbox, just like a row click.
    // Its dialog needs this parent for focus restoration and nested modal admission.
    if (available && requestedRow.current) {
      lastRow.current = requestedRow.current
      setSelected(requested)
    }
  }, [requested, props.loading, props.loadError, available])
  const covered = Boolean(selectedItem || archive) && !returning
  const newestAnnouncement = items.find(item => item.type === 'announcement')
  const listTitle = isHistory ? '全部公告' : '通知中心'
  const { dismiss, phase } = useStudioDismiss(props.onClose)

  const { returnFocus } = props
  const { desktop, layer } = useDesktopNoticeLayer()
  useEffect(() => {
    const node = dialog.current!
    if (desktop) node.show()
    else node.showModal()
    return () => {
      node.close()
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    }
  }, [desktop, returnFocus])
  useDialogFocusTrap({ panel: dialog, open: desktop, onClose: closeList })
  useEffect(() => {
    if (!selectedItem && !archive) lastRow.current?.focus({ preventScroll: true })
  }, [selectedItem, archive])

  function closeItem(viewAll = false) {
    if (selectedItem?.unread) props.onMarkRead(selectedItem)
    setSelected(null)
    setReturning(false)
    if (viewAll && !isHistory) setArchive(true)
  }
  function closeList() {
    if (covered || phase === 'closing') return
    props.onExitStart?.()
    dismiss()
  }

  return <>{layer(<dialog
    ref={dialog}
    id={props.id}
    aria-labelledby={titleId}
    data-native-back-dismiss
    data-announcement-inbox
    data-desktop-notice={desktop || undefined}
    aria-modal={desktop || undefined}
    data-covered={covered || undefined}
    data-phase={phase}
    {...studioInert(covered)}
    className={cn(
      'site-announcement-inbox studio-popover-glass',
      !isHistory && props.placement === 'studio-mobile' && 'site-announcement-inbox--mobile',
      !isHistory && props.placement === 'studio-rail' && 'site-announcement-inbox--rail studio-workspace',
      (isHistory || props.centered) && 'site-announcement-inbox--history',
    )}
    style={props.anchor && {
      '--announcement-top': props.anchor.top + 'px',
      '--announcement-right': props.anchor.right + 'px',
      '--announcement-bottom': props.anchor.bottom + 'px',
      '--announcement-left': props.anchor.left === undefined ? undefined : props.anchor.left + 'px',
    } as CSSProperties}
    onCancel={event => { event.preventDefault(); closeList() }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeList()
    }}
  >
    <div className="site-announcement-inbox-frame">
      <header className="site-announcement-inbox-header">
        <Bell aria-hidden="true" size={18} className="shrink-0 text-[var(--text-secondary)]" />
        <h2 id={titleId} className="mr-auto text-sm font-semibold">{listTitle}</h2>
        {unread > 0 && <span className="site-announcement-inbox-count">{unread} 条未读</span>}
        {props.viewerId && <button type="button" className="site-announcement-inbox-action" disabled={!unread || props.readPending} onClick={() => props.onMarkAll(isHistory ? 'all' : 'allNotifications')}>
          <CheckCheck aria-hidden="true" size={16} />全部已读
        </button>}
        <button type="button" className="site-announcement-dialog-close" aria-label={'关闭' + listTitle} onClick={closeList}><X aria-hidden="true" size={18} /></button>
      </header>
      {props.readError && <p role="alert" className="site-announcement-inbox-error">未能更新已读状态，请重试。</p>}
      <div className="site-announcement-inbox-scroll">
        {props.loading && <p role="status" className="site-announcement-inbox-empty">正在加载…</p>}
        {requested && !available && !props.loading && !props.loadError &&
          <p role="status" className="site-announcement-inbox-empty">这条通知已失效或暂时不可见。</p>}
        {props.loadError && <div className="site-announcement-inbox-empty">
          <p role="alert">暂时无法加载</p>
          <button type="button" className="site-announcement-inbox-action mt-2" onClick={props.onRetry}>重试</button>
        </div>}
        {!props.loading && !props.loadError && !items.length && <div className="site-announcement-inbox-empty">
          <Bell aria-hidden="true" size={23} className="mx-auto mb-2 opacity-60" />
          <p>{isHistory ? '暂无公告' : '暂无通知'}</p>
        </div>}
        <ul className="site-announcement-inbox-list">
          {items.map((item, index) => <li key={itemKey(item)}>
            <button ref={requested === itemKey(item) ? requestedRow : undefined}
              type="button" aria-haspopup="dialog" className="site-announcement-inbox-row" data-unread={item.unread || undefined} onClick={event => {
              lastRow.current = event.currentTarget
              setSelected(itemKey(item))
            }}>
              <span className="site-announcement-inbox-row-dot" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 break-all font-medium">{item.title}</span>
                  {index === 0 && <span className="site-announcement-inbox-new">NEW</span>}
                  {item.unread && <span className="sr-only">未读</span>}
                </span>
                <span className="mt-1 block text-xs text-[var(--text-secondary)]">
                  {!isHistory && <>{item.type === 'personal' ? '个人通知' : '站点公告'} · </>}
                  <PublishedTime value={item.publishedAt} />
                </span>
              </span>
              <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-[var(--text-tertiary)]" />
            </button>
          </li>)}
        </ul>
      </div>
    </div>
  </dialog>, closeList)}{selectedItem && <StudioAnnouncementDialog key={itemKey(selectedItem)}
    coverTitle={selectedItem.type === 'personal' ? '个人通知' : selectedItem === newestAnnouncement ? '最新公告' : '公告'}
    item={selectedItem} publishedAt={selectedItem.publishedAt} invoker={lastRow.current}
    onExitStart={viewHistory => setReturning(!viewHistory || isHistory)}
    onDismiss={() => closeItem()} onHistory={selectedItem.type === 'announcement' ? () => closeItem(true) : undefined}
  />}{archive && <InboxDialog {...props}
    id={props.id + '-archive'} placement="history" anchor={undefined} returnFocus={lastRow.current}
    onExitStart={() => setReturning(true)}
    onClose={() => { setArchive(false); setReturning(false) }}
  />}</>
}
