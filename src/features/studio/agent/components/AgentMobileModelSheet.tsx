import { isStudioPocketViewport } from '@/lib/handheld'
import { studioInert } from '@/features/studio/components/use-studio-presence'
import { ModelActivityBadge, ModelPriceDetails, ModelPriceSummary, ModelSelectionIndicator } from '../../components/ModelPriceDetails'
import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { CreditModelOption, CreditModelTier, CustomModelView, ModelReasoningEffort } from '../../../../../shared/contracts/index.js'
import { cn } from '@/lib/utils'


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
  const [more, setMore] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const close = useRef(props.onClose)
  close.current = props.onClose
  const closeRequested = useRef(phase === 'closing')
  const previousPhase = useRef(phase)
  if (previousPhase.current !== phase) {
    previousPhase.current = phase
    closeRequested.current = phase === 'closing'
  }
  // Window and visualViewport both report one responsive transition.
  // They, the cancel gesture and the button share one close lifecycle.
  const requestClose = useCallback(() => {
    if (closeRequested.current) return
    closeRequested.current = true
    close.current()
  }, [])
  useEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.showModal()
    const resize = () => {
      const viewport = window.visualViewport
      dialog.style.maxHeight = `${Math.max(140, (viewport?.height ?? window.innerHeight) - Math.max(isStudioPocketViewport()?4:16,parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-top"))||0))}px`
      dialog.style.bottom = `${Math.max(0, window.innerHeight - (viewport?.height ?? window.innerHeight) - (viewport?.offsetTop ?? 0))}px`
      if (!isStudioPocketViewport()) requestClose()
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
  }, [requestClose])

  const row = (key: string, label: string, selected: boolean, detail: ReactNode, onClick: () => void, badge?: ReactNode, locked = false) => (
    <button key={key} data-ink-choice="" type="button" aria-pressed={selected} disabled={locked} onClick={onClick} className={cn('flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-55', selected ? 'bg-[var(--surface-muted)]' : 'hover:bg-[var(--surface-muted)]')}>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 break-words">{label}{badge}</span>
      <span className="max-w-[48%] text-right text-xs text-[var(--text-tertiary)]">{detail}</span>
      <ModelSelectionIndicator selected={selected} planRestricted={locked} />
    </button>
  )

  return createPortal(
    <dialog data-ink-list="" data-expanded={more||undefined} data-studio-surface="sheet" data-phase={phase} {...studioInert(phase === 'closing')} ref={ref} data-native-back-dismiss aria-label="选择模型" onCancel={event => { event.preventDefault(); requestClose() }} onClick={event => { if (event.target === event.currentTarget) requestClose() }} className="studio-workspace fixed inset-x-0 bottom-0 top-auto m-0 w-full max-w-none overflow-hidden rounded-t-2xl border-0 bg-[var(--surface-solid)] p-0 text-[var(--text-primary)] backdrop:bg-black/35">
      <div className="flex max-h-[inherit] flex-col pb-[max(12px,var(--bottom-bar-inset))]">
        <header className="ink-list-head"><h2>选择模型</h2></header>
        <div className="ink-list-body">
          {props.modelOptions.filter(option => option.available || option.planRestricted).map(option => <ModelPriceDetails className="ink-rate-row" key={option.tier} model={option}
            reasoningEffort={props.modelTier === option.tier ? props.activeReasoningEffort : option.defaultReasoningEffort}
            onReasoningChange={option.available && props.modelTier === option.tier ? props.onReasoning : undefined}>
            {row(option.tier, option.label, option.available && props.modelTier === option.tier, <ModelPriceSummary model={option} />, () => props.onTier(option.tier), <ModelActivityBadge model={option} />, !option.available)}
          </ModelPriceDetails>)}
          <button type="button" aria-expanded={more} aria-controls="ink-custom-models" className="ink-more-models" onClick={()=>setMore(v=>!v)}>
            自定义模型<ChevronDown size={22} strokeWidth={1.75} aria-hidden="true"/>
          </button>
          <div className="ink-model-expansion" id="ink-custom-models" {...studioInert(!more)}><div>
          {props.customModels.filter(model => model.enabled).map(model => row(model.id, model.displayName, props.modelTier === 'custom' && props.customModelId === model.id, '自有密钥', () => props.onCustom(model.id)))}
          <button type="button" className="ink-config" onClick={props.onSettings}>配置自定义模型</button>
          </div></div>
        </div>
        <footer className="ink-list-actions"><button type="button" onClick={requestClose}>完成</button></footer>
      </div>
    </dialog>, document.body,
  )
}
