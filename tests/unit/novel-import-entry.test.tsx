// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { importNovelTitle } from '../../src/features/studio/lib/import-file'
import StudioCommandBar from '../../src/features/studio/components/StudioCommandBar'
import StudioSettingsDialog from '../../src/features/studio/components/StudioSettingsDialog'
import StudioToolbar from '../../src/features/studio/components/StudioToolbar'
import { useImportCapabilities } from '../../src/features/studio/components/use-import-capabilities'
import { novelImportApi } from '../../src/features/studio/import-api'

vi.mock('../../src/features/feedback/components/FeedbackDialog', () => ({ default: () => null }))
vi.mock('../../src/features/studio/components/StudioMoreMenu', () => ({ default: () => null }))
vi.mock('../../src/features/studio/agent/components/AgentOperationsCenter', () => ({ default: () => null }))
vi.mock('../../src/features/account/CustomModelSettingsDialog', () => ({ CustomModelSettingsContent: () => null }))
vi.mock('../../src/features/account/InviteCreditsDialog', () => ({ default: () => null }))
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const commandProps: ComponentProps<typeof StudioCommandBar> = {
  perspective: 'work', perspectiveSwitchEnabled: false, onPerspectiveChange: vi.fn(), currentNovelId: 'a', novelTitle: '作品', novelOptions: [],
  onSelectNovel: vi.fn(), onCreateNovel: vi.fn(), onPublish: vi.fn(), onOpenCover: vi.fn(), onOpenMeta: vi.fn(), onExport: vi.fn(), onImport: vi.fn(), onDeleteNovel: vi.fn(),
  documents: { chapters: [], volumes: [], plans: [], plansLoaded: true }, onOpenChapterSettings: vi.fn(), onOpenPlanSettings: vi.fn(),
}

it.each(['work', 'ide'] as const)('starts the %s desktop caption with sidebar, history, and work menus', perspective => {
  const { container } = render(<MemoryRouter><StudioCommandBar {...commandProps} workspaceSidebarOpen
    onWorkspaceSidebarToggle={vi.fn()} perspective={perspective} perspectiveSwitchEnabled /></MemoryRouter>)
  const buttons = Array.from(container.querySelectorAll('.studio-web-caption button'), node => node.getAttribute('aria-label') || node.textContent)
  expect(buttons.slice(0, 9)).toEqual(['折叠左侧栏', '后退', '前进', '作品', '查看', '设计', '发布', '导出', '帮助'])
  expect(container.querySelector('.desktop-product, .desktop-go, .site-announcement-bell')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: perspective === 'ide' ? 'Editor' : 'Studio' }))
  expect(screen.getByRole('button', { name: 'Studio 对话、任务与创作' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Editor 结构、正文与预览' })).toBeTruthy()
})

it.each(['work', 'ide'] as const)('places import immediately above export in the %s work menu regardless of capability', perspective => {
  const onImport = vi.fn()
  render(<MemoryRouter><StudioCommandBar {...commandProps} perspective={perspective} onImport={onImport} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '作品' }))
  const upload = screen.getByRole('button', { name: '一键导入' })
  expect(upload.nextElementSibling).toBe(screen.getByRole('button', { name: '一键导出' }))
  fireEvent.click(upload)
  expect(onImport).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '在当前作品内导入' }))
  expect(onImport).toHaveBeenCalledExactlyOnceWith('current')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '作品' }))
})

beforeAll(async () => { await import('@/features/studio/components/StudioSettingsPanels') })

it('selects another chapter by title from the current work, with keyboard focus returning to the work menu', () => {
  const openChapter = vi.fn()
  const documents = {
    chapters: [
      { id: 'first', title: '启程', orderIndex: 1, volumeId: 'v' },
      { id: 'second', title: '第 2 章 · 回信', orderIndex: 2, volumeId: 'v' },
      { id: 'third', title: '《第三章》', orderIndex: 3, volumeId: 'v' },
    ],
    volumes: [{ id: 'v', title: '海岸线', orderIndex: 1 }], plans: [], plansLoaded: true,
  }
  render(<MemoryRouter><StudioCommandBar {...commandProps} documents={documents} onOpenChapterSettings={openChapter} /></MemoryRouter>)
  const work = screen.getByRole('button', { name: '作品' })
  fireEvent.click(work)
  const meta = screen.getByRole('button', { name: '作品设置' })
  const chapter = screen.getByRole('button', { name: '章节设置' })
  expect(meta.nextElementSibling).toBe(chapter)
  expect(chapter.nextElementSibling).toBe(screen.getByRole('button', { name: '计划设置' }))
  fireEvent.keyDown(chapter, { key: 'ArrowRight' })
  const search = screen.getByRole('textbox', { name: '搜索章节' })
  expect(document.activeElement).toBe(search)
  expect(screen.getByRole('button', { name: '第 3 章' })).toBeTruthy()
  fireEvent.change(search, { target: { value: '回信' } })
  expect(screen.queryByText('第 1 章 · 启程')).toBeNull()
  expect(screen.getByRole('button', { name: '第 2 章 · 回信' })).toBeTruthy()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(openChapter).toHaveBeenCalledWith('second')
  expect(document.activeElement).toBe(work)
})

it('uses the current plan list, including the empty state, and Escape closes one level at a time', () => {
  const openPlan = vi.fn()
  const renderBar = (plans: ComponentProps<typeof StudioCommandBar>['documents']['plans']) => (
    <MemoryRouter><StudioCommandBar {...commandProps} documents={{ ...commandProps.documents, plans }} onOpenPlanSettings={openPlan} /></MemoryRouter>
  )
  const view = render(renderBar([]))
  const work = screen.getByRole('button', { name: '作品' })
  fireEvent.click(work)
  const plan = screen.getByRole('button', { name: '计划设置' })
  fireEvent.click(plan)
  expect(screen.getByRole('status').textContent).toBe('当前作品暂无计划')
  fireEvent.keyDown(screen.getByRole('region', { name: '选择计划' }), { key: 'Escape' })
  expect(document.activeElement).toBe(plan)
  expect(work.getAttribute('aria-expanded')).toBe('true')
  view.rerender(renderBar([{ id: 'synopsis-id', title: '回信的时间线', planKind: 'outline' }]))
  fireEvent.click(plan)
  fireEvent.click(screen.getByRole('button', { name: '回信的时间线' }))
  expect(openPlan).toHaveBeenCalledWith('synopsis-id')
  expect(work.getAttribute('aria-expanded')).toBe('false')
})

it('toolbar import is optional, above export, and returns focus to a persistent trigger', () => {
  const onImport = vi.fn()
  const props: ComponentProps<typeof StudioToolbar> = { currentNovelId: 'a', novelTitle: '作品', novelOptions: [], chapterTitle: '章', chapterStatusLabel: '草稿', wordCountLabel: '0字', saveState: 'idle', saveMessage: '', onOpenMeta: vi.fn(), onOpenAssistant: vi.fn(), onOpenCover: vi.fn(), onEnterImmersive: vi.fn(), onSaveNovel: vi.fn(), onPublishNovel: vi.fn(), onDeleteNovel: vi.fn(), onExport: vi.fn(), onSelectNovel: vi.fn(), onCreateNovel: vi.fn(), perspective: 'ide', onPerspectiveChange: vi.fn() }
  const view = render(<MemoryRouter><StudioToolbar {...props} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
  expect(screen.queryByRole('button', { name: '一键导入' })).toBeNull()
  view.rerender(<MemoryRouter><StudioToolbar {...props} onImport={onImport} /></MemoryRouter>)
  const upload = screen.getByRole('button', { name: '一键导入' })
  expect(upload.nextElementSibling).toBe(screen.getByRole('button', { name: '一键导出' }))
  fireEvent.click(upload)
  expect(onImport).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '在当前作品内导入' }))
  expect(onImport).toHaveBeenCalledExactlyOnceWith('current')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '更多操作' }))
})

it('capability hook fails closed after refetch error and isolates novel/user query keys', async () => {
  const capability = vi.spyOn(novelImportApi, 'capabilities').mockResolvedValue({ enabled: true, overwriteEnabled: false, overwriteVerified: false, restoreEnabled: false, retainsEmptyVolumes: true, aiEnabled: false, sourceBytes: 1000, formats: [], limitations: [] })
  const query = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>
  const hook = renderHook(({ novelId, userId }) => useImportCapabilities(novelId, userId), { wrapper, initialProps: { novelId: 'a', userId: 'u' } })
  await waitFor(() => expect(hook.result.current.data?.enabled).toBe(true))
  capability.mockRejectedValue(new Error('offline'))
  await act(async () => { await hook.result.current.refetch() })
  await waitFor(() => expect(hook.result.current.data).toBeUndefined())
  hook.rerender({ novelId: 'b', userId: '' })
  expect(hook.result.current.data).toBeUndefined()
  expect(capability.mock.calls.every(([novel]) => novel === 'a')).toBe(true)
  hook.unmount(); query.clear()
})

it('drops the history entry from the work menu; it lives in studio settings now', () => {
  render(<MemoryRouter><StudioCommandBar {...commandProps} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '作品' }))
  expect(screen.queryByRole('button', { name: '导入记录与恢复' })).toBeNull()
})

it('exposes the read-only history entry in the settings general panel for the current novel', async () => {
  const onOpenImportHistory = vi.fn()
  const novels = [{ id: 'a', title: '作品', status: 'draft', chapterCount: 2, updatedAt: '2026-09-10' }] as ComponentProps<typeof StudioSettingsDialog>['novels']
  render(<StudioSettingsDialog open section="general" onSectionChange={vi.fn()} onClose={vi.fn()} perspective="work" onPerspectiveChange={vi.fn()} autoFollow={false} onAutoFollowChange={vi.fn()} novelId="a" novels={novels} sessionId={null} onOpenImportHistory={onOpenImportHistory} />)
  fireEvent.click(await screen.findByRole('button', { name: /导入记录与恢复/ }))
  expect(onOpenImportHistory).toHaveBeenCalledOnce()
})

it('opens the shared new work flow before the volume entry', () => {
  const create = vi.fn()
  render(<MemoryRouter><StudioCommandBar {...commandProps} onCreateNovel={create} onCreateVolume={vi.fn()} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '作品' }))
  const button = screen.getByRole('button', { name: '新建作品' })
  expect(button.nextElementSibling).toBe(screen.getByRole('button',{name:'新建卷'}))
  expect(button.nextElementSibling?.textContent).toContain('Ctrl+Alt+V')
  fireEvent.click(button)
  expect(create).toHaveBeenCalledOnce()
})

it.each([['在当前作品内导入', 'current'], ['创建新作品并导入', 'new']])('opens the import destination choice before %s', (label, destination) => {
  const choose = vi.fn()
  render(<MemoryRouter><StudioCommandBar {...commandProps} onImport={choose} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '作品' }))
  fireEvent.click(screen.getByRole('button', { name: '一键导入' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  const trigger = screen.getByRole('button', { name: '一键导入' })
  const choices = screen.getByRole('group', { name: '导入位置' })
  expect(trigger.nextElementSibling).toBe(screen.getByRole('button', { name: '一键导出' }))
  expect(choices.closest('.studio-novel-actions')).toBeNull()
  expect(choices.parentElement?.parentElement).toBe(trigger.closest('.studio-floating-menu'))
  expect(choices.querySelectorAll('button')).toHaveLength(2)
  expect(choose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: label }))
  expect(choose).toHaveBeenCalledExactlyOnceWith(destination)
})

it('switches from chapter settings to the import submenu and returns focus one level at a time', () => {
  render(<MemoryRouter><StudioCommandBar {...commandProps} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '作品' }))
  const chapter = screen.getByRole('button', { name: '章节设置' })
  const trigger = screen.getByRole('button', { name: '一键导入' })
  fireEvent.click(chapter)
  fireEvent.keyDown(trigger, { key: 'ArrowRight' })
  expect(chapter.getAttribute('aria-expanded')).toBe('false')
  const current = screen.getByRole('button', { name: '在当前作品内导入' })
  expect(document.activeElement).toBe(current)
  fireEvent.keyDown(current, { key: 'ArrowDown' })
  const create = screen.getByRole('button', { name: '创建新作品并导入' })
  expect(document.activeElement).toBe(create)
  fireEvent.keyDown(create, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(trigger)
  expect(screen.queryByRole('group', { name: '导入位置' })).toBeNull()
})

it('cancels without choosing a file or creating a work', () => {
  const choose = vi.fn()
  render(<MemoryRouter><StudioCommandBar {...commandProps} onImport={choose} /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: '作品' }))
  const trigger = screen.getByRole('button', { name: '一键导入' })
  fireEvent.click(trigger)
  fireEvent.click(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('group', { name: '导入位置' })).toBeNull()
  expect(choose).not.toHaveBeenCalled()
})

it('names the new work from the selected manuscript or export archive', () => {
  expect(importNovelTitle('长街夜雨-一键导出.zip')).toBe('长街夜雨')
  expect(importNovelTitle('长街夜雨.v2.MD')).toBe('长街夜雨.v2')
  expect(importNovelTitle('长'.repeat(100) + '.doc')).toHaveLength(80)
})


it.each([
  ['Android tablet landscape', 'Android ChevoinkApp/1.0.21', 1280, 800, true],
  ['Android tablet portrait', 'Android ChevoinkApp/1.0.21', 800, 1280, true],
  ['Android native phone', 'Android ChevoinkApp/1.0.21', 390, 844, false],
  ['Android tablet browser', 'Android Chrome/143.0.0.0', 1280, 800, false],
  ['Windows desktop', 'Windows ChevoinkDesktop/1.0.21', 1440, 900, false],
] as const)('only omits displayed menu chords on native tablets (%s), while keeping keyboard and touch actions', (_case, ua, width, height, hidden) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua)
  vi.spyOn(window.screen, 'width', 'get').mockReturnValue(width)
  vi.spyOn(window.screen, 'height', 'get').mockReturnValue(height)
  const onOpenMeta = vi.fn(), onImport = vi.fn(), onWorkspaceSidebarToggle = vi.fn(), onDismissTransient = vi.fn()
  const { container } = render(<MemoryRouter><StudioCommandBar {...commandProps}
    onOpenMeta={onOpenMeta} onImport={onImport} onWorkspaceSidebarToggle={onWorkspaceSidebarToggle}
    onDismissTransient={onDismissTransient} /></MemoryRouter>)
  const menu = screen.getByRole('button', { name: '作品' })
  expect(menu.getAttribute('title')).toBe(hidden ? null : 'Alt+W')
  expect(screen.getByRole('button', { name: '展开左侧栏' }).getAttribute('title')?.includes('Ctrl+B')).toBe(!hidden)
  expect(container.querySelectorAll('.desktop-history-tip kbd')).toHaveLength(hidden ? 0 : 2)
  expect(screen.getByRole('button', { name: '后退' }).getAttribute('aria-keyshortcuts')).toBe('Control+[')
  fireEvent.keyDown(window, { key: 'w', altKey: true })
  expect(menu.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('button', { name: '新建作品' }).textContent?.includes('Ctrl+Alt+Shift+N')).toBe(!hidden)
  const importButton = screen.getByRole('button', { name: '一键导入' })
  fireEvent.click(importButton)
  const current = screen.getByRole('button', { name: '在当前作品内导入' })
  expect(current.textContent?.includes('Ctrl+Alt+I')).toBe(!hidden)
  fireEvent.click(current)
  expect(onImport).toHaveBeenCalledExactlyOnceWith('current')
  fireEvent.keyDown(window, { key: 'm', ctrlKey: true, altKey: true })
  expect(onOpenMeta).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
  expect(onWorkspaceSidebarToggle).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(window, { key: '[', ctrlKey: true })
  expect(onDismissTransient).toHaveBeenCalledTimes(1)
})
