// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import StudioPage from '@/pages/StudioPage'
import { StudioSettingsFocus } from '@/features/ink-assistant/ink-link-focus'
import ModelAssignmentsSettings from '@/features/studio/components/ModelAssignmentsSettings'
import { useShellStore } from '@/store/useShellStore'

const initial = useShellStore.getState()
const { me, createBook, fetchSessions, request, activate } = vi.hoisted(() => ({
  me: vi.fn(), createBook: vi.fn(), fetchSessions: vi.fn(), request: vi.fn(), activate: vi.fn(),
}))
vi.mock('@/features/community/api', () => ({ getMe: me }))
vi.mock('@/features/studio/agent/agentApi', () => ({ fetchAgentSessions: fetchSessions }))
vi.mock('@/features/studio/api', () => ({ createNovelWorkspace: createBook, getStudioPayload: vi.fn() }))
vi.mock('@/features/studio/StudioWorkspace', () => ({ default: () => null }))
vi.mock('@/features/account/credits-api', () => ({ fetchCustomModels: async () => ({ models: [] }) }))
vi.mock('@/features/account/use-model-prices', () => ({ useModelCreditSummary: () => ({ data: { models: [] } }) }))
vi.mock('@/app/api-client', () => ({ requestJson: request }))
vi.mock('@/features/studio/components/StudioSettingsPanels', async () => {
  const { PersonalizationGroup } = await import('@/features/studio/components/personalization-ui')
  return { default: ({ section, novelId }: { section: string; novelId: string }) =>
    section === 'model-assignments' ? <ModelAssignmentsSettings novelId={novelId}/> : <>
      <PersonalizationGroup group="memory" title="记忆管理"><button onClick={activate}>打开记忆</button></PersonalizationGroup>
      <PersonalizationGroup group="permissions" title="权限管理"><button onClick={activate}>修改规则</button></PersonalizationGroup>
    </> }
})

function setup(page: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/studio?settings=' + page]}>
    <StudioPage/>
  </MemoryRouter></QueryClientProvider>)
  return client
}
const empty = { user: { id: 'owner' }, authoredNovels: [], drafts: [] }
beforeEach(() => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: empty.user as NonNullable<typeof initial.sessionUser> })
  me.mockResolvedValue(empty)
  request.mockResolvedValue({ global: { assignments: {} }, novel: { assignments: {} } })
})
afterEach(() => {
  cleanup()
  useShellStore.setState(initial)
  vi.resetAllMocks()
})

it.each([['memory', '记忆管理'], ['permissions', '权限管理']])('opens %s without provisioning a book or activating controls', async (page, title) => {
  const client = setup(page)
  const heading = await screen.findByRole('heading', { name: title }, { timeout: 3000 })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  let finish!: () => void
  me.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(empty) }))
  act(() => { void client.invalidateQueries({ queryKey: ['community', 'me'] }) })
  await waitFor(() => expect(me).toHaveBeenCalledTimes(2))
  expect(heading.isConnected).toBe(true)
  await act(async () => finish())
  expect(fetchSessions).not.toHaveBeenCalled()
  expect(createBook).not.toHaveBeenCalled()
  expect(activate).not.toHaveBeenCalled()
})

it('opens the global model panel without a book, and cannot select a missing novel', async () => {
  setup('global-model-assignments')
  expect((await screen.findByRole('button', { name: '全局' }, { timeout: 3000 })).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByRole('button', { name: /当前作品/u })).toBeNull()
  expect(request).toHaveBeenCalledWith('/api/agent/model-assignments')
  expect(createBook).not.toHaveBeenCalled()
})

it.each([true, false])('chooses the referenced model assignment scope when a book is open, global=%s', async global => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>
    <StudioSettingsFocus.Provider value={global ? 'global-models' : undefined}>
      <ModelAssignmentsSettings novelId="book" novelTitle="灯塔"/>
    </StudioSettingsFocus.Provider>
  </QueryClientProvider>)
  const selected = screen.getByRole('button', { name: global ? '全局' : '当前作品（灯塔）' })
  expect(selected.getAttribute('aria-pressed')).toBe('true')
  await waitFor(() => expect(request).toHaveBeenCalledWith('/api/agent/model-assignments' + (global ? '' : '?novelId=book')))
})

it('explains the missing work for a book-specific pane without opening a blank project', async () => {
  setup('work-memory')
  expect(await screen.findByText(/还没有可打开的作品/u)).toBeTruthy()
  expect(createBook).not.toHaveBeenCalled()
})
