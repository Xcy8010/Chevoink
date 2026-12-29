// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { latestViewerHistory, workspaceBodyChanges } from '../../src/features/studio/agent/workspace-body-changes'
import { AgentActivityBar } from '../../src/features/studio/agent/components/AgentActivityBar'
import { useAgentStore, type WorkspaceActivity } from '../../src/features/studio/agent/agentStore'
const chapter = (id: string, before: string, after: string): WorkspaceActivity => ({ callId: id, toolName: 'chapter_write', label: '章节', chapterId: 'c', before, after, deltaChars: after.length - before.length, status: 'done', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '第十九章', before, after, appliedDirectly: true } })
const plan: WorkspaceActivity = { callId: 'p', toolName: 'plan_save', label: '计划', chapterId: null, deltaChars: null, status: 'done', display: { kind: 'planFile', artifactId: 'plan-id', title: '计划一', content: '计划正文' } }
const props = { activities: [chapter('c', '旧', '新正文'), plan], activitiesVersion: 1, todos: [{ content: '已完成', status: 'completed' as const }, { content: '写十九章', status: 'in_progress' as const }, { content: '校验', status: 'pending' as const }], todosVersion: 1, runActive: true, pendingReviewCount: 0, reviewBusy: false }
afterEach(cleanup)
it('keeps review actions inside the hover card, including review-only state and busy protection', () => {
  const approve = vi.fn(), reject = vi.fn()
  const view = render(<AgentActivityBar {...props} pendingReviewCount={2} onApproveAllReviews={approve} onRejectAllReviews={reject} />)
  expect(screen.queryByRole('button', { name: '接受全部' })).toBeNull()
  fireEvent.pointerEnter(screen.getByText('2 个工作区变更').closest('button')!.parentElement!.parentElement!)
  const popup = screen.getByRole('dialog', { name: '工作区正文变更' })
  fireEvent.click(within(popup).getByRole('button', { name: '接受全部' }))
  fireEvent.click(within(popup).getByRole('button', { name: '拒绝全部' }))
  expect(approve).toHaveBeenCalledTimes(1)
  expect(reject).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('[aria-label="待审变更操作"]')).toBeNull()
  view.rerender(<AgentActivityBar {...props} activities={[]} pendingReviewCount={2} reviewBusy />)
  expect(screen.getByText('0 个工作区变更')).toBeTruthy()
  expect((within(popup).getByRole('button', { name: '接受全部' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.click(screen.getByText('0 个工作区变更'))
  expect(screen.getByRole('dialog', { name: '工作区正文变更' })).toBeTruthy()
})
it('right dock review actions belong to the changes section and collapse with it', () => {
  render(<AgentActivityBar {...props} appearance="dock" pendingReviewCount={1} />)
  const header = screen.getByRole('button', { name: '工作区变更 2 个变更' })
  expect(header.closest('section')?.contains(screen.getByRole('button', { name: '接受全部' }))).toBe(true)
  fireEvent.click(header)
  expect(screen.queryByRole('button', { name: '接受全部' })).toBeNull()
})
it('limits the dock changes viewport to five fixed-height rows without discarding older changes', () => {
  const activities = Array.from({ length: 8 }, (_, index) => ({ ...chapter(String(index), '', '正文'), chapterId: `c${index}`, display: undefined }))
  render(<AgentActivityBar {...props} activities={activities} appearance="dock" />)
  const list = screen.getByRole('list', { name: '工作区变更列表' })
  expect(list.className).toContain('max-h-[11.25rem]')
  expect(list.className).toContain('overflow-y-auto')
  expect(list.children).toHaveLength(8)
  expect([...list.querySelectorAll('button')].every(button => button.className.includes('h-9'))).toBe(true)
})
it('dock sections stay independent and retain manual collapse on updates, while changes still navigate', () => {
  const view = render(<AgentActivityBar {...props} appearance="dock" />)
  const todoHeader = screen.getByRole('button', { name: '待办 1/3 已完成' })
  const changesHeader = screen.getByRole('button', { name: '工作区变更 2 个变更' })
  expect(todoHeader.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(todoHeader)
  view.rerender(<AgentActivityBar {...props} appearance="dock" todosVersion={99} activitiesVersion={99} />)
  expect(todoHeader.getAttribute('aria-expanded')).toBe('false')
  expect(changesHeader.getAttribute('aria-expanded')).toBe('true')
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByText('第十九章'))
  expect(useAgentStore.getState().toolNavigationRequest?.display).toMatchObject({ kind: 'chapterDiff', chapterId: 'c' })
  fireEvent.click(screen.getByText('计划一'))
  expect(useAgentStore.getState().toolNavigationRequest?.display).toMatchObject({ kind: 'planFile', artifactId: 'plan-id' })
})
it('centers the two matching capsules and only allows one expanded list at a time', () => {
  const { container } = render(<AgentActivityBar {...props} />)
  const row = container.querySelector('[data-agent-activity-capsules]')!
  expect(row.className).toContain('justify-center')
  expect(row.children).toHaveLength(2)
  expect(row.hasAttribute('data-mobile-fused')).toBe(false)
  expect(row.className).toContain('flex-wrap')
  expect(row.querySelectorAll('.agent-activity-capsule')).toHaveLength(2)
  expect([...row.querySelectorAll('.agent-activity-capsule')].every(item => item.classList.contains('mobile:rounded-full'))).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '待办进度' }))
  expect(screen.getByRole('dialog', { name: '任务待办列表' })).toBeTruthy()
  fireEvent.pointerEnter(screen.getByText('2 个工作区变更').closest('button')!.parentElement!.parentElement!)
  expect(screen.queryByRole('dialog', { name: '任务待办列表' })).toBeNull()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})
it('uses the same independent compact capsule when only the changes or only the todos exist', () => {
  const view = render(<AgentActivityBar {...props} activities={[]} />)
  const row = view.container.querySelector('[data-agent-activity-capsules]')!
  expect(row.querySelectorAll('.agent-activity-capsule')).toHaveLength(1)
  expect(row.querySelector('[data-activity-kind="todos"]')).toBeTruthy()
  expect(row.querySelector('[data-activity-kind="changes"]')).toBeNull()
  view.rerender(<AgentActivityBar {...props} todos={[]} />)
  expect(row.querySelectorAll('.agent-activity-capsule')).toHaveLength(1)
  expect(row.querySelector('[data-activity-kind="todos"]')).toBeNull()
  expect(row.querySelector('[data-activity-kind="changes"]')).toBeTruthy()
})
it('groups repeated edits by document and reports additions AND removals, not net delta', () => {
  const changes = workspaceBodyChanges([chapter('1', '旧', '中间'), chapter('2', '中间', '新正文'), plan])
  expect(changes).toHaveLength(2)
  expect(changes[0]).toMatchObject({ added: 5, removed: 3, key: 'chapter:c' })
  expect(changes[1]).toMatchObject({ added: 4, removed: 0, key: 'plan:plan-id' })
})
it('omits failed calls, empty creates and non-body tools while retaining edits that are later reverted', () => {
  const changes = workspaceBodyChanges([{ ...plan, status: 'failed' }, { ...plan, display: undefined, toolName: 'cover_apply' }, chapter('1', '', ''), chapter('2', '原文', '改后'), chapter('3', '改后', '原文')])
  expect(changes).toMatchObject([{ added: 4, removed: 4, key: 'chapter:c' }])
})
it('counts deletions after an empty create and deduplicates live/history snapshots by call identity', () => {
  // The existing review diff counts whole changed lines: +3, then +2/-3.
  const create = chapter('create', '', '甲乙丙'), edit = chapter('edit', '甲乙丙', '甲丁')
  const changes = workspaceBodyChanges([create, edit, create, edit, { ...edit, callId: 'failed', status: 'failed' }])
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({ added: 5, removed: 3, key: 'chapter:c', activity: edit })
})
it('counts separate assistant writes that reuse the provider call ID, but not replayed snapshots', () => {
  const first = { ...chapter('same-id', '', '甲乙丙'), messageId: 'message-a' }
  const second = { ...chapter('same-id', '甲乙丙', '甲丁'), messageId: 'message-b' }
  const changes = workspaceBodyChanges([first, first, second, second])
  expect(changes).toMatchObject([{ added: 5, removed: 3, key: 'chapter:c', activity: second }])
  expect(latestViewerHistory([first, second], 'chapter:c', '', '甲丁')?.id).toBe(JSON.stringify(['message-b', 'same-id']))
})
it('shows the same cumulative Unicode additions/removals in the capsule and document row', () => {
  const activities = [chapter('create', '', '甲😀乙'), chapter('edit', '甲😀乙', '甲丁')]
  render(<AgentActivityBar {...props} activities={activities} />)
  expect(screen.getByRole('button', { name: /1 个工作区变更.*新增 5 字，减少 3 字/ })).toBeTruthy()
  fireEvent.pointerEnter(screen.getByText('1 个工作区变更').closest('button')!.parentElement!.parentElement!)
  expect(within(screen.getByRole('dialog', { name: '工作区正文变更' })).getByLabelText('新增 5 字，减少 3 字')).toBeTruthy()
})
it('does not auto-open todo updates, retains pending rows and opens only on click', () => {
  const view = render(<AgentActivityBar {...props} />)
  const button = screen.getByRole('button', { name: '待办进度' })
  expect(button.textContent).toContain('1/3写十九章')
  view.rerender(<AgentActivityBar {...props} todosVersion={2} />)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('校验')).toBeTruthy()
  expect(screen.getByText('已完成').className).toContain('line-through')
  view.rerender(<AgentActivityBar {...props} todosVersion={3} />)
  expect(button.getAttribute('aria-expanded')).toBe('true')
})
it('shows the active spinner above the composer and hides cancelled work from both todo surfaces', () => {
  const todos = [
    { id: 'todo-done', content: '已完成', status: 'completed' as const },
    { id: 'todo-cancelled', content: '已取消项', status: 'cancelled' as const, reason: 'author_ended' },
    { id: 'todo-running', content: '正在执行', status: 'in_progress' as const },
  ] as unknown as typeof props.todos
  const view = render(<AgentActivityBar {...props} todos={todos} runActive />)
  const button = screen.getByRole('button', { name: '待办进度' })
  expect(button.textContent).toContain('1/2')
  expect(button.textContent).not.toContain('取消')
  expect(button.textContent).toContain('正在执行')
  expect(button.querySelector('.animate-spin')).toBeTruthy()

  fireEvent.click(button)
  expect(screen.queryByText('已取消 1 项')).toBeNull()
  expect(screen.queryByText('已取消项')).toBeNull()
  expect(screen.getAllByText('正在执行')).toHaveLength(2)
  expect(document.querySelectorAll('.animate-spin').length).toBe(2)
  view.rerender(<AgentActivityBar {...props} appearance="dock" todos={todos} runActive />)
  expect(screen.queryByText('已取消项')).toBeNull()
  expect(screen.queryByText('已取消 1 项')).toBeNull()
  view.rerender(<AgentActivityBar {...props} appearance="dock" todos={[todos[1]]} runActive />)
  expect(screen.queryByText('待办')).toBeNull()
  view.rerender(<AgentActivityBar {...props} todos={[todos[1]]} runActive />)
  expect(screen.queryByRole('button', { name: '待办进度' })).toBeNull()
  view.unmount()
})
it('hover uses an unclipped portal; item and summary navigate correct document', () => {
  const view = render(<AgentActivityBar {...props} />)
  fireEvent.pointerEnter(screen.getByText('2 个工作区变更').closest('button')!.parentElement!.parentElement!)
  const popup = screen.getByRole('dialog', { name: '工作区正文变更' })
  expect(view.container.contains(popup)).toBe(false)
  fireEvent.click(screen.getByText('第十九章'))
  expect(useAgentStore.getState().toolNavigationRequest?.display).toMatchObject({ kind: 'chapterDiff', chapterId: 'c' })
  fireEvent.click(screen.getByText('2 个工作区变更'))
  expect(useAgentStore.getState().toolNavigationRequest?.display).toMatchObject({ kind: 'planFile', artifactId: 'plan-id' })
})
it('has no extra expand button, never auto-opens updates, and supports deliberate keyboard preview', () => {
  const view = render(<AgentActivityBar {...props} />)
  view.rerender(<AgentActivityBar {...props} activitiesVersion={99} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: '查看工作区变更列表' })).toBeNull()
  fireEvent.keyDown(screen.getByText('2 个工作区变更').closest('button')!, { key: 'ArrowDown' })
  expect(screen.getByRole('dialog')).toBeTruthy()
  act(() => fireEvent.keyDown(window, { key: 'Escape' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('selects a genuine latest edit compare without replacing cumulative baseline or using stale/failed receipts', () => {
  const create = chapter('create', '', 'first')
  const edit = chapter('edit', 'first', 'final')
  const stale = chapter('stale', 'old', 'different')
  expect(latestViewerHistory([create, edit], 'chapter:c', '', 'final')).toEqual({ id: 'edit', before: 'first', after: 'final', preferred: true })
  expect(latestViewerHistory([create, edit, stale], 'chapter:c', '', 'final')).toBeUndefined()
  expect(latestViewerHistory([create, {...edit, status: 'failed'}], 'chapter:c', '', 'final')).toBeUndefined()
  expect(latestViewerHistory([create, edit], 'chapter:other', '', 'final')).toBeUndefined()
  expect(latestViewerHistory([create, edit], 'chapter:c', 'first', 'final')).toBeUndefined()
  expect(latestViewerHistory([create, edit], 'chapter:c', 'original', 'final')?.preferred).toBe(false)
})
