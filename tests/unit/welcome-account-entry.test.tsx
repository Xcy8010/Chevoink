// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import AccountExternalLink from '../../src/features/account/AccountExternalLink'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import WebMasthead from '../../src/features/account/WebMasthead'
import WebPageLink from '../../src/features/account/WebPageLink'

const state = vi.hoisted(() => ({ sessionUser: null as { id: string } | null }))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (select: (store: typeof state) => unknown) => select(state),
}))

function visit(url: string) {
  render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[url]}><WebMasthead/></MemoryRouter>
  </QueryClientProvider>)
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); state.sessionUser = null })

it.each(['/welcome', '/welcome/?from=local#tour'])('returns a guest to the original welcome URL after signing in from %s', url => {
  visit(url)
  expect(screen.queryByRole('link', { name: '我的账户' })).toBeNull()
  const login = screen.getByRole('link', { name: '登录' })
  expect(login.getAttribute('target')).toBeNull()
  expect(login.getAttribute('href')).toBe('/login?' + new URLSearchParams({ redirect: url }))
})

it('opens the account directly for a signed-in author', () => {
  state.sessionUser = { id: 'test-author' }
  visit('/welcome')
  const account = screen.getByRole('link', { name: '我的账户' })
  expect(account.getAttribute('target')).toBeNull()
  expect(account.getAttribute('href')).toBe('/account/profile')
})

it('continues to return help readers to their article after login', () => {
  visit('/account/docs?doc=quick-start#doc-first-novel')
  const url = new URL(screen.getByRole('link', { name: '登录' }).getAttribute('href')!, 'http://localhost')
  expect(url.searchParams.get('redirect')).toBe('/account/docs?doc=quick-start#doc-first-novel')
})

it.each([
  ['Mozilla/5.0 (Windows NT 10.0)', '_blank'],
  ['Mozilla/5.0 (Linux; Android 13) Mobile', null],
  ['ChevoinkApp/1.0.18', null],
  ['ChevoinkDesktop/1.0.12', null],
])('sets the public app link destination for %s', (userAgent, target) => {
  vi.stubGlobal('navigator', { userAgent })
  render(<MemoryRouter initialEntries={['/welcome']}>
    <WebPageLink to="/studio">创作工作台</WebPageLink>
    <WebPageLink to="/community">墨域社区</WebPageLink>
    <WebPageLink to="/account/docs?doc=faq">指南</WebPageLink>
  </MemoryRouter>)
  for (const [label, href] of [['创作工作台', '/studio'], ['墨域社区', '/community']]) {
    const link = screen.getByRole('link', { name: label })
    expect(link.getAttribute('href')).toBe(href)
    expect(link.getAttribute('target')).toBe(target)
  }
  expect(screen.getByRole('link', { name: '指南' }).getAttribute('target')).toBeNull()
})

function Destination() {
  const { pathname, search, hash, state } = useLocation()
  return <output>{pathname + search + hash + (state?.source ?? '')}</output>
}

it.each(['Android Mobile QQ/9.1', 'iPhone MicroMessenger/8', 'Mobile MQQBrowser/6'])('routes in place without exposing a native navigation link on %s', userAgent => {
  vi.stubGlobal('navigator', { userAgent })
  render(<MemoryRouter initialEntries={['/welcome']}>
    <WebPageLink to="/community" state={{ source: 'welcome' }}>社区</WebPageLink>
    <WebPageLink to="/">首页</WebPageLink>
    <WebPageLink to="/studio" onClick={event => event.preventDefault()}>取消</WebPageLink>
    <AccountExternalLink href="/account/docs?doc=faq#help">指南</AccountExternalLink>
    <AccountExternalLink href="https://example.test/">外部</AccountExternalLink>
    <AccountExternalLink href="/file" download="">文件</AccountExternalLink>
    <Destination />
  </MemoryRouter>)
  const link = (name: string) => screen.getByRole('link', { name })
  for (const label of ['社区', '首页', '指南']) {
    expect(link(label).hasAttribute('href')).toBe(false)
    expect(link(label).hasAttribute('target')).toBe(false)
  }
  fireEvent.click(link('社区'))
  expect(screen.getByRole('status').textContent).toBe('/communitywelcome')
  fireEvent.keyDown(link('指南'), { key: 'Enter' })
  fireEvent.click(link('取消'))
  expect(screen.getByRole('status').textContent).toBe('/account/docs?doc=faq#help')
  fireEvent.click(link('首页'))
  expect(screen.getByRole('status').textContent).toBe('/?view=home')
  expect(link('外部').getAttribute('href')).toBe('https://example.test/')
  expect(link('文件').getAttribute('href')).toBe('/file')
})
