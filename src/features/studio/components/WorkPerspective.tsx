import { sidebarGesture } from '../sidebar-gesture'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { BookCopy, Brain, ChevronLeft, GitCompareArrows, Network, PanelRightClose, Wrench } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { WorkInspectorTab } from './WorkInspector'
import { WORK_ACTIVITY_DOCK_WIDTH, WORK_ACTIVITY_DOCK_EDGE_GAP, shouldShowWorkActivityDock } from './work-layout'
import { advanceWorkSplitGesture, fitWorkSplit, resizeWorkSplit, WORK_SPLIT, type WorkSplit, type WorkSplitGesture } from './work-split'
import { WorkConversationContext, type ConversationLoadPhase, type WorkConversation } from './work-conversation-context'
import { StudioTaskStatusSkeleton } from '@/components/ui/Skeleton'
import { useWorkSplitMotion } from './use-work-split-motion'
import { WORK_OPEN_DOCUMENT } from './work-viewer-events'

type Props = {
  conversationRail: ReactNode; conversation: ReactNode; onConversationLayout?: (layout: WorkConversation) => void; activityDock?: ReactNode; activityDockId?: string; activityDockExpanded?: boolean
  inspector: ReactNode; viewer?: ReactNode; viewerIdentity?: string | null; scopeKey?: string
  sidebarOpen?: boolean
  onSidebarChange?: (open:boolean)=>void
  rightOpen: boolean; inspectorWidth: number; viewerWidth: number
  onToggleRight: () => void; inspectorTab: WorkInspectorTab; onSelectInspectorTab: (tab: WorkInspectorTab) => void
}
const items = [
  { key: 'work' as const, label: '作品', icon: BookCopy }, { key: 'context' as const, label: '记忆', icon: Brain },
  { key: 'changes' as const, label: '变更', icon: GitCompareArrows }, { key: 'memory' as const, label: '关系网', icon: Network }, { key: 'skills' as const, label: '技能', icon: Wrench },
]
const storageKey = 'chevoink:work-split-v2:'
function restoreSplit(scope: string | undefined, fallback: WorkSplit): WorkSplit {
  if (!scope) return fallback
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey + scope) || 'null')
    if (saved && Number.isFinite(saved.viewer) && Number.isFinite(saved.inspector)
      && ['chatCollapsed', 'viewerCollapsed', 'inspectorCollapsed'].every(key => typeof saved[key] === 'boolean')) {
      return { viewer: Math.max(WORK_SPLIT.viewer, Math.min(2000, saved.viewer)), inspector: Math.max(WORK_SPLIT.inspector, Math.min(1000, saved.inspector)), chatCollapsed: saved.chatCollapsed, viewerCollapsed: saved.viewerCollapsed, inspectorCollapsed: saved.inspectorCollapsed }
    }
  } catch { /* Optional preferences. */ }
  return fallback
}
type Gesture = WorkSplitGesture & {
  pointer: number
  sidebar?: { width:number; expand: ReturnType<typeof sidebarGesture>; folded:boolean; change:(value:boolean)=>void }
}

export default function WorkPerspective({ sidebarOpen, onSidebarChange, conversationRail, conversation, onConversationLayout, activityDock, activityDockId, activityDockExpanded = true, inspector, viewer, scopeKey, rightOpen, inspectorWidth, viewerWidth, onToggleRight, onSelectInspectorTab }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const contentHandle = useRef<HTMLDivElement>(null)
  const restoreSeparatorFocus = useRef(false)
  const [width, setWidth] = useState(0)
  const [split, setSplit] = useState<WorkSplit>(() => {
    return restoreSplit(scopeKey, { viewer: viewerWidth, inspector: inspectorWidth === 520 ? 320 : inspectorWidth, chatCollapsed: false, viewerCollapsed: false, inspectorCollapsed: !rightOpen })
  })
  const splitRef = useRef(split)
  splitRef.current = split
  const drag = useRef<Gesture | null>(null)
  const previousScope = useRef(scopeKey)
  const pendingX = useRef<number | null>(null)
  const frame = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [retainedViewer, setRetainedViewer] = useState({ viewer, scopeKey })
  const hasViewer = Boolean(viewer)
  const geometry = fitWorkSplit(split, width || 1600, hasViewer)
  const inspectorOpen = !geometry.inspectorCollapsed
  const viewerOpen = hasViewer && !geometry.viewerCollapsed
  useLayoutEffect(() => {
    if (viewerOpen || !restoreSeparatorFocus.current) return
    restoreSeparatorFocus.current = false
    contentHandle.current?.focus()
  }, [viewerOpen])
  const [conversationLoadPhase, setConversationLoadPhase] = useState<ConversationLoadPhase>('ready')
  const loadingDock = conversationLoadPhase === 'skeleton'
  const hasActivity = loadingDock || (conversationLoadPhase === 'ready' && Boolean(activityDock))
  const dockFits = !geometry.chatCollapsed && shouldShowWorkActivityDock({ containerWidth: width, leftWidth: geometry.rail, rightWidth: geometry.inspector, hasActivity, hasViewer: viewerOpen })
  const dockVisible = dockFits && activityDockExpanded
  const dockContent = loadingDock && dockVisible ? <StudioTaskStatusSkeleton />
    : conversationLoadPhase === 'ready' ? activityDock : null
  const dockState = dockFits ? (dockVisible ? 'expanded' : 'collapsed') : undefined
  const motion = useWorkSplitMotion({ rail: geometry.rail, chat: geometry.chat, viewer: viewerOpen ? geometry.viewer : 0, inspector: geometry.inspector, dock: dockVisible ? WORK_ACTIVITY_DOCK_WIDTH : 0 }, `${geometry.chatCollapsed}:${viewerOpen}:${inspectorOpen}:${dockVisible}`)
  const dockProgress = motion.dock / WORK_ACTIVITY_DOCK_WIDTH
  const dockReserve = WORK_ACTIVITY_DOCK_WIDTH + WORK_ACTIVITY_DOCK_EDGE_GAP
  const update = useCallback((value: WorkSplit) => {
    splitRef.current = value; setSplit(value)
    if (previousScope.current && !drag.current) {
      try { localStorage.setItem(storageKey + previousScope.current, JSON.stringify(value)) } catch { /* Optional preferences. */ }
    }
  }, [])
  const expand = useCallback(() => update({ ...splitRef.current, chatCollapsed: false, viewerCollapsed: true, inspectorCollapsed: true }), [update])
  const context = useMemo(() => ({ collapsed: geometry.chatCollapsed, expand, activityDock: dockState, setConversationLoadPhase } as const), [geometry.chatCollapsed, expand, dockState])
  useLayoutEffect(() => { onConversationLayout?.(context) }, [context, onConversationLayout])
  useEffect(() => {
    const openDocument = (event: Event) => {
      if (!scopeKey || (event as CustomEvent<{ scope?: string }>).detail?.scope !== scopeKey) return
      if (!splitRef.current.viewerCollapsed && !splitRef.current.inspectorCollapsed) return
      update({ ...splitRef.current, viewerCollapsed: false, inspectorCollapsed: false })
    }
    window.addEventListener(WORK_OPEN_DOCUMENT, openDocument)
    return () => window.removeEventListener(WORK_OPEN_DOCUMENT, openDocument)
  }, [scopeKey, update])
  // Prop changes caused by task hydration are not user open/close commands.
  const inputs = useRef({ scopeKey, rightOpen, hasViewer })
  useEffect(() => {
    const old = inputs.current
    inputs.current = { scopeKey, rightOpen, hasViewer }
    if (old.scopeKey !== scopeKey) return
    if (old.rightOpen !== rightOpen) update({ ...splitRef.current, inspectorCollapsed: !rightOpen, ...(!rightOpen ? { chatCollapsed: false } : {}) })
    if (old.hasViewer !== hasViewer && !hasViewer) update({ ...splitRef.current, chatCollapsed: false })
  }, [scopeKey, rightOpen, hasViewer, update])
  useEffect(() => {
    if (viewer) { setRetainedViewer({ viewer, scopeKey }); return }
    const timer = window.setTimeout(() => setRetainedViewer({ viewer: undefined, scopeKey }), 240)
    return () => clearTimeout(timer)
  }, [viewer, scopeKey])
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const host = node.closest('.studio-workspace')
    const measure = () => {
      const size = node.getBoundingClientRect().width
      const sidebar = host?.querySelector<HTMLElement>('[data-workspace-sidebar][data-sidebar-folding=true]')
      // Flex tracks intermediate pixels. Only change the split target once,
      // instead of rendering the full conversation on each animation frame.
      if (sidebar) {
        const finalWidth = Number.parseFloat(sidebar.style.width)
        if (Number.isFinite(finalWidth)) {
          setWidth(Math.round(size + sidebar.getBoundingClientRect().width - finalWidth))
          return
        }
      }
      setWidth(size)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  const flush = useCallback(() => {
    const gesture = drag.current
    if (!gesture || pendingX.current === null) return
    const x = pendingX.current
    pendingX.current = null
    const sidebar = gesture.sidebar
    const current = splitRef.current
    // First fold the conversation. Keep dragging into the task list to
    // fold it too. On reversal restore the task list before the chat.
    const next = sidebar?.folded ? current : advanceWorkSplitGesture(gesture,current,x)
    if (sidebar && next.chatCollapsed) {
      const fold = !sidebar.expand(x)
      if (fold !== sidebar.folded) {
        const shift = fold ? sidebar.width : -sidebar.width
        sidebar.folded = fold
        sidebar.change(!fold)
        gesture.width += shift
        gesture.left = (gesture.left ?? 0) - shift
        gesture.start = fitWorkSplit(next,gesture.width,gesture.hasViewer)
        gesture.x = x
      }
    }
    if (next!==current) update(next)
  }, [update])
  const finish = useCallback(() => {
    if (!drag.current) return
    cancelAnimationFrame(frame.current); frame.current = 0
    flush()
    const gesture = drag.current
    drag.current = null
    if (gesture && root.current?.hasPointerCapture(gesture.pointer)) root.current.releasePointerCapture(gesture.pointer)
    if (gesture) delete document.documentElement.dataset.studioResizing
    setDragging(false)
    if (previousScope.current) {
      try { localStorage.setItem(storageKey + previousScope.current, JSON.stringify(splitRef.current)) } catch { /* Optional preferences. */ }
    }
  }, [flush])
  useLayoutEffect(() => {
    if (previousScope.current === scopeKey) return
    finish()
    previousScope.current = scopeKey
    const value = restoreSplit(scopeKey, { viewer: viewerWidth, inspector: inspectorWidth === 520 ? 320 : inspectorWidth, chatCollapsed: false, viewerCollapsed: false, inspectorCollapsed: !rightOpen })
    splitRef.current = value; setSplit(value)
  }, [scopeKey, rightOpen, viewerWidth, inspectorWidth, finish])
  useEffect(() => {
    window.addEventListener('blur', finish)
    return () => {
      window.removeEventListener('blur', finish)
      cancelAnimationFrame(frame.current)
      if (drag.current) delete document.documentElement.dataset.studioResizing
      drag.current = null
    }
  }, [finish])
  const toggleInspector = () => {
    if (!inspectorOpen) {
      update({ ...splitRef.current, inspectorCollapsed: false })
      if (!rightOpen) onToggleRight()
    } else {
      update({ ...splitRef.current, inspectorCollapsed: true, chatCollapsed: false })
      if (rightOpen) onToggleRight()
    }
  }
  const separator = (boundary: 'content' | 'inspector', right: number, label: string) => <div
    ref={boundary === 'content' ? contentHandle : undefined}
    role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.max(0, Math.round(width - right))} aria-valuemin={0} aria-valuemax={Math.round(width)} tabIndex={0}
    className="work-split-handle absolute inset-y-0 z-50 w-2 translate-x-1/2 cursor-col-resize touch-none hover:bg-[var(--border-strong)] focus-visible:bg-[var(--border-strong)] focus-visible:outline-none" style={{ right: `clamp(4px, ${right}px, calc(100% - 4px))` }}
    onPointerDown={event => {
      if (event.button !== 0 || !root.current) return
      event.preventDefault()
      const bounds = root.current.getBoundingClientRect()
      const measured = bounds.width
      const start = fitWorkSplit(splitRef.current, measured, hasViewer)
      // Start from actual on-screen geometry, even in the middle of an animation.
      const viewerNode = root.current.querySelector<HTMLElement>('[data-studio-panel="workViewer"]')
      const inspectorNode = root.current.querySelector<HTMLElement>('[data-studio-panel="workInspector"]')
      if (viewerNode && !start.viewerCollapsed) start.viewer = viewerNode.getBoundingClientRect().width
      if (inspectorNode && !start.inspectorCollapsed) start.inspector = inspectorNode.getBoundingClientRect().width
      start.chat = start.chatCollapsed ? 0 : measured - start.rail - start.viewer - start.inspector
      drag.current = { x: event.clientX, left: bounds.left, start, width: measured, boundary, pointer: event.pointerId, hasViewer }
      const sidebar = root.current.closest('.studio-workspace')?.querySelector<HTMLElement>('[data-workspace-sidebar=open]')
      if (sidebarOpen && onSidebarChange && sidebar && boundary==='content') {
        drag.current.sidebar = { width:sidebar.getBoundingClientRect().width, folded:false, change:onSidebarChange,
          expand:sidebarGesture(bounds.left - 56) }
      }
      root.current.setPointerCapture(event.pointerId)
      document.documentElement.dataset.studioResizing = 'true'
      setDragging(true)
    }}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      if (event.key === 'Home') update({ ...split, ...(boundary === 'content' ? { chatCollapsed: true } : { inspectorCollapsed: true, chatCollapsed: false }) })
      else if (event.key === 'End') {
        if (boundary === 'content') expand()
        else update({ ...split, inspectorCollapsed: false })
      }
      else {
        const next = resizeWorkSplit(geometry, split, width, event.key === 'ArrowLeft' ? -32 : 32, boundary, hasViewer, 0)
        if (boundary === 'inspector' && next.viewerCollapsed) restoreSeparatorFocus.current = true
        update(next)
      }
    }}
  />
  return <WorkConversationContext.Provider value={context}><div ref={root} data-studio-layout="work" data-activity-dock={dockVisible ? 'visible' : 'hidden'} data-chat-collapsed={geometry.chatCollapsed} data-dragging={dragging} className="work-perspective relative flex h-full min-h-0 overflow-hidden bg-[var(--surface-default)]"
    onPointerMove={event => {
      if (!drag.current || drag.current.pointer !== event.pointerId) return
      pendingX.current = event.clientX
      if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; flush() })
    }} onPointerUp={event => {
      if (!drag.current || drag.current.pointer !== event.pointerId) return
      pendingX.current = event.clientX
      finish()
    }} onPointerCancel={finish} onLostPointerCapture={() => { if (drag.current) finish() }}>
    <aside className="work-split-column h-full shrink-0 overflow-hidden" style={{ width: motion.rail }} aria-hidden={geometry.chatCollapsed} {...(geometry.chatCollapsed ? { inert: '' } : {})}>{conversationRail}</aside>
    <main data-work-conversation className="work-split-column min-w-0 bg-[var(--surface-default)]" style={{
      // The outer sidebar animates independently of ResizeObserver. Let flexbox
      // resolve the remaining space in this frame so the inspector stays pinned.
      flex: '1 1 0px',
      '--work-agent-chat-width': `${motion.chat}px`,
      '--work-agent-rail-width': `${motion.rail}px`,
      '--work-agent-dock-progress': dockProgress,
      '--work-agent-dock-reserve': `${dockReserve}px`,
      '--work-agent-center-reserve': `${!inspectorOpen && !viewerOpen ? dockReserve : 0}px`,
    } as CSSProperties}>{conversation}</main>
    <aside id={activityDockId} aria-hidden={!dockVisible} {...(!dockVisible ? { inert: '' } : {})} className="work-activity-dock absolute bottom-0 z-40 min-h-0 overflow-y-auto overflow-x-hidden" style={{ top: 'var(--work-chat-header-height, 3.25rem)', width: motion.dock, opacity: dockProgress, right: motion.inspector + motion.viewer + WORK_ACTIVITY_DOCK_EDGE_GAP }}><div className="px-3 pt-2 pb-4" style={{ width: WORK_ACTIVITY_DOCK_WIDTH }}>{dockContent}</div></aside>
    <section data-studio-panel="workViewer" aria-hidden={!viewerOpen} {...(!viewerOpen ? { inert: '' } : {})} className="work-split-column h-full min-h-0 shrink-0 overflow-hidden border-[var(--border-subtle)]" style={{ width: motion.viewer, maxWidth: `calc(100% - ${motion.rail + motion.inspector}px)`, borderLeftWidth: motion.viewer > 0 ? 1 : 0 }}><div className="h-full" style={{ minWidth: WORK_SPLIT.viewer }}>{viewer ?? (retainedViewer.scopeKey === scopeKey ? retainedViewer.viewer : undefined)}</div></section>
    <aside data-studio-panel="workInspector" className="work-split-column work-inspector-column relative ml-auto h-full min-h-0 shrink-0 overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--app-bg)]" style={{ width: geometry.chatCollapsed && !viewerOpen && !motion.chat ? '100%' : motion.inspector, maxWidth: `calc(100% - ${motion.rail}px)` }}>
      <div aria-hidden={!inspectorOpen} {...(!inspectorOpen ? { inert: '' } : {})} className={cn('absolute inset-0 overflow-hidden transition-opacity duration-200', inspectorOpen ? 'opacity-100' : 'pointer-events-none opacity-0')}>{inspector}</div>
      {!inspectorOpen ? <div className="absolute inset-0 flex flex-col items-center py-2"><button type="button" onClick={toggleInspector} className="flex h-9 w-9 items-center justify-center" aria-label="展开检查区"><ChevronLeft className="h-4 w-4" /></button>{items.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-label={label} title={label} className="mt-2 flex h-9 w-9 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)]" onClick={() => { onSelectInspectorTab(key); toggleInspector() }}><Icon className="h-4 w-4" /></button>)}</div> : <button type="button" onClick={toggleInspector} className="absolute left-1 top-2 z-20 rounded p-1.5 text-[var(--text-secondary)]" aria-label="收起检查区"><PanelRightClose className="h-4 w-4" /></button>}
    </aside>
    {separator('content', motion.viewer + motion.inspector, viewerOpen ? '调整查看器与对话宽度' : '调整对话与右侧栏宽度')}
    {viewerOpen ? separator('inspector', motion.inspector, '调整检查区宽度') : null}
  </div></WorkConversationContext.Provider>
}
