// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readYunshuView } from '../../src/features/admin/components/AdminYunshuReadError'
import AdminYunshuOperations from '../../src/features/admin/components/AdminYunshuOperations'
import { adminYunshuOperationsFixture as fixture } from '../fixtures/admin-yunshu-operations'

const cost = vi.hoisted(() => vi.fn())
vi.mock('../../src/features/admin/admin-shared', () => ({ useAdminSession: () => ({ admin: { id: 'a' } }) }))
vi.mock('../../src/features/admin/api', () => ({ getAdminYunshuOperations: cost }))
const today = ['admin', 'yunshu-operations', 'today', 'cost', 1, 'all', 'a']
const records = ['admin', 'yunshu-operations', 'week', 'records', 4, 'refund', 'a']
const models = ['admin', 'yunshu-model-usage', 'week', 'a']
const audit = ['governance', 'reconciliation', 'a', 'page=1&userId=abc']
const independent = [
  ['admin', 'me'], ['admin', 'supplier-balances', 'a'], ['admin', 'token-usage', 'today', 'a'],
  ['admin', 'operations', 'health', 'page=1', 'a'], ['admin', 'yunshu-model-usage', 'week', 'b'],
  ['governance', 'reconciliation', 'b', 'page=1'],
]
let client: QueryClient
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  cost.mockReset()
})
afterEach(() => { cleanup(); client.clear() })
const view = (period: 'today' | 'month') => <QueryClientProvider client={client}>
  <MemoryRouter><AdminYunshuOperations period={period} view="cost" /></MemoryRouter>
</QueryClientProvider>

it.each([401, 403] as const)('removes today when HTTP 200 carries a monthly gateway refusal %i', async status => {
  const fail = { ...fixture({period:'month'}), state:'error', observedAt:null, message:'云枢网关拒绝', accessFailure:status }
  cost.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(fail)
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(fixture())
  const ui = render(view('today'))
  await screen.findByRole('heading', {name:'云枢实际扣费'})
  for (const key of [models, records, audit, ...independent]) client.setQueryData(key, 'previous')
  ui.rerender(view('month'))
  await screen.findByText('云枢网关拒绝')
  for (const key of [today, models, records, audit]) expect(client.getQueryData(key)).toBeUndefined()
  for (const key of independent) expect(client.getQueryData(key)).toBe('previous')
  ui.rerender(view('today'))
  expect(screen.queryByText('云枢实际扣费')).toBeNull()
  await screen.findByRole('alert')
  expect(screen.queryByText('云枢实际扣费')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'刷新云枢数据'}))
  await screen.findByRole('heading', {name:'云枢实际扣费'})
  expect(cost).toHaveBeenCalledTimes(4)
})

it.each([{ source: audit, target: models }, { source: models, target: audit }])(
  'fences a late active reply on a gateway refusal from $source', async ({source, target}) => {
    let finish!: () => void
    let signal!: AbortSignal
    const pending = new Promise<{ state: string }>(resolve => { finish = () => resolve({state:'late'}) })
    client.setQueryData(target, {state:'old'})
    const observer = new QueryObserver(client, { queryKey:target, queryFn:ctx => readYunshuView(ctx, active => {
      signal = active
      return pending
    }) })
    const release = observer.subscribe(() => {})
    await client.fetchQuery({ queryKey:source, queryFn:ctx => readYunshuView(ctx, async () => ({
      state:'error', accessFailure:403 as const, message:'网关权限不足',
    })) })
    expect(signal.aborted).toBe(true)
    finish()
    await pending
    expect(observer.getCurrentResult().data).toMatchObject({ accessFailure:403, localFailure:expect.stringContaining('云枢') })
    release()
  },
)

it('preserves other periods on temporary unavailability without gateway refusal', async () => {
  client.setQueryData(today, 'preserved')
  await client.fetchQuery({ queryKey:audit, queryFn:ctx => readYunshuView(ctx, async () => ({ state:'error', message:'timeout' })) })
  expect(client.getQueryData(today)).toBe('preserved')
})
