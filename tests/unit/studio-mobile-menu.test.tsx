// @vitest-environment jsdom
import { act, cleanup, fireEvent, render as renderComponent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { BookOpen } from 'lucide-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import StudioMobileMenu from '@/features/studio/components/StudioMobileMenu'
import type { AgentSession, Novel } from '../../shared/contracts/index.js'
import { mockNativeDialog } from '../helpers/test-native-dialog'

const { searchSessions, readSessions, renameSession, updateSession, deleteSession, readStatuses } = vi.hoisted(() => ({
  searchSessions: vi.fn(), readSessions: vi.fn(), renameSession: vi.fn(), updateSession: vi.fn(), deleteSession: vi.fn(), readStatuses: vi.fn(),
}))
vi.mock('@/features/studio/agent/agentApi', () => ({
  searchAgentSessions: searchSessions, fetchAgentSessions: readSessions, renameAgentSession: renameSession,
  updateAgentSessionSettings: updateSession, deleteAgentSession: deleteSession, fetchSessionsRunStatus: readStatuses,
}))

beforeEach(() => { readSessions.mockReset().mockResolvedValue({ items: [] }) })
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals() })
function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderComponent(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
}
const defaults = { viewerId: 'owner', search: '', recentSessions: [], onSelectNovelAction: () => {}, onSelectSession: () => {}, onSessionChange: () => {} }
const book = (id: string, title: string) => ({ id, title, displayTitle: null, chapterCount: 7, wordCount: 18000 }) as Novel
const one = book('one', '第一本作品'), two = book('two', '第二本作品')

describe('mobile book folders and categorized existing actions', () => {
  it('expands a different book without switching data until explicit selection', () => {
    const select = vi.fn(), close = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one, two]} loading={false} busy={false} view="assistant" actions={[]} onClose={close} onSelectNovel={select} onCreateNovel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '展开作品：第二本作品' }))
    expect(select).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '选择作品：第二本作品' }))
    expect(select.mock.calls).toEqual([['two']])
    expect(close).toHaveBeenCalledOnce()
  })
  it('keeps current-book toggles local while the create action lives in the header', () => {
    const select = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[]} loading busy={false} view="assistant" actions={[]} onClose={vi.fn()} onSelectNovel={select} onCreateNovel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '收起作品：第一本作品' }))
    expect(select).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '展开作品：第一本作品' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: '新建作品' })).toBeNull()
  })

  it('removes a work archived on another device even while it is open on mobile', () => {
    const session = { id: 'session-a', userId: 'owner', novelId: one.id, title: '已归档作品的对话', status: 'active', lastRunAt: '2026-11-01' } as AgentSession
    readSessions.mockResolvedValue({ items: [session] })
    const props = {
      ...defaults, currentNovel: one, novels: [one, two], recentSessions: [session],
      loading: false, busy: false, view: 'assistant', actions: [],
      onClose: vi.fn(), onSelectNovel: vi.fn(), onCreateNovel: vi.fn(),
    }
    const { rerender } = render(<StudioMobileMenu {...props} />)
    expect(screen.getByRole('button', { name: '选择作品：第一本作品' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: session.title })).toHaveLength(2)
    rerender(<StudioMobileMenu {...props} novels={[{ ...one, status: 'archived' }, two]} />)
    expect(screen.queryByRole('button', { name: '选择作品：第一本作品' })).toBeNull()
    expect(screen.queryByRole('button', { name: session.title })).toBeNull()
    expect(screen.getByRole('button', { name: '选择作品：第二本作品' })).toBeTruthy()
  })
  it('keeps existing work actions in the work menu with disabled and future actions intact', ({ onTestFinished }) => {
    const restore = mockNativeDialog()
    onTestFinished(() => { cleanup(); restore() })
    const selectAction = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one]} loading={false} busy={false} view="assistant" actions={[
      { key: 'meta', label: '作品设置', icon: BookOpen, action: vi.fn() },
      { key: 'delete-novel', label: '删除作品', icon: BookOpen, action: vi.fn(), disabled: true, danger: true },
      { key: 'future-action', label: '扩展入口', icon: BookOpen, action: vi.fn() },
    ]} onClose={vi.fn()} onSelectNovel={vi.fn()} onSelectNovelAction={selectAction} onCreateNovel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '作品操作：第一本作品' }))
    expect(screen.getByText('创作资料').closest('details')?.open).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '作品设置' }))
    expect(selectAction).toHaveBeenCalledExactlyOnceWith(one.id, 'meta')
    fireEvent.click(screen.getByRole('button', { name: '作品操作：第一本作品' }))
    fireEvent.click(screen.getByText('作品操作'))
    expect(screen.getByRole('button', { name: '删除作品' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '删除作品' }))
    expect(selectAction).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '关闭作品操作' }))
    fireEvent.click(screen.getByText('其他操作'))
    expect(screen.getByRole('button', { name: '扩展入口' })).toBeTruthy()
  })

  it('shows the same work entries for unopened works and sends the action to the selected work', ({ onTestFinished }) => {
    const restore = mockNativeDialog()
    onTestFinished(() => { cleanup(); restore() })
    const currentAction = vi.fn(), selectAction = vi.fn(), selectNovel = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one, { ...two, status: 'published' }]} loading={false} busy={false} view="assistant" actions={[
      { key: 'assistant', label: '工作台', icon: BookOpen, action: currentAction },
      { key: 'cover', label: '封面工坊', icon: BookOpen, action: currentAction },
      { key: 'publish', label: '发布作品', icon: BookOpen, action: currentAction },
    ]} onClose={vi.fn()} onSelectNovel={selectNovel} onSelectNovelAction={selectAction} onCreateNovel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '作品操作：第二本作品' }))
    const sheet = within(screen.getByRole('dialog', { name: '第二本作品的作品操作' }))
    expect(sheet.queryByText('创作内容')).toBeNull()
    expect(sheet.queryByRole('button', { name: '工作台' })).toBeNull()
    expect(sheet.getByText('创作资料').closest('details')?.open).toBe(true)
    expect(sheet.getByRole('button', { name: '封面工坊' })).toBeTruthy()
    fireEvent.click(sheet.getByText('作品操作'))
    fireEvent.click(sheet.getByRole('button', { name: '更新发布' }))
    expect(selectAction).toHaveBeenCalledExactlyOnceWith(two.id, 'publish')
    expect(currentAction).not.toHaveBeenCalled()
    expect(selectNovel).not.toHaveBeenCalled()
  })

  it('shows conversations inside their work and opens long-press actions without also navigating', ({ onTestFinished }) => {
    const restore = mockNativeDialog()
    onTestFinished(() => { cleanup(); restore() })
    vi.useFakeTimers()
    vi.stubGlobal('PointerEvent', MouseEvent)
    const items = Array.from({ length: 8 }, (_, index) => ({
      id: 's-' + index, userId: 'owner', novelId: one.id, title: '对话 ' + index,
      lastRunAt: new Date(Date.UTC(2026, 10, 1 + index)).toISOString(),
    })) as AgentSession[]
    const open = vi.fn(), change = vi.fn()
    render(<StudioMobileMenu
      {...defaults} currentNovel={one} novels={[one]} loading={false} busy={false} view="assistant"
      actions={[]} recentSessions={items} onClose={vi.fn()} onSelectNovel={vi.fn()} onCreateNovel={vi.fn()}
      onSelectSession={open} onSessionChange={change}
    />)
    const recentRegion = within(screen.getByRole('region', { name: '最近对话' }))
    expect(recentRegion.getByRole('button', { name: '全部对话' })).toBeTruthy()
    expect(recentRegion.getAllByRole('button', { name: /^对话 \d$/ }).map(button => button.textContent)).toEqual(['对话 7', '对话 6', '对话 5', '对话 4', '对话 3', '对话 2'])
    const recent = within(screen.getByRole('group', { name: '第一本作品的对话' })).getAllByRole('button', { name: /^对话 \d$/ })
    expect(recent.map(button => button.textContent)).toEqual(['对话 7', '对话 6', '对话 5'])
    fireEvent.pointerDown(recent[0], { button: 0, clientX: 50, clientY: 20 })
    fireEvent.pointerMove(recent[0], { clientX: 50, clientY: 50 })
    act(() => vi.advanceTimersByTime(520))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.pointerDown(recent[0], { button: 0, clientX: 50, clientY: 20 })
    act(() => vi.advanceTimersByTime(520))
    fireEvent.click(recent[0], { detail: 1 })
    expect(open).not.toHaveBeenCalled()
    const actions = within(screen.getByRole('dialog', { name: '对话操作' }))
    expect(actions.getByText('对话 7')).toBeTruthy()
    fireEvent.click(actions.getByRole('button', { name: '删除' }))
    expect(deleteSession).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '确认删除' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    fireEvent.click(actions.getByRole('button', { name: '取消' }))
    expect(document.activeElement).toBe(recent[0])
  })

  it('opens the current work conversation without toggling the folder and retains an older active task', () => {
    const items = Array.from({ length: 8 }, (_, index) => ({ id: `s-${index}`, userId: 'owner', novelId: one.id, title: `对话 ${index}`, lastRunAt: new Date(Date.UTC(2026, 10, 1 + index)).toISOString() })) as AgentSession[]
    const select = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one]} loading={false} busy={false} view="assistant" actions={[]} recentSessions={items} activeSessionId="s-0" onClose={vi.fn()} onSelectNovel={vi.fn()} onSelectSession={select} onCreateNovel={vi.fn()} />)
    expect(screen.getByRole('button', { name: '对话 0' }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(screen.getByRole('button', { name: '选择作品：第一本作品' }))
    expect(select).toHaveBeenCalledWith(items[0])
    expect(screen.getByRole('button', { name: '收起作品：第一本作品' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('expands all conversations under the work without replacing the sidebar or opening a dialog', async () => {
    const items = Array.from({ length: 4 }, (_, index) => ({
      id: `old-task-${index}`, userId: 'owner', novelId: one.id, title: `作品内对话 ${index + 1}`, status: 'active',
    })) as AgentSession[]
    const oldest = items[3]
    readSessions.mockResolvedValue({ items })
    const select = vi.fn()
    const close = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one, two]} recentSessions={items.slice(0, 1)} loading={false} busy={false} view="assistant" actions={[]} onClose={close} onSelectNovel={vi.fn()} onSelectSession={select} onCreateNovel={vi.fn()} />)
    const group = within(screen.getByRole('group', { name: '第一本作品的对话' }))
    const expand = await group.findByRole('button', { name: '展开全部对话' })
    expect(group.getAllByRole('button', { name: /^作品内对话/ })).toHaveLength(3)
    expect(group.queryByRole('button', { name: oldest.title })).toBeNull()
    fireEvent.click(expand)
    const oldTask = group.getByRole('button', { name: oldest.title })
    expect(screen.getByRole('button', { name: '选择作品：第二本作品' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: '返回作品列表' })).toBeNull()
    expect(close).not.toHaveBeenCalled()
    expect(readSessions).toHaveBeenCalledWith(one.id, { includeArchived: false })
    fireEvent.click(oldTask)
    expect(select).toHaveBeenCalledWith(oldest)
    fireEvent.click(group.getByRole('button', { name: '收起全部对话' }))
    expect(group.queryByRole('button', { name: oldest.title })).toBeNull()
    expect(group.getByRole('button', { name: '展开全部对话' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('hides the inline expansion control when a work has at most three conversations', async () => {
    const items = Array.from({ length: 3 }, (_, index) => ({
      id: `short-list-${index}`, userId: 'owner', novelId: one.id, title: `三条以内 ${index + 1}`,
    })) as AgentSession[]
    readSessions.mockResolvedValue({ items })
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one]} loading={false} busy={false} view="assistant" actions={[]} onClose={vi.fn()} onSelectNovel={vi.fn()} onCreateNovel={vi.fn()} />)
    const group = within(screen.getByRole('group', { name: '第一本作品的对话' }))
    expect(await group.findAllByRole('button', { name: /^三条以内/ })).toHaveLength(3)
    expect(group.queryByRole('button', { name: /全部对话/ })).toBeNull()
  })

  it('returns from work actions to the same work with its conversations expanded', async ({ onTestFinished }) => {
    const restore = mockNativeDialog()
    onTestFinished(() => { cleanup(); restore() })
    const session = { id: 'older', userId: 'owner', novelId: two.id, title: '第二本的旧对话', status: 'active' } as AgentSession
    readSessions.mockResolvedValue({ items: [session, { ...session, id: 'foreign', userId: 'someone-else', title: '非本人对话' }] })
    const close = vi.fn(), select = vi.fn()
    render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one, two]} loading={false} busy={false} view="assistant" actions={[]} onClose={close} onSelectNovel={select} onCreateNovel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '作品操作：第二本作品' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '查看全部对话' }))
    expect(await screen.findByRole('button', { name: '第二本的旧对话' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('非本人对话')).toBeNull()
    expect(screen.getByRole('button', { name: '收起作品：第二本作品' }).getAttribute('aria-expanded')).toBe('true')
    expect(close).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('groups matches from titles, available functions, and persisted conversations and opens the correct object', async () => {
    const session = { id: 'session-1', userId: 'owner', novelId: 'one', title: '正文里匹配的会话', novelTitle: one.title } as AgentSession
    searchSessions.mockResolvedValue({ items: [session, { ...session, id: 'foreign', userId: 'other', title: '另一个账号的结果' }] })
    const open = vi.fn()
    const select = vi.fn()
    const action = vi.fn()
    const close = vi.fn()
    render(<StudioMobileMenu
      {...defaults} currentNovel={one} novels={[one, two]} loading={false} busy={false} view="assistant"
      search="作品" actions={[{ key: 'meta', label: '作品设置', icon: BookOpen, action }]}
      onClose={close} onSelectNovel={select} onSelectSession={open} onCreateNovel={vi.fn()}
    />)
    const books = screen.getByRole('region', { name: '匹配作品' })
    const functions = screen.getByRole('region', { name: '匹配功能' })
    fireEvent.click(within(books).getByRole('button', { name: two.title }))
    fireEvent.click(within(functions).getByRole('button', { name: '作品设置' }))
    expect(select).toHaveBeenCalledWith(two.id)
    expect(action).toHaveBeenCalledOnce()
    await waitFor(() => expect(searchSessions).toHaveBeenCalledWith('作品', expect.any(AbortSignal)))
    fireEvent.click(await screen.findByRole('button', { name: /正文里匹配的会话/ }))
    expect(open).toHaveBeenCalledWith(session)
    expect(close).toHaveBeenCalledTimes(3)
    expect(screen.queryByText('另一个账号的结果')).toBeNull()
  })
})

it('expands both import destinations in the selected book action sheet', ({ onTestFinished }) => {
  const restore = mockNativeDialog()
  onTestFinished(() => { cleanup(); restore() })
  const selectAction = vi.fn()
  render(<StudioMobileMenu {...defaults} currentNovel={one} novels={[one, two]} loading={false} busy={false} view="assistant"
    actions={[{ key: 'import', label: '一键导入', icon: BookOpen, action: vi.fn() }]}
    onClose={vi.fn()} onSelectNovel={vi.fn()} onSelectNovelAction={selectAction} onCreateNovel={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '作品操作：第二本作品' }))
  const trigger = screen.getByText('一键导入')
  fireEvent.click(trigger)
  expect(selectAction).not.toHaveBeenCalled()
  expect(screen.getByText('创建新作品并导入').closest('dialog')).toBe(trigger.closest('dialog'))
  fireEvent.click(screen.getByText('在当前作品内导入'))
  expect(selectAction).toHaveBeenCalledExactlyOnceWith('two', 'import', 'current')
})
