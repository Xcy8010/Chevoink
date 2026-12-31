import { reconcileTaskNotifications } from '../agent/task-notifications'
import { InkEntry } from '@/features/ink-assistant/InkEntry'
import { useInk } from '@/features/ink-assistant/ink-context'
import { sidebarGesture } from '../sidebar-gesture'
import { studioInert } from './use-studio-presence'
import { shortcutChord, useShortcuts, canDispatch } from '../studio-shortcuts'
import ImportDestinationMenu, { type ImportDestination } from './ImportDestinationMenu'
import { StudioPresence } from '@/features/studio/components/StudioPresence'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Archive, BookOpen, BookOpenText, ChevronRight, Clock3, Copy, Flag, FolderDown,
  GitBranch, ListFilter, LoaderCircle, MoreHorizontal, PencilLine, Pin, PinOff, Plus, RotateCcw,
  Search, Trash2, Upload,
} from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { useToast } from '@/components/ui/toast-context'
import { COPY_TASK_ID_LABEL, UNSAVED_TASK_ID_HINT, copyStudioTaskId } from '../lib/copy-task-id'
import { cn } from '@/lib/utils'
import { groupTimelineTasks, type SidebarTask } from './studio-task-timeline'
import { canOpenBookDraft } from '@/features/ink-assistant/ink-studio-titles'
import { hasComposerDraft } from '../agent/composer-drafts'
import { useShellStore } from '@/store/useShellStore'
import type { AgentSession, Novel, UserMePayload } from '../../../../shared/contracts/index.js'
import { deleteNovelWorkspace, updateNovelMeta } from '../api'
import { deleteAgentSession, fetchAgentSessions, fetchSessionsRunStatus, forkAgentSession, renameAgentSession, updateAgentSessionSettings } from '../agent/agentApi'
import StudioSidebarHeader from './StudioSidebarHeader'
import { readWorkspaceSidebarWidth, WORKSPACE_SIDEBAR_MIN as MIN_WIDTH, WORKSPACE_SIDEBAR_MAX as MAX_WIDTH } from '../workspace-sidebar-size'
import { useAgentStore } from '../agent/agentStore'
import { useAgentUnreadSessions } from '@/features/notifications/agent-unread'
import { selectAgentActivityRunActive, selectAgentGoalView } from '../agent/goal-selectors'
import { formatTaskRelativeTime } from '../lib/relative-time'
import type { AgentTaskSidebarItem } from './AgentTaskSidebar'
import DangerConfirmDialog from './DangerConfirmDialog'
import NovelDeleteConfirmDialog from './NovelDeleteConfirmDialog'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 宽度最终确定（拖拽结束/折叠/首帧）时上报，供 Work 布局动态计算聊天区最小宽度 */
  onWidthChange?: (width: number) => void
  perspective: 'work' | 'ide'
  perspectiveSwitchEnabled: boolean
  onPerspectiveChange: (value: 'work' | 'ide') => void
  currentNovelId: string
  currentNovelTitle: string
  novels: Novel[]
  novelsLoading?: boolean
  switchingNovel?: boolean
  currentTasks: AgentTaskSidebarItem[]
  /** Local tasks retain their owner while the destination novel is hydrating. */
  currentTasksNovelId: string
  activeTaskId: string | null
  taskSwitchLocked: boolean
  onSelectNovel: (novelId: string) => void
  onCreateNovel: () => void
  onCreateTask: () => void
  onSelectTask: (taskId: string, novelId: string) => void
  onRenameTask: (taskId: string, title: string) => void
  /** 作品行的「新建对话」：跳作品时宿主先切作品再开新任务窗口 */
  onCreateTaskInNovel: (novelId: string) => void
  /** 任务删除或归档完成（含本地临时窗口）：宿主移除任务窗口，必要时回落或补一个新窗口 */
  onTaskDeleted: (taskId: string) => void
  /** 任务切出分支成功：宿主把新会话登记为任务窗口并切过去 */
  onTaskForked: (session: AgentSession) => void
  /** 作品删除完成：宿主清缓存、必要时换到其它作品 */
  onNovelDeleted: (novelId: string) => void
  onNovelArchived?: (novel: Novel) => void
  /** 以下作品级动作只对当前作品生效（宿主 handler 绑定 activeNovelId），菜单里也只给当前作品渲染 */
  currentNovelStatus?: Novel['status']
  onOpenNovelMeta?: () => void
  onExportNovel?: () => void
  /** 入口始终展示；服务端开关关闭时由导入弹窗给出未开放提示，不在菜单层隐藏 */
  onImportNovel: (destination: ImportDestination) => void
  onPublishNovel?: () => void
  onToggleNovelCompletion?: () => void
}
type ContextTargetInput =
  | { kind: 'novel'; id: string; title: string; pinned: boolean }
  | { kind: 'task'; id: string; novelId: string; title: string; pinned: boolean; temporary: boolean }
type ContextTarget = ContextTargetInput & { x: number; y: number; anchor?: HTMLButtonElement }
type RenameTarget = { kind: 'novel' | 'task'; id: string; title: string }
/** 高危确认弹窗要处理的动作：删作品需逐字输入，删任务与切分支只需点确认 */
type DangerAction =
  | { kind: 'deleteNovel'; id: string; title: string }
  | { kind: 'deleteTask'; id: string; title: string; temporary: boolean }
  | { kind: 'forkTask'; id: string; title: string }
/** 任务悬停信息卡片：侧栏列表横向 overflow 会裁切，改用 fixed 按行坐标渲染 */
type TaskCard = { task: SidebarTask; x: number; y: number }

const COLLAPSE_AT = MIN_WIDTH
const PEEK_DWELL_MS = 160
const VISIBLE_PROJECT_TASKS = 5
const VISIBLE_RECENT_TASKS = 10
const workspaceSessionsKey = ['agent', 'sessions', 'workspace-navigation'] as const
const workspaceSearchKey = ['agent', 'sessions', 'workspace-search'] as const
const workspaceNovelsKey = ['studio', 'my-novels'] as const
const profileKey = ['community', 'me'] as const
const sidebarRowClass = 'flex h-[34px] w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[13px] transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--border-strong)]'

function TaskDisclosure({ id, label, open, children }: { id?: string; label?: string; open: boolean; children: ReactNode }) {
  return (
    <div
      id={id}
      role={label ? 'group' : undefined}
      aria-label={label}
      aria-hidden={!open || undefined}
      {...(!open ? { inert: '' } : {})}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
        open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0',
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}

function novelTitle(novel: Novel) {
  return novel.displayTitle?.trim() || novel.title?.trim() || '未命名作品'
}

function toSidebarTask(session: AgentSession): SidebarTask {
  return {
    id: session.id, novelId: session.novelId, title: session.title, updatedAt: session.updatedAt,
    pinnedAt: session.pinnedAt, temporary: false, isBranch: Boolean(session.forkedFromSessionId),
    preview: typeof session.latestMessagePreview === 'string' ? session.latestMessagePreview : undefined,
    lastActiveAt: session.lastRunAt ?? session.updatedAt, createdAt: session.createdAt,
  }
}

function sortWorkspaceItemsByLatest<T extends { updatedAt: string }>(items: T[]): T[] {
  const timestamp = (value: string) => {
    const parsed = new Date(value).getTime()
    return Number.isFinite(parsed) ? parsed : 0
  }
  return [...items].sort((left, right) => timestamp(right.updatedAt) - timestamp(left.updatedAt))
}

function toggleExpandedId(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

export default function StudioWorkspaceSidebar(props: Props) {
  const assistantActive = useInk()?.full
  const queryClient = useQueryClient()
  const toast = useToast()
  const sessionUser = useShellStore((state) => state.sessionUser)
  const latestProps = useRef(props)
  latestProps.current = props
  const [width, setWidth] = useState(readWorkspaceSidebarWidth)
  const onWidthChangeRef = useRef(props.onWidthChange)
  onWidthChangeRef.current = props.onWidthChange
  // 宽度稳定后上报（拖拽中不逐帧上报，避免父级大组件高频重渲染）
  useEffect(() => {
    if (!dragRef.current) onWidthChangeRef.current?.(width)
  }, [width])
  const [peekState, setPeekState] = useState<'idle' | 'open' | 'dismissed'>('idle')
  const peek = peekState === 'open'
  const searchShortcut = useShortcuts().key('search')
  const [searchOpen, setSearchOpen] = useState(false)
  const [timeline, setTimeline] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set())
  const [expandedTaskLists, setExpandedTaskLists] = useState<Set<string>>(() => new Set())
  const taskListPrefix = useId()
  const [context, setContext] = useState<ContextTarget | null>(null)
  const contextTriggerRef = useRef<HTMLElement | null>(null)
  const contextPanelRef = useRef<HTMLDivElement>(null)
  const contextPanelId = useId()
  const [rename, setRename] = useState<RenameTarget | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [danger, setDanger] = useState<DangerAction | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<ContextTargetInput | null>(null)
  const [taskCard, setTaskCard] = useState<TaskCard | null>(null)
  const taskCardTimerRef = useRef<number | null>(null)
  const [busy, setBusy] = useState(false)
  const peekTimer = useRef<number | null>(null)
  const cancelPeekTimer = useCallback(() => {
    if (peekTimer.current !== null) window.clearTimeout(peekTimer.current)
    peekTimer.current = null
  }, [])
  useLayoutEffect(() => cancelPeekTimer, [props.open, cancelPeekTimer])
  const resizeRootRef = useRef<HTMLElement>(null)
  const [foldingSidebar, setFoldingSidebar] = useState(false)
  // Mark a fold in the same commit as the width change. A layout effect
  // is too late when the split pane measures its bounds during a drag.
  const visible = props.open || peek
  const floating = !props.open && !foldingSidebar
  const [lastOpen, setLastOpen] = useState(props.open)
  if (lastOpen !== props.open) {
    setLastOpen(props.open)
    setPeekState('idle')
    setFoldingSidebar(true)
  }
  useEffect(() => {
    if (!foldingSidebar) return
    // Fallback if the transition is interrupted or motion is reduced.
    const timer = setTimeout(() => setFoldingSidebar(false), 340)
    return () => clearTimeout(timer)
  }, [props.open, foldingSidebar])
  const dragRef = useRef<{ x: number; width: number; pointer: number; open: boolean; expand: ReturnType<typeof sidebarGesture> } | null>(null)
  useEffect(() => {
    const cancel = () => {
      const gesture = dragRef.current
      dragRef.current = null
      if (gesture && resizeRootRef.current?.hasPointerCapture(gesture.pointer)) resizeRootRef.current.releasePointerCapture(gesture.pointer)
      if (gesture) delete document.documentElement.dataset.studioResizing
    }
    const blur = () => {
      cancel()
      cancelPeekTimer()
      setPeekState('idle')
    }
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('blur', blur); cancel() }
  }, [cancelPeekTimer])
  // 作品列表滚动位置记忆：折叠/展开或切换作品重挂载后恢复，不再回到顶部
  const listScrollTopRef = useRef(0)
  const restoreListScroll = useCallback((element: HTMLDivElement | null) => {
    if (element && listScrollTopRef.current > 0) {
      element.scrollTop = listScrollTopRef.current
    }
  }, [])

  const [taskSnapshots, setTaskSnapshots] = useState<Record<string, SidebarTask[]>>({})
  const [novelSnapshots, setNovelSnapshots] = useState<Record<string, Novel>>({})
  const archivedNovelIds = useMemo(() => new Set([
    ...Object.values(novelSnapshots), ...props.novels,
  ].filter(novel => novel.status === 'archived').map(novel => novel.id)), [novelSnapshots, props.novels])
  const novels = useMemo(() => {
    const currentIds = new Set(props.novels.map(novel => novel.id))
    const retained = Object.values(novelSnapshots).filter(novel => !currentIds.has(novel.id) && (taskSnapshots[novel.id]?.length ?? 0) > 0)
    return sortWorkspaceItemsByLatest([...props.novels, ...retained].filter(novel => !archivedNovelIds.has(novel.id)))
  }, [props.novels, novelSnapshots, taskSnapshots, archivedNovelIds])
  const sessionsQuery = useQuery({
    queryKey: workspaceSessionsKey,
    queryFn: () => fetchAgentSessions(),
    staleTime: 15_000,
    enabled: props.open || peek || searchOpen,
  })
  const searchQuery = useQuery({
    queryKey: [...workspaceSearchKey, searchText.trim()],
    queryFn: () => fetchAgentSessions(undefined, { query: searchText.trim() }),
    staleTime: 8_000,
    enabled: searchOpen && searchText.trim().length > 0,
  })
  const sessions = useMemo(() => (sessionsQuery.data?.items ?? []).filter(
    session => session.status !== 'archived' && !archivedNovelIds.has(session.novelId),
  ), [sessionsQuery.data?.items, archivedNovelIds])
  const sessionsByNovel = useMemo(() => {
    const result = new Map<string, AgentSession[]>()
    sessions.forEach((session) => result.set(session.novelId, [...(result.get(session.novelId) ?? []), session]))
    result.forEach((items, novelId) => result.set(novelId, sortWorkspaceItemsByLatest(items)))
    return result
  }, [sessions])
  const localTasks = useMemo<SidebarTask[]>(() => props.currentTasks.map((task) => ({
    id: task.id, novelId: props.currentTasksNovelId, title: task.unstarted ? '新对话' : task.title, updatedAt: task.updatedAt,
    unstarted: task.unstarted,
    pinnedAt: null, temporary: task.temporary, isBranch: false, lastActiveAt: task.updatedAt, createdAt: null, preview: task.prompt,
  })), [props.currentTasksNovelId, props.currentTasks])
  useLayoutEffect(() => {
    setTaskSnapshots(current => ({ ...current, [props.currentTasksNovelId]: localTasks }))
    setNovelSnapshots(current => ({ ...current, ...Object.fromEntries(props.novels.map(novel => [novel.id, novel])) }))
  }, [localTasks, props.currentTasksNovelId, props.novels])
  function forgetTask(taskId: string) {
    setTaskSnapshots(current => Object.fromEntries(Object.entries(current).map(([owner, tasks]) => [owner, tasks.filter(task => task.id !== taskId)])))
    const remove = (current: { items: AgentSession[] } | undefined) => current && {
      items: current.items.filter(session => session.id !== taskId),
    }
    queryClient.setQueryData(workspaceSessionsKey, remove)
    latestProps.current.onTaskDeleted(taskId)
  }
  // 任务状态信号：本地 SSE 实时层（agentStore）+ 服务端 run-status 轮询兑底，
  // 覆盖切走窗口/跨作品/折叠期间的任务完成、待确认、异常中止与运行中提示
  const sessionSignals = useAgentStore((state) => state.sessionSignals)
  const unreadOwner = useShellStore(state => state.authStatus === 'authenticated' ? state.sessionUser?.id : null)
  const unreadSessions = useAgentUnreadSessions(unreadOwner)
  const runningSessionIds = useAgentStore((state) => state.runningSessionIds)
  const agentPhase = useAgentStore((state) => state.phase)
  const authorEnded = useAgentStore((state) => state.authorEnded)
  const agentRunId = useAgentStore((state) => state.runId)
  const agentRunGoalId = useAgentStore((state) => state.runGoalId)
  const agentGoal = useAgentStore((state) => state.goal)
  const agentGoalSessionId = useAgentStore((state) => state.goalSessionId)
  /** 正在直播的会话：phase 只对它成立，不能拿去判断其他任务行 */
  const livePhaseSessionId = useAgentStore((state) => state.activeSessionId)
  const trackedRunningIds = useMemo(() => [...runningSessionIds], [runningSessionIds])
  const sidebarSessionIds = useMemo(
    () => [...new Set([...localTasks.map((task) => task.id), ...sessions.map((session) => session.id), ...trackedRunningIds])].slice(0, 60),
    [localTasks, sessions, trackedRunningIds],
  )
  const runStatusQuery = useQuery({
    queryKey: ['agent', 'sessions', 'run-status', sessionUser?.id, sidebarSessionIds],
    queryFn: () => fetchSessionsRunStatus(sidebarSessionIds),
    refetchInterval: 10_000,
    refetchIntervalInBackground: trackedRunningIds.length > 0,
    staleTime: 5_000,
    enabled: sidebarSessionIds.length > 0,
  })
  useEffect(() => {
    const statuses = runStatusQuery.data?.statuses
    if (!statuses) return
    reconcileTaskNotifications(sessionUser?.id, statuses)
  }, [runStatusQuery.data, sessionUser?.id])
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && (
        contextTriggerRef.current?.contains(event.target) || contextPanelRef.current?.contains(event.target)
      )) return
      setContext(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [])
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (searchShortcut && shortcutChord(event) === searchShortcut && canDispatch(event)) { event.preventDefault(); setSearchOpen(true) }
      if (event.key === 'Escape') {
        if (contextPanelRef.current?.contains(document.activeElement)) contextTriggerRef.current?.focus()
        setSearchOpen(false)
        setContext(null)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [searchShortcut])
  useEffect(() => () => {
    if (taskCardTimerRef.current !== null) window.clearTimeout(taskCardTimerRef.current)
  }, [])

  function openContext(event: React.MouseEvent, target: ContextTargetInput) {
    event.preventDefault(); event.stopPropagation()
    contextTriggerRef.current = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    hideTaskCard()
    setContext({ ...target, x: event.clientX, y: event.clientY })
  }
  /** 「更多」按钮开的卡片与右键菜单共用一套：按钮位置作为锚点，避免两份菜单定义跑偏 */
  function toggleContextAt(trigger: HTMLButtonElement, target: ContextTargetInput) {
    contextTriggerRef.current = trigger
    const rect = trigger.getBoundingClientRect()
    hideTaskCard()
    setContext(current => current?.anchor === trigger
      ? null
      : { ...target, anchor: trigger, x: rect.right - 8, y: rect.bottom + 6 })
  }
  function clearTaskCardTimer() {
    if (taskCardTimerRef.current !== null) window.clearTimeout(taskCardTimerRef.current)
    taskCardTimerRef.current = null
  }
  function hideTaskCard() { clearTaskCardTimer(); setTaskCard(null) }
  /** 悬停 320ms 后再弹信息卡片：快速划过列表时不闪卡片 */
  function scheduleTaskCard(event: React.MouseEvent<HTMLElement>, task: SidebarTask) {
    const rect = event.currentTarget.getBoundingClientRect()
    clearTaskCardTimer()
    taskCardTimerRef.current = window.setTimeout(() => {
      taskCardTimerRef.current = null
      setTaskCard({ task, x: rect.right + 10, y: rect.top })
    }, 320)
  }
  function requestDeleteNovel(target: { id: string; title: string }) {
    setContext(null)
    // 与顶栏删除口径一致：已发布作品先下架再删，不把入口置灰而是说清去哪里操作
    if (novels.find((item) => item.id === target.id)?.status === 'published') {
      toast.error('已发布作品不能直接删除，请先去「作品设置」将作品下架，之后再执行删除。')
      return
    }
    setDanger({ kind: 'deleteNovel', id: target.id, title: target.title })
  }
  async function runDangerAction() {
    if (!danger) return
    setBusy(true)
    try {
      if (danger.kind === 'deleteNovel') {
        await deleteNovelWorkspace(danger.id)
        setNovelSnapshots(current => { const next = { ...current }; delete next[danger.id]; return next })
        setTaskSnapshots(current => { const next = { ...current }; delete next[danger.id]; return next })
        props.onNovelDeleted(danger.id)
        await refreshNavigation()
        toast.success('作品已删除。')
      } else if (danger.kind === 'deleteTask') {
        // 临时窗口还没落库，直接让宿主移除即可，不要拿本地 id 调删除接口 404
        if (!danger.temporary) await deleteAgentSession(danger.id)
        forgetTask(danger.id)
        await refreshNavigation()
      } else {
        const { session } = await forkAgentSession(danger.id)
        await refreshNavigation()
        props.onTaskForked(session)
      }
      setDanger(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败，请稍后再试。')
      setDanger(null)
    } finally { setBusy(false) }
  }
  async function refreshNavigation() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] }),
      queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] }),
    ])
  }
  async function togglePin(target: ContextTargetInput) {
    if ('temporary' in target && target.temporary) return
    setBusy(true)
    try {
      if (target.kind === 'novel') await updateNovelMeta(target.id, { pinned: !target.pinned })
      else await updateAgentSessionSettings(target.id, { pinned: !target.pinned })
      await refreshNavigation()
    } finally { setBusy(false); setContext(null) }
  }
  /**
   * 归档确认：归档统一走确认弹窗并说明找回入口。临时窗口还没落库、
   * 运行中或等待确认的任务现场不能被拉走，这两种情况只提示不弹窗。
   */
  function requestArchive(target: ContextTargetInput) {
    setContext(null)
    if ('temporary' in target && target.temporary) return
    const remoteStatus = runStatusQuery.data?.statuses[target.id]?.status
    const taskBusy =
      target.kind === 'task' &&
      (runningSessionIds.has(target.id) ||
        remoteStatus === 'running' ||
        remoteStatus === 'queued' ||
        remoteStatus === 'awaiting_approval' ||
        (target.id === props.activeTaskId && props.taskSwitchLocked))
    if (taskBusy) {
      toast.error('任务正在运行或等待确认，结束后才能归档。')
      return
    }
    setArchiveTarget(target)
  }
  async function runArchive() {
    const target = archiveTarget
    if (!target) return
    const userId = sessionUser?.id
    const stillOwned = () => useShellStore.getState().sessionUser?.id === userId
    setBusy(true)
    try {
      if (target.kind === 'novel') {
        const archived = await updateNovelMeta(target.id, { status: 'archived' })
        if (!stillOwned()) return
        await Promise.all([
          queryClient.cancelQueries({ queryKey: workspaceNovelsKey }),
          queryClient.cancelQueries({ queryKey: profileKey }),
        ])
        if (!stillOwned()) return
        const updateNovels = (items: Novel[]) => items.map(novel => novel.id === archived.id ? archived : novel)
        setNovelSnapshots(current => ({ ...current, [archived.id]: archived }))
        queryClient.setQueryData<Novel[]>(workspaceNovelsKey, current => current && updateNovels(current))
        queryClient.setQueryData<UserMePayload>(profileKey, current => current && ({
          ...current, authoredNovels: updateNovels(current.authoredNovels ?? []),
        }))
        const host = latestProps.current
        host.onNovelArchived?.(archived)
        if (archived.id === host.currentNovelId) {
          const next = novels.find(item => item.id !== archived.id)
          if (next) host.onSelectNovel(next.id); else host.onCreateNovel()
        }
        toast.success('作品已归档，可在左侧栏「更多 → 归档内容」中找回并恢复。')
      } else {
        await updateAgentSessionSettings(target.id, { status: 'archived' })
        if (!stillOwned()) return
        await Promise.all([
          queryClient.cancelQueries({ queryKey: workspaceSessionsKey }),
          queryClient.cancelQueries({ queryKey: workspaceSearchKey }),
        ])
        if (!stillOwned()) return
        forgetTask(target.id)
        queryClient.setQueriesData<{ items: AgentSession[] }>({ queryKey: workspaceSearchKey }, current => current && ({
          items: current.items.filter(session => session.id !== target.id),
        }))
        toast.success('任务已归档，可在左侧栏「更多 → 归档内容」中找回并恢复。')
      }
      void refreshNavigation()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '归档失败，请稍后再试。')
    } finally { setBusy(false); setArchiveTarget(null) }
  }
  function beginRename(target: ContextTargetInput) {
    setRename({ kind: target.kind, id: target.id, title: target.title }); setRenameValue(target.title); setContext(null)
  }
  async function commitRename() {
    if (!rename || !renameValue.trim()) return
    setBusy(true)
    try {
      const title = renameValue.trim().slice(0, 160)
      if (rename.kind === 'novel') await updateNovelMeta(rename.id, { title })
      else if (props.currentTasks.some((task) => task.id === rename.id)) props.onRenameTask(rename.id, title)
      else await renameAgentSession(rename.id, title)
      await refreshNavigation(); setRename(null)
    } finally { setBusy(false) }
  }
  function beginResize(event: React.PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    if(dragRef.current) return
    setFoldingSidebar(false)
    resizeRootRef.current?.setPointerCapture(event.pointerId)
    const initial = props.open ? resizeRootRef.current?.getBoundingClientRect().width || width : MIN_WIDTH
    dragRef.current = { x: event.clientX, width: initial, expand:sidebarGesture(COLLAPSE_AT,props.open), pointer: event.pointerId, open: props.open }
    document.documentElement.dataset.studioResizing = 'true'
    cancelPeekTimer()
    setPeekState('idle')
  }
  function resize(event: React.PointerEvent) {
    if (!dragRef.current || dragRef.current.pointer !== event.pointerId) return
    const raw = dragRef.current.width + event.clientX - dragRef.current.x
    const state = dragRef.current
    const open = state.expand(raw)
    if (open !== state.open) {
      state.open = open
      props.onOpenChange(open)
    }
    if (open && raw > MIN_WIDTH) setWidth(Math.min(MAX_WIDTH, raw))
  }
  function finishResize() {
    const state = dragRef.current; dragRef.current = null
    if (state) {
      if (resizeRootRef.current?.hasPointerCapture(state.pointer)) resizeRootRef.current.releasePointerCapture(state.pointer)
      delete document.documentElement.dataset.studioResizing
      try { window.localStorage.setItem('chevoink:studio-sidebar-width', String(Math.round(Math.max(MIN_WIDTH + 17, width)))) } catch { /* Optional preference. */ }
      onWidthChangeRef.current?.(width)
    }
  }

  function schedulePeek(event: React.PointerEvent) {
    if (event.pointerType === 'touch' || event.buttons || dragRef.current || peek || document.documentElement.dataset.studioResizing) return
    cancelPeekTimer()
    peekTimer.current = window.setTimeout(() => {
      peekTimer.current = null
      if (!dragRef.current && !document.documentElement.dataset.studioResizing) setPeekState('open')
    }, PEEK_DWELL_MS)
  }
  function schedulePeekClose() {
    cancelPeekTimer()
    if (!peek || dragRef.current) return
    peekTimer.current = window.setTimeout(() => {
      peekTimer.current = null
      setPeekState('dismissed')
    }, 180)
  }

  const projectTasks = (novelId: string): SidebarTask[] => {
    const remote = (sessionsByNovel.get(novelId) ?? []).map(toSidebarTask)
    // 同 id 任务以服务端为准（快照只补服务端尚没有的本地临时任务）：
    // 快照→服务端合并时 updatedAt 不再漂移，切换作品后任务列表不重排跳动
    const remoteIds = new Set(remote.map((task) => task.id))
    const local = novelId === props.currentTasksNovelId ? localTasks : taskSnapshots[novelId] ?? []
    return sortWorkspaceItemsByLatest([...remote, ...local.filter(task => {
      if (remoteIds.has(task.id)) return false
      if (!task.unstarted || !remote.some(row => row.createdAt && row.createdAt > task.updatedAt)) return true
      const owner = novels.find(book => book.id === novelId)?.author?.id
      return !owner || hasComposerDraft(owner + ':' + novelId + ':' + task.id)
    })])
  }
  const pinnedNovels = sortWorkspaceItemsByLatest(novels.filter((item) => item.pinnedAt))
  const pinnedSessions = sortWorkspaceItemsByLatest(sessions.filter((item) => item.pinnedAt))
  const novelTitles = new Map(novels.map(novel => [novel.id, novelTitle(novel)]))
  const recentTasks = sessions
    .filter(session => novelTitles.has(session.novelId))
    .map(toSidebarTask)
    .sort((left, right) => right.lastActiveAt.localeCompare(left.lastActiveAt) || left.id.localeCompare(right.id))
    .slice(0, VISIBLE_RECENT_TASKS)
  const isActiveTask = (task: SidebarTask) => task.novelId === props.currentNovelId && task.id === props.activeTaskId
  const projectHasActiveTask = !collapsedProjects.has(props.currentNovelId) &&
    novelTitles.has(props.currentNovelId) && projectTasks(props.currentNovelId).some(isActiveTask)
  const recentHasActiveTask = recentTasks.some(isActiveTask)
  const timelineGroups = timeline ? groupTimelineTasks(novels.flatMap(novel => projectTasks(novel.id))) : []

  function taskRow(task: SidebarTask, location: 'project' | 'recent' | 'pinned' | 'timeline' = 'project') {
    const active = isActiveTask(task)
    const selected = !assistantActive && active && (location === 'timeline' || (location === 'project' ? projectHasActiveTask : !projectHasActiveTask && (location === 'recent' || !recentHasActiveTask)))
    const signal = sessionSignals[task.id]
    // 正在直播的任务窗口以本地 phase 为唯一真相：run-status 轮询最多滞后 10s，
    // 作者答完选择后不能再残留黄点，必须立即回到转圈
    const livePhase = active && livePhaseSessionId === task.id ? agentPhase : null
    const goalView = livePhase
      ? selectAgentGoalView({ goal: agentGoal, goalSessionId: agentGoalSessionId, sessionId: task.id, runId: agentRunId, phase: livePhase, runGoalId: agentRunGoalId })
      : null
    const awaiting = livePhase
      ? goalView?.goal ? goalView.waiting : livePhase === 'awaiting_approval' || livePhase === 'awaiting_input'
      : signal?.kind === 'attention'
    const spinning = livePhase
      ? goalView?.goal
        ? selectAgentActivityRunActive(goalView, livePhase)
        : livePhase === 'starting' || livePhase === 'running'
      : runningSessionIds.has(task.id)
    // 异常中止持续显示（含当前任务窗口内），直到作者发新提示词或任务恢复运行
    const aborted = signal?.kind === 'failed' || livePhase === 'failed' || livePhase === 'cancelled' && !authorEnded
    // 状态指示器优先级：待作者选择（黄）> 运行中（转圈）> 异常中止（红）> 未读结果（蓝，真实读取后清除）
    const indicator = awaiting
      ? <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
      : spinning
        ? <LoaderCircle className="h-3 w-3 animate-spin text-[var(--text-tertiary)]" aria-hidden="true" />
        : aborted
          ? <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />
          : unreadSessions.has(task.id)
            ? <span className="studio-new-message-dot" aria-hidden="true" />
            : null
    const title = task.title || '新任务'
    const contextTarget = { kind: 'task' as const, id: task.id, novelId: task.novelId, title, pinned: Boolean(task.pinnedAt), temporary: task.temporary }
    return (
      <div
        key={task.novelId + ':' + task.id}
        className={cn('group/task relative', location === 'project' && 'mb-px')}
        onMouseEnter={location === 'timeline' ? undefined : (event) => scheduleTaskCard(event, task)}
        onMouseLeave={hideTaskCard}
      >
        <button
          type="button"
          onClick={() => props.onSelectTask(task.id, task.novelId)}
          onContextMenu={(event) => openContext(event, contextTarget)}
          disabled={props.taskSwitchLocked}
          className={cn(
            sidebarRowClass,
            location === 'timeline' ? 'studio-timeline-task' : 'pl-8', 'disabled:opacity-50',
            selected ? 'bg-[var(--surface-muted)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
          )}
          aria-current={selected ? 'page' : undefined}
          aria-description={!awaiting && !spinning && !aborted && unreadSessions.has(task.id) ? '有未读任务结果' : undefined}
          aria-label={location === 'recent' ? [title, novelTitles.get(task.novelId), '最近任务'].filter(Boolean).join('，') : undefined}
        >
          {location === 'timeline' ? <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2"><span className="min-w-0 flex-1 truncate font-medium">{title}</span>
              <span className="max-w-[40%] shrink-0 truncate text-xs text-[var(--text-tertiary)]">{novelTitles.get(task.novelId)}</span></span>
            {task.preview && <span className="studio-timeline-preview">{task.preview}</span>}
          </span> : <span className="min-w-0 flex-1 truncate">{title}</span>}
          {indicator ? <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{indicator}</span> : null}
          {task.isBranch ? <GitBranch className="h-3 w-3 shrink-0 text-[var(--text-tertiary)]" aria-label="分支任务" /> : null}
          {task.pinnedAt ? <Pin className="h-3 w-3 shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" /> : null}
          {task.temporary ? null : <span className="hidden w-[46px] shrink-0 group-hover/task:block group-focus-within/task:block" aria-hidden="true" />}
        </button>
        {task.temporary ? null : (
          <div className="pointer-events-none absolute right-1 top-0 flex h-full items-center gap-0.5 opacity-0 transition-opacity group-hover/task:pointer-events-auto group-hover/task:opacity-100 group-focus-within/task:pointer-events-auto group-focus-within/task:opacity-100">
            <button
              type="button"
              disabled={busy}
              onClick={() => void togglePin(contextTarget)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--surface-default)] hover:text-[var(--text-primary)] disabled:opacity-40"
              aria-label={task.pinnedAt ? '取消置顶' : '置顶任务'}
              title={task.pinnedAt ? '取消置顶' : '置顶'}
            >
              {task.pinnedAt ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => requestArchive(contextTarget)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--surface-default)] hover:text-[var(--text-primary)] disabled:opacity-40"
              aria-label="归档任务"
              title="归档"
            >
              <Archive className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    )
  }

  function body() {
    return <div className="studio-sidebar-surface relative flex h-full min-h-0 flex-col bg-[var(--app-bg)]">
      <StudioSidebarHeader
        actions={<button type="button" className="studio-task-view-toggle" aria-label="任务视图" aria-pressed={timeline}
          title={timeline ? '按作品查看' : '按时间查看任务'} onClick={() => {
            listScrollTopRef.current = 0
            setTimeline(!timeline)
          }}><ListFilter aria-hidden="true" size={17} /></button>}
        perspective={props.perspective} enabled={props.perspectiveSwitchEnabled}
        onChange={props.onPerspectiveChange} onSearch={() => setSearchOpen(true)} />

      <div data-studio-work-actions="" className="shrink-0 px-2.5">
        <div className="space-y-0.5 pb-3">
          <button type="button" onClick={props.onCreateTask} disabled={props.taskSwitchLocked} className="flex h-[34px] w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[13px] font-medium hover:bg-[var(--surface-muted)] disabled:opacity-45"><PencilLine className="h-4 w-4" /><span className="flex-1">新对话</span><Plus className="h-3.5 w-3.5 text-[var(--text-tertiary)]" /></button>
          <InkEntry />
        </div>
        {!timeline && (
          <div className="flex items-center justify-between px-2.5 pb-1">
            <h2 className="text-[11px] font-medium text-[var(--text-tertiary)]">作品</h2>
            <button
              type="button"
              onClick={props.onCreateNovel}
              disabled={props.switchingNovel}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
              aria-label="新建作品"
              title="新建作品"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      <div key={timeline ? 'timeline' : 'projects'} data-studio-work-list="" ref={restoreListScroll} onScroll={(event) => { listScrollTopRef.current = event.currentTarget.scrollTop; hideTaskCard() }} className="min-h-0 flex-1 overflow-y-auto pt-0.5 px-2.5 pb-3 [scrollbar-width:thin]">
        {timeline ? <div aria-label="按时间查看任务" role="region" className="studio-timeline">
          {timelineGroups.map(group => <section key={group.title} aria-label={group.title}>
            <h2>{group.title}</h2>{group.tasks.map(task => taskRow(task, 'timeline'))}
          </section>)}
          {!timelineGroups.length && <p role="status" className="px-2.5 py-3 text-xs text-[var(--text-tertiary)]">{sessionsQuery.isLoading ? '正在读取任务…' : sessionsQuery.isError ? '任务暂时无法读取' : '暂无创作任务'}</p>}
        </div> : <>
        {pinnedNovels.length || pinnedSessions.length ? <section className="pb-4"><p className="px-2.5 pb-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">置顶</p>{pinnedNovels.map((novel) => <button key={novel.id} type="button" onClick={() => props.onSelectNovel(novel.id)} onContextMenu={(event) => openContext(event, { kind: 'novel', id: novel.id, title: novelTitle(novel), pinned: true })} className={cn(sidebarRowClass, 'text-[var(--text-secondary)]')}><BookOpenText className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">{novelTitle(novel)}</span><Pin className="h-3 w-3" /></button>)}{pinnedSessions.map((session) => taskRow(toSidebarTask(session), 'pinned'))}</section> : null}

        <section aria-label="作品" className="space-y-0.5">
          {props.novelsLoading && novels.length === 0 ? <p className="px-2.5 py-3 text-xs text-[var(--text-tertiary)]">正在读取作品…</p> : novels.map((novel) => {
            const title = novelTitle(novel)
            const tasks = projectTasks(novel.id)
            const blank = !tasks.length && sessionsQuery.isSuccess && canOpenBookDraft(novel)
            const expanded = !collapsedProjects.has(novel.id)
            const showAll = expandedTaskLists.has(novel.id)
            const hiddenCount = tasks.length - VISIBLE_PROJECT_TASKS
            const taskListId = taskListPrefix + '-' + novel.id
            const visibleTasks = tasks.slice(0, VISIBLE_PROJECT_TASKS)
            const activeTask = tasks.find(isActiveTask)
            if (activeTask && !visibleTasks.includes(activeTask)) visibleTasks[VISIBLE_PROJECT_TASKS - 1] = activeTask
            const target = { kind: 'novel' as const, id: novel.id, title, pinned: Boolean(novel.pinnedAt) }
            const menuOpen = Boolean(context?.anchor && context.kind === 'novel' && context.id === novel.id)
            return (
              <div key={novel.id} className="space-y-px">
                <div className="group/novel relative">
                  <button
                    type="button"
                    onClick={() => {
                      if (!tasks.length && !blank) props.onSelectNovel(novel.id)
                      else setCollapsedProjects(current => toggleExpandedId(current, novel.id))
                    }}
                    onContextMenu={(event) => openContext(event, target)}
                    disabled={!tasks.length && !blank && props.taskSwitchLocked}
                    aria-expanded={tasks.length || blank ? expanded : undefined}
                    aria-controls={tasks.length || blank ? taskListId : undefined}
                    className={cn(
                      sidebarRowClass,
                      'font-medium group-hover/novel:pr-[54px] group-focus-within/novel:pr-[54px] disabled:opacity-50',
                      !assistantActive && novel.id === props.currentNovelId ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <BookOpenText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                    {tasks.length || blank ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-[10px] tabular-nums text-[var(--text-tertiary)] group-hover/novel:hidden group-focus-within/novel:hidden" aria-hidden="true">
                        {tasks.length || 1}
                        <ChevronRight className={cn('h-3 w-3 motion-safe:transition-transform', expanded && 'rotate-90')} />
                      </span>
                    ) : null}
                  </button>
                  <div className={cn('absolute right-1 top-0 flex h-full items-center gap-0.5 transition-opacity', !menuOpen && 'pointer-events-none opacity-0 group-hover/novel:pointer-events-auto group-hover/novel:opacity-100 group-focus-within/novel:pointer-events-auto group-focus-within/novel:opacity-100')}>
                    <button
                      type="button"
                      onClick={(event) => toggleContextAt(event.currentTarget, target)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--surface-default)] hover:text-[var(--text-primary)]"
                      aria-label="作品更多操作"
                      aria-expanded={menuOpen}
                      aria-controls={menuOpen ? contextPanelId : undefined}
                      title="更多"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={props.taskSwitchLocked}
                      onClick={() => props.onCreateTaskInNovel(novel.id)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--surface-default)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      aria-label="在该作品新建任务"
                      title="新建任务"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {tasks.length || blank ? (
                  <TaskDisclosure id={taskListId} label={title + '的任务'} open={expanded}>
                    {blank && <button type="button" aria-label={title + '的新对话'} disabled={props.taskSwitchLocked}
                      onClick={() => props.onSelectNovel(novel.id)}
                      className={cn(sidebarRowClass, 'pl-8 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] disabled:opacity-50')}>
                      新对话
                    </button>}
                    {tasks.map((task, index) => hiddenCount <= 0 || index < VISIBLE_PROJECT_TASKS - 1 ? taskRow(task) : (
                      <TaskDisclosure key={task.id} open={showAll || visibleTasks.includes(task)}>
                        {taskRow(task)}
                      </TaskDisclosure>
                    ))}
                    {hiddenCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => setExpandedTaskLists(current => toggleExpandedId(current, novel.id))}
                        aria-expanded={showAll}
                        className={cn(sidebarRowClass, 'text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}
                      >
                        <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 motion-safe:transition-transform', showAll && 'rotate-90')} aria-hidden="true" />
                        <span>{showAll ? '收起多余任务' : '展开显示'}</span>
                        {showAll ? null : <span className="text-[10px] tabular-nums">{hiddenCount} 条</span>}
                      </button>
                    ) : null}
                  </TaskDisclosure>
                ) : null}
              </div>
            )
          })}
        </section>

        {recentTasks.length ? (
          <section aria-label="最近任务" className="mt-4 space-y-px">
            <h2 className="px-2.5 pb-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">最近任务</h2>
            {recentTasks.map(task => taskRow(task, 'recent'))}
          </section>
        ) : null}
        </>}
      </div>

      <div className="relative shrink-0" data-studio-region="sidebar-notices">
      </div>
    </div>
  }


  // 右键菜单与「更多」卡片共用同一套条目样式，避免两处菜单视觉漂移
  const menuItem = 'flex h-9 w-full items-center gap-2 rounded-[8px] px-2 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-muted)] disabled:opacity-40'
  const menuDivider = 'mx-1 my-1 border-t border-[var(--border-subtle)]'
  const publishLabel = props.currentNovelStatus === 'published' ? '更新发布' : '发布'
  const novelCompleted = props.currentNovelStatus === 'completed'
  const taskCardNovel = taskCard ? novels.find((item) => item.id === taskCard.task.novelId) : undefined
  const dangerCopy = danger && danger.kind !== 'deleteNovel'
    ? danger.kind === 'deleteTask'
      ? { title: '要删除聊天吗？', description: `将删除聊天「${danger.title}」的对话、工具调用及产物记录，已写入作品的正文不会改变。`, bullets: undefined, confirmLabel: '删除', tone: 'danger' as const }
      : { title: '创建任务分支', description: `将复制一份「${danger.title}」的副本（标题带角标区分），完整带上现有对话上下文，在分支里接着聊不会影响原任务。`, bullets: ['原任务的对话与已写入内容保持不变', '分支里的新对话不会回流到原任务'], confirmLabel: '创建分支', tone: 'default' as const }
    : null

  const archiveCopy = archiveTarget ? archiveTarget.kind === 'novel'
    ? { title: '归档作品', description: `将归档《${archiveTarget.title}》。归档后作品会从创作区列表收起，可随时恢复。`, bullets: ['作品内容、章节与任务对话都会完整保留', '归档后可在左侧栏「更多 → 归档内容」中找到它', '恢复后会重新出现在创作区项目列表'], confirmLabel: '确认归档' }
    : { title: '归档任务', description: `将归档任务「${archiveTarget.title}」。归档后它会从任务列表收起，可随时恢复。`, bullets: ['任务不会被删除，对话记录与已写入作品的正文保留', '归档后可在左侧栏「更多 → 归档内容」中找到它', '恢复后会重新出现在所属作品的任务列表'], confirmLabel: '确认归档' }
    : null

  const foundSessions = searchText.trim() ? (searchQuery.data?.items ?? []).filter(
    session => session.status !== 'archived' && !archivedNovelIds.has(session.novelId),
  ) : sessions.slice(0, 10)
  const needle = searchText.trim().toLocaleLowerCase()
  const foundNovels = novels.filter((item) => !needle || novelTitle(item).toLocaleLowerCase().includes(needle))

  return <>
    <aside data-sidebar-folding={foldingSidebar} data-sidebar-peek={peek || undefined}
      onPointerEnter={cancelPeekTimer} onPointerLeave={schedulePeekClose} onTransitionEnd={event => {
      if (event.target === event.currentTarget && event.propertyName === 'width') setFoldingSidebar(false)
    }} ref={resizeRootRef} onPointerMove={resize} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize} className={cn('studio-resizable-panel relative z-30 h-full min-h-0 shrink-0 overflow-visible border-r bg-[var(--app-bg)]', props.open ? 'border-[var(--border-subtle)]' : 'border-transparent')} style={{ width: props.open ? width : 0 }} data-workspace-sidebar={props.open ? 'open' : 'collapsed'}>
      {/* One fixed-width surface slides with the moving edge. Keeping it mounted
          prevents text reflow, lost scroll position and a second tree at rest. */}
      {/* Keep the hover bridge and card outside the flex sizing path. */}
      <div className={cn('absolute inset-0', foldingSidebar && 'overflow-clip', floating && 'studio-sidebar-float', peekState === 'dismissed' && 'studio-sidebar-dismissed')}
        style={floating ? { width: width + 10 } : undefined}
        aria-hidden={!visible} {...studioInert(!visible)}>
        <div className="absolute inset-y-0 right-0" style={{ width }}>
          {body()}
        </div>
      </div>
      {!props.open && <div aria-hidden="true" className="absolute bottom-0 left-0 top-0 z-50 w-3 cursor-col-resize touch-none" onPointerDown={beginResize} />}
      {/* Leave the path to the title-bar toggle and the full resize handle
          independent of the narrow hover target. */}
      {floating && <div aria-hidden="true" data-sidebar-peek-trigger=""
        className="absolute left-0 bottom-3 z-[61] w-2 cursor-col-resize touch-none"
        style={{ top: 'var(--work-chat-header-height, 3.25rem)' }}
        onPointerEnter={schedulePeek} onPointerLeave={cancelPeekTimer}
        onPointerDown={beginResize} onPointerCancel={cancelPeekTimer} />}
      <div role="separator" aria-label="调整左侧栏宽度" aria-orientation="vertical" aria-valuenow={props.open ? width : 0} aria-valuemin={0} aria-valuemax={MAX_WIDTH} tabIndex={0} onPointerDown={beginResize} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); if (!props.open) { if (event.key === 'ArrowRight') props.onOpenChange(true) } else if (width <= MIN_WIDTH && event.key === 'ArrowLeft') props.onOpenChange(false); else setWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width + (event.key === 'ArrowRight' ? 24 : -24)))) } }} className="absolute inset-y-0 -right-2 z-[60] w-4 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 hover:after:bg-[var(--border-strong)] focus-visible:after:bg-[var(--border-strong)]" /></aside>

    <StudioPresence kind="dialog">{searchOpen ? <div className="fixed inset-0 z-[180] flex items-start justify-center bg-black/25 px-4 pt-[10vh] backdrop-blur-[2px]" onMouseDown={() => setSearchOpen(false)}><section data-studio-motion-panel role="dialog" aria-modal="true" aria-label="搜索作品、任务与聊天记录" onMouseDown={(event) => event.stopPropagation()} className="w-full max-w-2xl overflow-hidden rounded-[18px] border border-[var(--border-subtle)] studio-popover-glass shadow-[0_28px_90px_rgba(15,23,42,.24)]"><div className="flex h-14 items-center gap-3 border-b border-[var(--border-subtle)] px-4"><Search className="h-4 w-4 text-[var(--text-tertiary)]" /><input autoFocus value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="搜索作品、任务或聊天记录" className="min-w-0 flex-1 bg-transparent text-sm outline-none" /><kbd className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-tertiary)]">Esc</kbd></div><div className="max-h-[62vh] overflow-y-auto p-2"><p className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[.12em] text-[var(--text-tertiary)]">作品</p>{foundNovels.map((item) => <button key={item.id} type="button" onClick={() => { props.onSelectNovel(item.id); setSearchOpen(false) }} className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs hover:bg-[var(--surface-muted)]"><BookOpenText className="h-4 w-4 text-[var(--text-tertiary)]" /><span className="flex-1 truncate">{novelTitle(item)}</span><span className="text-[10px] text-[var(--text-tertiary)]">作品</span></button>)}<p className="mt-2 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[.12em] text-[var(--text-tertiary)]">任务与聊天记录</p>{foundSessions.map((session) => <button key={session.id} type="button" onClick={() => { props.onSelectTask(session.id, session.novelId); setSearchOpen(false) }} className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs hover:bg-[var(--surface-muted)]"><Clock3 className="h-4 w-4 text-[var(--text-tertiary)]" /><span className="min-w-0 flex-1 truncate">{session.title}</span><span className="max-w-36 truncate text-[10px] text-[var(--text-tertiary)]">{session.novelTitle ?? '任务'}</span></button>)}{needle && !foundNovels.length && !foundSessions.length ? <p className="px-3 py-10 text-center text-xs text-[var(--text-tertiary)]">没有找到相关作品、任务或聊天记录</p> : null}</div></section></div> : null}</StudioPresence>

    <StudioPresence kind="menu">{context ? <div
      ref={contextPanelRef}
      id={contextPanelId}
      role="group"
      aria-label={context.title + '的操作'}
      className="studio-popover-glass fixed z-[190] max-h-[calc(100dvh-24px)] w-48 overflow-y-auto rounded-[12px] border border-[var(--border-subtle)] p-1 shadow-2xl"
      style={{ left: Math.min(context.x, window.innerWidth - 208), top: Math.max(12, Math.min(context.y, window.innerHeight - (context.kind === 'novel' ? 424 : 304))) }}
    >
      {context.kind === 'novel' ? <>
        <button type="button" disabled={props.taskSwitchLocked} onClick={() => { const novelId = context.id; setContext(null); props.onSelectNovel(novelId) }} className={menuItem}>
          <BookOpenText className="h-3.5 w-3.5" />进入作品
        </button>
        <button type="button" disabled={props.taskSwitchLocked} onClick={() => { const novelId = context.id; setContext(null); props.onCreateTaskInNovel(novelId) }} className={menuItem}>
          <PencilLine className="h-3.5 w-3.5" />新建对话
        </button>
        <div className={menuDivider} />
      </> : null}
      <button type="button" disabled={busy || ('temporary' in context && context.temporary)} onClick={() => void togglePin(context)} className={menuItem}>{context.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}{context.pinned ? '取消置顶' : '置顶'}</button>
      <button type="button" disabled={busy} onClick={() => beginRename(context)} className={menuItem}><PencilLine className="h-3.5 w-3.5" />重命名</button>
      {context.kind === 'task' ? <>
        <button type="button" disabled={context.temporary} className={menuItem} title={context.temporary ? UNSAVED_TASK_ID_HINT : COPY_TASK_ID_LABEL} onClick={() => {
          setContext(null)
          void copyStudioTaskId(context.id, toast)
        }}><Copy aria-hidden="true" className="h-3.5 w-3.5" />{COPY_TASK_ID_LABEL}</button>
        <button type="button" disabled={busy || context.temporary} onClick={() => { const target = { kind: 'forkTask' as const, id: context.id, title: context.title }; setContext(null); setDanger(target) }} className={menuItem} title={context.temporary ? '新对话还没有可复制的上下文' : '复制成同名分支任务'}><GitBranch className="h-3.5 w-3.5" />创建分支</button>
      </> : null}
      {context.kind === 'novel' && context.id === props.currentNovelId ? <><div className={menuDivider} />{props.onOpenNovelMeta ? <button type="button" onClick={() => { setContext(null); props.onOpenNovelMeta?.() }} className={menuItem}><BookOpen className="h-3.5 w-3.5" aria-hidden="true" />作品设置</button> : null}{props.onPublishNovel ? <button type="button" onClick={() => { setContext(null); props.onPublishNovel?.() }} className={menuItem}><Upload className="h-3.5 w-3.5" />{publishLabel}</button> : null}{props.onToggleNovelCompletion && props.currentNovelStatus ? <button type="button" onClick={() => { setContext(null); props.onToggleNovelCompletion?.() }} className={menuItem}>{novelCompleted ? <RotateCcw className="h-3.5 w-3.5" /> : <Flag className="h-3.5 w-3.5" />}{novelCompleted ? '继续连载' : '完结作品'}</button> : null}<ImportDestinationMenu key={context.id} className={menuItem} onChoose={destination => { contextTriggerRef.current?.focus(); setContext(null); props.onImportNovel(destination) }} />{props.onExportNovel ? <button type="button" onClick={() => { setContext(null); props.onExportNovel?.() }} className={menuItem}><FolderDown className="h-3.5 w-3.5" />一键导出</button> : null}</> : null}
      <div className={menuDivider} />
      <button type="button" disabled={busy || ('temporary' in context && context.temporary)} onClick={() => requestArchive(context)} className={cn(menuItem, 'text-amber-700')}><Archive className="h-3.5 w-3.5" />归档</button>
      {context.kind === 'novel'
        ? <button type="button" disabled={busy} onClick={() => requestDeleteNovel({ id: context.id, title: context.title })} className={cn(menuItem, 'text-rose-600')}><Trash2 className="h-3.5 w-3.5" />删除作品</button>
        : <button type="button" disabled={busy} onClick={() => { const target = { kind: 'deleteTask' as const, id: context.id, title: context.title, temporary: context.temporary }; setContext(null); setDanger(target) }} className={cn(menuItem, 'text-rose-600')}><Trash2 className="h-3.5 w-3.5" />删除任务</button>}
    </div> : null}</StudioPresence>

    {/* 任务悬停信息卡片：列表容器有纵向滚动会裁切绝对定位元素，改用 fixed 按行坐标渲染 */}
    <StudioPresence kind="menu">{taskCard ? <div className="pointer-events-none fixed z-[150] w-64 rounded-[14px] border border-[var(--border-subtle)] studio-popover-glass p-3 shadow-[0_18px_50px_rgba(15,23,42,.18)]" style={{ left: Math.min(taskCard.x, window.innerWidth - 272), top: Math.max(12, Math.min(taskCard.y, window.innerHeight - 172)) }}>
      <div className="flex items-start gap-2"><p className="line-clamp-2 min-w-0 flex-1 text-xs font-semibold leading-5 text-[var(--text-primary)]">{taskCard.task.title || '新任务'}</p><span className="shrink-0 pt-0.5 text-[10px] text-[var(--text-tertiary)]">{taskCard.task.temporary ? '未开始' : formatTaskRelativeTime(taskCard.task.lastActiveAt)}</span></div>
      <div className="mt-2.5 space-y-1 text-[10px]">{[
        { label: '所属作品', value: taskCardNovel ? novelTitle(taskCardNovel) : '—' },
        { label: '任务类型', value: taskCard.task.temporary ? '未保存的新对话' : taskCard.task.isBranch ? '分支副本' : '普通任务' },
        { label: '创建时间', value: taskCard.task.createdAt ? new Date(taskCard.task.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—' },
      ].map((row) => <div key={row.label} className="flex items-center gap-2"><span className="w-14 shrink-0 text-[var(--text-tertiary)]">{row.label}</span><span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{row.value}</span></div>)}</div>
      <p className="mt-2.5 border-t border-[var(--border-subtle)] pt-2 text-[10px] leading-4 text-[var(--text-tertiary)]">右键可复制任务 ID、创建分支或删除任务</p>
    </div> : null}</StudioPresence>

    <NovelDeleteConfirmDialog novelTitle={danger?.kind === 'deleteNovel' ? danger.title : null} busy={busy} onConfirm={() => void runDangerAction()} onCancel={() => setDanger(null)} />
    <DangerConfirmDialog open={Boolean(dangerCopy)} title={dangerCopy?.title ?? ''} description={dangerCopy?.description ?? ''} bullets={dangerCopy?.bullets} confirmLabel={dangerCopy?.confirmLabel} tone={dangerCopy?.tone} busy={busy} onConfirm={() => void runDangerAction()} onCancel={() => setDanger(null)} />
    <DangerConfirmDialog open={Boolean(archiveCopy)} title={archiveCopy?.title ?? ''} description={archiveCopy?.description ?? ''} bullets={archiveCopy?.bullets} confirmLabel={archiveCopy?.confirmLabel} tone="default" busy={busy} onConfirm={() => void runArchive()} onCancel={() => setArchiveTarget(null)} />
    <StudioPresence kind="dialog">{rename ? <div className="fixed inset-0 z-[195] flex items-center justify-center bg-black/25 p-4" onMouseDown={() => setRename(null)}><form data-studio-motion-panel onSubmit={(event) => { event.preventDefault(); void commitRename() }} onMouseDown={(event) => event.stopPropagation()} className="w-full max-w-md rounded-[16px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5 shadow-2xl"><h2 className="text-sm font-semibold">重命名{rename.kind === 'novel' ? '作品' : '任务'}</h2><input autoFocus value={renameValue} onChange={(event) => setRenameValue(event.target.value)} maxLength={160} className="mt-4 h-10 w-full rounded-[9px] border border-[var(--border-subtle)] bg-transparent px-3 text-sm outline-none focus:border-[var(--border-strong)]" /><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setRename(null)} className="h-9 rounded-[9px] px-3 text-xs hover:bg-[var(--surface-muted)]">取消</button><button type="submit" disabled={busy || !renameValue.trim()} className="h-9 rounded-[9px] bg-[var(--surface-contrast)] px-4 text-xs font-medium text-[var(--text-contrast)] disabled:opacity-45">保存</button></div></form></div> : null}</StudioPresence>
  </>
}
