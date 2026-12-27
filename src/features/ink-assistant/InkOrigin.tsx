import { InkIcon } from './InkIcon'
import { useInk } from './ink-context'

export function InkOrigin({ name }: { name: string }) {
  const session = useInk()
  return <div className="flex max-w-full items-center gap-1.5 text-xs text-[var(--text-secondary)]" data-ink-origin="">
    <InkIcon size={15} />由
    {session
      ? <button type="button" onClick={session.open} className="max-w-[12em] truncate text-[var(--text-primary)] hover:underline" aria-label={'打开与' + name + '的对话'}>{name}</button>
      : <bdi className="max-w-[12em] truncate">{name}</bdi>}
    <span className="shrink-0">从伙伴对话发来</span>
  </div>
}
