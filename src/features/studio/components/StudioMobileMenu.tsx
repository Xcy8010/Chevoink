import { isStudioPocketViewport } from '@/lib/handheld'
import { useAccountField } from '@/app/navigation-type'
import { Search as PhoneSearch, X as PhoneX } from 'lucide-react'
import ImportDestinationMenu, { type ImportDestination } from './ImportDestinationMenu'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen, History, MessageSquareText, MoreHorizontal, Pin, Plus, type LucideIcon } from 'lucide-react'
import type { AgentSession, Novel } from '../../../../shared/contracts/index.js'
import { cn } from '@/lib/utils'
import { canOpenBookDraft } from '@/features/ink-assistant/ink-studio-titles'
import { fetchAgentSessions, searchAgentSessions } from '../agent/agentApi'
import StudioMobileConversationActions, { type MobileConversationChange } from './StudioMobileConversationActions'
import StudioMobileSheet from './StudioMobileSheet'
import { resolveNovelTitleState } from '../lib/agent-session.js'

type Action = { key: string; label: string; icon: LucideIcon; action: () => void; danger?: boolean; disabled?: boolean; sectionLabel?: string }
type Props = {
  currentNovel: Novel
  novels: Novel[]
  loading: boolean
  busy: boolean
  view: string
  actions: Action[]
  search: string
  viewerId: string
  recentSessions: AgentSession[]
  onClose: () => void
  onSelectNovel: (id: string) => void
  onSelectNovelAction: (id: string, action: string, destination?: ImportDestination) => void
  onSelectSession: (session: AgentSession) => void
  onSessionChange: (change: MobileConversationChange) => void
  onCreateNovel: () => void
  activeSessionId?: string | null
  onCreateSessionInNovel?: (novelId: string) => void
}

const match = (value: string, query: string) => value.toLocaleLowerCase().includes(query)
const bookTitle = (novel: Novel) => novel.displayTitle?.trim() || novel.title || '未命名作品'
const rowClass = 'flex min-h-12 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[15px] hover:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)]'
const sortConversations = (a: AgentSession, b: AgentSession) => Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt)) || (b.lastRunAt ?? b.updatedAt ?? '').localeCompare(a.lastRunAt ?? a.updatedAt ?? '')
const bookPreviewCount = 3

type ConversationTarget = { session: AgentSession; trigger: HTMLButtonElement }

function ConversationRow({ item, onSelect, onActions, active = false, nested = false }: {
  item: AgentSession
  onSelect: (item: AgentSession) => void
  onActions?: (target: ConversationTarget) => void
  active?: boolean
  nested?: boolean
}) {
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null)
  const suppressClick = useRef(false)
  function clearHold() {
    if (hold.current) window.clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => () => {
    if (hold.current) window.clearTimeout(hold.current.timer)
  }, [])
  function showActions(trigger: HTMLButtonElement) {
    clearHold()
    suppressClick.current = true
    onActions?.({ session: item, trigger })
  }
  return <div className={cn('flex min-w-0 items-center rounded-lg', active && 'bg-[color-mix(in_srgb,var(--surface-muted)_45%,transparent)]')}><button
    type="button"
    aria-haspopup={onActions ? 'dialog' : undefined}
    aria-current={active ? 'page' : undefined}
    className={cn(rowClass, 'min-w-0 flex-1', nested && 'gap-2 px-2 text-[13px]', onActions && 'touch-pan-y select-none')}
    onClick={event => {
      if (suppressClick.current && event.detail > 0) { suppressClick.current = false; return }
      if (item.status === 'archived' && onActions) { showActions(event.currentTarget); return }
      onSelect(item)
    }}
    onPointerDown={event => {
      if (!onActions || event.button !== 0 || event.isPrimary === false) return
      clearHold()
      suppressClick.current = false
      const trigger = event.currentTarget
      hold.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(() => showActions(trigger), 500) }
    }}
    onPointerMove={event => {
      const start = hold.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) clearHold()
    }}
    onPointerUp={clearHold}
    onPointerCancel={clearHold}
    onPointerLeave={clearHold}
    onContextMenu={event => {
      if (!onActions) return
      event.preventDefault()
      showActions(event.currentTarget)
    }}
    onKeyDown={event => {
      if (!onActions || (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey))) return
      event.preventDefault()
      showActions(event.currentTarget)
    }}
  >
    <span className={cn('grid shrink-0 place-items-center', nested ? 'h-5 w-5' : 'h-8 w-8 rounded-full bg-[var(--surface-muted)]')}>
      <MessageSquareText aria-hidden="true" className="h-[17px] w-[17px]" />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate">{item.title}</span>
      {!nested && item.novelTitle && <span className="block truncate text-xs text-[var(--text-secondary)]">{item.novelTitle}</span>}
    </span>
    {item.pinnedAt && <Pin aria-label="已置顶" className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />}
  </button>{onActions && <button type="button" aria-label={`对话操作：${item.title}`} aria-haspopup="dialog" onClick={event => onActions({ session: item, trigger: event.currentTarget })} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)]"><MoreHorizontal aria-hidden="true" className="h-4 w-4" /></button>}</div>
}

function ConversationRows({ items, onSelect, onActions, activeSessionId, nested }: {
  items: AgentSession[]
  onSelect: (item: AgentSession) => void
  onActions?: (target: ConversationTarget) => void
  activeSessionId?: string | null
  nested?: boolean
}) {
  return items.map(item => <ConversationRow key={item.id} item={item} onSelect={onSelect} onActions={onActions} active={item.id === activeSessionId} nested={nested} />)
}

function ConversationHistory({ novel, viewerId, archivedNovelIds, activeSessionId, onBack, onSelect, onActions }: {
  novel: Novel | null; viewerId: string; archivedNovelIds: Set<string>; activeSessionId?: string | null
  onBack: () => void; onSelect: (session: AgentSession) => void; onActions: (target: ConversationTarget) => void
}) {
  const [query, setQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(20)
  const [archived, setArchived] = useState(false)
  const sessions = useQuery({ queryKey: ['agent', 'sessions', 'mobile-history', viewerId, novel?.id, archived], queryFn: () => fetchAgentSessions(novel?.id, { includeArchived: archived }), staleTime: 10_000 })
  const items = (sessions.data?.items ?? []).filter(item => item.userId === viewerId && !archivedNovelIds.has(item.novelId) && (archived ? item.status === 'archived' : item.status !== 'archived') && match(item.title, query.toLocaleLowerCase()))
  const field=useRef<HTMLInputElement>(null)
  if (novel && isStudioPocketViewport()) {
    const update=(str:string)=>{setQuery(str);setVisibleCount(20)}
    const title=bookTitle(novel)
    return <section className="ink-book-browser" aria-label={title+'的对话'}>
      <div className="ink-book-bar">
        <button type="button" aria-label="返回作品列表" onClick={onBack}><ChevronLeft size={24} /></button>
        <h3 title={title}>{title}</h3>
      </div>
      <label className="ink-book-filter">
        <PhoneSearch size={19}/>
        <input ref={field} type="search" aria-label="筛选历史对话" placeholder="搜索此作品的对话" autoComplete="off" value={query}
          onChange={e=>update(e.target.value)}
          onKeyDown={e=>{if(e.key==='Escape'&&query){e.preventDefault();e.stopPropagation();update('')}}}/>
        {query&&<button type="button" aria-label="清空筛选" onPointerDown={e=>e.preventDefault()} onClick={()=>{update('');field.current?.focus()}}><PhoneX size={17}/></button>}
      </label>
      <div aria-label="对话分类" role="group" className="ink-book-tabs" data-archive={archived||undefined}>
        {[false,true].map(value=><button key={String(value)} type="button" aria-pressed={archived===value} onClick={()=>{setArchived(value);setVisibleCount(20)}}>{value?'已归档':'对话'}</button>)}
      </div>
      <div key={String(archived)} className="ink-book-chats">
        {sessions.isPending?<p role="status">正在加载对话…</p>:sessions.isError?
          <button type="button" onClick={()=>void sessions.refetch()}>加载失败，点击重试</button>:
          <><ConversationRows nested items={items.slice(0,visibleCount)} onSelect={onSelect} onActions={onActions} activeSessionId={activeSessionId}/>
          {!items.length&&<p role="status">{query?'没有匹配的对话':archived?'还没有已归档的对话':'还没有对话'}</p>}
          {items.length>visibleCount&&<button type="button" onClick={()=>setVisibleCount(n=>n+20)}>显示更多对话</button>}</>}
      </div>
    </section>
  }

  return <div className="px-3 pb-4"><div className="flex min-h-12 items-center gap-2"><button type="button" className="inline-flex h-11 w-11 items-center justify-center rounded-lg" aria-label="返回作品列表" onClick={onBack}><ChevronLeft className="h-5 w-5" /></button><h3 className="min-w-0 truncate text-sm font-medium">{novel ? `${bookTitle(novel)}的对话` : '全部历史对话'}</h3></div>
    <input aria-label="筛选历史对话" placeholder="筛选对话名称" value={query} onChange={event => { setQuery(event.target.value); setVisibleCount(20) }} className="mb-2 h-11 w-full rounded-lg bg-[var(--surface-muted)] px-3 text-sm outline-none" />
    <div className="mb-2 flex gap-2 border-b border-[var(--border-subtle)]">{[false, true].map(value => <button key={String(value)} type="button" aria-pressed={archived === value} className={cn('min-h-11 px-3 text-xs', archived === value ? 'border-b-2 border-[var(--text-primary)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]')} onClick={() => { setArchived(value); setVisibleCount(20) }}>{value ? '已归档' : '对话'}</button>)}</div>
    {sessions.isPending ? <p role="status" className="px-3 py-5 text-xs text-[var(--text-secondary)]">正在加载对话…</p> : sessions.isError ? <button type="button" className={rowClass} onClick={() => { void sessions.refetch() }}>加载失败，点击重试</button> : <><ConversationRows items={items.slice(0, visibleCount)} onSelect={onSelect} onActions={onActions} activeSessionId={activeSessionId} />{!items.length && <p className="px-3 py-5 text-xs text-[var(--text-secondary)]">暂无对话</p>}{items.length > visibleCount && <button type="button" className={rowClass} onClick={() => setVisibleCount(current => current + 20)}>显示更多对话</button>}</>}
  </div>
}

function BookConversations({ novelId, viewerId, recent, activeSessionId, showAll, onToggleAll, onSelect, onActions, openDraft }: {
  novelId: string; viewerId: string; recent: AgentSession[]; activeSessionId?: string | null; showAll: boolean
  openDraft?: () => void
  onToggleAll: () => void; onSelect: (session: AgentSession) => void; onActions: (target: ConversationTarget) => void
}) {
  // A short global list may omit older conversations from this particular work.
  const loadWorkSessions = Boolean(viewerId) && (showAll || recent.length <= bookPreviewCount)
  const sessions = useQuery({
    queryKey: ['agent', 'sessions', 'mobile-history', viewerId, novelId, false],
    queryFn: () => fetchAgentSessions(novelId, { includeArchived: false }),
    enabled: loadWorkSessions,
    staleTime: 10_000,
  })
  const items = loadWorkSessions && sessions.data
    ? sessions.data.items.filter(item => item.userId === viewerId && item.novelId === novelId && item.status !== 'archived').sort(sortConversations)
    : recent
  const hasMore = items.length > bookPreviewCount
  const visible = showAll ? items : items.slice(0, bookPreviewCount)
  const active = items.find(item => item.id === activeSessionId)
  if (!showAll && hasMore && active && !visible.includes(active)) {
    visible[bookPreviewCount - 1] = active
  }
  return <>
    <ConversationRows items={visible} nested onSelect={onSelect} onActions={onActions} activeSessionId={activeSessionId} />
    {loadWorkSessions && sessions.isPending && (showAll || !items.length) && <p role="status" className="px-2 py-3 text-xs text-[var(--text-tertiary)]">正在加载对话…</p>}
    {loadWorkSessions && sessions.isError && <button type="button" className={rowClass} onClick={() => { void sessions.refetch() }}>加载失败，点击重试</button>}
    {!items.length && (!loadWorkSessions || sessions.isSuccess) && (openDraft
      ? <button type="button" className={rowClass} onClick={openDraft}>新对话</button>
      : <p className="px-2 py-3 text-xs text-[var(--text-tertiary)]">暂无对话</p>)}
    {hasMore && <button type="button" aria-expanded={showAll} onClick={onToggleAll} className="flex min-h-11 w-full items-center gap-1 rounded-lg px-2 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]">
      {showAll ? '收起全部对话' : '展开全部对话'}
      <ChevronDown aria-hidden="true" className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', showAll && 'rotate-180')} />
    </button>}
  </>
}

function MobileSearchResults({ search, viewerId, books, archivedNovelIds, actions, actionRow, onNovel, onSession }: {
  search: string
  viewerId: string
  books: Novel[]
  archivedNovelIds: Set<string>
  actions: Action[]
  actionRow: (action: Action) => ReactNode
  onNovel: (id: string) => void
  onSession: (session: AgentSession) => void
}) {
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const ready = debounced === search && Boolean(viewerId)
  const query = useQuery({
    queryKey: ['agent', 'sessions', 'studio-mobile-search', viewerId, debounced],
    queryFn: ({ signal }) => searchAgentSessions(debounced, signal),
    enabled: ready,
    staleTime: 10_000,
    gcTime: 60_000,
  })
  const keyword = search.toLocaleLowerCase()
  const foundBooks = books.filter(book => match(bookTitle(book), keyword) || match(book.title, keyword))
  const foundActions = actions.filter(action => match(action.label, keyword) || match(action.sectionLabel ?? '', keyword))
  const foundSessions = ready ? (query.data?.items ?? []).filter(item => item.userId === viewerId && item.status !== 'archived' && !archivedNovelIds.has(item.novelId)) : []
  const pending = Boolean(viewerId) && (!ready || query.isPending)
  return <div className="space-y-3 px-3 pb-4">
    {foundBooks.length > 0 && <section aria-label="匹配作品">
      <h3 className="px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">作品</h3>
      {foundBooks.map(book => <button key={book.id} type="button" className={rowClass} onClick={() => onNovel(book.id)}>
        <Folder aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 truncate">{bookTitle(book)}</span>
      </button>)}
    </section>}
    {foundActions.length > 0 && <section aria-label="匹配功能">
      <h3 className="px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">功能</h3>
      {foundActions.map(action => actionRow(action))}
    </section>}
    {foundSessions.length > 0 && <section aria-label="匹配对话">
      <h3 className="px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">对话</h3>
      <ConversationRows items={foundSessions} onSelect={onSession} />
    </section>}
    {pending && <p role="status" className="px-3 py-3 text-xs text-[var(--text-secondary)]">正在搜索对话…</p>}
    {ready && query.isError && <button type="button" className={rowClass} onClick={() => { void query.refetch() }}>对话搜索失败，点击重试</button>}
    {!pending && !query.isError && !foundBooks.length && !foundActions.length && !foundSessions.length
      && <p className="px-3 py-8 text-center text-sm text-[var(--text-secondary)]">没有找到相关作品、对话或功能</p>}
  </div>
}

function Section({ title, children, initialOpen = false }: { title: string; children: ReactNode; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen)
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="studio-mobile-section">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-xs font-medium text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden="true" className="studio-mobile-section-chevron h-3.5 w-3.5 transition-transform motion-reduce:transition-none" />{title}
    </summary>
    <div className="studio-mobile-section-body space-y-0.5 pb-2">{children}</div>
  </details>
}

const navigationKeys = ['assistant', 'editor', 'chapters', 'create-chapter']
const novelGroups = [
  { title: '创作资料', keys: ['meta', 'cover', 'memory', 'context', 'skills'], open: true },
  { title: '作品操作', keys: ['publish', 'completion', 'detail', 'import', 'export', 'preview', 'delete-novel'] },
] as const
const studioGroup = { title: '创作区', keys: ['studio-settings', 'feedback-suggestion', 'feedback-bug', 'exit'] } as const
const knownActions = new Set([...navigationKeys, ...novelGroups.flatMap(group => [...group.keys]), ...studioGroup.keys])

function novelActionLabel(action: Action, novel: Novel) {
  if (action.key === 'meta') return resolveNovelTitleState(novel).missing ? '去命名作品' : '作品设置'
  if (action.key === 'publish') return novel.status === 'published' ? '更新发布' : '发布作品'
  if (action.key === 'completion') return novel.status === 'completed' ? '继续连载' : '完结作品'
  return action.label
}

/** Presentation only: selection and every operation retain the workspace's existing handlers. */
export default function StudioMobileMenu({ currentNovel, novels, loading, busy, view, actions, search, viewerId, recentSessions, onClose, onSelectNovel, onSelectNovelAction, onSelectSession, onSessionChange, onCreateNovel, activeSessionId, onCreateSessionInNovel }: Props) {
  const [directory,setDirectory]=useAccountField<'talk'|'books'>('directory', 'talk')
  const switchRef=useRef<HTMLDetailsElement>(null)
  const [expandedBooks, setExpandedBooks] = useState(() => new Set([currentNovel.id]))
  const [conversationTarget, setConversationTarget] = useState<ConversationTarget | null>(null)
  const [novelTarget, setNovelTarget] = useState<{ novel: Novel; trigger: HTMLButtonElement } | null>(null)
  const [historyTarget, setHistoryTarget] = useState<{ novel: Novel | null } | null>(null)
  const [allConversationsBooks, setAllConversationsBooks] = useState(() => new Set<string>())
  useEffect(() => { setExpandedBooks(previous => new Set([...previous, currentNovel.id])) }, [currentNovel.id])
  const knownBooks = novels.some(novel => novel.id === currentNovel.id) ? novels : [currentNovel, ...novels]
  const books = knownBooks.filter(novel => novel.status !== 'archived')
  const archivedNovelIds = new Set(knownBooks.filter(novel => novel.status === 'archived').map(novel => novel.id))
  const toggleBook = (id: string) => setExpandedBooks(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const actionRow = ({ key, label, icon: Icon, action, danger, disabled }: Action, dismiss?: (afterClose: () => void) => void, active = view === key, novelId = currentNovel.id) =>
    key === 'import' ? <ImportDestinationMenu key={key} disabled={disabled}
      className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--surface-muted)] disabled:opacity-45"
      onChoose={destination => {
        onSelectNovelAction(novelId, key, destination)
        if (dismiss) dismiss(onClose)
        else onClose()
      }} /> : <button key={key} type="button" disabled={disabled} aria-current={active ? 'page' : undefined} onClick={() => { const run = () => { onClose(); action() }; if (dismiss) dismiss(run); else run() }} className={cn('flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[13px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] motion-reduce:transition-none disabled:opacity-45', active && 'bg-[var(--surface-muted)] font-medium', danger ? 'text-[var(--color-error)]' : 'text-[var(--text-primary)]', 'hover:bg-[var(--surface-muted)] active:bg-[var(--surface-muted)]')}><Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" /><span className="min-w-0 break-words">{label}</span></button>
  const renderGroup = (group: typeof novelGroups[number] | typeof studioGroup, dismiss?: (afterClose: () => void) => void, novel?: Novel) => <Section key={group.title} title={group.title} initialOpen={'open' in group && group.open}>
    {actions.filter(action => (group.keys as readonly string[]).includes(action.key)).map(action => {
      if (!novel) return actionRow(action, dismiss)
      const current = novel.id === currentNovel.id
      return actionRow({
        ...action,
        label: current ? action.label : novelActionLabel(action, novel),
        disabled: current && action.disabled,
        action: () => onSelectNovelAction(novel.id, action.key),
      }, dismiss, current && view === action.key, novel.id)
    })}
  </Section>
  const selectNovel = (id: string) => { onClose(); onSelectNovel(id) }
  const selectSession = (session: AgentSession) => { onClose(); onSelectSession(session) }
  const ownedSessions = recentSessions.filter(item => item.userId === viewerId && item.status !== 'archived' && !archivedNovelIds.has(item.novelId))
  const recent = ownedSessions.filter(item => item.lastRunAt).sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? '') || a.id.localeCompare(b.id)).slice(0, 6)
  const selectBookConversation = (id: string) => {
    const existing = id === currentNovel.id ? ownedSessions.find(item => item.id === activeSessionId) : null
    const latest = existing ?? ownedSessions.filter(item => item.novelId === id).sort((a, b) => (b.lastRunAt ?? b.updatedAt).localeCompare(a.lastRunAt ?? a.updatedAt))[0]
    if (latest) selectSession(latest)
    else selectNovel(id)
  }
  if (search) return <MobileSearchResults
    search={search} viewerId={viewerId} books={books} archivedNovelIds={archivedNovelIds}
    actions={[{ key: 'create-novel', label: '新建作品', icon: Plus, action: onCreateNovel, disabled: busy }, ...actions]}
    actionRow={actionRow} onNovel={selectNovel} onSession={selectSession}
  />

  if (historyTarget) return <><ConversationHistory novel={historyTarget.novel} viewerId={viewerId} archivedNovelIds={archivedNovelIds} activeSessionId={activeSessionId} onBack={() => setHistoryTarget(null)} onSelect={selectSession} onActions={setConversationTarget} />{conversationTarget && <StudioMobileConversationActions session={conversationTarget.session} trigger={conversationTarget.trigger} onChange={onSessionChange} onClose={() => setConversationTarget(null)} />}</>
  if(typeof window!=='undefined' && isStudioPocketViewport()){
    const list=ownedSessions.slice().sort(sortConversations)
    return <div className="ink-drawer-list" data-which={directory}>
      <div className="ink-drawer-heading">
        <details ref={switchRef} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false}}>
          <summary>{directory==='talk'?'对话':'我的作品'}<ChevronDown size={15}/></summary>
          <div role="group" aria-label="切换导航列表">
          {([['talk','对话',MessageSquareText],['books','我的作品',Folder]] as const).map(([id,label,Icon])=>
            <button key={id} aria-pressed={directory===id} onClick={()=>{setDirectory(id);if(switchRef.current)switchRef.current.open=false}}>
              <Icon size={18}/>{label}
            </button>)}

          </div>
        </details>
        {directory==='talk'&&<button className="ink-drawer-toggle" type="button" aria-label="我的作品" title="我的作品" onClick={()=>setDirectory('books')}><Folder size={20} strokeWidth={1.8}/></button>}
        {directory!=='talk'&&<button className="ink-drawer-toggle" type="button" aria-label="返回对话" onClick={()=>setDirectory('talk')}><ChevronLeft size={20}/></button>}
      </div>
      {directory==='talk'?<div className="ink-drawer-talk" aria-label="对话列表">
        <ConversationRows items={list} onSelect={selectSession} onActions={setConversationTarget} activeSessionId={activeSessionId}/>
        {!list.length&&<p>暂无对话</p>}
      </div>:<> <div className="ink-drawer-books">
        {books.map(book=><div key={book.id}><button type="button" className="ink-book-choice" onClick={()=>setHistoryTarget({novel:book})}>
           <Folder size={21} strokeWidth={1.7}/><span>{bookTitle(book)}</span>
           <span>{list.filter(item=>item.novelId===book.id).length}</span>
        </button><button type="button" aria-label={'作品操作：'+bookTitle(book)} onClick={e=>setNovelTarget({novel:book,trigger:e.currentTarget})}><MoreHorizontal size={19}/></button></div>)}
        {!books.length&&!loading&&<p>还没有作品</p>}
        <button onClick={()=>{onClose();onCreateNovel()}} disabled={busy}><Plus size={19}/>新建作品</button>
      </div><div className="ink-drawer-work" aria-label="其他操作">
        {actions.filter(a=>studioGroup.keys.some(key=>key===a.key)||!knownActions.has(a.key)).map(a=>actionRow(a))}
      </div></>}
      {novelTarget && <StudioMobileSheet title={bookTitle(novelTarget.novel)} label={bookTitle(novelTarget.novel)+'的作品操作'} closeLabel="关闭作品操作" trigger={novelTarget.trigger} onClose={()=>setNovelTarget(null)}>{dismiss=><>
        <button className={rowClass} onClick={()=>dismiss(()=>selectNovel(novelTarget.novel.id))}><FolderOpen size={18}/>打开作品</button>
        <button className={rowClass} onClick={()=>dismiss(()=>setHistoryTarget({novel:novelTarget.novel}))}><History size={18}/>查看全部对话</button>
        {onCreateSessionInNovel&&<button className={rowClass} onClick={()=>dismiss(()=>{onClose();onCreateSessionInNovel(novelTarget.novel.id)})}><Plus size={18}/>新建对话</button>}
        {novelGroups.map(group=>renderGroup(group,dismiss,novelTarget.novel))}
      </>}</StudioMobileSheet>}
      {conversationTarget&&<StudioMobileConversationActions session={conversationTarget.session} trigger={conversationTarget.trigger} onChange={onSessionChange} onClose={()=>setConversationTarget(null)}/>}
    </div>
  }
  return <div className="px-3 pb-4">
    <section aria-label="最近对话" className="mb-2 border-b border-[var(--border-subtle)] pb-2">
      <div className="flex min-h-11 items-center justify-between gap-2 pl-3"><h3 className="text-xs font-medium text-[var(--text-secondary)]">最近对话</h3><button type="button" onClick={() => setHistoryTarget({ novel: null })} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"><History aria-hidden="true" className="h-3.5 w-3.5" />全部对话</button></div>
      <ConversationRows items={recent} onSelect={selectSession} onActions={setConversationTarget} activeSessionId={activeSessionId} />
      {!recent.length && <p className="px-3 py-3 text-xs text-[var(--text-tertiary)]">暂无最近对话</p>}
    </section>
    <Section title="我的作品" initialOpen>
      {loading && !novels.length ? <p role="status" className="px-3 py-2 text-xs text-[var(--text-tertiary)]">作品加载中…</p> : null}
      {books.map(novel => {
        const title = bookTitle(novel), active = novel.id === currentNovel.id, expanded = expandedBooks.has(novel.id), Icon = expanded ? FolderOpen : Folder
        const showAll = allConversationsBooks.has(novel.id)
        return <div key={novel.id}>
          <div className={cn('flex items-center rounded-lg', active && 'bg-[color-mix(in_srgb,var(--surface-muted)_45%,transparent)]')}>
            <button type="button" aria-label={`选择作品：${title}`} aria-current={active ? 'page' : undefined} onClick={() => selectBookConversation(novel.id)} className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 py-2 pl-3 pr-1 text-left text-[15px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)]"><Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" /><span className="min-w-0 break-words font-medium">{title}</span></button>
            <button type="button" aria-label={`作品操作：${title}`} aria-haspopup="dialog" onClick={event => setNovelTarget({ novel, trigger: event.currentTarget })} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--text-tertiary)]"><MoreHorizontal aria-hidden="true" className="h-4 w-4" /></button>
            <button type="button" aria-label={`${expanded ? '收起' : '展开'}作品：${title}`} aria-expanded={expanded} onClick={() => toggleBook(novel.id)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--text-tertiary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)]"><ChevronDown aria-hidden="true" className={cn('h-4 w-4 transition-transform motion-reduce:transition-none', !expanded && '-rotate-90')} /></button>
          </div>
          {expanded ? <div role="group" aria-label={`${title}的对话`} className="ml-5 border-l border-[var(--border-subtle)] pl-2">
            {onCreateSessionInNovel && <button type="button" onClick={() => { onClose(); onCreateSessionInNovel(novel.id) }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"><Plus aria-hidden="true" className="h-4 w-4" />新建对话</button>}
            <BookConversations
              novelId={novel.id} viewerId={viewerId}
              openDraft={canOpenBookDraft(novel) ? () => selectNovel(novel.id) : undefined}
              recent={ownedSessions.filter(item => item.novelId === novel.id).sort(sortConversations)}
              activeSessionId={activeSessionId} showAll={showAll}
              onToggleAll={() => setAllConversationsBooks(previous => {
                const next = new Set(previous)
                if (next.has(novel.id)) next.delete(novel.id)
                else next.add(novel.id)
                return next
              })}
              onSelect={selectSession} onActions={setConversationTarget}
            />
          </div> : null}
        </div>
      })}
    </Section>
    <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">{renderGroup(studioGroup)}</div>
    {actions.some(action => !knownActions.has(action.key)) ? <Section title="其他操作">{actions.filter(action => !knownActions.has(action.key)).map(action => actionRow(action))}</Section> : null}
    {novelTarget && <StudioMobileSheet title={bookTitle(novelTarget.novel)} label={`${bookTitle(novelTarget.novel)}的作品操作`} closeLabel="关闭作品操作" trigger={novelTarget.trigger} onClose={() => setNovelTarget(null)}>{dismiss => <>
      <button type="button" className={rowClass} onClick={() => dismiss(() => selectBookConversation(novelTarget.novel.id))}><MessageSquareText className="h-4 w-4" />回到对话</button>
      <button type="button" className={rowClass} onClick={() => dismiss(() => { setExpandedBooks(previous => new Set([...previous, novelTarget.novel.id])); setAllConversationsBooks(previous => new Set([...previous, novelTarget.novel.id])) })}><History className="h-4 w-4" />查看全部对话</button>
      {novelGroups.map(group => renderGroup(group, dismiss, novelTarget.novel))}
    </>}</StudioMobileSheet>}
    {conversationTarget && <StudioMobileConversationActions
      session={conversationTarget.session}
      trigger={conversationTarget.trigger}
      onChange={onSessionChange}
      onClose={() => setConversationTarget(null)}
    />}
  </div>
}
