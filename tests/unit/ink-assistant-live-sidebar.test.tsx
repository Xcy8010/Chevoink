// @vitest-environment jsdom
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import StudioWorkspaceSidebar from '@/features/studio/components/StudioWorkspaceSidebar'
import type { Novel } from '../../shared/contracts'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import { useShellStore } from '@/store/useShellStore'
import { markAgentSessionRead, rememberAgentNotice } from '@/features/notifications/agent-unread'

it('keeps global Ink above scrolling works and releases only the visual book selection', () => {
  const view = (full: boolean) => <InkContext.Provider value={{ full, unread: 0, identity: { profile: { name: 'Nova' } } } as InkSessionState}>
    <Fixture currentNovelId="n" />
  </InkContext.Provider>
  const result = render(view(true))
  const selected = () => screen.getByText('海边').closest('button')!.classList.contains('text-[var(--text-primary)]')
  expect(selected()).toBe(false)
  expect(screen.getByText('Nova').closest('button')?.getAttribute('aria-current')).toBe('page')
  const list = screen.getByText('海边').closest('.overflow-y-auto')
  expect(list).toBeTruthy()
  const actions = screen.getByText('Nova').closest<HTMLElement>('[data-studio-work-actions]')!
  expect(list?.contains(actions)).toBe(false)
  for (const item of ['作品', '新对话', 'Nova']) expect(within(actions).getByText(item)).toBeTruthy()
  expect(list?.contains(screen.getByRole('button', { name: '新建作品' }))).toBe(false)
  result.rerender(view(false))
  expect(selected()).toBe(true)
})

const remote = vi.hoisted(() => ({ items: [] as unknown[], draft: false }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({ data: queryKey[2] === 'workspace-navigation' ? { items: remote.items } : undefined, isSuccess: true }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }), useMutation: () => ({ mutate: vi.fn() }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/features/studio/agent/composer-drafts', () => ({ hasComposerDraft: () => remote.draft }))
vi.mock('@/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
const select = vi.fn()
const start = vi.fn()
const task = vi.fn()
const noop = () => undefined
const book = { id: 'n', title: '海边', status: 'draft', chapterCount: 0, wordCount: 0, updatedAt: '2026-12-01', author: { id: 'owner' } } as Novel
function Fixture(overrides: Partial<ComponentProps<typeof StudioWorkspaceSidebar>> = {}) {
  return <StudioWorkspaceSidebar open onOpenChange={noop} perspective="work" perspectiveSwitchEnabled onPerspectiveChange={noop}
    currentNovelId="other" currentTasksNovelId="other" currentNovelTitle="其他" novels={[book]} currentTasks={[]}
    activeTaskId={null} taskSwitchLocked={false} onSelectNovel={select} onCreateNovel={start} onCreateTask={start}
    onSelectTask={task} onRenameTask={noop} onCreateTaskInNovel={start} onTaskDeleted={noop} onTaskForked={noop}
    onNovelDeleted={noop} onImportNovel={noop} {...overrides} />
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  localStorage.clear()
  remote.draft = false
  remote.items = []
})

it('projects one restorable blank for a new empty book, never creates a task, and replaces the row on first dispatch', () => {
  const view = render(<Fixture novels={[]} />)
  view.rerender(<Fixture />)
  expect(select).not.toHaveBeenCalled()
  const entry = screen.getByRole('button', { name: '海边的新对话' })
  fireEvent.click(entry)
  expect(select).toHaveBeenCalledExactlyOnceWith('n')
  expect(start).not.toHaveBeenCalled()
  expect(task).not.toHaveBeenCalled()
  remote.items = [{ id: 's', title: '首个任务', novelId: 'n', createdAt: '2026-12-02', updatedAt: '2026-12-02' }]
  view.rerender(<Fixture />)
  expect(screen.queryByRole('button', { name: '海边的新对话' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '首个任务' }))
  expect(task).toHaveBeenCalledExactlyOnceWith('s', 'n')
  expect(start).not.toHaveBeenCalled()
})

it('keeps an authored draft while removing an unused local placeholder beside the first remote session', () => {
  const props = { currentNovelId: 'n', currentTasksNovelId: 'n', currentTasks: [{ id: 'local', title: '新任务', unstarted: true,
    updatedAt: '2026-12-01', temporary: true, prompt: '', artifactsCount: 0 }] }
  const view = render(<Fixture {...props} />)
  const group = () => within(screen.getByLabelText('海边的任务'))
  expect(group().getAllByText('新对话')).toHaveLength(1)
  remote.items = [{ id: 's', title: '正式会话', novelId: 'n', createdAt: '2026-12-02', updatedAt: '2026-12-02' }]
  view.rerender(<Fixture {...props} />)
  expect(group().queryByText('新对话')).toBeNull()
  remote.draft = true
  view.rerender(<Fixture {...props} />)
  fireEvent.click(group().getByText('新对话'))
  expect(task).toHaveBeenCalledExactlyOnceWith('local', 'n')
  expect(start).not.toHaveBeenCalled()
})
it('consumes the shared owner-scoped unread ledger while retaining live waiting/failure states', async () => {
  const state = useAgentStore.getState()
  const before = { runningSessionIds: state.runningSessionIds, sessionSignals: state.sessionSignals, sessionTerminals: state.sessionTerminals, viewedSessionId: state.viewedSessionId }
  const shell = useShellStore.getState()
  const owner = 'studio-sidebar-unread-fixture'
  useShellStore.setState({ authStatus:'authenticated',sessionUser:{id:owner} as NonNullable<typeof shell.sessionUser> })
  const run = (runId:string,status:'running'|'completed'|'awaiting_approval'|'failed',second:number) => ({
    runId,runGoalId:null,status,updatedAt:new Date(Date.UTC(2026,11,24,0,0,second)).toISOString(),
    finishedAt:status==='completed'||status==='failed'?new Date(Date.UTC(2026,11,24,0,0,second)).toISOString():null,
  })
  remote.items = ['s','waiting','failed'].map(id=>({id,title:id,novelId:'n',createdAt:'2026-12-02',updatedAt:'2026-12-02'}))
  useAgentStore.setState({ runningSessionIds:new Set(),sessionSignals:{},sessionTerminals:{},viewedSessionId:null })
  try {
    const view=render(<Fixture/>)
    act(()=>{
      state.dismissSessionSignal('other')
      state.syncRemoteRunStatuses({s:run('r1','running',1),waiting:run('r2','running',1),failed:run('r3','running',1)})
      state.syncRemoteRunStatuses({s:run('r1','completed',2),waiting:run('r2','awaiting_approval',2),failed:run('r3','failed',2)})
    })
    const entry=screen.getByRole('button',{name:'s'})
    expect(entry.querySelector('.studio-new-message-dot')).toBeNull()
    await act(async()=>{await rememberAgentNotice(owner,{id:'r1-result',session:'s',at:Date.now()},false,()=>true)})
    expect(entry.querySelector('.studio-new-message-dot')).toBeTruthy()
    expect(entry.getAttribute('aria-description')).toBe('有未读任务结果')
    expect(screen.getByRole('button',{name:'waiting'}).querySelector('.bg-amber-400')).toBeTruthy()
    expect(screen.getByRole('button',{name:'failed'}).querySelector('.bg-rose-500')).toBeTruthy()
    // A task may be shown both under its book and in recent tasks.
    const dots = Array.from(view.container.querySelectorAll('.studio-new-message-dot'))
    expect(dots.length).toBeGreaterThan(0)
    expect(dots.every(dot=>dot.closest('button')?.getAttribute('aria-description')==='有未读任务结果')).toBe(true)
    fireEvent.click(entry)
    expect(task).toHaveBeenCalledWith('s','n')
    act(()=>state.dismissSessionSignal('s'))
    expect(entry.querySelector('.studio-new-message-dot')).toBeTruthy()
    await act(async()=>{await markAgentSessionRead(owner,'s',()=>true)})
    expect(entry.querySelector('.studio-new-message-dot')).toBeNull()
    expect(view.container.querySelectorAll('.studio-new-message-dot')).toHaveLength(0)
  } finally { useAgentStore.setState(before);useShellStore.setState({authStatus:shell.authStatus,sessionUser:shell.sessionUser}) }
})
