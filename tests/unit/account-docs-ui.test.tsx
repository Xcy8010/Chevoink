// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'

import { getAccountDocs } from '../../src/features/account/docs-content'
import { helpKeys, helpSectionIds } from '../../shared/contracts/site-content'
import AccountDocsPage from '../../src/features/account/AccountDocsPage'
import { useShellStore } from '../../src/store/useShellStore'
import type { User } from '../../shared/contracts'

const mocks = vi.hoisted(() => ({ policy: vi.fn(), request: vi.fn(), native: false }))
vi.mock('../../src/app/api-client', () => ({ requestJson: mocks.request }))
vi.mock('../../src/lib/native-app', () => ({ isNativeApp: () => mocks.native }))
vi.mock('../../src/features/account/credits-api', () => ({ fetchPublicCreditPolicy: mocks.policy }))
vi.mock('../../src/features/account/AccountLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../../src/features/site-content/public-api', () => ({ usePublicSiteContent: () => ({ data: undefined }) }))

afterEach(() => {
  cleanup()
  mocks.native = false
  mocks.request.mockReset()
})

it('opens the account security help even if the public Credits policy cannot be read', async () => {
  mocks.policy.mockRejectedValue(new Error('policy unavailable'))
  const scrollIntoView = vi.fn()
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  try {
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/account/docs?doc=faq#doc-security']}>
      <AccountDocsPage />
    </MemoryRouter></QueryClientProvider>)

    await waitFor(() => expect(client.getQueryState(['credits', 'public-policy'])?.status).toBe('error'))
    expect(screen.getByRole('heading', { name: '常见问题' })).toBeTruthy()
    const security = screen.getByRole('heading', { name: '如何验证邮箱、手机号或修改密码' })
    expect(security.id).toBe('doc-security')
    expect(scrollIntoView.mock.instances[0]).toBe(security)
    expect(screen.getByText(/可以验证原地址/)).toBeTruthy()
    expect(screen.queryByText(/等待每日 15:00/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '选择文档' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '套餐说明' }))
    expect(await screen.findByText('暂时无法读取当前套餐政策。')).toBeTruthy()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(screen.getByRole('article').closest('.account-help'))
    expect(screen.queryByRole('heading', { name: '免费版套餐' })).toBeNull()
    expect(screen.queryByRole('heading', { name: '公测版套餐' })).toBeNull()

    act(() => { client.setQueryData(['credits', 'public-policy'], { publicBetaEnabled: true, publicBetaRevision: 2, planLabel: '公测版' }) })
    expect(await screen.findByRole('heading', { name: '公测版套餐' })).toBeTruthy()
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
})


it.each([false, true])('shows and refreshes actual release notes and Beijing dates in both document layouts (native: %s)', async native => {
  mocks.native = native
  mocks.policy.mockResolvedValue({ publicBetaEnabled: false })
  const first = { releaseId: 'r115', label: '稳定版 r115', revision: 115, action: 'full_release',
    releasedAt: '2026-12-08T18:25:10.000Z', notes: { features: ['同步的新增功能'], fixes: [], changes: [] } }
  const second = { ...first, releaseId: 'r116', label: '稳定版 r116', revision: 116,
    releasedAt: '2026-12-09T01:00:00.000Z', notes: { features: [], fixes: ['同步的实际修复'], changes: [] } }
  mocks.request.mockResolvedValueOnce({ stable: [first], test: null }).mockResolvedValue({ stable: [second, first], test: null })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/account/docs?doc=changelog#doc-stable-115']}>
    <AccountDocsPage />
  </MemoryRouter></QueryClientProvider>)

  const firstHeading = await screen.findByRole('heading', { name: first.label })
  expect(firstHeading.id).toBe('doc-stable-115')
  expect(document.activeElement).toBe(firstHeading)
  const contents = within(screen.getByRole('navigation', { name: '本页目录' }))
  const toggle = contents.getByRole('button', { name: '本页目录' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(contents.queryByText(first.label)).toBeNull()
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(contents.getByText(first.label)).toBeTruthy()
  expect(screen.getByText('2026-12-09 02:25:10').getAttribute('datetime')).toBe(first.releasedAt)
  expect(screen.getByText('同步的新增功能')).toBeTruthy()
  expect(screen.getByText('早期更新')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Agent 3.5 与多窗口协作' }).id).toBe('doc-v3')

  await act(async () => { await client.invalidateQueries({ queryKey: ['app-release', 'changelog'] }) })
  const latest = await screen.findByRole('heading', { name: second.label })
  expect(contents.getByText(second.label)).toBeTruthy()
  fireEvent.click(toggle)
  expect(contents.queryByText(second.label)).toBeNull()
  expect(latest.isConnected).toBe(true)
  expect(latest.compareDocumentPosition(firstHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByText('2026-12-09 09:00:00').getAttribute('datetime')).toBe(second.releasedAt)
  expect(screen.getByText('同步的实际修复')).toBeTruthy()
})

it('drops assigned test notes immediately when the account changes', async () => {
  const previousUser = useShellStore.getState().sessionUser
  const test = { releaseId: 'r-next', label: 'Synthetic candidate', revision: 12, action: 'assign_test',
    releasedAt: '2026-12-08T18:25:10.000Z', notes: { features: ['测试通道限定说明'], fixes: [], changes: [] } }
  mocks.request.mockResolvedValueOnce({ stable: [], test })
  mocks.request.mockReturnValueOnce(new Promise(() => {}))
  useShellStore.setState({ sessionUser: { id: 'assigned-test-user' } as User })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  try {
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/account/docs?doc=changelog']}>
      <AccountDocsPage />
    </MemoryRouter></QueryClientProvider>)
    expect(await screen.findByText('测试通道限定说明')).toBeTruthy()
    act(() => useShellStore.setState({ sessionUser: null }))
    expect(screen.queryByText('测试通道限定说明')).toBeNull()
  } finally {
    cleanup()
    useShellStore.setState({ sessionUser: previousUser })
  }
})

it('preserves the published directory keys, order and every legacy section anchor', () => {
  const docs = getAccountDocs(true)
  expect(docs.map(doc => doc.key)).toEqual([...helpKeys])
  for (const doc of docs) expect(doc.sections.map(section => section.id)).toEqual(helpSectionIds[doc.key])
})

it('finds a topic in paragraph text and navigates to its shareable section', async () => {
  mocks.policy.mockResolvedValue({ publicBetaEnabled: false })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/account/docs']}>
    <AccountDocsPage />
  </MemoryRouter></QueryClientProvider>)
  expect(screen.getByRole('heading', { name: '使用指南' })).toBeTruthy()
  const catalog = screen.getByRole('region', { name: '文档目录' })
  expect(within(catalog).getAllByRole('link')).toHaveLength(21)
  fireEvent.click(screen.getByRole('button', { name: '阅读与社区' }))
  expect(within(catalog).getAllByRole('link')).toHaveLength(3)
  fireEvent.click(screen.getByRole('button', { name: '全部', exact: true }))
  const search = screen.getByRole('searchbox', { name: '搜索帮助文档' })
  fireEvent.change(search, { target: { value: 'Android' } })
  const result = screen.getByRole('link', { name: /账号设置与客户端下载/ })
  expect(result.getAttribute('href')).toBe('/account/docs?doc=settings#doc-preferences')
  expect(result.getAttribute('target')).toBeNull()
  const article = result.getAttribute('href')!
  cleanup()
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[article]}>
    <AccountDocsPage />
  </MemoryRouter></QueryClientProvider>)
  const section = await screen.findByRole('heading', { name: '账号设置与客户端下载' })
  expect(section.id).toBe('doc-preferences')
  expect(document.activeElement).toBe(section)
  expect(screen.getByRole('navigation', { name: '本页目录' })).toBeTruthy()
  const back = screen.getByRole('link', { name: '返回使用指南' })
  expect(back.getAttribute('target')).toBeNull()
  cleanup()
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[back.getAttribute('href')!]}>
    <AccountDocsPage />
  </MemoryRouter></QueryClientProvider>)
  const indexSearch = screen.getByRole('searchbox', { name: '搜索帮助文档' })
  fireEvent.change(indexSearch, { target: { value: 'nothing-matches-this-term' } })
  expect(screen.getByRole('status').textContent).toContain('没有找到匹配')
  fireEvent.keyDown(indexSearch, { key: 'Escape' })
  expect(screen.getByRole('heading', { name: '全部指南' })).toBeTruthy()
})
