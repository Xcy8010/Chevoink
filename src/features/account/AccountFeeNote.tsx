import { isWebClient } from '@/lib/web-client'

export default function AccountFeeNote({ title, children }: { title: string; children: string }) {
  const content = <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">{children}</p>
  return isWebClient() ? <details className="aw-fee-note"><summary>{title}</summary>{content}</details> : content
}
