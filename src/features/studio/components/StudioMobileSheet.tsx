import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'

type Dismiss = (afterClose?: () => void) => void

/** Native modal semantics keep the sheet above, and focus inside, mobile navigation. */
export default function StudioMobileSheet({ mode, goBack, primary, title, label, closeLabel, trigger, busy = false, onClose, children }: {
  mode?: string
  goBack?: () => void
  primary?: ReactNode
  title: string
  label?: string
  closeLabel: string
  trigger: HTMLElement
  busy?: boolean
  onClose: () => void
  children: (dismiss: Dismiss) => ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [closing, setClosing] = useState(false)
  const timer = useRef<number | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      node.close()
      if (trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])

  const dismiss: Dismiss = afterClose => {
    if (timer.current !== null) return
    const finish = () => { close.current(); afterClose?.() }
    if (document.documentElement.dataset.studioReducedMotion === 'true' || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish()
      return
    }
    setClosing(true)
    timer.current = window.setTimeout(finish, 200)
  }

  const pull = useRef<{x:number;y:number;t:number;id:number}|null>(null)
  const touch = {
    onPointerDown(e: React.PointerEvent<HTMLElement>){
      if(!e.isPrimary||e.button!==0||busy||closing||(e.target as Element).closest('button'))return
      pull.current={x:e.clientX,y:e.clientY,t:performance.now(),id:e.pointerId}
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove(e: React.PointerEvent<HTMLElement>){
      const p=pull.current,el=dialog.current
      if(!el||!p||p.id!==e.pointerId)return
      const dy=Math.max(0,e.clientY-p.y)
      if(dy<5&&!el.hasAttribute('data-pull'))return
      el.dataset.pull='yes'
      el.style.setProperty('--ink-drag',dy+'px')
    },
    onPointerUp(e: React.PointerEvent<HTMLElement>){
      const p=pull.current,el=dialog.current
      if(!el||!p||p.id!==e.pointerId)return
      const dy=e.clientY-p.y
      pull.current=null
      const flick=dy>23&&dy/Math.max(1,performance.now()-p.t)>.64
      if(!busy&&(flick||dy>Math.min(104,el.offsetHeight*.29))){
        el.dataset.pull='exit';dismiss()
      }else{
        el.dataset.pull='snap';el.style.removeProperty('--ink-drag')
      }
    },
    onPointerCancel(){
      if(!pull.current||!dialog.current)return
      pull.current=null;dialog.current.dataset.pull='snap';dialog.current.style.removeProperty('--ink-drag')
    }
  }

  return <dialog data-ink-sheet={mode} ref={dialog} className="studio-mobile-sheet studio-popover-glass" data-state={closing ? 'closing' : 'open'}
    aria-label={label} aria-labelledby={label ? undefined : heading} data-native-back-dismiss
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!busy) { if(goBack)goBack();else dismiss() } }}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
    onClick={event => {
      if (busy || event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dismiss()
    }}>
    <header className="studio-mobile-sheet-header" {...(mode?touch:{})}>
      {primary&&<button className="ink-sheet-cancel" type="button" disabled={busy} aria-label={closeLabel} onClick={()=>dismiss()}>取消</button>}
      {goBack&&<button className="ink-sheet-back" type="button" aria-label="返回上一级" onClick={goBack}><ArrowLeft size={22}/></button>}
      <h2 id={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-base font-semibold outline-none">{title}</h2>
      {primary ?? <button type="button" aria-label={closeLabel} disabled={busy || closing} onClick={() => dismiss()} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] disabled:opacity-45"><X aria-hidden="true" className="h-5 w-5" strokeWidth={1.8} /></button>}
    </header>
    <div className="studio-mobile-sheet-body">{children(dismiss)}</div>
  </dialog>
}
