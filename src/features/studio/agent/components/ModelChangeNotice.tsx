import { Box, Info } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AuthorRequestModel, CreditModelOption, CustomModelView } from '../../../../../shared/contracts/index.js'
import { TIER_LABELS } from '../../../account/ledger-label'

type Props = {
  from: AuthorRequestModel
  to: AuthorRequestModel
  models?: readonly CreditModelOption[]
  customModels?: readonly CustomModelView[]
}

export function ModelChangeNotice({ from, to, models, customModels }: Props) {
  function label(model: AuthorRequestModel) {
    if (model.modelTier === 'custom') return customModels?.find(item => item.id === model.customModelId)?.displayName ?? '自定义模型'
    return models?.find(item => item.tier === model.modelTier)?.label ?? TIER_LABELS[model.modelTier] ?? '内置模型'
  }

  const id = useId()
  const info = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const close = () => setAnchor(null)
  const open = () => setAnchor(info.current?.getBoundingClientRect() ?? null)
  const visible = Boolean(anchor)
  useEffect(() => {
    if (!visible) return
    const outside = (event: PointerEvent) => {
      if (!info.current?.contains(event.target as Node)) close()
    }
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    document.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
      document.removeEventListener('pointerdown', outside)
    }
  }, [visible])

  const above = anchor && anchor.top > 86
  const oldName = label(from)
  const newName = label(to)
  if (oldName === newName && (!models || !customModels)) return null
  return <div className="my-5 flex w-full items-center justify-center gap-6 text-base font-medium leading-6 text-[var(--text-secondary)] mobile:my-3 mobile:gap-2 mobile:text-sm">
    <span className="h-px min-w-3 flex-1 bg-[var(--border-subtle)]" />
    <div className="flex min-w-0 items-center justify-center text-center">
      <Box aria-hidden="true" className="mr-2 size-4 shrink-0 mobile:mr-1 mobile:size-3.5" strokeWidth={1.6} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{oldName === newName
        ? `已切换至另一个${newName}。` : `模型已从 ${oldName} 更改为 ${newName}。`}</span>
      <button ref={info} type="button" aria-label="切换模型的影响" aria-describedby={anchor ? id : undefined}
        className="relative inline-flex size-3.5 shrink-0 items-center justify-center rounded-full before:absolute before:-inset-[7px] mobile:before:-inset-[11px] hover:text-[var(--text-primary)] focus-visible:outline"
        onPointerEnter={event => { if (event.pointerType === 'mouse') open() }}
        onPointerLeave={event => { if (event.pointerType === 'mouse') close() }}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) open() }}
        onBlur={close} onClick={open} onKeyDown={event => { if (event.key === 'Escape') close() }}>
        <Info aria-hidden="true" className="size-3.5" />
      </button>
    </div>
    <span className="h-px min-w-3 flex-1 bg-[var(--border-subtle)]" />
    {anchor && createPortal(<div role="tooltip" id={id}
      className="studio-workspace pointer-events-none fixed z-[160] w-[288px] max-w-[calc(100vw-24px)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--studio-user-bubble,var(--surface-muted))] px-4 py-1.5 text-center text-sm font-medium leading-5 text-[var(--text-primary)] shadow-sm mobile:text-[13px]"
      style={{ left: Math.max(12, Math.min(anchor.left + anchor.width / 2 - 144, window.innerWidth - 300)),
        top: above ? anchor.top - 2 : anchor.bottom + 2, transform: above ? 'translateY(-100%)' : undefined }}>
      在聊天过程中切换模型可能会影响回复质量，并压缩上下文。
    </div>, document.body)}
  </div>
}
