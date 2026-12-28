// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import StudioWorkspaceSidebar from '@/features/studio/components/StudioWorkspaceSidebar'
import type { Novel } from '../../shared/contracts'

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
