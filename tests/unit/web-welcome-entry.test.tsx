// @vitest-environment jsdom
import { useLayoutEffect, type PropsWithChildren } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { User } from '../../shared/contracts'
import { AppRoutes } from '../../src/app/AppRouter'
import { useShellStore } from '../../src/store/useShellStore'

const featureLoad = vi.hoisted(() => Promise.withResolvers<void>())
const documentsLoad = vi.hoisted(() => Promise.withResolvers<void>())

vi.mock('../../src/app/routes/AccountAccessGate', () => ({ default: ({ children }: PropsWithChildren) => children }))
vi.mock('../../src/app/route-config', async () => {
  const { lazy } = await import('react')
  const { Link } = await import('react-router-dom')
  const Features = lazy(async () => {
    await featureLoad.promise
    return { default: () => <h1>功能介绍</h1> }
  })
  const Documents = lazy(async () => {
    await documentsLoad.promise
    return { default: () => <h1>使用指南</h1> }
  })
  return { appRoutes: [
    { path: '/', useShell: false, element: <p>墨域首页</p> },
    { path: '/studio', useShell: false, element: <p>创作区</p> },
    { path: '/welcome', useShell: false, element: <><Link to="/studio">立即体验</Link><Link to="/features">功能</Link></> },
    { path: '/features', useShell: false, element: <Features /> },
    { path: '/account/docs', useShell: false, fallback: <span data-test-shimmer>闪动骨架</span>, element: <Documents /> },
  ] }
})

it('keeps the welcome page visible until a new web page has loaded', async () => {
  const { container } = openPage('/welcome')
  fireEvent.click(screen.getByRole('link', { name: '功能' }))
  expect(screen.getByRole('link', { name: '立即体验' })).toBeTruthy()
  expect(container.querySelector('[data-route-loading]')).toBeNull()

  await act(async () => { featureLoad.resolve() })
  expect(screen.getByRole('heading', { name: '功能介绍' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: '立即体验' })).toBeNull()
})

it('waits for a cold document route without mounting the configured shimmer', async () => {
  const { container } = openPage('/account/docs?doc=faq#doc-security')
  expect(container.querySelector('[data-route-loading]')).toBeTruthy()
  expect(container.querySelector('[data-test-shimmer]')).toBeNull()

  await act(async () => { documentsLoad.resolve() })
  expect(screen.getByRole('heading', { name: '使用指南' }).closest('.welcome-route-entry')).toBeTruthy()
  expect(container.querySelector('[data-route-loading]')).toBeNull()
})

function Address() {
  const location = useLocation()
  return <output>{location.pathname + location.search + location.hash}</output>
}
function openPage(url: string) {
  const client = new QueryClient()
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}>
    <AppRoutes /><Address />
  </MemoryRouter></QueryClientProvider>)
}
beforeEach(() => {
  useShellStore.setState({ explicitlySignedOut: false, authStatus: 'guest', sessionUser: null })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('welcomes a returning guest on a new site visit and lets the primary action open Studio', () => {
  const first = openPage('/')
  const start = screen.getByRole('link', { name: '立即体验' })
  expect(screen.getByRole('status').textContent).toBe('/welcome')
  fireEvent.click(start)
  expect(screen.getByText('创作区')).toBeTruthy()
  first.unmount()
  openPage('/')
  expect(screen.getByRole('status').textContent).toBe('/welcome')
})

it.each(['/?invite=demo', '/#chapter', '/account/docs?doc=faq#doc-security'])('preserves the first deep link %s', url => {
  openPage(url)
  expect(screen.getByRole('status').textContent).toBe(url)
})

it.each(['ChevoinkApp/1.0.0', 'ChevoinkDesktop/1.0.0'])('opens the home page in native shell %s', marker => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 ' + marker)
  openPage('/')
  expect(screen.getByText('墨域首页')).toBeTruthy()
  expect(useShellStore.getState().explicitlySignedOut).toBe(false)
})

it('keeps fullscreen preferences without treating an old welcome visit as a sign-out', async () => {
  localStorage.setItem('chevoink-shell', JSON.stringify({ version: 0, state: { fullscreenEnabled: true } }))
  await useShellStore.persist.rehydrate()
  openPage('/')
  expect(screen.getByText('立即体验')).toBeTruthy()
  expect(useShellStore.getState().fullscreenEnabled).toBe(true)
})

it.each(['reload','back_forward'])('keeps the home page on %s', type => {
  vi.stubGlobal('performance', Object.assign(Object.create(performance), { getEntriesByType: () => [{ type }] }))
  openPage('/')
  expect(screen.getByText('墨域首页')).toBeTruthy()
})

it.each(['Windows NT', 'iPhone Mobile', 'Android Mobile ChevoinkApp/1.0.20'])('waits for the %s session check before opening Studio', platform => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 ' + platform)
  useShellStore.setState({ authStatus: 'checking' })
  openPage('/')
  expect(screen.queryByText('立即体验')).toBeNull()
  act(() => useShellStore.getState().syncSessionUser({ user: { id: 'author' } as User, unreadMessageCount: 0, unreadNotificationCount: 0 }))
  expect(screen.getByText('创作区')).toBeTruthy()
})

it.each([
  ['Windows NT ChevoinkDesktop/1.0.12', '创作区'],
  ['iPhone Mobile', '创作区'],
  ['Android Mobile', '创作区'],
  ['Android Mobile ChevoinkApp/1.0.14', '创作区'],
])('opens the expected signed-in landing page for %s', (platform, page) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 ' + platform)
  useShellStore.getState().setAuthenticated({ user: { id: 'author' } as User })
  openPage('/')
  expect(screen.getByText(page)).toBeTruthy()
})

it.each(['iPhone Mobile', 'Android Mobile ChevoinkApp/1.0.20'])('keeps an authenticated %s reload or browser back on the real home route', platform => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 ' + platform)
  useShellStore.getState().setAuthenticated({ user: { id: 'author' } as User })
  for (const type of ['reload', 'back_forward']) {
    vi.stubGlobal('performance', Object.assign(Object.create(performance), { getEntriesByType: () => [{ type }] }))
    const view = openPage('/')
    expect(screen.getByText('墨域首页')).toBeTruthy()
    view.unmount()
  }
})

it('remembers an explicit sign-out through guest checks and clears it on sign-in', async () => {
  useShellStore.getState().setGuest('logout')
  await useShellStore.persist.rehydrate()
  useShellStore.getState().setGuest()
  const page = openPage('/')
  expect(screen.getByText('墨域首页')).toBeTruthy()
  page.unmount()
  useShellStore.getState().setAuthenticated({ user: { id: 'author' } as User })
  expect(useShellStore.getState().explicitlySignedOut).toBe(false)
  useShellStore.getState().setGuest()
  openPage('/')
  expect(screen.getByText('立即体验')).toBeTruthy()
})

it.each(['Android Mobile ChevoinkApp/1.0.20','iPhone Mobile'])('keeps a loading marker on the %s authenticated redirect commit until Studio mounts', platform => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 ' + platform)
  useShellStore.setState({ authStatus: 'checking' })
  const commits: boolean[] = []
  function CommitProbe() {
    const status = useShellStore(state => state.authStatus)
    const location = useLocation()
    useLayoutEffect(() => {
      if (status === 'authenticated' && location.pathname === '/') {
        commits.push(Boolean(document.querySelector('span[hidden][data-route-loading]')))
      }
    }, [status, location.pathname])
    return null
  }
  const client = new QueryClient()
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/']}>
    <AppRoutes /><CommitProbe />
  </MemoryRouter></QueryClientProvider>)
  act(() => useShellStore.getState().syncSessionUser({ user: { id: 'author' } as User, unreadMessageCount: 0, unreadNotificationCount: 0 }))
  expect(commits).toEqual([true])
  expect(screen.getByText('创作区')).toBeTruthy()
  expect(document.querySelector('span[hidden][data-route-loading]')).toBeNull()
})
