// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import WebMasthead from '../../src/features/account/WebMasthead'

const state = vi.hoisted(() => ({ sessionUser: null as { id: string } | null }))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (select: (store: typeof state) => unknown) => select(state),
}))

function visit(url: string) {
  render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[url]}><WebMasthead/></MemoryRouter>
  </QueryClientProvider>)
}

afterEach(() => { cleanup(); state.sessionUser = null })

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
