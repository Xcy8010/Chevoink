import { isStudioPocketViewport } from '@/lib/handheld'
import {ContextPalette} from '../studio/ContextPalette'
import {useContextComposer} from '../studio/use-context-composer'
import {atomText,selectedSpan,replaceSpan} from '../studio/composer-atoms'
import {prepareContext} from '../studio/composer-context'
import {readComposerContent,writeComposerContent,insertPlainText} from '../studio/composer-dom'
import { ArrowUp, Plus } from 'lucide-react'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ToastContext } from '@/components/ui/toast-context'
import type { InkSource } from '../../../shared/contracts/ink-assistant'
import { addressedText, privateAttachment, requestsWritingAttachments } from '../../../shared/ink-work-intent'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { isHandheldUI } from '@/lib/handheld'
import { useInk } from './ink-context'
import { InkAttachments } from './InkAttachments'
import { useVoiceInput } from '@/features/studio/agent/hooks/useVoiceInput'
import { ComposerExpansion } from '@/features/studio/ComposerExpansion'
import { useComposerExpansion } from '@/features/studio/use-composer-expansion'
import { measureTextField, revealComposerCaret } from '@/features/studio/agent/components/composer-caret'
import { useShortcuts } from '@/features/studio/studio-shortcuts'
import { InkVoice } from './InkVoice'
import type { InkThread } from './use-ink-thread'
import { useInkDraft } from './thread/use-ink-draft'
import { editImage, fileAccept, interrupted, localFiles, photo, uploadOriginals } from './thread/ink-originals'

import { hasEmojiTile, mountPickerEmoji } from './thread/emoji-panel.js'

const loadEmojis=async()=> (await import('./thread/emoji/index.json')).default.flat().filter(row=>hasEmojiTile(row[3]))
function PickerEmoji({face}:{face:string}) {
  const host=useRef<HTMLSpanElement>(null)
  useLayoutEffect(()=>mountPickerEmoji(host.current!,face),[face])
  return <span ref={host} aria-hidden="true"/>
}
const pickerEmoji=(face:string)=><PickerEmoji face={face}/>

export type Revision = { text: string; file: File; reference?: File }

export function InkComposer({ thread, target, latest, revision, processed, parked = false }: {
  thread: InkThread; target: () => InkSource | undefined; latest: () => void
  revision?: Revision; processed: () => void; parked?: boolean
}) {
  const ink = useInk()!
  const input = useRef<HTMLTextAreaElement>(null)
  const richField=useRef<HTMLDivElement>(null)
  const [ime,setIme]=useState(false)
  const choose = useRef<HTMLInputElement>(null)
  const name = ink.identity?.profile?.name?.trim() || '小墨'
  const hint = `向 ${name} 发消息`
  const { draft } = ink
  const { restoring, writing, edit, reading, uploading, issue } = useInkDraft(draft)
  const { value, photo: photoData, document: documentFile, files, picker } = edit ?? writing
  const references=(edit??writing).references??[]
  const rich=references.length>0
  const doc={draft:value,references}
  const active=rich?richField:input
  const attached = !!(photoData || documentFile || files?.length)
  const task = !!files && requestsWritingAttachments(addressedText(value.trim(), name))
  const { notice, setNotice } = thread
  const toast = useContext(ToastContext)
  const composing = useRef(false)
  const priorHeight = useRef(0)
  const collapse = useRef<Animation>()
  const warn = toast?.error ?? setNotice
  const { modEnter } = useShortcuts()
  const [wrapped,setWrapped] = useState(false)
  const [enlarged,enlarge] = useState(false)
  const multiline = value.includes('\n') || (rich||!!value) && wrapped
  const expanded = multiline && enlarged
  type Selection = { start:number; end:number; direction:'backward'|'forward'|'none' }
  const pendingSelection = useRef<Selection>()
  const voiceSend = useRef<typeof writing>()
  const voiceUndo = useRef<{ before:string; after:typeof writing; selection:Selection; caret:Selection }>()
  const voiceRedo = useRef<{ current:typeof writing; change:NonNullable<typeof voiceUndo.current> }>()
  const recording = useRef<{ draft:typeof writing; context:string; selection:Selection }>()
  const context = () => JSON.stringify([ink.novelId,ink.binding.current?.sessionId,target(),thread.coverQuestionId])
  const voice = useVoiceInput({
    scopeKey: JSON.stringify(['ink', ink.owner, ink.identity?.epoch, ink.novelId, !!edit]),
    disabled: parked || reading || !thread.view,
    surface: () => input.current?.form ?? null,
    onStart: () => {
      const box = input.current!
      const span=richField.current?selectedSpan(richField.current,atomText(doc).length):null
      if(span){recording.current={draft:edit??writing,context:context(),selection:{...span,direction:'none'}};return}
      recording.current = { draft: edit ?? writing, context: context(), selection: {
        start:box.selectionStart, end:box.selectionEnd, direction:box.selectionDirection,
      } }
    },
    onNotice: warn,
    onTranscript(text, send) {
      const state = draft.read()
      const started = recording.current
      recording.current = undefined
      if (started && (started.draft !== (state.edit ?? state.writing) || started.context !== context())) {
        return warn('草稿或发送目标已变化，本次听写未插入或发送。')
      }
      const before = (state.edit ?? state.writing).value
      const selection = started?.selection ?? { start:before.length, end:before.length, direction:'none' as const }
      if(rich){
        if(replaceSpan(doc,selection,text).draft.length>4000)return warn('转写后超过 4000 字，已保留原草稿。')
        addMenu.replaceText(text,selection)
        if(send)voiceSend.current=draft.read().writing
        return
      }
      const next = before.slice(0,selection.start) + text + before.slice(selection.end)
      if (next.length > 4000) return warn('转写后超过 4000 字，已保留原草稿。请缩短后再试。')
      const offset = selection.start + text.length
      const caret = { start:offset,end:offset,direction:'none' as const }
      pendingSelection.current = caret
      draft.change(next, thread.coverQuestionId)
      const updated = draft.read()
      const after = updated.edit ?? updated.writing
      voiceUndo.current = { before, after, selection, caret }
      voiceRedo.current = undefined
      if (send) voiceSend.current = after
    },
  })
  const dictating = voice.active && (voice.state !== 'checking' || voice.checkingRequested) && voice.state !== 'deleting'
  useEffect(() => {
    if (parked || !toast || !issue || draft.read().issue !== issue) return
    toast.error(issue)
    draft.dismiss()
  }, [toast, draft, issue, parked])
  const current = useRef<{ thread: InkThread; target: typeof target; ink: typeof ink; latest: () => void } | null>(null)
  useLayoutEffect(() => {
    current.current = { thread, target, ink, latest }
    return () => { current.current = null }
  })
  const attach = useCallback(async (batch: File[], requested?: Revision) => {
    if (!batch.length || !requested && draft.read().edit) return
    setNotice('')
    const ready = await draft.attach(async () => {
      if (!requested) return localFiles(batch, photo)
      return editImage(requested.reference ? [requested.file, requested.reference] : [requested.file])
    }, requested?.text)
    if (ready && !isStudioPocketViewport()) input.current?.focus()
  }, [draft, setNotice])
  useLayoutEffect(() => {
    if (parked || !revision) return
    void attach([revision.file], revision)
    processed()
  }, [revision, attach, processed, parked])
  useLayoutEffect(() => {
    const box = active.current!
    const outlet = document.querySelector('#ink-studio-outlet:not([data-pocket-parked])')
    if (parked || !outlet || !box.closest('.sheet.wide')) return
    const form=box.closest('form')!
    const thread = form.closest<HTMLElement>('.thread')
    const tabs = outlet.closest('.studio-workspace')?.querySelector('.ink-tabs')
    const typing = (active:boolean) => {
      tabs?.toggleAttribute('data-ink-typing', active)
      thread?.toggleAttribute('data-ink-typing', active)
    }
    const settle = () => typing(true)
    const blur=(event:FocusEvent)=>{
      if(!(event.relatedTarget instanceof Node && form.contains(event.relatedTarget)))typing(false)
    }
    // A phone synthesizes mousedown/up after touchend. Blurring between
    // them would reclaim the tab bar and move the pressed action out from
    // under the pointer. Preserve the native click, including cancellation.
    const keepTarget = (event:MouseEvent) => {
      if (event.button === 0 && box.closest('[data-ink-phone]') && form.matches(':focus-within') &&
        event.target instanceof Element && event.target.closest('.history button,.history a,.agent-return-orb')) {
        event.preventDefault()
      }
    }
    thread?.addEventListener('mousedown',keepTarget,true)
    typing(form.matches(':focus-within'))
    form.addEventListener('focusin', settle)
    form.addEventListener('focusout', blur)
    return () => {
      thread?.removeEventListener('mousedown',keepTarget,true)
      form.removeEventListener('focusin', settle)
      form.removeEventListener('focusout', blur)
      typing(false)
    }
  }, [active, parked])
  useLayoutEffect(() => {
    const box = input.current!
    if (dictating || rich) return
    if (!parked && pendingSelection.current) {
      const {start,end,direction} = pendingSelection.current
      pendingSelection.current = undefined
      box.focus({ preventScroll:true })
      box.setSelectionRange(start,end,direction)
    }
    if (!multiline) enlarge(false)
    const form = box.form!
    const row = box.parentElement!
    const old = isStudioPocketViewport() && box.closest('.sheet.wide') ? box.getBoundingClientRect().height : 0
    collapse.current?.cancel()
    collapse.current = undefined
    function measure() {
      if (!box.clientWidth) return
      const narrow = isStudioPocketViewport() && !!box.closest('.wide')
      const field = measureTextField(box,box.clientWidth)
      if (!value.includes('\n')) {
        // Test wrapping at the inline width even after the toolbar moves
        // down, so a draft near the threshold cannot flip back and forth.
        // Reserve all three control footprints even while the mic slides
        // into place. Adjust for the top-right expand button in stacked mode.
        const inline = row.clientWidth - (attached ? 8 : narrow ? 146 : 106)
        const width = inline + (multiline ? narrow ? 36 : 46 : 0)
        const probe = !value || width === box.clientWidth ? field : measureTextField(box,width)
        setWrapped(!!value && probe.height > field.line + field.padding.top + field.padding.bottom + 1)
      }
      const host = box.closest('.sheet')?.clientHeight || window.innerHeight
      const visible = Math.min(window.visualViewport?.height || host,host)
      const fraction = narrow ? (attached ? .24 : .30) : (attached ? .32 : .45)
      const available = Math.max(64,visible * fraction)
      const cap = expanded ? Math.min(384,available) : Math.min(156,available - field.line)
      // At either scroll boundary show whole lines, including a trailing
      // empty line, rather than leaving half a glyph above the first row.
      const padding = field.padding.top + field.padding.bottom
      const lines = Math.max(expanded ? 2 : 1,Math.floor((cap - padding) / field.line))
      const limit = lines * field.line + padding
      box.style.height = (expanded ? limit : Math.min(field.height,limit))+'px'
      revealComposerCaret(box)
    }
    measure()
    let width = row.clientWidth
    const resize = () => {
      if (width === row.clientWidth) return
      width = row.clientWidth
      // A blank single-line field has no wraps or caret scroll to measure.
      if (value || multiline || expanded) measure()
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(row)
    window.visualViewport?.addEventListener('resize',measure)
    const cleanup = () => {
      observer?.disconnect()
      window.visualViewport?.removeEventListener('resize',measure)
    }
    const from = priorHeight.current
    priorHeight.current = 0
    if (!form.animate || matchMedia('(prefers-reduced-motion:reduce)').matches ||
      document.documentElement.dataset.studioReducedMotion === 'true') return cleanup
    if (!from) {
      const next = box.getBoundingClientRect().height
      if (old && !multiline && Math.abs(old - next) > 1) {
        collapse.current = box.animate([{ height: old + 'px' }, { height: next + 'px' }],
          { duration: 175, easing: 'cubic-bezier(.22,.76,.26,1)' })
        collapse.current.onfinish = () => revealComposerCaret(box)
      }
      return cleanup
    }
    const to = form.offsetHeight
    if (from > to) collapse.current = form.animate([
      { height: from + 'px' }, { height: to + 'px' },
    ], { duration: 233, easing: 'cubic-bezier(.42,0,.32,1)' })
    return cleanup
  }, [value, attached, dictating, multiline, expanded, rich, parked])
  useLayoutEffect(()=>{
    const box=richField.current
    if(!box||dictating)return
    const seen=readComposerContent(box,references)
    if(!composing.current&&(seen.draft!==value||seen.references.length!==references.length||
      seen.references.some((r,i)=>references[i].id!==r.id||references[i].offset!==r.offset)))
      writeComposerContent(box,value,references)
    const measure=()=>{
      const phone=isStudioPocketViewport()&&box.closest('.sheet.wide')
      const room=Math.min(window.visualViewport?.height??window.innerHeight,box.closest('.sheet')?.clientHeight||innerHeight)
      const line=phone?26:22
      const lines=Math.max(2,Math.floor((room*(phone?.30:.45)-4)/line))
      box.style.maxHeight=(expanded?Math.min(lines,16):Math.min(6,lines-1))*line+4+'px'
      if(!value.includes('\n')){
        const ruler=box.cloneNode(true) as HTMLElement
        ruler.removeAttribute('contenteditable')
        ruler.style.cssText='position:absolute;visibility:hidden;pointer-events:none;max-height:none;white-space:pre;width:max-content;padding:0;min-height:0'
        box.parentElement!.append(ruler)
        setWrapped(ruler.scrollWidth>box.parentElement!.clientWidth-(attached?8:phone?150:106))
        ruler.remove()
      }
      revealComposerCaret(box)
    }
    measure()
    let width=box.parentElement!.clientWidth
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>{
      if(width!==box.parentElement!.clientWidth){width=box.parentElement!.clientWidth;measure()}
    })
    observer?.observe(box.parentElement!)
    window.visualViewport?.addEventListener('resize',measure)
    return ()=>{observer?.disconnect();window.visualViewport?.removeEventListener('resize',measure)}
  })
  const addMenu=useContextComposer({
    scope:JSON.stringify([ink.owner,ink.identity?.epoch,!!edit,ink.novelId]),doc,getField:()=>active.current,
    binding:JSON.stringify([context(),files?.map(f=>[f.name,f.size,f.lastModified]),picker,task]),
    locked:!!(restoring||dictating||edit||reading),warn,
    write:next=>draft.change(next.draft,thread.coverQuestionId,next.references.length?next.references:undefined)
  })
  function syncRich(box:HTMLDivElement){
    const current=readComposerContent(box,references)
    if(current.draft.length>4000&&!composing.current){
      writeComposerContent(box,value,references)
      return warn('消息不能超过 4000 字，已保留原草稿。')
    }
    if(!current.references.length&&box.matches(':focus')){
      pendingSelection.current={...selectedSpan(box,current.draft.length),direction:'none'}
    }
    draft.change(current.draft,thread.coverQuestionId,current.references.length?current.references:undefined)
  }
  const toggleExpansion = useComposerExpansion(active,expanded,enlarge)
  function dismissMobileKeyboard() {
    if (!isHandheldUI()) return
    pendingSelection.current = undefined
    active.current?.blur()
  }
  function accepted(dismiss = true) {
    priorHeight.current = input.current?.form?.offsetHeight ?? 0
    if (dismiss) dismissMobileKeyboard()
    if(!isHandheldUI() && richField.current?.matches(':focus'))pendingSelection.current={start:0,end:0,direction:'none'}
    addMenu.reset()
    draft.sent()
  }
  function add(batch: File[]) {
    if (batch.length && !draft.read().reading) void attach([...(draft.read().writing.files ?? []), ...batch])
  }
  const guarded = task || !!photoData?.revise || !!picker && !photoData && !documentFile && !target()
  const inline = !task && (documentFile || photoData && !photoData.revise && !photoData.reference)
  const disabled = dictating || !thread.view || reading || !value.trim() && (!inline || rich || !!target()) || !navigator.onLine ||
    guarded && (!!thread.pending || thread.sending || !!thread.retry)
  function submit(approved=false) {
    const snapshot = draft.read()
    if (disabled || composing.current || snapshot.reading || (snapshot.edit ?? snapshot.writing) !== (edit ?? writing)) return
    const replyTo = edit ? undefined : target()
    if (replyTo && !value.trim()) return
    const image = photoData && { data: photoData.image, reference: photoData.reference, revise: photoData.revise }
    const coverQuestionId = replyTo || image || documentFile ? undefined : picker
    const surface = isWindowsDesktopApp() ? 'windows' : isNativeApp() ? 'android' : window.innerWidth <= 700 ? 'narrow' : 'web'
    const prepared=prepareContext(doc,addMenu.range.current)
    if('error' in prepared)return warn(prepared.error)
    if(!approved&&prepared.question&&!addMenu.authorize(()=>submit(true)))return
    const message = { kind: 'chat', ...(prepared.refs.length?{contextRefs:prepared.refs}:{}), surface, situation: ink.situation?.(), text: value.trim(), novelId: replyTo ? undefined : ink.novelId,
      sessionId: replyTo ? undefined : ink.binding.current?.sessionId, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } as const
    if (files) {
      draft.dismiss()
      if (privateAttachment(message.text)) return warn('附件没有发出。我会把它留在本机草稿里。')
      if (task) {
        if (replyTo) return warn('请先取消引用，再把附件交给写作会话。')
        setNotice('')
        dismissMobileKeyboard()
        void draft.upload(async (cache, active) => {
          const valid = () => {
            const live = current.current
            return active() && !!live?.thread.view && !live.target() && live.ink.draft === draft &&
              live.ink.novelId === message.novelId && live.ink.binding.current?.sessionId === message.sessionId &&
              !live.thread.pending && !live.thread.retry && !live.thread.sending
          }
          const attachments = await uploadOriginals(ink.owner, files, cache, valid)
          if (typeof attachments === 'string') return attachments
          const live = current.current
          if (!valid() || !live?.thread.send({ ...message, attachments, image, document: documentFile })) return interrupted
          accepted(false)
          live.latest()
        })
        return
      }
      if (!image && !documentFile) return warn('这些附件可交给写作会话处理，请告诉我需要做什么。')
    }
    if (thread.send({ ...message, document: documentFile, image, replyTo, coverQuestionId })) {
      accepted()
      latest()
    }
  }
  useLayoutEffect(() => {
    const requested = voiceSend.current
    if (!requested || dictating || parked) return
    voiceSend.current = undefined
    if (requested === (edit ?? writing) && !document.hidden) submit()
  })

  return <footer>
    <div className="notice" role="status" hidden={!thread.retryNotice && !notice && (!issue || !!toast) && !thread.reconnect && !uploading}>
      {thread.retryNotice && thread.retry ? <>{thread.retryNotice > 1 ? '有 ' + thread.retryNotice + ' 条操作还没收到结果。' : '还没收到操作结果。'}
        <button disabled={!navigator.onLine} onClick={thread.retry}>{thread.retryNotice > 1 ? '确认第一条' : '重新确认'}</button></>
        : uploading ? '正在上传附件…' : thread.reconnect ? <>我会在连上后更新消息。<button onClick={thread.reload}>重试</button></>
        : <button onClick={issue ? draft.dismiss : () => setNotice('')}>{issue || notice}</button>}
    </div>
    <form className={attached ? 'composer withAttachments' : 'composer'} onSubmit={event => { event.preventDefault(); submit() }}>
      <ContextPalette key={addMenu.scope} ink emojis={loadEmojis} renderEmoji={pickerEmoji} control={addMenu} composing={ime} novelId={ink.novelId}
        image={()=>{if(choose.current){choose.current.accept='image/*';choose.current.click()}}}
        file={()=>{if(choose.current){choose.current.accept=fileAccept;choose.current.click()}}}/>
      {attached && <InkAttachments draft={edit ?? writing} remove={index => {
        if (!files || files.length === 1) draft.remove()
        else void attach(files.filter((_, i) => i !== index))
      }}/>}
      <div className="composeLine" data-multiline={multiline && !dictating || undefined} data-empty={!attached && !value.trim() && !dictating || undefined}>
        <button id="attach" type="button" className="ib" aria-label="添加图片或文件" title={addMenu.menu?'关闭添加菜单':'添加内容'} disabled={reading || !!edit || dictating} data-context-trigger="" aria-expanded={!!addMenu.menu} onMouseDown={e=>e.preventDefault()} onClick={()=>addMenu.menu?addMenu.close():addMenu.open()}><Plus/></button>
        {rich&&<div className="ink-rich" ref={richField} role="textbox" aria-label="发送消息" aria-multiline="true"
          contentEditable={!dictating&&!restoring} suppressContentEditableWarning enterKeyHint={modEnter?'enter':'send'}
          onCompositionStart={()=>{composing.current=true;setIme(true)}}
          onCompositionEnd={e=>{composing.current=false;setIme(false);syncRich(e.currentTarget)}}
          onInput={e=>syncRich(e.currentTarget)}
          onClick={e=>{
            const hit=e.target as HTMLElement
            const remove=hit.closest<HTMLElement>('[data-remove-composer-reference]')?.dataset.removeComposerReference
            if(remove)addMenu.remove(remove)
            else if(hit.closest('[data-kind=web]'))addMenu.bindSearch()
          }}
          onMouseDown={e=>{if((e.target as HTMLElement).closest('[data-composer-reference]'))e.preventDefault()}}
          onPaste={e=>{
            e.preventDefault()
            if(dictating)return
            if(e.clipboardData.files.length){add(Array.from(e.clipboardData.files));return}
            insertPlainText(e.currentTarget,e.clipboardData.getData('text/plain'))
            syncRich(e.currentTarget)
          }}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing||composing.current||e.keyCode===229||dictating||addMenu.key(e))return
            if(e.key==='Escape'&&expanded){e.preventDefault();toggleExpansion();return}
            if(e.key!=='Enter')return
            e.preventDefault()
            if(e.repeat)return
            if(e.shiftKey||modEnter&&!e.ctrlKey&&!e.metaKey){insertPlainText(e.currentTarget,'\n');syncRich(e.currentTarget)}
            else submit()
          }}/>}
        <textarea hidden={rich} ref={input} enterKeyHint={modEnter?'enter':'send'} rows={1} maxLength={4000} aria-label="发送消息" value={value} readOnly={restoring || dictating}
          onCompositionStart={() => { composing.current = true;setIme(true) }}
          onCompositionEnd={() => { composing.current = false;setIme(false) }}
          onChange={event => draft.change(event.target.value, thread.coverQuestionId)}
          placeholder={photoData?.revise ? '描述修改内容' : '发送消息'}
          onPaste={e => {
            const pasted = Array.from(e.clipboardData.files)
            if (pasted.length && !dictating) { e.preventDefault(); add(pasted) }
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || composing.current || e.nativeEvent.keyCode===229 || dictating) return
            if (addMenu.key(e))return
            if (e.key==='Escape' && expanded) {
              e.preventDefault()
              e.stopPropagation()
              if (!e.repeat) toggleExpansion()
              return
            }
            const redo = voiceRedo.current
            if (redo && redo.current===(edit ?? writing) && (e.ctrlKey || e.metaKey) && !e.altKey &&
              (e.key.toLowerCase()==='y' || e.shiftKey && e.key.toLowerCase()==='z')) {
              e.preventDefault()
              pendingSelection.current = redo.change.caret
              draft.change(redo.change.after.value,thread.coverQuestionId)
              const state = draft.read()
              voiceUndo.current = {...redo.change,after:state.edit ?? state.writing}
              voiceRedo.current = undefined
              return
            }
            const undo = voiceUndo.current
            if (undo && undo.after === (edit ?? writing) && !dictating && !composing.current &&
              !e.nativeEvent.isComposing && !e.shiftKey && !e.altKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z') {
              e.preventDefault()
              voiceUndo.current = undefined
              pendingSelection.current = undo.selection
              draft.change(undo.before, thread.coverQuestionId)
              const state = draft.read()
              voiceRedo.current = {current:state.edit ?? state.writing, change:undo}
              return
            }
            if (e.key !== 'Enter' || e.shiftKey || modEnter && !e.ctrlKey && !e.metaKey) return
            e.preventDefault()
            if (!e.repeat) submit()
          }}/>
        {!rich && !attached && !dictating && <span hidden aria-hidden="true" className="ink-compose-hint">{hint}</span>}
        <InkVoice voice={voice}/>
        <button id="send" type="submit" disabled={disabled} aria-label="发送"
          onMouseDown={event => {
            // Keep the draft focused until the send is accepted. On handheld
            // devices accepted() dismisses it, without restoring focus.
            if (event.button === 0 && active.current?.matches(':focus')) event.preventDefault()
          }}><ArrowUp/></button>
        {multiline && !dictating && <ComposerExpansion className="ink-expand" expanded={expanded} toggle={toggleExpansion}/>}
      </div>
    </form>
    <input ref={choose} type="file" hidden multiple accept={fileAccept}
      onChange={e => {
        add(Array.from(e.currentTarget.files ?? []))
        e.currentTarget.value = ''
      }}/>
  </footer>
}
