import { isHandheldUI } from '@/lib/handheld'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Circle, CircleCheck, FileText, ListTodo, LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { AgentTodoItem } from '../../../../../shared/contracts/index.js'
import { useAgentStore, type WorkspaceActivity } from '../agentStore'
import { workspaceBodyChanges } from '../workspace-body-changes'

type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'
type DisplayTodo = AgentTodoItem & { id?: string; reason?: string | null; status: TodoStatus }

type Props = {
  activities: WorkspaceActivity[]; activitiesVersion: number
  todos: DisplayTodo[]; todosVersion: number; runActive: boolean
  pendingReviewCount: number; reviewBusy: boolean
  onApproveAllReviews?: () => void; onRejectAllReviews?: () => void
  appearance?: 'inline' | 'dock'
  behindQuestion?: boolean
}
function todoKey(item: DisplayTodo, index: number) {
  return item.id ?? `${item.status}:${item.content}:${index}`
}
function todoCounts(todos: DisplayTodo[]) {
  const active = todos.filter(item => item.status !== 'cancelled')
  return {
    completed: active.filter(item => item.status === 'completed').length,
    active: active.length,
  }
}
function todoSummary(todos: DisplayTodo[]) {
  const { completed, active } = todoCounts(todos)
  return `${completed}/${active} 已完成`
}
function TodoStatusIcon({ item, runActive }: { item: DisplayTodo; runActive: boolean }) {
  if (item.status === 'completed') return <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-label="已完成" />
  if (item.status === 'in_progress' && runActive) return <LoaderCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-label="执行中" />
  return <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
}
function TodoRow({ item, runActive, compact = false }: { item: DisplayTodo; runActive: boolean; compact?: boolean }) {
  return <li className={cn(
    'flex items-start gap-2 rounded-lg text-xs',
    compact ? 'px-2 py-1.5' : 'px-2 py-2',
    item.status === 'completed' ? 'text-[var(--text-tertiary)]' : item.status === 'in_progress' ? 'bg-[var(--surface-muted)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]',
  )}>
    <TodoStatusIcon item={item} runActive={runActive} />
    <span className={cn('min-w-0 break-words leading-5', item.status === 'completed' && 'line-through')}>
      {item.content}
    </span>
  </li>
}
const capsule = 'agent-activity-capsule flex min-h-9 min-w-0 items-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] text-sm font-medium leading-5 text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--border-strong)] mobile:min-h-10 mobile:rounded-full mobile:text-[13px] mobile:font-normal motion-reduce:transition-none'
function Counts({ added, removed }: { added: number; removed: number }) {
  return <span className="flex shrink-0 gap-1.5 tabular-nums" aria-label={`新增 ${added} 字，减少 ${removed} 字`}><span className="text-emerald-600">+{added}</span><span className="text-rose-500">-{removed}</span></span>
}
function ReviewActions({ pendingReviewCount, reviewBusy, onApproveAllReviews, onRejectAllReviews, appearance }: Pick<Props, 'pendingReviewCount' | 'reviewBusy' | 'onApproveAllReviews' | 'onRejectAllReviews' | 'appearance'>) {
  if (!pendingReviewCount) return null
  return <div role="group" aria-label="待审变更操作" className={cn('sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]', appearance === 'dock' ? 'bg-[var(--surface-muted)]' : 'bg-[var(--surface-default)]')}>
    <span className="mr-auto shrink-0">{pendingReviewCount} 项待审</span>
    <button type="button" disabled={reviewBusy} onClick={onApproveAllReviews} className="min-h-9 rounded-lg px-2 hover:text-[var(--text-primary)] disabled:opacity-40 mobile:min-h-11">接受全部</button>
    <button type="button" disabled={reviewBusy} onClick={onRejectAllReviews} className="min-h-9 rounded-lg px-2 hover:text-[var(--text-primary)] disabled:opacity-40 mobile:min-h-11">拒绝全部</button>
  </div>
}
/** Both capsules share positioning, surface, animation and viewport constraints. */
function ActivityPopover({ anchor, open, label, behindQuestion, onClose, onEnter, onLeave, children }: {
  anchor: RefObject<HTMLDivElement>; open: boolean; label: string; onClose: () => void
  behindQuestion?: boolean; onEnter?: () => void; onLeave?: () => void; children: ReactNode
}) {
  const [retained, setRetained] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8, width: 320, height: 240, above: true })
  const popup = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (open) { setRetained(true); return }
    const timer = setTimeout(() => setRetained(false), 160)
    return () => clearTimeout(timer)
  }, [open])
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      const viewport = window.visualViewport
      const vw = viewport?.width ?? window.innerWidth
      const vh = viewport?.height ?? window.innerHeight
      const vx = viewport?.offsetLeft ?? 0, vy = viewport?.offsetTop ?? 0
      const width = Math.min(420, vw - 16)
      const spaceAbove = Math.max(0, rect.top - vy - 14), spaceBelow = Math.max(0, vy + vh - rect.bottom - 14)
      const above = spaceAbove >= Math.min(200, spaceBelow)
      setPosition({ left: Math.max(vx + 8, Math.min(rect.left + rect.width / 2 - width / 2, vx + vw - width - 8)), top: above ? rect.top - 6 : rect.bottom + 6, width, height: Math.min(300, above ? spaceAbove : spaceBelow), above })
    }
    place()
    const outside = (event: PointerEvent | FocusEvent) => {
      // A review confirmation owns focus above this popover; keep the list intact.
      if (document.querySelector('[data-workspace-confirm-dialog]')) return
      if (!anchor.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) close.current()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[data-workspace-confirm-dialog]')) { close.current(); anchor.current?.querySelector('button')?.focus() }
      if (event.key === 'ArrowDown' && anchor.current?.contains(document.activeElement)) {
        event.preventDefault()
        const target = popup.current?.querySelector<HTMLElement>('button') ?? popup.current
        target?.focus()
      }
    }
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place); window.visualViewport?.addEventListener('scroll', place)
    window.addEventListener('pointerdown', outside); window.addEventListener('focusin', outside); window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true)
      window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place)
      window.removeEventListener('pointerdown', outside); window.removeEventListener('focusin', outside); window.removeEventListener('keydown', escape)
    }
  }, [open, anchor, behindQuestion])
  if (!open && !retained) return null
  // Portals opened beside a question sit below the floating footer (z-index 80).
  return createPortal(<div ref={popup} role="dialog" tabIndex={-1} aria-hidden={!open} {...(!open ? { inert: '' } : {})} aria-label={label} onPointerEnter={onEnter} onPointerDown={onEnter} onPointerLeave={event => { if (!event.pointerType || event.pointerType === 'mouse') onLeave?.() }}
    className={cn('studio-workspace studio-popover-glass touch-pan-y overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border-subtle)] text-[var(--text-primary)] shadow-xl animate-[studio-change-reveal_160ms_ease-out] motion-reduce:animate-none', behindQuestion ? 'z-[70]' : 'z-[110]')}
    style={{ opacity: open ? 1 : 0, pointerEvents: open ? undefined : 'none', transition: 'opacity 160ms ease-out', position: 'fixed', left: position.left, top: position.top, transform: position.above ? 'translateY(-100%)' : undefined, width: position.width, maxHeight: position.height }}>{children}</div>, document.fullscreenElement ?? document.body)
}
/** The right task-status card keeps its expanded, vertical lists; capsules belong only above the composer. */
function DockSection({ title, summary, icon, children }: { title: string; summary: string; icon: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  return <section>
    <button type="button" aria-label={`${title} ${summary}`} aria-expanded={open} onClick={() => setOpen(value => !value)} className="flex min-h-9 w-full min-w-0 items-center gap-2 px-2 py-2 text-left">
      <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform duration-200 motion-reduce:transition-none', !open && '-rotate-90')} />
      {icon}<span className="shrink-0 text-xs font-medium text-[var(--text-primary)]">{title}</span><span className="min-w-0 truncate text-[11px] tabular-nums text-[var(--text-secondary)]">{summary}</span>
    </button>
    <div aria-hidden={!open} {...(!open ? { inert: '' } : {})} className={cn('grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none', open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0')}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  </section>
}
function AgentActivityDock({ activities, todos, runActive, pendingReviewCount, reviewBusy, onApproveAllReviews, onRejectAllReviews }: Props) {
  const changes = useMemo(() => workspaceBodyChanges(activities), [activities])
  if (!changes.length && !todos.length && !pendingReviewCount) return null
  return <div data-agent-activity-dock className="flex min-w-0 flex-col gap-1">
    {todos.length > 0 ? <DockSection title="待办" summary={todoSummary(todos)} icon={<ListTodo className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />}>
      <ul className="max-h-60 overflow-y-auto overscroll-contain pb-1">{todos.filter(item => item.status !== 'cancelled').map((item, index) => <TodoRow key={todoKey(item, index)} item={item} runActive={runActive} compact />)}</ul>
    </DockSection> : null}
    {changes.length > 0 || pendingReviewCount > 0 ? <DockSection title="工作区变更" summary={`${changes.length} 个变更`} icon={<FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />}>
      <ul aria-label="工作区变更列表" className="max-h-[11.25rem] overflow-y-auto overscroll-contain">{[...changes].reverse().map(change => <li key={change.key}>
        <button type="button" onClick={() => useAgentStore.getState().requestToolNavigation(change.activity.toolName, { chapterId: change.activity.chapterId }, change.activity.display)} className="flex h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--surface-default)] focus-visible:bg-[var(--surface-default)]">
          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" /><span className="min-w-0 flex-1 truncate text-[var(--text-primary)]" title={change.title}>{change.title}</span><Counts added={change.added} removed={change.removed} />
        </button>
      </li>)}</ul>
      <ReviewActions pendingReviewCount={pendingReviewCount} reviewBusy={reviewBusy} onApproveAllReviews={onApproveAllReviews} onRejectAllReviews={onRejectAllReviews} appearance="dock" />
    </DockSection> : null}
  </div>
}
export function AgentActivityBar(props: Props) {
  const visibleProps = { ...props, todos: props.todos.filter(item => item.status !== 'cancelled') }
  return props.appearance === 'dock' ? <AgentActivityDock {...visibleProps} /> : <AgentActivityCapsules {...visibleProps} />
}
function AgentActivityCapsules({ activities, todos, runActive, pendingReviewCount, reviewBusy, behindQuestion, onApproveAllReviews, onRejectAllReviews }: Props) {
  const [expanded, setExpanded] = useState<'todos' | 'changes' | null>(null)
  const todoAnchor = useRef<HTMLDivElement>(null), changeAnchor = useRef<HTMLDivElement>(null)
  const touchSummary = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>()
  const cancelClose = () => clearTimeout(closeTimer.current)
  const closeSoon = () => { cancelClose(); if (touchSummary.current) return; closeTimer.current = setTimeout(() => { if (!document.querySelector('[data-workspace-confirm-dialog]')) setExpanded(value => value === 'changes' ? null : value) }, 160) }
  useEffect(() => () => clearTimeout(closeTimer.current), [])
  const changes = useMemo(() => workspaceBodyChanges(activities), [activities])
  const total = useMemo(() => changes.reduce((sum, item) => ({ added: sum.added + item.added, removed: sum.removed + item.removed }), { added: 0, removed: 0 }), [changes])
  const { completed, active } = todoCounts(todos)
  const activeTodos = todos.filter(item => item.status !== 'cancelled')
  const current = activeTodos.find(item => item.status === 'in_progress') ?? activeTodos.find(item => item.status === 'pending')
  const currentLabel = current?.content ?? '全部完成'
  // Each summary retains its own surface; narrow viewports wrap rather than clipping counts.
  if (!changes.length && !todos.length && !pendingReviewCount && !expanded) return null
  return <div className="flex min-w-0 flex-col gap-2">
    <div data-agent-activity-capsules className="flex min-w-0 flex-wrap items-center justify-center gap-2 mobile:max-w-full mobile:gap-1.5">
      {todos.length > 0 ? <div ref={todoAnchor} data-activity-kind="todos" className="min-w-0 max-w-full">
        <button type="button" aria-label="待办进度" aria-haspopup="dialog" aria-expanded={expanded === 'todos'} onClick={() => { cancelClose(); setExpanded(value => value === 'todos' ? null : 'todos') }} className={cn(capsule, 'max-w-full gap-2 px-3 text-left mobile:gap-1.5 mobile:px-2.5')}>
          {current?.status === 'in_progress' && runActive ? <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-secondary)] motion-reduce:animate-none" aria-label="执行中" /> : <><ListTodo className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] mobile:hidden" />{!current ? <CircleCheck className="hidden h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] mobile:block" aria-hidden="true" /> : null}</>}
          <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">{completed}/{active}</span>
          <span className="min-w-0 max-w-48 truncate font-medium mobile:hidden" title={currentLabel}>{currentLabel}</span><span className="hidden shrink-0 mobile:inline" title={currentLabel}>{current ? '待办' : '已完成'}</span>
          <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-200', expanded === 'todos' && 'rotate-180')} />
        </button>
        <ActivityPopover anchor={todoAnchor} open={expanded === 'todos'} label="任务待办列表" behindQuestion={behindQuestion} onClose={() => setExpanded(value => value === 'todos' ? null : value)}>
          <ul className="p-2">{activeTodos.map((item, index) => <TodoRow key={todoKey(item, index)} item={item} runActive={runActive} />)}</ul>
        </ActivityPopover>
      </div> : null}
      {changes.length > 0 || pendingReviewCount > 0 || expanded === 'changes' ? <div ref={changeAnchor} data-activity-kind="changes" className="min-w-0 max-w-full" onPointerEnter={event => { if (!isHandheldUI() && (!event.pointerType || event.pointerType === 'mouse')) { touchSummary.current = false; cancelClose(); setExpanded('changes') } }} onPointerLeave={event => { if (!isHandheldUI() && (!event.pointerType || event.pointerType === 'mouse')) closeSoon() }}>
        <div className={capsule}>
          <button type="button" title={isHandheldUI()?'查看正文变更（单位：字）':'悬停查看正文变更，点击打开最近一次变更（单位：字）'} aria-haspopup="dialog" aria-expanded={expanded === 'changes'} onPointerDown={event => { touchSummary.current = isHandheldUI() || event.pointerType === 'touch' }} onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); cancelClose(); setExpanded('changes') }
          }} onClick={() => {
            if (isHandheldUI() || touchSummary.current) { touchSummary.current = true; cancelClose(); setExpanded(value => value === 'changes' ? null : 'changes'); return }
            const change = changes[changes.length - 1]
            if (!change) { cancelClose(); setExpanded('changes'); return }
            setExpanded(null)
            useAgentStore.getState().requestToolNavigation(change.activity.toolName, { chapterId: change.activity.chapterId }, change.activity.display)
          }} className="flex min-h-9 min-w-0 items-center gap-2 px-3 py-1.5 mobile:min-h-10 mobile:flex-wrap mobile:gap-1.5 mobile:px-2.5"><span className="truncate mobile:hidden">{changes.length} 个工作区变更</span><span className="hidden shrink-0 mobile:inline">{changes.length} 项变更</span><Counts {...total} />{pendingReviewCount > 0 ? <span title={`${pendingReviewCount} 项待审`} className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"><span className="sr-only">{pendingReviewCount} 项待审</span></span> : null}</button>
        </div>
        <ActivityPopover anchor={changeAnchor} open={expanded === 'changes'} label="工作区正文变更" behindQuestion={behindQuestion} onClose={() => setExpanded(value => value === 'changes' ? null : value)} onEnter={cancelClose} onLeave={closeSoon}>
          {!changes.length ? <p className="px-4 py-3 text-xs text-[var(--text-secondary)]">暂无正文变更</p> : null}
          <ul className="p-1">{[...changes].reverse().map(change => <li key={change.key}><button type="button" onClick={() => {
            setExpanded(null)
            useAgentStore.getState().requestToolNavigation(change.activity.toolName, { chapterId: change.activity.chapterId }, change.activity.display)
          }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-xs transition-colors hover:bg-[var(--surface-muted)] focus-visible:bg-[var(--surface-muted)] mobile:min-h-11"><FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" /><span className="min-w-0 flex-1 truncate" title={change.title}>{change.title}</span><Counts added={change.added} removed={change.removed} /></button></li>)}</ul>
          <ReviewActions pendingReviewCount={pendingReviewCount} reviewBusy={reviewBusy} onApproveAllReviews={onApproveAllReviews} onRejectAllReviews={onRejectAllReviews} />
        </ActivityPopover>
      </div> : null}
    </div>
  </div>
}
