import { ActionLink } from '@/components/ui/ActionLink'
import type { Components } from 'react-markdown'

export function safeMarkdownUrl(value: string): string {
  if (/^#[\w-]+$/.test(value)) return value
  if (!/^https?:\/\//i.test(value)) return ''
  try {
    const url = new URL(value)
    return url.username || url.password ? '' : url.href
  } catch { return '' }
}

export const markdownResources: Pick<Components, 'a' | 'img'> = {
  a: ({ children, href, title }) => {
    const safe = safeMarkdownUrl(href ?? '')
    if (!safe) return <span>{children}</span>
    if (safe.startsWith('#')) return <a href={safe} className="text-[#0868c7] hover:underline dark:text-[#45adff]">{children}</a>
    return <ActionLink href={safe} title={title || (typeof children === 'string' ? children : new URL(safe).host)}
      detail={safe}>{children}</ActionLink>
  },
  // Stored prose cannot initiate external image requests.
  img: ({ alt }) => <span className="text-[var(--text-secondary)]">{alt ? `[图片：${alt}，未自动加载]` : '[图片未自动加载]'}</span>,
}
