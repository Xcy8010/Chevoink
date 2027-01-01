import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {measureTextField} from './agent/components/composer-caret'
import {messageEnter} from '@/lib/message-enter'
import {useShortcuts} from './studio-shortcuts'
import {useDictationShortcut} from './use-dictation-shortcut'
import { ComposerExpansion } from './ComposerExpansion'
import { useComposerExpansion } from './use-composer-expansion'
import {ArrowUp, ChevronDown, Feather, Mic, Plus} from 'lucide-react'

// Uses the studio's phone composer layout, motion, labels and icon sizes.
// Only plain text belongs to a guest. No private task, upload, model,
// speech or draft-store subscriptions are created before authentication.
export function GuestPhoneComposer({draft,setDraft,promptLogin}:{
  draft:string;setDraft:(value:string)=>void;promptLogin:()=>void
}){
  const enter=messageEnter(useShortcuts().modEnter)
  const shortcut=useDictationShortcut()
  const field=useRef<HTMLTextAreaElement>(null)
  const [editing,edit]=useState(false)
  const [enlarged,enlarge]=useState(false)
  const [wraps,setWraps]=useState(false)
  const composing=useRef(false)
  const compact=!draft && !editing
  const multiline=!!draft && (wraps || draft.includes('\n'))
  const expanded=enlarged && multiline
  useLayoutEffect(()=>{
    const input=field.current
    if(!input)return
    const measure=()=>{
      if(!input.clientWidth)return
      const {height}=measureTextField(input,input.clientWidth)
      input.style.height=height+'px'
      setWraps(height>45)
    }
    measure()
    let width=input.clientWidth
    const ro=new ResizeObserver(()=>{
      if(width!==input.clientWidth){width=input.clientWidth;measure()}
    })
    ro.observe(input)
    return ()=>ro.disconnect()
  },[draft,expanded,editing])
  const toggleExpansion=useComposerExpansion(field,expanded,enlarge)
  useEffect(()=>{if(!multiline)enlarge(false)},[multiline])
  useEffect(()=>{
    const vv=window.visualViewport
    let last=vv?.height??innerHeight
    const resize=()=>{
      const height=vv?.height??innerHeight
      if(height-last>108 && document.activeElement===field.current)field.current?.blur()
      last=height
    }
    const leave=()=>{edit(false);enlarge(false)}
    vv?.addEventListener('resize',resize)
    window.addEventListener('ink:tab',leave)
    return ()=>{vv?.removeEventListener('resize',resize);window.removeEventListener('ink:tab',leave)}
  },[])
  const request=()=>{field.current?.blur();edit(false);promptLogin()}
  return <form data-pocket-composer="" className="guest-phone-composer" data-ready={!draft||undefined}
      data-editing={editing||undefined} onSubmit={e=>{e.preventDefault();request()}}
      onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget)){edit(false);enlarge(false)}}}>
    <div className="agent-composer-glass" data-composer-expanded={expanded||undefined}>
      <div data-composer-field className="relative">
        {multiline && <ComposerExpansion className="guest-expand" expanded={expanded} toggle={toggleExpansion}/>}
        {!draft&&<span data-composer-placeholder aria-hidden className="absolute pointer-events-none truncate">想让墨域写作助手做什么？</span>}
        <textarea ref={field} data-agent-composer-editor rows={1} enterKeyHint={enter.hint}
          onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
          onKeyDown={event=>{
            if(composing.current||event.nativeEvent.isComposing||event.keyCode===229)return
            if(event.key==='Escape'&&expanded){event.preventDefault();toggleExpansion()}
            if(enter.sends(event.nativeEvent)){
              event.preventDefault()
              if(!event.repeat&&draft.trim())request()
            }
          }} aria-label="Agent 提示词"
          value={draft} onChange={e=>setDraft(e.target.value)} onFocus={()=>edit(true)} />
      </div>
      <div data-composer-toolbar className="flex justify-between">
        <div className="flex items-center">
          <button type="button" aria-label="添加内容" className="gs-attach" onClick={request}><Plus/></button>
          <button type="button" aria-label="创作模式" className="guest-option" disabled={compact} onClick={request}><Feather/></button>
        </div>
        <div className="flex items-center justify-end">
          <button type="button" aria-label="模型档位" className="guest-option" disabled={compact} onClick={request}>
            <span>标准</span><span data-composer-effort="standard">即时</span><ChevronDown/>
          </button>
          <button type="button" {...shortcut} aria-label="语音输入" onClick={request}><Mic/></button>
          <button type="submit" aria-label="发送" data-phone-send="" disabled={!draft.trim()} className="guest-submit"><ArrowUp/></button>
        </div>
      </div>
    </div>
  </form>
}
