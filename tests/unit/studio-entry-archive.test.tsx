// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import StudioPage from '../../src/pages/StudioPage'
import { useShellStore } from '../../src/store/useShellStore'

const initialShell = useShellStore.getState()

const { getMe, createNovelWorkspace, getStudioPayload, fetchAgentSessions } = vi.hoisted(() => ({ getMe: vi.fn(), createNovelWorkspace: vi.fn(), getStudioPayload: vi.fn(), fetchAgentSessions: vi.fn() }))
vi.mock('@/features/community/api', () => ({ getMe }))
vi.mock('@/features/studio/agent/agentApi', () => ({ fetchAgentSessions }))
vi.mock('@/features/studio/api', () => ({ createNovelWorkspace, getStudioPayload }))
vi.mock('@/features/studio/StudioWorkspace', () => ({
  default: function WorkspaceRoute() { return <p>{useParams().novelId}{useLocation().search}</p> },
}))

beforeEach(() => { fetchAgentSessions.mockResolvedValue({ items: [] }) })

afterEach(() => {
  cleanup()
  localStorage.clear()
  useShellStore.setState(initialShell)
  vi.resetAllMocks()
})

it('resumes an active work when the last work and most recent draft are archived', async () => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id: 'synthetic-owner' } as NonNullable<typeof initialShell.sessionUser> })
  localStorage.setItem('studio-last-novel-id', 'archived-work')
  getStudioPayload.mockResolvedValue({ novel: { id: 'unfinished-work' } })
  getMe.mockResolvedValue({
    user: { id: 'synthetic-owner' },
    authoredNovels: [
      { id: 'archived-work', status: 'archived', updatedAt: '2026-11-13' },
      { id: 'other-work', status: 'draft', updatedAt: '2026-11-12' },
      { id: 'unfinished-work', status: 'draft', updatedAt: '2026-11-11' },
    ],
    drafts: [{ novelId: 'archived-work' }, { novelId: 'unfinished-work' }],
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/studio']}>
    <Routes>
      <Route path="/studio" element={<StudioPage />} />
      <Route path="/studio/novel/:novelId" element={<StudioPage />} />
    </Routes>
  </MemoryRouter></QueryClientProvider>)
  expect(await screen.findByText('unfinished-work')).toBeTruthy()
  expect(getStudioPayload).toHaveBeenCalledWith('unfinished-work')
  expect(createNovelWorkspace).not.toHaveBeenCalled()
})

it('waits for current workspace data before treating an empty cached list as a new account', async () => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id: 'synthetic-owner' } as NonNullable<typeof initialShell.sessionUser> })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
  client.setQueryData(['community', 'me'], { user: { id: 'synthetic-owner' }, authoredNovels: [], drafts: [] })
  let finish!: (data: unknown) => void
  getMe.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  getStudioPayload.mockResolvedValue({ novel: { id: 'last-work' } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/studio']}>
    <Routes>
      <Route path="/studio" element={<StudioPage />} />
      <Route path="/studio/novel/:novelId" element={<StudioPage />} />
    </Routes>
  </MemoryRouter></QueryClientProvider>)
  expect(getMe).toHaveBeenCalledOnce()
  expect(createNovelWorkspace).not.toHaveBeenCalled()
  finish({
    user: { id: 'synthetic-owner' },
    authoredNovels: [{ id: 'last-work', status: 'draft', updatedAt: '2026-11-13' }],
    drafts: [],
  })
  expect(await screen.findByText('last-work')).toBeTruthy()
  expect(createNovelWorkspace).not.toHaveBeenCalled()
})

it.each([
  { search: '', destination: 'prior-work?session=prior-task', restored: true },
  { search: '?session=new', destination: 'placeholder?session=new', restored: false },
])('recovers from an automatically created empty work while respecting an explicit new conversation ($search)', async ({ search, destination, restored }) => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id: 'synthetic-owner' } as NonNullable<typeof initialShell.sessionUser> })
  localStorage.setItem('studio-last-novel-id', 'placeholder')
  getStudioPayload.mockResolvedValue({})
  getMe.mockResolvedValue({
    user: { id: 'synthetic-owner' },
    authoredNovels: [
      { id: 'placeholder', title: '未命名作品', summary: '先创建一部作品，再继续完善简介、章节和封面。', chapterCount: 0, wordCount: 0, status: 'draft', updatedAt: '2026-12-03' },
      { id: 'prior-work', title: '沿河来信', status: 'draft', updatedAt: '2026-12-02' },
    ],
    drafts: [],
  })
  fetchAgentSessions.mockResolvedValue({ items: [
    { id: 'empty-task', novelId: 'placeholder', userId: 'synthetic-owner', title: '新任务', status: 'active' },
    { id: 'prior-task', novelId: 'prior-work', userId: 'synthetic-owner', title: '第三卷大纲', status: 'active' },
  ] })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/studio' + search]}>
    <Routes>
      <Route path="/studio" element={<StudioPage />} />
      <Route path="/studio/novel/:novelId" element={<StudioPage />} />
    </Routes>
  </MemoryRouter></QueryClientProvider>)
  expect(await screen.findByText(destination)).toBeTruthy()
  expect(fetchAgentSessions).toHaveBeenCalledTimes(restored ? 1 : 0)
  expect(createNovelWorkspace).not.toHaveBeenCalled()
})
