import { assistantName } from './ink-client'
import { useInk } from './ink-context'
import { InkIcon } from './InkIcon'
import { InkUnread } from './InkUnread'

export function InkEntry({ onDismiss }: { onDismiss?: () => void }) {
  const ink = useInk()
  if (!ink) return null
  return <button type="button" data-ink-entry="" aria-current={ink.full ? 'page' : undefined}
    style={ink.full ? { background: 'var(--surface-muted)', color: 'var(--text-primary)' } : undefined}
    className={onDismiss
      ? 'flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium hover:bg-[var(--surface-muted)]'
      : 'flex h-[34px] w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[13px] font-medium hover:bg-[var(--surface-muted)]'}
    onClick={() => { onDismiss?.(); ink.open() }}>
    <InkIcon size={onDismiss ? 19 : 16} />
    <span className="min-w-0 flex-1 truncate">{assistantName(ink.identity?.profile?.name)}</span>
    <InkUnread count={ink.unread}/>
  </button>
}
