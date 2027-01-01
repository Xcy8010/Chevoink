import { isStudioPocketViewport } from '@/lib/handheld'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import type { ModelReasoningEffort as Effort } from '../../../../../shared/contracts/index.js'

export const effortNames: Record<Effort,string> = {
  none:'即时', minimal:'最少', low:'低', medium:'中', high:'高', xhigh:'极高', max:'最高'
}
export type Place = 'center' | 'base'
type Opts = {scope:string, invalid:boolean, sheet:boolean, editor:RefObject<HTMLDivElement>, setSheet:(open:boolean)=>void}

export function useComposerMotion({scope, invalid, sheet, editor, setSheet}:Opts) {
  const [place, move] = useState<Place|null>(null)
  const activePlace=useRef(place)
  activePlace.current=place
  const [editing,setEditing] = useState(false)
  const savedRange = useRef<Range>()
  const valid = !invalid && !sheet
  const pop = useStudioPresence(valid ? place : null, 186)
  const cancel = useCallback(() => {
    move(null)
    setSheet(false)
    setEditing(false)
  },[setSheet])
  useLayoutEffect(()=>{
    if (invalid) cancel()
  },[invalid,cancel])
  useLayoutEffect(()=>{
    cancel()
    const reset=()=>{
      if (!isStudioPocketViewport() || document.querySelector('.ink-tools:not([data-pocket-parked]), #ink-studio-outlet:not([data-pocket-parked])')) cancel()
    }
    // Rotation and unfolding can add more than a keyboard's height. Only
    // dismiss the composer for a height-only visual viewport recovery.
    let width = window.innerWidth
    let height = window.visualViewport?.height ?? innerHeight
    const onResize=()=>{
      reset()
      const nextHeight = window.visualViewport?.height ?? innerHeight
      if (width === window.innerWidth && nextHeight > height + 108 &&
          editor.current === document.activeElement && !activePlace.current) editor.current?.blur()
      width = window.innerWidth
      height = nextHeight
    }
    window.addEventListener('resize',reset)
    window.addEventListener('ink:tab',cancel)
    window.visualViewport?.addEventListener('resize',onResize)
    return ()=>{
      window.removeEventListener('resize',reset)
      window.removeEventListener('ink:tab',cancel)
      window.visualViewport?.removeEventListener('resize',onResize)
    }
  },[scope,cancel,editor])
  const remember=()=>{
    const sel=getSelection()
    if(sel?.rangeCount && editor.current?.contains(sel.anchorNode)) savedRange.current=sel.getRangeAt(0).cloneRange()
  }
  function close(){
    const restore=place==='center'
    move(null)
    if(!restore)return
    // Keep the native focus chain synchronous on iOS, retain both the draft and the insertion point.
    editor.current?.focus({preventScroll:true})
    const range=savedRange.current
    if(range&&editor.current?.contains(range.startContainer)){
      const sel=getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
  }
  return {
    editing, place:pop.rendered, closing:pop.phase==='closing', sheet,
    onFocus:()=>{if(isStudioPocketViewport())setEditing(true)}, onBlur:()=>setEditing(false),
    remember, close,
    start:()=>{remember();editor.current?.blur();move('center')},
    list:()=>{move('base');setSheet(true)},
    settings:cancel,
  }
}
