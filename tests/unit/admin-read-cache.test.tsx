// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryObserver, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiClientError } from '../../src/app/api-client'
import { readAdminView, readAdminSession } from '../../src/features/admin/admin-read'
import AdminYunshuOperations from '../../src/features/admin/components/AdminYunshuOperations'
import { adminYunshuOperationsFixture as fixture } from '../fixtures/admin-yunshu-operations'

const mocks = vi.hoisted(() => ({ session: vi.fn(), cost: vi.fn() }))
vi.mock('../../src/features/admin/api', () => ({ getAdminMe: mocks.session, getAdminYunshuOperations: mocks.cost }))
const me = ['admin', 'me']
const today = ['admin', 'yunshu-operations', 'today', 'cost', 1, 'all', 'a']
const models = ['admin', 'yunshu-model-usage', 'week', 'a']
const other = ['admin', 'yunshu-model-usage', 'week', 'b']
const governance = ['governance', 'reconciliation', 'a', 'page=1']
const lists = [
  ['admin', 'posts', '', 1, 10, 'a'],
  ['admin', 'comments', '', '', 1, 10, 'a'],
  ['admin', 'novels', '', '', 1, 10, 'a'],
  ['admin', 'token-usage', 'today', 'a'],
  ['admin', 'supplier-balances', 'a'],
  ...['calls', 'runs', 'health'].map(kind => ['admin', 'operations', kind, 'page=1', 'a']),
]
let client: QueryClient
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mocks.session.mockReset().mockResolvedValue({ id: 'a' })
  mocks.cost.mockReset()
})
afterEach(() => { cleanup(); client.clear() })
const view = (period: 'today' | 'week') => <QueryClientProvider client={client}>
  <MemoryRouter><AdminYunshuOperations period={period} view="cost" /></MemoryRouter>
</QueryClientProvider>

it.each([401, 403])('purges fresh views on %i, rechecks the session and permits a clean retry', async status => {
  mocks.cost.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new ApiClientError('private', status))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(fixture())
  const ui = render(view('today'))
  await screen.findByRole('heading', { name: '云枢实际扣费' })
  expect(client.getQueryData(today)).toBeTruthy()
  for (const key of [models, governance, other, ...lists]) client.setQueryData(key, 'previous')
  ui.rerender(view('week'))
  await screen.findByText(status === 403 ? '当前管理员无权查看此数据。' : '管理后台登录已失效，请重新登录。')
  await waitFor(() => expect(mocks.session).toHaveBeenCalledTimes(2))
  for (const key of [today, models, governance, ...lists]) expect(client.getQueryData(key)).toBeUndefined()
  expect(client.getQueryData(other)).toBe('previous')
  ui.rerender(view('today'))
  expect(screen.queryByText('云枢实际扣费')).toBeNull()
  await screen.findByRole('alert')
  expect(screen.queryByText('云枢实际扣费')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '刷新云枢数据' }))
  await screen.findByRole('heading', { name: '云枢实际扣费' })
  expect(mocks.cost).toHaveBeenCalledTimes(4)
})

const denied = () => Promise.reject(new ApiClientError('private', 403))
it.each(lists.map(key => ({ key })))('fences ignored cancellation on denial from $key', async ({ key }) => {
  let finish!: (value: string) => void
  const delayed = new Promise<string>(resolve => { finish = resolve })
  client.setQueryData(models, 'old')
  const pending = client.fetchQuery({ queryKey: models, queryFn: ctx => readAdminView(ctx, () => delayed) }).catch(() => null)
  await expect(client.fetchQuery({ queryKey: key, queryFn: ctx => readAdminView(ctx, denied) })).rejects.toMatchObject({status:403})
  client.setQueryData(models, 'new')
  finish('late')
  await pending
  expect(client.getQueryData(models)).toBe('new')
})

it('isolates a denied governance capability across filters', async () => {
  client.setQueryData(governance, 'old')
  client.setQueryData(today, 'allowed')
  await expect(client.fetchQuery({ queryKey: [...governance.slice(0, 3), 'page=2'],
    queryFn: ctx => readAdminView(ctx, denied) })).rejects.toMatchObject({status:403})
  expect(client.getQueryData(governance)).toBeUndefined()
  expect(client.getQueryData(today)).toBe('allowed')
})

it('does not resurrect a denied identity after offline refresh or switching A to B to A', async () => {
  const session = (read: () => Promise<{ id: string }>) => client.fetchQuery({
    queryKey: me, queryFn: ctx => readAdminSession(ctx, read),
  })
  client.setQueryData(me, { id: 'a' })
  client.setQueryData(today, 'old')
  await session(async () => ({ id: 'b' }))
  expect(client.getQueryData(today)).toBeUndefined()
  client.setQueryData(other, 'b-only')
  await session(async () => ({ id: 'a' }))
  expect(client.getQueryData(other)).toBeUndefined()
  client.setQueryData(today, 'new')
  await session(denied)
  await expect(session(async () => { throw new Error('offline') })).rejects.toThrow('offline')
  expect(client.getQueryData(me)).toBeNull()
  expect(client.getQueryData(today)).toBeUndefined()
})

it('clears multiple observed views and aborts ignored responses when admin/me rejects', async () => {
  mocks.cost.mockResolvedValue(fixture())
  render(view('today'))
  await screen.findByRole('heading', { name: '云枢实际扣费' })
  const views = [models, ...lists].map(queryKey => {
    let finish!: (data: string) => void
    let signal!: AbortSignal
    const delayed = new Promise<string>(resolve => { finish = resolve })
    client.setQueryData(queryKey, 'private')
    const observer = new QueryObserver(client, {
      queryKey, queryFn: ctx => readAdminView(ctx, active => { signal = active; return delayed }),
    })
    const unsubscribe = observer.subscribe(() => {})
    return { observer, unsubscribe, finish, signal }
  })
  mocks.session.mockRejectedValueOnce(new ApiClientError('denied', 401))
  await act(async () => { await client.invalidateQueries({ queryKey: me }) })
  await waitFor(() => expect(screen.queryByText('云枢实际扣费')).toBeNull())
  expect(client.getQueryData(me)).toBeNull()
  for (const { signal, finish } of views) {
    expect(signal.aborted).toBe(true)
    finish('late')
  }
  await Promise.resolve()
  for (const { observer, unsubscribe } of views) {
    expect(observer.getCurrentResult().data).toBeUndefined()
    expect(observer.getCurrentResult().isError).toBe(true)
    unsubscribe()
  }
  expect(mocks.session).toHaveBeenCalledTimes(2)
  expect(mocks.cost).toHaveBeenCalledTimes(1)
})
