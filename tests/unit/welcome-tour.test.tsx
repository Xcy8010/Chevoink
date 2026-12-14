// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'

import type { PropsWithChildren } from 'react'
import WelcomePage from '../../src/features/account/WelcomePage'
import WelcomeStories from '../../src/features/account/WelcomeStories'
import { fetchPublicCreditPolicy } from '../../src/features/account/credits-api'

vi.mock('../../src/features/account/credits-api', () => ({ fetchPublicCreditPolicy: vi.fn() }))
vi.mock('../../src/features/account/AccountLayout', () => ({ default: ({ children }: PropsWithChildren) => <main>{children}</main> }))

function openTour(agent: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<MemoryRouter><QueryClientProvider client={client}><WelcomeStories /></QueryClientProvider></MemoryRouter>)
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it.each([
  ['Windows NT', true, '公测版', '下载 Windows 版', '#windows'],
  ['Android', false, '免费版', '下载 Android 版', '#android'],
] as const)('shows the paid catalogue and the matching %s download', async (agent, beta, label, action, section) => {
  vi.mocked(fetchPublicCreditPolicy).mockResolvedValue({ plan: beta ? 'public_beta' : 'free', planLabel: label, publicBetaRevision: 1, publicBetaEnabled: beta })
  openTour(agent)
  const plans = within(screen.getByRole('region', { name: '开始使用' }))
  expect(await plans.findByRole('heading', { name: "Plus" })).toBeTruthy()
  expect(plans.getByRole('link', { name: '获取 Pro' }).getAttribute('href')).toBe('/plan?select=pro69')
  expect(plans.getByRole('link', { name: '获取 Ultra' }).getAttribute('href')).toBe('/plan?select=ultra')
  const closing = within(screen.getByRole('region', { name: '用启创墨域，写下你的故事' }))
  expect(closing.getByRole('link', { name: action }).getAttribute('href')).toBe('/account/download' + section)
})

it('keeps plan details accessible when the public price cannot be loaded', async () => {
  vi.mocked(fetchPublicCreditPolicy).mockRejectedValue(new Error('offline'))
  openTour('iPhone')
  expect(await screen.findByRole('heading', { name: 'Ultra' })).toBeTruthy()
  expect(screen.queryByText('¥0')).toBeNull()
  expect(screen.getByRole('link', { name: '获取 Pro' }).getAttribute('href')).toBe('/plan?select=pro69')
  expect(screen.getByRole('link', { name: '下载客户端', exact: true }).getAttribute('href')).toBe('/account/download')
})

it.each([['Mozilla/5.0 (Windows NT 10.0)', '_blank'], ['ChevoinkApp/1.0.18', null]] as const)('opens Studio from the primary Welcome action on %s', (userAgent, target) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  const client = new QueryClient()
  render(<MemoryRouter initialEntries={['/welcome']}><QueryClientProvider client={client}>
    <Routes>
      <Route path="/welcome" element={<WelcomePage />} />
      <Route path="/studio" element={<h1>创作区</h1>} />
    </Routes>
  </QueryClientProvider></MemoryRouter>)
  const action = screen.getByRole('link', { name: '立即体验' })
  expect(action.getAttribute('href')).toBe('/studio')
  expect(action.getAttribute('target')).toBe(target)
  if (target) {
    expect(action.getAttribute('rel')).toBe('noopener noreferrer')
  } else {
    fireEvent.click(action)
    expect(screen.getByRole('heading', { name: '创作区' })).toBeTruthy()
  }
})

it.each(['Android 14 Mobile', 'iPhone', 'Android Mobile QQ/9.1', 'iPhone MicroMessenger/8.0', 'Mobile MQQBrowser/6.2 MicroMessenger/8.0'])('opens Studio without a browser link or popup on %s', agent => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  render(<MemoryRouter initialEntries={['/welcome']}><QueryClientProvider client={new QueryClient()}>
    <Routes>
      <Route path="/welcome" element={<WelcomePage />} />
      <Route path="/studio" element={<h1>创作区</h1>} />
    </Routes>
  </QueryClientProvider></MemoryRouter>)
  const action = screen.getByRole('button', { name: '立即体验' })
  expect(action.closest('a')).toBeNull()
  fireEvent.click(action)
  expect(screen.getByRole('heading', { name: '创作区' })).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
})
