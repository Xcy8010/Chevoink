import { studioInert } from '@/features/studio/components/use-studio-presence'
import { ModelActivityBadge, ModelPriceDetails, ModelPriceSummary, ModelSelectionIndicator } from '../../components/ModelPriceDetails'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import type { CreditModelOption, CreditModelTier, CustomModelView, ModelReasoningEffort } from '../../../../../shared/contracts/index.js'
import { cn } from '@/lib/utils'
import { ReasoningSlider } from './ReasoningSlider'

type Props = {
  phase?: 'open' | 'closing'
  modelOptions: CreditModelOption[]
  customModels: CustomModelView[]
  modelTier: CreditModelTier
  customModelId: string | null
  activeModelLabel: string
  activeReasoningEffort: ModelReasoningEffort
  activeReasoningEfforts: ModelReasoningEffort[]
  onTier: (tier: CreditModelTier) => void
  onCustom: (id: string) => void
  onReasoning: (effort: ModelReasoningEffort) => void
  onSettings: () => void
  onClose: () => void
}


/** A single viewport-bound surface, never positioned relative to a narrow toolbar. */
export function AgentMobileModelSheet(props: Props) {
  const { phase = 'open' } = props
  const ref = useRef<HTMLDialogElement>(null)
  const close = useRef(props.onClose)
  close.current = props.onClose
  useEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.showModal()
    const resize = () => {
      const viewport = window.visualViewport
      dialog.style.maxHeight = `${Math.max(140, (viewport?.height ?? window.innerHeight) - 16)}px`
      dialog.style.bottom = `${Math.max(0, window.innerHeight - (viewport?.height ?? window.innerHeight) - (viewport?.offsetTop ?? 0))}px`
      if (window.innerWidth >= 768) close.current()
    }
    resize()
    window.addEventListener('resize', resize)
    window.visualViewport?.addEventListener('resize', resize)
    window.visualViewport?.addEventListener('scroll', resize)
    return () => {
      window.removeEventListener('resize', resize)
      window.visualViewport?.removeEventListener('resize', resize)
      window.visualViewport?.removeEventListener('scroll', resize)
      dialog.close()
      document.body.style.overflow = overflow
      previous?.focus({ preventScroll: true })
    }
  }, [])

  const row = (key: string, label: string, selected: boolean, detail: ReactNode, onClick: () => void, badge?: ReactNode, locked = false) => (
    <button key={key} type="button" aria-pressed={selected} disabled={locked} onClick={onClick} className={cn('flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-55', selected ? 'bg-[var(--surface-muted)]' : 'hover:bg-[var(--surface-muted)]')}>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 break-words">{label}{badge}</span>
      <span className="max-w-[48%] text-right text-xs text-[var(--text-tertiary)]">{detail}</span>
      <ModelSelectionIndicator selected={selected} planRestricted={locked} />
    </button>
  )

  return createPortal(
    <dialog data-studio-surface="sheet" data-phase={phase} {...studioInert(phase === 'closing')} ref={ref} data-native-back-dismiss aria-label="模型与思考设置" onCancel={event => { event.preventDefault(); props.onClose() }} onClick={event => { if (event.target === event.currentTarget) props.onClose() }} className="studio-workspace fixed inset-x-0 bottom-0 top-auto m-0 w-full max-w-none overflow-hidden rounded-t-2xl border-0 bg-[var(--surface-solid)] p-0 text-[var(--text-primary)] backdrop:bg-black/35">
      <div className="flex max-h-[inherit] flex-col pb-[max(12px,env(safe-area-inset-bottom))]">
        <header className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2">
          <h2 className="text-base font-semibold">模型与思考</h2>
          <button type="button" onClick={props.onClose} aria-label="关闭模型设置" className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-[var(--surface-muted)]"><X className="h-5 w-5" /></button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-3 py-3">
          <p className="px-3 pb-2 text-xs text-[var(--text-tertiary)]">内置模型 · Credits 倍率</p>
          {props.modelOptions.filter(option => option.available || option.planRestricted).map(option => <ModelPriceDetails key={option.tier} model={option}
            reasoningEffort={props.modelTier === option.tier ? props.activeReasoningEffort : option.defaultReasoningEffort}
            onReasoningChange={option.available && props.modelTier === option.tier ? props.onReasoning : undefined}>
            {row(option.tier, option.label, option.available && props.modelTier === option.tier, <ModelPriceSummary model={option} />, () => props.onTier(option.tier), <ModelActivityBadge model={option} />, !option.available)}
          </ModelPriceDetails>)}
          {props.customModels.some(model => model.enabled) && <p className="px-3 pb-2 pt-4 text-xs text-[var(--text-tertiary)]">自定义模型</p>}
          {props.customModels.filter(model => model.enabled).map(model => row(model.id, model.displayName, props.modelTier === 'custom' && props.customModelId === model.id, '自有密钥', () => props.onCustom(model.id)))}
          <section className="mt-3 border-t border-[var(--border-subtle)] px-3 pt-4">
            <ReasoningSlider touch key={props.modelTier === 'custom' ? props.customModelId : props.modelTier}
              efforts={props.activeReasoningEfforts} value={props.activeReasoningEffort} modelLabel={props.activeModelLabel} onChange={props.onReasoning} />
          </section>
          <button type="button" onClick={props.onSettings} className="mt-3 min-h-11 w-full px-3 text-left text-sm text-[var(--text-secondary)]">配置自定义模型</button>
        </div>
        <footer className="shrink-0 border-t border-[var(--border-subtle)] px-4 pt-3"><button type="button" onClick={props.onClose} className="min-h-11 w-full rounded-xl bg-[var(--surface-contrast)] text-sm text-[var(--text-contrast)]">完成</button></footer>
      </div>
    </dialog>, document.body,
  )
}
