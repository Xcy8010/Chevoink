import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Zap } from 'lucide-react'
import { effortNames, type Place } from './use-composer-motion'
import { ReasoningSlider } from './ReasoningSlider'
import type { ModelReasoningEffort as Effort } from '../../../../../shared/contracts/index.js'

type DialProps={
  place:Place, closing:boolean, efforts:Effort[], value:Effort, label:string,
  onChoose:(effort:Effort)=>void, onList:()=>void, onClose:()=>void
}
export function ComposerDial({place,closing,efforts,value,label,onChoose,onList,onClose}:DialProps){
  const [shown,show]=useState<Effort>(value)
  const [optimistic,reflect]=useState(value)
  useEffect(()=>{
    if(optimistic===value)return
    const timeout=setTimeout(()=>reflect(value),550)
    return ()=>clearTimeout(timeout)
  },[value,optimistic])
  useLayoutEffect(()=>reflect(value),[value])
  const ref=useRef<HTMLDialogElement>(null)
  const last=efforts.length>1 && shown===efforts.at(-1)
  const intense=efforts.length>1 && (last || shown==='xhigh')
  useLayoutEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    const focus=dialog.querySelector<HTMLInputElement>('input:not(:disabled)')??dialog.querySelector('button')
    focus?.focus({preventScroll:true})
    return ()=>dialog.close()
  },[])
  function dismiss(){
    if(closing||ref.current?.dataset.dismissing)return
  const dialog=ref.current
  if(dialog&&!matchMedia("(prefers-reduced-motion:reduce)").matches&&document.documentElement.dataset.studioReducedMotion!=="true"){
    dialog.dataset.dismissing="true";window.setTimeout(()=>{if(dialog.isConnected){dialog.close();onClose()}},128);return
  }
    ref.current?.close()
    onClose()
  }
  return createPortal(<dialog ref={ref} className="studio-workspace ink-dial" data-native-back-dismiss=""
      data-place={place} data-closing={closing||undefined} aria-label="推理强度"
      onCancel={e=>{e.preventDefault();dismiss()}} onClick={e=>{if(e.currentTarget===e.target)dismiss()}}>
    <div className="ink-pick" data-max={last||undefined}>
      <button type="button" className="ink-pick-title" aria-label="选择模型" onClick={onList}>
        <span className="ink-pick-label">{intense && <Zap aria-hidden="true" size={20}/>}<strong>{label}</strong></span>
        <span aria-live="polite" className="ink-strength" key={shown}>{effortNames[shown]}</span>
        <ChevronRight aria-hidden="true" size={17} strokeWidth={2.1}/>
      </button>
      <div className="ink-power">
        <ReasoningSlider touch efforts={efforts} value={optimistic} modelLabel={label} onChange={e=>{reflect(e);onChoose(e)}} onPreview={show} />
      </div>
      <span className="ink-usage" aria-hidden={!last}>使用量消耗可能更快</span>
    </div>
  </dialog>,document.body)
}
