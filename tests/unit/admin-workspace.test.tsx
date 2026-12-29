// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import AdminLayout, { AdminConfirmDialog } from '../../src/features/admin/AdminLayout'
import { adminNavigation, adminPages, searchAdminPages } from '../../src/features/admin/admin-navigation'
import { useAdminQueryState } from '../../src/features/admin/admin-query-state'
vi.mock('../../src/features/admin/admin-shared', async original => ({ ...await original<object>(), useAdminSession: () => ({ admin: { id: 'fixture-admin', nickname: '演示管理员', isSuperAdmin: true }, denied: false, isLoading: false }) }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ error: vi.fn() }) }))
vi.mock('@/app/api-client', async original => ({
  ...await original<object>(),
  requestJson: async () => ({ pages:[], version:0, viewerId: 'fixture-admin', items: [], serverNow: '2026-11-14T00:00:00.000Z', nextBoundaryAt: null }),
}))
afterEach(cleanup)

function renderLayout(initialEntries = ['/admin'], title = '示例') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={initialEntries}><AdminLayout><h1>{title}</h1></AdminLayout></MemoryRouter></QueryClientProvider>)
}
it('maps management routes and searches only page/action definitions', () => {
  expect(adminNavigation.flatMap(g=>g.items)).toHaveLength(14)
  expect(searchAdminPages('小墨', false).map(page => page.to)).toEqual(['/admin/ink-runs'])
  expect(adminNavigation.find(group => group.label === '创作与模型')?.items.map(page => page.to).slice(0, 2))
    .toEqual(['/admin/creation-records', '/admin/ink-runs'])
  expect(searchAdminPages('邮件',false).some(page=>page.to==='/admin/email')).toBe(false)
  expect(searchAdminPages('退款').map(page => page.to)).toEqual(['/admin/orders','/admin/orders?tab=refunds'])
  expect(new Set(adminPages.map(page => page.to)).size).toBe(adminPages.length)
  expect(adminPages.some(page => page.to === '/admin/testers')).toBe(false)
  expect(searchAdminPages('测试员').map(page => page.to)).toContain('/admin/users')
  expect(searchAdminPages('投递').map(page => page.to)).toContain('/admin/email')
  expect(searchAdminPages('协议').map(page => page.to)).toEqual(['/admin/models', '/admin/content'])
  expect(searchAdminPages('用户正文')).toEqual([])
})
it('offers direct mobile models, grouped page search, and collapsible business groups', () => {
  renderLayout(['/admin/users'], '用户结果')
  expect(screen.queryByRole('button', { name: '通知中心' })).toBeNull()
  expect(screen.getByRole('button', { name: '用户与服务' }).getAttribute('aria-expanded')).toBe('true')
  fireEvent.change(screen.getByRole('textbox', { name: '搜索后台页面及操作' }), { target: { value: '协议' } })
  expect(screen.getByRole('region', { name: '页面搜索结果' }).textContent).toContain('模型配置公告与帮助政策')
  fireEvent.click(screen.getByRole('button', { name: '打开导航' }))
  const dialog = screen.getByRole('dialog', { name: '全部管理页面' })
  expect(dialog).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('opens the shared governance workspace from the desktop and mobile menus on a legacy deep link', () => {
  renderLayout(['/admin/governance/appeals'])
  const desktop = within(screen.getByRole('navigation', { name: '后台业务导航' }))
  expect(desktop.getByRole('button', { name: '内容与社区' }).getAttribute('aria-expanded')).toBe('true')
  expect(desktop.getByRole('link', {name:'举报与申诉'}).getAttribute('aria-current')).toBe('page')
  fireEvent.click(screen.getByRole('button', { name: '打开导航' }))
  const mobile = within(screen.getByRole('dialog', { name: '全部管理页面' }))
  for (const nav of [mobile]) {
    const link = nav.getByRole('link', { name: '举报与申诉' })
    expect(link.getAttribute('href')).toBe('/admin/governance')
    expect(link.getAttribute('aria-current')).toBe('page')
  }
})
it('separates model settings from usage on usage deep links', () => {
  renderLayout(['/admin/tokens'])
  const sidebar = within(screen.getByRole('navigation', { name: '后台业务导航' }))
  expect(sidebar.getByRole('link', { name: '用量与费用' }).getAttribute('aria-current')).toBe('page')
  const tabs = sidebar
  expect(tabs.getByRole('link', { name: '模型配置' }).getAttribute('href')).toBe('/admin/models')
})
function QueryProbe() {
  const [search, setSearch] = useAdminQueryState('q', '')
  const [page, setPage] = useAdminQueryState('page', '1')
  const location = useLocation()
  const navigate = useNavigate()
  return <><output>{location.search}</output><button onClick={() => { setSearch('river'); setPage('1') }}>筛选</button><button onClick={() => navigate('/admin/users?q=other&page=4')}>另一个视图</button><button onClick={() => navigate(-1)}>返回</button><p>{search}/{page}</p></>
}
it('composes filter/page updates without losing unrelated URL state and restores browser-back state', () => {
  render(<MemoryRouter initialEntries={['/admin/users?page=3&type=author']}><QueryProbe /></MemoryRouter>)
  fireEvent.click(screen.getByText('筛选'))
  expect(screen.getByRole('status').textContent).toContain('q=river')
  expect(screen.getByRole('status').textContent).toContain('type=author')
  expect(screen.getByRole('status').textContent).not.toContain('page=3')
  fireEvent.click(screen.getByText('另一个视图'))
  expect(screen.getByText('other/4')).toBeTruthy()
  fireEvent.click(screen.getByText('返回'))
  expect(screen.getByText('river/1')).toBeTruthy()
})
it('names dangerous confirmation, requires exact text and traps keyboard focus', () => {
  const confirm = vi.fn(), cancel = vi.fn()
  render(<AdminConfirmDialog open title="删除演示对象" description="保留历史回执" confirmText="演示对象" onCancel={cancel} onConfirm={confirm} />)
  expect(screen.getByRole('dialog', { name: '删除演示对象' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '确认' }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: '输入确认文本' }), { target: { value: '演示对象' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  expect(confirm).toHaveBeenCalledOnce()
  const last = screen.getByRole('button', { name: '确认' }); last.focus()
  fireEvent.keyDown(document, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('textbox'))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(cancel).toHaveBeenCalledOnce()
})

it('closes the mobile navigation and releases its focus trap at the desktop breakpoint', () => {
  let resize: (() => void) | undefined
  const desktop = { matches: false, addEventListener: (_type: string, callback: () => void) => { resize = callback }, removeEventListener: vi.fn() }
  vi.stubGlobal('matchMedia', () => desktop)
  renderLayout()
  fireEvent.click(screen.getByRole('button', { name: '打开导航' }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  desktop.matches = true
  fireEvent(window, new Event('resize'))
  // matchMedia change is driven explicitly; jsdom has no responsive layout.
  act(() => resize?.())
  expect(screen.queryByRole('dialog')).toBeNull()
  vi.unstubAllGlobals()
})

it('collapses desktop sidebar without leaving invisible navigation focus targets and persists preference', () => {
  localStorage.removeItem('chevoink-admin-sidebar-collapsed')
  renderLayout()
  fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
  expect(screen.getByRole('button', { name: '展开侧栏' }).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('navigation', { name: '后台业务导航' })).toBeNull()
  expect(localStorage.getItem('chevoink-admin-sidebar-collapsed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }))
  expect(screen.getByRole('navigation', { name: '后台业务导航' })).toBeTruthy()
  localStorage.removeItem('chevoink-admin-sidebar-collapsed')
})

it('moves keyboard focus among page matches and returns to search on Escape', () => {
  renderLayout()
  const input = screen.getByRole('textbox', { name: '搜索后台页面及操作' })
  fireEvent.keyDown(document, { key: 'k', ctrlKey: true })
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: '协议' } })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  const [first, second] = within(screen.getByRole('region', {name:'页面搜索结果'})).getAllByRole('link')
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, {key:'ArrowDown'})
  expect(document.activeElement).toBe(second)
  fireEvent.keyDown(second, {key:'Escape'})
  expect(document.activeElement).toBe(input)
  expect(screen.queryByRole('region', {name:'页面搜索结果'})).toBeNull()
})

it('only dismisses the topmost confirmation on a single Escape', () => {
  const parent = vi.fn(), child = vi.fn()
  render(<>
    <AdminConfirmDialog open title="父层" description="第一层" onCancel={parent} onConfirm={vi.fn()} />
    <AdminConfirmDialog open title="子层" description="第二层" onCancel={child} onConfirm={vi.fn()} />
  </>)
  fireEvent.keyDown(document, {key:'Escape'})
  expect(child).toHaveBeenCalledOnce()
  expect(parent).not.toHaveBeenCalled()
})
