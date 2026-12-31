// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { authRedirectPath } from '@/features/account/auth-api'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { assistantRoute } from '@/features/ink-assistant/ink-client'
import { inkVisits } from '@/features/ink-assistant/ink-situation'
import { InkWorkspace } from '@/features/ink-assistant/InkWorkspace'
import StudioPage from '@/pages/StudioPage'
import { useShellStore } from '@/store/useShellStore'

const { me, create, sessions } = vi.hoisted(() => ({ me: vi.fn(), create: vi.fn(), sessions: vi.fn() }))
vi.mock('@/features/community/api', () => ({ getMe: me }))
vi.mock('@/features/studio/agent/agentApi', () => ({ fetchAgentSessions: sessions }))
vi.mock('@/features/studio/api', () => ({ createNovelWorkspace: create, getStudioPayload: async () => ({}) }))
vi.mock('@/features/ink-assistant/ink-window-settings', () => ({ InkWindowControls: () => <p>window controls</p> }))
vi.mock('@/features/studio/StudioWorkspace', () => ({
  default: function Workspace({ inkHostNovelId }: { inkHostNovelId?: string }) {
    const { pathname, search } = useLocation()
    const navigate = useNavigate()
    const host = useParams().novelId ?? inkHostNovelId
    const full = assistantRoute(pathname, search)
    const route = useMemo(() => inkVisits().route(pathname, full), [pathname, full])
    const ink = { owner: 'author', full, novelId: route.novelId, binding: route.binding } as InkSessionState
    const sessionId = new URLSearchParams(search).get('session') ?? 'task-' + host
    return <InkContext.Provider value={ink}>
      <p>{pathname + search}</p>
      <p>host={host}</p>
      <button onClick={() => navigate('/studio/novel/new?assistant=ink')}>open work</button>
      <button onClick={() => navigate(-1)}>back</button>
      <button onClick={() => capture({ novelId: ink.novelId, sessionId: ink.binding.current?.sessionId,
        chapter: route.situation(false).chapter?.id })}>capture</button>
      <InkWorkspace sessionId={sessionId} chapter={{ id: 'chapter-' + host, savedAt: 1000 }}
        onOpen={vi.fn()} onSettings={vi.fn()} workspace={{ novelId: host!, owner: 'author', sessionId,
          ready: true, dual: true, perspective: 'work', change: vi.fn() }} />
    </InkContext.Provider>
  },
}))
const capture = vi.fn()
const shell = useShellStore.getState()
afterEach(() => {
  cleanup()
  localStorage.clear()
  useShellStore.setState(shell)
  vi.resetAllMocks()
})

function start(url: string, empty = false) {
  const user = { id: 'author' }
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: user as NonNullable<typeof shell.sessionUser> })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const old = { id: 'old', title: '旧作', status: 'draft', updatedAt: '2026-11-03' }
  const fresh = { ...old, id: 'new', title: '新作', updatedAt: '2026-12-01' }
  const created = { ...old, id: 'placeholder' }
  me.mockResolvedValueOnce({ user, authoredNovels: empty ? [] : [fresh, old], drafts: [] })
    .mockResolvedValue({ user, authoredNovels: empty ? [created] : [fresh, old], drafts: [] })
  create.mockResolvedValue(created)
  sessions.mockResolvedValue({ items: [{ id: 'old-session', userId: user.id, title: '旧任务', novelId: old.id, status: 'active' }] })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route path="/studio" element={<StudioPage />} />
      <Route path="/studio/novel/:novelId" element={<StudioPage />} />
    </Routes>
  </MemoryRouter></QueryClientProvider>)
}

it.each(['last', 'recent', 'empty'])('opens global Ink without treating the Studio host as a target (%s)', async mode => {
  if (mode === 'last') localStorage.setItem('studio-last-novel-id', 'old')
  start('/studio?assistant=ink', mode === 'empty')
  await screen.findByText('host=' + (mode === 'last' ? 'old' : mode === 'recent' ? 'new' : 'placeholder'))
  expect(screen.getByText('/studio?assistant=ink')).toBeTruthy()
  fireEvent.click(screen.getByText('capture'))
  expect(capture).toHaveBeenLastCalledWith({ novelId: undefined, sessionId: undefined, chapter: undefined })
  expect(screen.queryByText('window controls')).toBeNull()
  expect(sessions).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledTimes(mode === 'empty' ? 1 : 0)
})

it.each(['/studio?assistant=ink', '/studio/novel/new?assistant=ink&session=chosen'])(
  'keeps the return URL without binding the full conversation to the restored work (%s)', async path => {
    localStorage.setItem('studio-last-novel-id', 'old')
    const login = new URLSearchParams({ redirect: path })
    start(authRedirectPath(new URLSearchParams(login.toString()).get('redirect')))
    await screen.findByText(path)
    fireEvent.click(screen.getByText('capture'))
    expect(capture).toHaveBeenLastCalledWith({ novelId: undefined, sessionId: undefined, chapter: undefined })
    expect(screen.queryByText('window controls')).toBeNull()
    expect(sessions).not.toHaveBeenCalled()
  })

it('restores the actual work session, chapter and window controls after exiting full chat', async () => {
  start('/studio/novel/new?session=selected')
  fireEvent.click(await screen.findByText('open work'))
  await screen.findByText('/studio/novel/new?assistant=ink')
  fireEvent.click(screen.getByText('capture'))
  expect(capture).toHaveBeenLastCalledWith({ novelId: undefined, sessionId: undefined, chapter: undefined })
  expect(screen.queryByText('window controls')).toBeNull()
  fireEvent.click(screen.getByText('back'))
  await screen.findByText('/studio/novel/new?session=selected')
  fireEvent.click(screen.getByText('capture'))
  expect(capture).toHaveBeenLastCalledWith({ novelId: 'new', sessionId: 'selected', chapter: 'chapter-new' })
  expect(screen.getByText('window controls')).toBeTruthy()
})

it('keeps the full conversation global across explicit work routes and back', async () => {
  localStorage.setItem('studio-last-novel-id', 'old')
  start('/studio?assistant=ink')
  fireEvent.click(await screen.findByText('open work'))
  await screen.findByText('/studio/novel/new?assistant=ink')
  fireEvent.click(screen.getByText('capture'))
  expect(capture).toHaveBeenLastCalledWith({ novelId: undefined, sessionId: undefined, chapter: undefined })
  expect(screen.queryByText('window controls')).toBeNull()
  fireEvent.click(screen.getByText('back'))
  await screen.findByText('/studio?assistant=ink')
  fireEvent.click(screen.getByText('capture'))
  expect(capture).toHaveBeenLastCalledWith({ novelId: undefined, sessionId: undefined, chapter: undefined })
})
