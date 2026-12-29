import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, FileImage, FileText, PencilLine, Settings } from 'lucide-react'
import type { InkSource } from '../../../shared/contracts/ink-assistant'
import { tabs, type useInspector } from './thread/use-activity-panel'
import { ActivityDetail, Mark } from './thread/ActivityDetail'
import { activityItems, stateLabels, timestamp } from './thread/activity-item'
import type { InkThread } from './use-ink-thread'
import { InkMemoryPanel } from './InkMemoryPanel'
import { InkCustomInstructionsDialog } from './InkCustomInstructionsDialog'

export type PanelActions = {
  thread: InkThread
  jump: (id: string, side: InkSource['side']) => void
  resume: () => void
}
type Props = PanelActions & {
  inspector: ReturnType<typeof useInspector>
  edit: () => void
  settings: () => void
  phone?: boolean
  children?: ReactNode
}

function measure(button: HTMLElement) {
  if (!matchMedia('(hover:hover) and (pointer:fine)').matches) return
  for (const line of button.querySelectorAll<HTMLElement>('.event-line')) {
    const distance = line.scrollWidth - line.clientWidth
    line.style.setProperty('--travel', -distance + 'px')
    line.style.setProperty('--duration', distance / 23 + 's')
  }
}

export function InkActivityPanel(props: Props) {
  const { thread, jump, edit, settings, inspector: { selection, select, drawer } } = props
  const { tab, expanded, memory } = selection
  const accessible = !!thread.view?.profile
  const [instructions, setInstructions] = useState(false)
  useLayoutEffect(() => {
    if (!drawer || tab !== '自定义' || !accessible) setInstructions(false)
  }, [drawer, tab, accessible])
  const rows = accessible ? [...thread.turns].reverse() : []
  const indexed = new Map(rows.map(row => [row.id, row]))
  const items = tab === '活动' ? activityItems(rows, indexed) : []
  const groups = [
    ['进行中', items.filter(({ state }) => state === 'running' || state === 'attention')],
    ['已完成', items.filter(({ state }) => state === 'done')],
    ['已取消', items.filter(({ state }) => state === 'cancelled')],
    ['近期回复', items.filter(({ state }) => !state)],
  ] as const
  const photos = tab === '文件' ? rows.filter(row => row.reply.component?.kind === 'picture' ||
    row.reply.component?.kind === 'task' && row.reply.component.result?.covers?.length) : []
  const home = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const origin = useRef<HTMLButtonElement>()
  const back = useRef<HTMLButtonElement>(null)
  // Keep only an ID while the panel slides out. Always resolve from this
  // render's authorized rows, including when an update revokes access.
  const [leaving, leave] = useState<string>()
  const selectedId = expanded ?? leaving
  const item = drawer && accessible && selectedId ? items.find(event => event.row.id === selectedId) : undefined
  const itemId = item?.row.id
  const managing = drawer && tab === '自定义' && memory && accessible
  const active = !!(managing || expanded && item)
  const previousError = useRef(thread.reconnect)
  useLayoutEffect(() => {
    if (active && thread.reconnect && !previousError.current) select({ tab })
    previousError.current = thread.reconnect
    if (drawer && (memory || tab === '活动' && expanded) && !active) select({ tab })
    const panel = detail.current!
    home.current!.inert = active
    panel.inert = !active
    if (active) {
      back.current?.focus({ preventScroll: true })
    } else if (origin.current) {
      if (drawer) {
        const target = origin.current.isConnected ? origin.current : home.current?.querySelector<HTMLElement>('[aria-selected=true]')
        target?.focus({ preventScroll: true })
      }
      origin.current = undefined
    }
  }, [active, drawer, expanded, memory, select, tab, thread.reconnect])
  useLayoutEffect(() => {
    if (!leaving) return
    const transition = detail.current?.getAnimations?.().find(animation => 'transitionProperty' in animation && animation.transitionProperty === 'transform')
    if (!transition || !itemId || active) { leave(undefined); return }
    let current = true
    const end = () => { if (current) leave(undefined) }
    void transition.finished.then(end, end)
    return () => { current = false }
  }, [leaving, itemId, active])
  function goBack() {
    leave(expanded)
    select({ tab })
  }
  return <div className="event-stage" data-detail={active || undefined}>
    <div ref={home} className="event-home">
      {props.children}
      <div className="tabs" role="tablist" aria-label="伙伴详情">
        {tabs.map(label =>
          <button role="tab" aria-selected={tab === label} key={label} onClick={() => select({ tab: label })}>{label}</button>)}
      </div>
      <div role="tabpanel" className="tabpage" key={tab}>
        {tab !== '自定义' && thread.reconnect && <div role="status" className="memory-status">
          {thread.olderFailed ? '未能读取更早的记录。' : '暂时无法更新记录。'}<button onClick={thread.reload}>重试</button>
        </div>}
        {tab !== '自定义' && !thread.view && !thread.reconnect && <div className="event-loading" role="status" aria-label="正在读取记录"/>}
        {tab === '活动' && <div className="event-list">
          {!!thread.view && !thread.reconnect && !items.length && <p className="event-empty">还没有活动</p>}
          {groups.map(([caption, group]) => group.length ? <section key={caption}><h4>{caption}</h4>
            {group.map(({ row, title, summary, state }) =>
              <button key={row.id} className="activity event-row" aria-label={[title, state && stateLabels[state], summary, timestamp(row.at)].filter(Boolean).join('，')}
                onPointerEnter={event => measure(event.currentTarget)} onClick={event => {
                  origin.current = event.currentTarget
                  select({ tab, expanded: row.id })
                }}>
                <Mark state={state}/>
                <span className="rowcopy">
                  <b className="event-line"><span>{title}</span></b>
                  <small className="event-line"><span>{summary}</span></small>
                </span>
              </button>)}
          </section> : null)}
        </div>}
        {tab === '文件' && <div className="event-list">
          {!!thread.view && !thread.reconnect && !photos.length && <p className="event-empty">还没有图片</p>}
          {photos.map(row => <button key={row.id} className="activity" onClick={() => jump(row.id, 'ink')}>
            <FileImage/><span className="rowcopy"><b>{row.message || (row.resultOf && indexed.get(row.resultOf)?.message) || '插图'}</b>
              <time dateTime={row.at}>{timestamp(row.at)}</time></span>
          </button>)}
        </div>}
        {tab === '自定义' && <div className="ink-custom" role="group" aria-label="自定义小墨">
          <button className="custom-row" onClick={edit}><PencilLine aria-hidden="true"/><span>编辑名字和形象</span><ChevronRight className="custom-arrow" aria-hidden="true"/></button>
          <button className="custom-row" disabled={!accessible} onClick={() => setInstructions(true)}><FileText aria-hidden="true"/><span>说明</span><ChevronRight className="custom-arrow" aria-hidden="true"/></button>
          <button className="custom-row" onClick={settings}><Settings aria-hidden="true"/><span>伙伴设置</span><ChevronRight className="custom-arrow" aria-hidden="true"/></button>
          <button className="custom-row" disabled={!accessible} onClick={event => {
            origin.current = event.currentTarget
            select({ tab, memory: true })
          }}><BookOpen aria-hidden="true"/><span>管理记忆</span><ChevronRight className="custom-arrow" aria-hidden="true"/></button>
        </div>}
        {tab !== '自定义' && !thread.olderFailed && (thread.older || thread.loadingOlder) &&
          <button className="link muted" disabled={thread.loadingOlder} onClick={() => void thread.older?.()}>
            {thread.loadingOlder ? '正在读取…' : '查看更早的记录'}
          </button>}
      </div>
    </div>
    <div className="event-detail" aria-hidden={!active} ref={detail}>
      <button className="ib event-back" ref={back} aria-label={'返回' + tab} onClick={goBack}>
        {props.phone ? <ArrowLeft/> : <ChevronLeft/>}
      </button>
      {item && <ActivityDetail key={item.row.id} item={item} controls={props}/>}
      {managing && <div className="tabpage"><InkMemoryPanel thread={thread} jump={id => jump(id, 'user')}/></div>}
    </div>
    {drawer && tab === '自定义' && accessible && instructions && <InkCustomInstructionsDialog thread={thread} close={() => setInstructions(false)}/>}
  </div>
}
