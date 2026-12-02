// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'

import { getAccountDocs } from '../../src/features/account/docs-content'
import { helpKeys, helpSectionIds } from '../../shared/contracts/site-content'
import AccountDocsPage from '../../src/features/account/AccountDocsPage'

const mocks = vi.hoisted(() => ({ policy: vi.fn() }))
vi.mock('../../src/features/account/credits-api', () => ({ fetchPublicCreditPolicy: mocks.policy }))
vi.mock('../../src/features/account/AccountLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../../src/features/site-content/public-api', () => ({ usePublicSiteContent: () => ({ data: undefined }) }))

afterEach(cleanup)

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

    fireEvent.change(screen.getByRole('combobox', { name: '选择文档' }), { target: { value: 'plan' } })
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
