import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Ellipsis, Eraser, ListTodo, Maximize, Minimize, PencilLine, Settings, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useInk } from './ink-context'
import { InkActivityPanel } from './InkActivityPanel'
import { useInspector } from './thread/use-activity-panel'
import { InkResetDialog } from './InkResetDialog'
import { InkComposer, type Revision } from './InkComposer'
import { InkEditor } from './InkEditor'
import { dismissSheet, portraitJourney } from './motion/portrait-journey'
import poses from './motion/player.css?inline'
import { InkShadow } from './InkShadow'
import { useInkThread } from './use-ink-thread'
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
  '.history{overflow-anchor:none}.event-row.running .event-mark{border-top-color:var(--text);animation:turn 1.15s linear infinite}',
  '@keyframes turn{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.event-row.running .event-mark{animation:none}}',
  '.ink-custom button{display:flex;padding:11px 12px;justify-content:start;gap:12px;width:100%;border-radius:12px}',
  '.ink-custom button:hover{background:var(--button)}.notice button{color:var(--text);margin-left:8px}',
  '.jump{font:inherit;font-size:.94em}',
  '.bubble:has(> .picture){width:392px}.bubble .picture{width:100%;min-height:62px;min-width:0;max-width:100%}',
  '.event-row .rowcopy b{white-space:normal;overflow-wrap:anywhere}',
].join('\n')

function Status() {
  return <span className="work-line"><span className="work-status" role="status" aria-hidden="true"/></span>
}

type ChatProps = { closing?: () => void }
function Chat({ closing }: ChatProps) {
  const ink = useInk()!
  const thread = useInkThread()
  const navigate = useNavigate()
  const inspector = useInspector(ink)
  const { drawer, show } = inspector
  const [pop, setPop] = useState(false)
  const [editor, setEditor] = useState(false)
  const [reset, setReset] = useState<number>()
  const [revision, setRevision] = useState<Revision>()
  const clearRevision = useCallback(() => setRevision(undefined), [])
  const destination = useRef<DOMRect>()
  const { sheetRef, surface } = useThreadSurface(thread, !!closing || reset !== undefined || pop || editor, drawer, on => {
    // rail() has committed the new layout and has yet to slide the drawer.
    destination.current = sheetRef.current!.querySelector(on ? '.profilepic' : '.landing')!.getBoundingClientRect()
    show(on)
  }, (text, file, reference) => {
    if (thread.pending || thread.sending || thread.retry) return '等这条消息发完再改图吧。'
    setRevision({ text, file, reference })
    return undefined
  })
  function settings() {
    setPop(false)
    ink.changeMini(false)
    if (ink.binding.current) ink.binding.current.settings()
    else navigate('/studio?settings=companion')
  }
  function toggle(on = !drawer) { setPop(false); surface.current?.open(on) }
  useEffect(() => {
    if (!pop) return
    const away = (e: PointerEvent) => {
      if (!e.composedPath().some(el => el instanceof Element && el.matches('.pop,#more'))) setPop(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [pop])
  const name = ink.identity?.profile?.name
  const busy = !!thread.pending || thread.considering
  const { portrait, full } = ink
  useLayoutEffect(() => {
    const sheet = sheetRef.current!
    if (closing) return dismissSheet(sheet, closing)
    const target = sheet.querySelector<HTMLElement>(drawer ? '.profilepic' : '.landing')!
    const depart = portraitJourney(portrait).visit({
      page: full ? 'full' : 'mini', sheet, target, destination: destination.current,
    })
    destination.current = undefined
    return depart
  }, [portrait, full, sheetRef, drawer, closing])
  useLayoutEffect(() => {
    if (closing) return
    const actor = portrait.current?.actor
    actor?.calm(ink.pet.quiet)
    if (!actor) return
    if (busy) actor.base('think')
    else if (actor.action === 'sleep') actor.act('wake')
    else if (['walk', 'write', 'think'].includes(actor.action)) actor.base('idle')
  }, [portrait, ink.pet.quiet, busy, closing])
  return <>
    <section className={'sheet' + (ink.full ? ' wide' : '')} ref={sheetRef} role="dialog" aria-label="伙伴对话"
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || reset !== undefined || editor || e.nativeEvent.isComposing ||
          (e.target as Element).closest('dialog')) return
        e.stopPropagation()
        if (pop) setPop(false)
        else if (!surface.current?.escape() && !ink.full) ink.leave()
      }}>
      <div className="thread">
        <header>
          {ink.full && <button type="button" className="ib" id="return-studio" aria-label="返回创作区" onClick={() => ink.leave()}><ArrowLeft/></button>}
          <button className="identity" aria-label="查看伙伴资料" aria-expanded={drawer} onClick={() => toggle()}>
            <span className="landing"/>
            <span className="title"><span className="name-row"><strong>{name}</strong><ChevronRight/></span><Status/></span>
          </button>
          <div className="tools">
            <button className="ib" id="more" aria-label="更多" aria-expanded={pop} onClick={() => setPop(!pop)}><Ellipsis/></button>
            {ink.full ? <button className="ib" id="compact" aria-label="返回小窗" onClick={() => { inspector.carry(); ink.leave(true) }}><Minimize/></button>
              : <button className="ib" id="expand" aria-label="展开全屏" onClick={() => { inspector.carry(); ink.open() }}><Maximize/></button>}
            <button className="ib" id="inspector" aria-label="伙伴详情" aria-expanded={drawer} onClick={() => toggle()}><ListTodo/></button>
            {!ink.full && <button className="ib" id="leave" aria-label="关闭聊天" onClick={() => ink.leave()}><X/></button>}
          </div>
        </header>
        <div className="pop" hidden={!pop}>
          <button onClick={settings}><Settings/>伙伴设置</button>
          <button onClick={() => { setPop(false); setEditor(true) }}><PencilLine/>编辑形象</button>
          <button id="wipe" disabled={!thread.view || thread.sending || !!thread.retry}
            onClick={() => { setPop(false); setReset(thread.view?.version) }}><Eraser/>重置对话</button>
        </div>
        <div className="history" role="log" aria-live="polite"><div className="paper"/></div>
        <InkComposer thread={thread} revision={revision} processed={clearRevision}
          target={() => surface.current?.target()} latest={() => surface.current?.latest()}/>
      </div>
      <section className="drawer" aria-label="伙伴详情">
        <div className="rail" tabIndex={0} role="separator" aria-orientation="vertical" aria-label="调整伙伴详情宽度" title="拖动调整，双击恢复默认"/>
        <button className="ib" id="fold" aria-label="收起详情" onClick={() => toggle(false)}><X/></button>
        <div className="person">
          <span className="profilepic"/>
          <div className="person-title"><strong>{name}</strong>
            <button className="ib" id="rename" aria-label="编辑名字和形象" onClick={() => setEditor(true)}><PencilLine/></button>
          </div>
          <Status/>
        </div>
        <InkActivityPanel thread={thread} inspector={inspector} jump={(id, side) => surface.current?.jump(id, side)}
          resume={() => { toggle(false); surface.current?.latest() }} edit={() => setEditor(true)} settings={settings}/>
      </section>
    </section>
    {editor && <InkEditor close={() => setEditor(false)}/>}
    {reset !== undefined && thread.view && <InkResetDialog key={thread.view.version} snapshot={thread.view}
      changed={thread.view.version !== reset} close={() => setReset(undefined)}/>}
  </>
}

export default function InkChat({ closing }: ChatProps) {
  const ink = useInk()!
  return <InkShadow id="ink-dialog-layer" css={css} docked={ink.full}>
    <Chat key={ink.owner + ':' + ink.identity!.epoch} closing={closing}/>
  </InkShadow>
}
