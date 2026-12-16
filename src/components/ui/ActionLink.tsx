import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, FileArchive, Globe } from 'lucide-react'
import { isNativeApp } from '@/lib/native-app'
import { newTabTarget } from '@/lib/web-client'

type Props = { children: ReactNode; title: string; detail: string; alwaysUnderline?: boolean }
  & ({ href: string; onOpen?: never } | { href?: never; onOpen: () => void })

/** Show only verified local metadata or the destination itself. Hover must not contact external sites. */
export function ActionLink({ children, title, detail, href, onOpen, alwaysUnderline }: Props) {
  const id = useId()
  const [position, setPosition] = useState<{ left: number; top: number; width: number }>()
  const timer = useRef<number | undefined>(undefined)
  const close = () => setPosition(undefined)
  const hold = () => window.clearTimeout(timer.current)
  const leave = () => { if (position) { hold(); timer.current = window.setTimeout(close, 180) } }
  const show = (target: HTMLElement) => {
    hold()
    const r = target.getBoundingClientRect()
    const width = Math.min(360, window.innerWidth - 24)
    setPosition({ width, left: Math.max(12, Math.min(r.left, window.innerWidth - width - 12)),
      top: r.top >= 154 ? r.top - 148 : Math.min(r.bottom + 6, Math.max(8, window.innerHeight - 150)) })
  }
  useEffect(() => {
    if (!position) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', escape)
    return () => {
      hold()
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', escape)
    }
  }, [position])
  const style = 'max-w-full text-left text-[#0868c7] dark:text-[#45adff] [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:underline'
  const props = {
    className: style + (alwaysUnderline ? ' underline' : ''),
    'aria-describedby': position ? id : undefined,
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => { if (e.pointerType !== 'touch') show(e.currentTarget) },
    onPointerLeave: leave,
    onFocus: (e: React.FocusEvent<HTMLElement>) => { if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget) },
    onBlur: leave,
  }
  const external = { href, target: isNativeApp() ? undefined : newTabTarget(), rel: 'noopener noreferrer' }
  const open = () => { close(); onOpen?.() }
  const destination = href ? new URL(href) : undefined
  const chevoink = destination?.origin === 'https://chevoink.chevolink.com'
  const Icon = href ? Globe : FileArchive
  return <>
    {href ? <a {...props} {...external} onClick={close}>{children}</a>
      : <button type="button" {...props} onClick={open}>{children}</button>}
    {position && createPortal(<div id={id} style={position} onPointerEnter={hold} onPointerLeave={leave}
      onFocus={hold} onBlur={leave} className="pointer-events-auto fixed z-[300] rounded-xl border border-[var(--border-subtle)] bg-[var(--studio-card-bg)] text-sm text-[var(--text-primary)] shadow-[var(--shadow-elevated)]">
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        {chevoink ? <img src="/agent-mark-144.webp" alt="" className="h-4 w-4 shrink-0 rounded" />
          : <Icon className="h-4 w-4 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{destination?.host ?? 'ZIP 文件'}</span>
        {href ? <a {...external} className="inline-flex items-center gap-1" onClick={close}>打开 <ExternalLink size={14} /></a>
          : <button type="button" onClick={open} className="inline-flex items-center gap-1">打开 <ExternalLink size={14} /></button>}
      </div>
      <div className="px-4 py-3"><strong className="block truncate">{chevoink ? '启创墨域 - AI 小说创作与阅读社区' : title}</strong>
        <div className="mt-1 line-clamp-2 break-all text-[var(--text-secondary)]">
          {chevoink && destination.pathname === '/' ? '启创墨域是一个面向创作者与读者的 AI 小说创作与阅读社区。' : detail}
        </div>
      </div>
    </div>, document.body)}
  </>
}
