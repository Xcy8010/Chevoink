import './ink-unread.css'

export function InkUnread({ count }: { count: number }) {
  if (!Number.isSafeInteger(count) || count < 1) return null
  return (
    <span
      className="ink-unread"
      role="status"
      aria-label={`有 ${count} 条未读消息`}
      aria-atomic="true"
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
