import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, Ellipsis, Eraser, FileImage, ListTodo, Maximize, Minimize, PencilLine, Settings, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import DangerConfirmDialog from '@/features/studio/components/DangerConfirmDialog'
import { useInk } from './ink-context'
import { command, inkApi } from './ink-client'
import { InkComposer, type Revision } from './InkComposer'
import { InkEditor } from './InkEditor'
import { InkPortrait } from './InkPortrait'
import { InkShadow } from './InkShadow'
import { useInkThread, type InkThread } from './use-ink-thread'
import { useThreadSurface } from './thread/use-thread-surface'
import conversation from './thread/conversation.css?inline'
import actions from './thread/chat-actions.css?inline'
import gallery from './thread/photo-viewer.css?inline'
import events from './thread/activity-shelf.css?inline'
import motion from './thread/ink-agent-motion.css?inline'
import type { InkView } from '../../../shared/contracts/ink-assistant'

const css = [
  conversation, actions, gallery, events, motion,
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
function Identity({ working }: { working: boolean }) {
  const ink = useInk()!
  return <InkPortrait fish={ink.identity?.profile?.look === 'fish'} quiet={ink.pet.quiet} working={working}/>
}

function Inspector({ thread, jump, edit, settings }: {
  thread: InkThread; jump: (id: string) => void; edit: () => void; settings: () => void
}) {
  const [tab, setTab] = useState('活动')
  const rows = [...thread.turns].reverse()
  const work = rows.flatMap(row => row.activity ? [{ ...row.activity, id: row.answeredBy ?? row.id }] : [])
  const photos = rows.filter(row => row.reply.component?.kind === 'picture' || row.reply.component?.kind === 'task' && row.reply.component.result?.covers?.length)
  return <>
    <div className="tabs" role="tablist" aria-label="伙伴详情">
      {['活动', '文件', '自定义'].map(label =>
        <button role="tab" aria-selected={tab === label} key={label} onClick={() => setTab(label)}>{label}</button>)}
    </div>
    <div role="tabpanel" className="tabpage" key={tab}>
      {tab === '活动' && <div className="event-list">
        {!work.length && <p className="event-empty">还没有活动</p>}
        {(['进行中', '需要你确认', '已完成', '已取消'] as const).map((caption, index) => {
          const group = work.filter(event => event.state === ['running', 'attention', 'done', 'cancelled'][index])
          if (!group.length) return null
          return <section key={caption}><h4>{caption}</h4>
            {group.map(event => <button type="button" key={event.id} className={'activity event-row ' + event.state}
              onClick={() => jump(event.id)}>
              <span className={'event-mark ' + event.state}>{event.state === 'done' && <Check/>}</span>
              <span className="rowcopy"><b>{event.title}</b><small>{event.summary}</small></span>
            </button>)}
          </section>
        })}
      </div>}
      {tab === '文件' && <div className="event-list">
        {!photos.length && <p className="event-empty">还没有图片</p>}
        {photos.map(row => <button key={row.id} className="activity" onClick={() => jump(row.id)}>
          <FileImage/><span className="rowcopy"><b>{row.message || '插图'}</b><small>{new Date(row.at).toLocaleString('zh-CN')}</small></span>
        </button>)}
      </div>}
      {tab === '自定义' && <div className="ink-custom">
        <button onClick={edit}><PencilLine/>编辑名字和形象</button>
        <button onClick={settings}><Settings/>伙伴设置</button>
      </div>}
      {tab !== '自定义' && thread.older && <button className="link muted" onClick={() => void thread.older?.()}>查看更早的记录</button>}
    </div>
  </>
}

function ResetDialog({ snapshot, close }: { snapshot: InkView; close: () => void }) {
  const ink = useInk()!
  const [keep, setKeep] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitted = useRef<ReturnType<typeof command> | undefined>(undefined)
  async function reset() {
    if (busy) return
    setBusy(true)
    try {
      const request = submitted.current ??= command(snapshot.epoch, {
        kind: 'reset', version: snapshot.version, agreements: keep ? 'keep' : 'cancel', confirm: '确认重置',
      })
      const reply = await inkApi.execute(request)
      const view = await inkApi.view()
      ink.updated(view)
      ink.refresh(true)
      if (view.epoch > snapshot.epoch) close()
      else { submitted.current = undefined; setError(reply.text) }
    } catch { setError('还没确认重置结果，重新连接后再试。') }
    finally { setBusy(false) }
  }
  return <DangerConfirmDialog open title="重置对话？" requiredText="确认重置" confirmLabel="重置对话"
    description="所有对话和长期记忆都会永久删除，无法恢复。作品正文和已交给创作区的任务不受影响。"
    busy={busy} onConfirm={reset} onCancel={close}>
    <label className="mt-4 flex items-center gap-2 text-sm">
      <input type="checkbox" disabled={busy || !!submitted.current} checked={keep}
        onChange={event => setKeep(event.target.checked)}/>保留已设定的提醒和持续关注
    </label>
    {!keep && <p className="mt-2 text-sm">重置时会一并取消所有提醒和持续关注。</p>}
    {error && <p className="mt-2 text-sm" role="status">{error}</p>}
  </DangerConfirmDialog>
}

function Chat() {
  const ink = useInk()!
  const thread = useInkThread()
  const navigate = useNavigate()
  const [drawer, show] = useState(false)
  const [pop, setPop] = useState(false)
  const [editor, setEditor] = useState(false)
  const [reset, setReset] = useState<InkView>()
  const [revision, setRevision] = useState<Revision>()
  const clearRevision = useCallback(() => setRevision(undefined), [])
  const { sheetRef, surface } = useThreadSurface(thread, !!reset || pop || editor, drawer, show, (text, file, reference) => {
    if (thread.pending) return '等这条消息发完再改图吧。'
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
  const busy = !!thread.pending
  return <>
    <section className={'sheet' + (ink.full ? ' wide' : '')} ref={sheetRef} role="dialog" aria-label="伙伴对话"
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || reset || editor || e.nativeEvent.isComposing ||
          (e.target as Element).closest('dialog')) return
        e.stopPropagation()
        if (pop) setPop(false)
        else if (!surface.current?.escape() && !ink.full) ink.leave()
      }}>
      <div className="thread">
        <header>
          {ink.full && <button type="button" className="ib" id="return-studio" aria-label="返回创作区" onClick={() => ink.leave()}><ArrowLeft/></button>}
          <button className="identity" aria-label="查看伙伴资料" aria-expanded={drawer} onClick={() => toggle()}>
            <span className="landing"><Identity working={busy}/></span>
            <span className="title"><span className="name-row"><strong>{name}</strong><ChevronRight/></span><Status/></span>
          </button>
          <div className="tools">
            <button className="ib" id="more" aria-label="更多" aria-expanded={pop} onClick={() => setPop(!pop)}><Ellipsis/></button>
            {ink.full ? <button className="ib" id="compact" aria-label="返回小窗" onClick={() => ink.leave(true)}><Minimize/></button>
              : <button className="ib" id="expand" aria-label="展开全屏" onClick={ink.open}><Maximize/></button>}
            <button className="ib" id="inspector" aria-label="伙伴详情" aria-expanded={drawer} onClick={() => toggle()}><ListTodo/></button>
            {!ink.full && <button className="ib" id="leave" aria-label="关闭聊天" onClick={() => ink.leave()}><X/></button>}
          </div>
        </header>
        <div className="pop" hidden={!pop}>
          <button onClick={settings}><Settings/>伙伴设置</button>
          <button onClick={() => { setPop(false); setEditor(true) }}><PencilLine/>编辑形象</button>
          <button id="wipe" disabled={!thread.view} onClick={() => { setPop(false); setReset(thread.view) }}><Eraser/>重置对话</button>
        </div>
        <div className="history" role="log" aria-live="polite"><div className="paper"/></div>
        <InkComposer thread={thread} revision={revision} processed={clearRevision}
          target={() => surface.current?.target()} latest={() => surface.current?.latest()}/>
      </div>
      <section className="drawer" aria-label="伙伴详情">
        <div className="rail" tabIndex={0} role="separator" aria-orientation="vertical" aria-label="调整伙伴详情宽度" title="拖动调整，双击恢复默认"/>
        <button className="ib" id="fold" aria-label="收起详情" onClick={() => toggle(false)}><X/></button>
        <div className="person">
          <span className="profilepic">{drawer && <Identity working={busy}/>}</span>
          <div className="person-title"><strong>{name}</strong>
            <button className="ib" id="rename" aria-label="编辑名字和形象" onClick={() => setEditor(true)}><PencilLine/></button>
          </div>
          <Status/>
        </div>
        <Inspector thread={thread} jump={id => surface.current?.jump(id)} edit={() => setEditor(true)} settings={settings}/>
      </section>
    </section>
    {editor && <InkEditor close={() => setEditor(false)}/>}
    {reset && <ResetDialog snapshot={reset} close={() => setReset(undefined)}/>}
  </>
}

export default function InkChat() {
  const ink = useInk()!
  return <InkShadow id="ink-dialog-layer" css={css} docked={ink.full}>
    <Chat key={ink.owner + ':' + ink.identity!.epoch}/>
  </InkShadow>
}
