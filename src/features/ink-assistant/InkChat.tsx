import palette from '../studio/composer-palette.css?inline'
import mobile from './thread/handheld.css?inline'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Ellipsis, Eraser, Maximize, Minimize, PencilLine, Settings, Undo2, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useInk } from './ink-context'
import { InkActivityPanel } from './InkActivityPanel'
import { useInspector } from './thread/use-activity-panel'
import { InkResetDialog } from './InkResetDialog'
import { InkComposer, type Revision } from './InkComposer'
import { InkEditor } from './InkEditor'
import { InkPortrait } from './InkPortrait'
import { dismissSheet, portraitJourney } from './motion/portrait-journey'
import poses from './motion/player.css?inline'
import { InkShadow } from './InkShadow'
import { useInkThread } from './use-ink-thread'
import { activityConversation } from './thread/activity-item'
import { useThreadSurface } from './thread/use-thread-surface'
import conversation from './thread/conversation.css?inline'
import actions from './thread/chat-actions.css?inline'
import gallery from './thread/photo-viewer.css?inline'
import events from './thread/activity-shelf.css?inline'
import motion from './thread/ink-agent-motion.css?inline'

const css = [
  conversation, actions, gallery, events, motion, poses,
  '.landing,.profilepic{position:relative}',
  '.sheet.wide #return-studio{display:none}@media(max-width:1023px){.sheet.wide #return-studio{display:inline-flex;position:absolute;top:10px;left:10px;z-index:3}}',
  '.wide .identity .title{background:var(--bg);border:1px solid var(--line);border-radius:20px;padding:3px 9px}',
  '.history{overflow-anchor:none}',
  '.ink-custom button{display:flex;padding:11px 12px;justify-content:start;gap:12px;width:100%;border-radius:12px}',
  '.ink-custom button:hover{background:var(--button)}.notice button{color:var(--text);margin-left:8px}',
  '.jump{font:inherit;font-size:.94em}',
  '.bubble:has(> .picture){width:392px}.bubble .picture{width:100%;min-height:62px;min-width:0;max-width:100%}',
].join('\n')

function Status() {
  return <span className="work-line"><span className="work-status" role="status" aria-hidden="true"/></span>
}

function backWithinInspector(sheet: HTMLElement | null) {
  const button = sheet?.querySelector<HTMLButtonElement>('.event-stage[data-detail] .event-more[aria-expanded=true]') ??
    sheet?.querySelector<HTMLButtonElement>('.event-stage[data-detail] .event-back')
  button?.click()
  return !!button
}

type ChatProps = { phone?:boolean; closing?: () => void; parked?: boolean }
function Chat({ phone: handheld, closing, parked = false }: ChatProps) {
  const ink = useInk()!
  const thread = useInkThread(parked)
  const navigate = useNavigate()
  const full = ink.full || parked
  const inspector = useInspector({ ...ink, full }, parked)
  const { drawer, show } = inspector
  const [pop, setPop] = useState(false)
  const [editor, setEditor] = useState(false)
  const [reset, setReset] = useState<number>()
  const [revision, setRevision] = useState<Revision>()
  const clearRevision = useCallback(() => setRevision(undefined), [])
  const phone = !!handheld && full
  const [split, setSplit] = useState(() => innerWidth > 900)
  useLayoutEffect(() => {
    const resize = () => setSplit(innerWidth > 900)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const selected = drawer && inspector.selection.tab === '活动' ? inspector.selection.expanded : undefined
  const activity = selected && thread.view?.profile && !thread.reconnect && ink.full && !phone && split
    ? activityConversation(thread.turns, selected) : undefined
  function closeActivity() {
    sheetRef.current?.querySelector<HTMLButtonElement>('.event-stage[data-detail] .event-back')?.click()
  }
  const destination = useRef<DOMRect>()
  const { sheetRef, surface } = useThreadSurface(thread, !!closing || reset !== undefined || pop || editor, drawer, on => {
    // rail() has committed the new layout and has yet to slide the drawer.
    destination.current = sheetRef.current!.querySelector(on ? '.profilepic' : '.landing')!.getBoundingClientRect()
    show(on)
  }, (text, file, reference) => {
    if (thread.pending || thread.sending || thread.retry) return '等这条消息发完再改图吧。'
    setRevision({ text, file, reference })
    return undefined
  }, selected, activity, parked)
  const restore=useRef(false)
  useLayoutEffect(()=>{
    if(!phone||parked)return
    const sheet=sheetRef.current
    const thread=sheet?.querySelector<HTMLElement>('.thread')
    if(!sheet||!thread)return
    const bar=document.querySelector('#ink-studio-outlet:not([data-pocket-parked])')?.parentElement?.querySelector<HTMLElement>('.ink-tabs')
    if(!drawer){
      if(restore.current){
        restore.current=false
        sheet.querySelector<HTMLButtonElement>('.identity')?.focus({preventScroll:true})
      }
      return
    }
    restore.current=true
    if(bar)bar.inert=true
    thread.inert=true
    sheet.querySelector<HTMLButtonElement>('#fold')?.focus({preventScroll:true})
    return ()=>{
      thread.inert=false
      if(bar)bar.inert=false
    }
  },[phone,drawer,sheetRef,parked])

  function settings() {
    setPop(false)
    ink.changeMini(false)
    if (ink.binding.current) ink.binding.current.settings()
    else navigate('/studio?settings=companion')
  }
  function toggle(on = !drawer) { setPop(false); surface.current?.open(on) }
  useEffect(() => {
    if (!pop || parked) return
    const away = (e: PointerEvent) => {
      if (!e.composedPath().some(el => el instanceof Element && el.matches('.pop,#more'))) setPop(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [pop, parked])
  const name = ink.identity?.profile?.name?.trim() || '小墨'
  const busy = !!thread.pending || thread.considering
  const { portrait } = ink
  useLayoutEffect(() => {
    if (parked) return
    const sheet = sheetRef.current!
    if (closing) return dismissSheet(sheet, closing)
    const target = sheet.querySelector<HTMLElement>(drawer ? '.profilepic' : '.landing')!
    const depart = portraitJourney(portrait).visit({
      page: full ? 'full' : 'mini', sheet, target, destination: destination.current,
    })
    destination.current = undefined
    return depart
  }, [portrait, full, sheetRef, drawer, closing, parked])
  useLayoutEffect(() => {
    if (closing || parked) return
    const actor = portrait.current?.actor
    actor?.calm(ink.pet.quiet)
    if (!actor) return
    if (busy) actor.base('think')
    else if (actor.action === 'sleep') actor.act('wake')
    else if (['walk', 'write', 'think'].includes(actor.action)) actor.base('idle')
  }, [portrait, ink.pet.quiet, busy, closing, parked])
  return <>
    <section data-ink-phone={phone||undefined} className={'sheet' + (full ? ' wide' : '')} ref={sheetRef} role="dialog" aria-label="伙伴对话"
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || reset !== undefined || editor || e.nativeEvent.isComposing ||
          (e.target as Element).closest('dialog')) return
        e.stopPropagation()
        if (pop) setPop(false)
        else if (activity && surface.current?.escapeOverlay()) e.preventDefault()
        else if (drawer && backWithinInspector(sheetRef.current)) e.preventDefault()
        else if (!surface.current?.escape() && !ink.full) ink.leave()
      }}>
      <div className="thread" data-activity={activity ? true : undefined}>
        <header>
          {activity && <>
            <button className="ib event-close" aria-label="关闭活动对话" onClick={closeActivity}><X/></button>
            <strong className="event-title" title={activity.title}>{activity.title}</strong>
          </>}
          {full && !phone && !activity && <button type="button" className="ib" id="return-studio" aria-label="返回创作区"
            onClick={() => { setPop(false); ink.leave() }}><ArrowLeft/></button>}
          <button className="identity" aria-label="查看伙伴资料" aria-expanded={drawer} onClick={() => toggle()}>
            <span className="landing">{parked && <InkPortrait fish={ink.identity?.profile?.look === 'fish'} still/>}</span>
            <span className="title"><span className="name-row"><strong>{name}</strong><ChevronRight/></span><Status/></span>
          </button>
          <div className="tools">
            {thread.cancelDevice && <button className="ib" type="button" title="取消这次设置变更" aria-label="取消这次设置变更"
              disabled={thread.deviceBusy} onClick={thread.cancelDevice}><Undo2/></button>}
            <button className="ib" id="more" aria-label="更多" aria-expanded={pop} onClick={() => setPop(!pop)}><Ellipsis/></button>
            {full ? <button className="ib" id="compact" aria-label="返回小窗" onClick={() => { inspector.carry(); ink.leave(true) }}><Minimize/></button>
              : <button className="ib" id="expand" aria-label="展开全屏" onClick={() => { inspector.carry(); ink.open() }}><Maximize/></button>}
            {!full && <button className="ib" id="leave" aria-label="关闭聊天" onClick={() => ink.leave()}><X/></button>}
          </div>
        </header>
        <div className="pop" hidden={!pop}>
          <button onClick={settings}><Settings/>伙伴设置</button>
          <button onClick={() => { setPop(false); setEditor(true) }}><PencilLine/>编辑形象</button>
          <button id="wipe" disabled={!thread.view || thread.sending || !!thread.retry}
            onClick={() => { setPop(false); setReset(thread.view?.version) }}><Eraser/>重置对话</button>
        </div>
        <div className="history" role="log" aria-live="polite"><div className="paper"/></div>
        <InkComposer thread={thread} revision={revision} processed={clearRevision} parked={parked}
          target={() => surface.current?.target()} latest={() => {
            if (activity && !surface.current?.target()) closeActivity()
            surface.current?.latest(false)
          }}/>
      </div>
      {!phone && <button className="ib" id="inspector" aria-label={drawer ? '收起详情' : '伙伴详情'}
        aria-expanded={drawer} onClick={() => toggle()}>
        <svg viewBox="0 0 30 30" aria-hidden="true">
          <circle cx="9" cy="10" r="3.25"/><circle cx="9" cy="20" r="3.25"/>
          <path d="M16.5 10h7M16.5 20h7"/>
        </svg>
      </button>}
      <section className="drawer"
        onCompositionStart={e => { e.currentTarget.dataset.composing = '' }}
        onCompositionEnd={e => { delete e.currentTarget.dataset.composing }}
        onBlur={e => { delete e.currentTarget.dataset.composing }}
        role={phone?'dialog':undefined} aria-modal={phone&&drawer||undefined} aria-label="伙伴详情">
        <div className="rail" tabIndex={0} role="separator" aria-orientation="vertical" aria-label="调整伙伴详情宽度" title={phone?undefined:'拖动调整，双击恢复默认'}/>
        {phone && <button className="ib" id="fold" aria-label={`返回${name}对话`} onClick={() => toggle(false)}><ArrowLeft/></button>}
        <InkActivityPanel thread={thread} inspector={parked ? { ...inspector, drawer: false } : inspector} jump={(id, side) => {
          if (activity) closeActivity()
          surface.current?.jump(id, side)
        }}
          resume={() => { toggle(false); surface.current?.latest() }} edit={() => setEditor(true)} settings={settings} phone={phone}>
          <div className="person">
            <span className="profilepic">{parked && <InkPortrait fish={ink.identity?.profile?.look === 'fish'} still/>}</span>
            <div className="person-title"><strong>{name}</strong>
              <button className="ib" id="rename" aria-label="编辑名字和形象" onClick={() => setEditor(true)}><PencilLine/></button>
            </div>
            <Status/>
          </div>
        </InkActivityPanel>
      </section>
    </section>
    {editor && !parked && <InkEditor close={() => setEditor(false)}/>}
    {reset !== undefined && !parked && thread.view && <InkResetDialog key={thread.view.version} snapshot={thread.view}
      changed={thread.view.version !== reset} close={() => setReset(undefined)}/>}
  </>
}

export default function InkChat({ phone, closing, parked }: ChatProps) {
  const ink = useInk()!
  return <InkShadow id={closing ? "ink-closing-dialog-layer" : "ink-dialog-layer"} css={css+mobile+palette} docked={ink.full || parked} parked={parked}>
    <Chat phone={phone} key={ink.owner + ':' + ink.identity!.epoch} closing={closing} parked={parked}/>
  </InkShadow>
}
