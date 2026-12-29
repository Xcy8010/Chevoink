// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import type { AdminYunshuOperations as Payload, AdminYunshuOperationsQuery } from '../../shared/contracts/admin-yunshu-usage.js'
import { adminYunshuOperationsFixture as fixture } from '../fixtures/admin-yunshu-operations'
import { ApiClientError } from '../../src/app/api-client'
const read=vi.hoisted(()=>vi.fn())
vi.mock('../../src/features/admin/admin-shared', () => ({ useAdminSession: () => ({ admin: { id: 'synthetic' } }) }))
vi.mock('../../src/features/admin/api',()=>({getAdminYunshuOperations:read}))
import AdminYunshuOperations from '../../src/features/admin/components/AdminYunshuOperations'
let client: QueryClient
beforeEach(()=>{vi.clearAllMocks();client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});read.mockImplementation(async query=>fixture(query));vi.spyOn(document,'hasFocus').mockReturnValue(true)})
afterEach(()=>{cleanup();client.clear();vi.restoreAllMocks();vi.useRealTimers()})
const element=(view:AdminYunshuOperationsQuery['view'],period:'today'|'month'='today')=><QueryClientProvider client={client}><MemoryRouter><AdminYunshuOperations key={`${view}:${period}`} view={view} period={period}/></MemoryRouter></QueryClientProvider>

function emptySnapshot(): Payload {
  const data = fixture()
  data.records = { ...data.records, items: [], total: 0, totalObserved: 0, totalPages: 1, hasMore: false }
  data.health = { observation: 'no_samples', consumeCount: 0, refundCount: 0, errorCount: 0,
    streamSuccessCount: 0, streamErrorCount: 0, unknownOutcomeCount: 0, durationSamples: 0,
    lastSampleAt: null, p50Ms: null, p95Ms: null }
  data.cost = { ...data.cost, deductionQuota: '0', refundQuota: '0', netQuota: '0', unknownDeductionCount: 0,
    display: { ...data.cost.display, deduction: '0', refund: '0', net: '0' } }
  return data
}

it('distinguishes a short page, a verified empty read and cached health after refresh failure', async () => {
  read.mockResolvedValueOnce({ ...emptySnapshot(), paginationComplete: false })
    .mockResolvedValueOnce(emptySnapshot()).mockRejectedValueOnce(new Error('offline'))
  const view = render(element('health'))
  const uncertain = '当前快照未见日志样本，需重新核实。'
  const refresh = () => fireEvent.click(screen.getByRole('button', { name: '刷新云枢数据' }))
  await screen.findByText(uncertain)
  expect(screen.queryByText('消费记录')).toBeNull()
  refresh()
  await screen.findByText('该范围无日志样本')
  expect(screen.getByText('消费记录').nextElementSibling?.textContent).toBe('0')
  refresh()
  await screen.findByText(uncertain)
  expect(screen.queryByText('该范围无日志样本')).toBeNull()
  view.rerender(element('health', 'month'))
  await screen.findByText('1,400 ms')
  expect(screen.getByText('消费记录').nextElementSibling?.textContent).toBe('38')
  expect(screen.queryByText(uncertain)).toBeNull()
})

it('keeps stale zero fees distinct from verified zero deductions and the independent account balance', async () => {
  read.mockResolvedValueOnce({ ...emptySnapshot(), state: 'stale' }).mockResolvedValueOnce(emptySnapshot())
  render(element('cost'))
  await screen.findByText('云枢扣费快照')
  expect(screen.getAllByText('待核实')).toHaveLength(3)
  expect(screen.queryByText('0 USD')).toBeNull()
  expect(screen.getByText('18,014,398,509,481.986 USD')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '刷新云枢数据' }))
  await screen.findByText('云枢实际扣费')
  expect(screen.getAllByText('0 USD')).toHaveLength(3)
})

it('starts a different period on the first page when the parent keeps the same component', async () => {
  const records = (period: 'today' | 'month') => <QueryClientProvider client={client}>
    <MemoryRouter><AdminYunshuOperations view="records" period={period}/></MemoryRouter>
  </QueryClientProvider>
  const view = render(records('today'))
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }))
  await screen.findAllByText('gateway-today-2')
  view.rerender(records('month'))
  await screen.findAllByText('gateway-month-1')
  expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ period: 'month', page: 1 }), expect.any(AbortSignal))
})

it('removes the authorized cost snapshot on local denial even across a later network error', async () => {
  read.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new ApiClientError('private', 403)).mockRejectedValue(new Error('private'))
  render(element('cost'))
  await screen.findByRole('heading', { name: '云枢实际扣费' })
  fireEvent.click(screen.getByRole('button', { name: '刷新云枢数据' }))
  await screen.findByText('当前管理员无权查看此数据。')
  expect(screen.queryByText('云枢实际扣费')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '刷新云枢数据' }))
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await screen.findByRole('button', { name: '刷新云枢数据' })
  expect(screen.queryByText('云枢实际扣费')).toBeNull()
  expect(screen.queryByText('private')).toBeNull()
})

it('shows normalized gateway reasons on the health and records views', async () => {
  read.mockImplementation(async query=>{
    const data:Payload = fixture(query)
    data.health.streamIssues = {cancelled:35, reset:1, response_failed:4}
    data.health.streamErrorCount = 40
    data.records.items[0].streamOutcome = 'error'
    data.records.items[0].streamIssue = 'reset'
    return data
  })
  const view=render(element('health'))
  expect(await screen.findByText('请求取消')).toBeTruthy()
  expect(screen.getByText('上游响应失败')).toBeTruthy()
  view.rerender(element('records'))
  const table=await screen.findByRole('table',{name:'云枢调用明细'})
  expect(within(table).getByText('连接被重置')).toBeTruthy()
})

it('automatically reads records, pages and filters without inventing local task identity',async()=>{
  render(element('records'))
  const table=await screen.findByRole('table',{name:'云枢调用明细'})
  expect(read).toHaveBeenCalledWith({period:'today',view:'records',page:1,pageSize:20,kind:'all'},expect.any(AbortSignal))
  expect(within(table).getByText('100 / —')).toBeTruthy()
  expect(within(table).getByText('未知')).toBeTruthy()
  expect(screen.queryByText('Run ID')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'下一页'}))
  await waitFor(()=>expect(read).toHaveBeenLastCalledWith(expect.objectContaining({page:2}),expect.any(AbortSignal)))
  await screen.findAllByText('gateway-today-2')
  fireEvent.click(screen.getByRole('button', { name: '云枢记录类型筛选' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '错误日志' }))
  await waitFor(()=>expect(read).toHaveBeenLastCalledWith(expect.objectContaining({page:1,kind:'error'}),expect.any(AbortSignal)))
  const filter = await screen.findByRole('button', { name: '云枢记录类型筛选' })
  expect(filter.textContent).toContain('错误日志')
  expect(filter.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(screen.getByRole('checkbox', { name: '退款日志' }))
  await waitFor(()=>expect(read).toHaveBeenLastCalledWith(expect.objectContaining({page:1,kind:['error','refund']}),expect.any(AbortSignal)))
  expect((screen.getByRole('checkbox', { name:'错误日志' }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name:'清空' }))
  await waitFor(()=>expect(read).toHaveBeenLastCalledWith(expect.objectContaining({page:1,kind:'all'}),expect.any(AbortSignal)))
})

it('does not let a late old-period response replace a new period',async()=>{
  let resolve!:(value:Payload)=>void
  read.mockImplementation(query=>query.period==='today'?new Promise(accept=>{resolve=accept}):Promise.resolve(fixture(query)))
  const view=render(element('records'))
  await waitFor(()=>expect(read).toHaveBeenCalledOnce())
  view.rerender(element('records','month'))
  await screen.findAllByText('gateway-month-1')
  await act(async()=>resolve(fixture()))
  expect(screen.queryByText('gateway-today-1')).toBeNull()
})

it('shows actual status-interface access and passive health samples with unknown outcomes intact',async()=>{
  render(element('health'))
  expect(await screen.findByText('状态接口可读取')).toBeTruthy()
  expect(screen.getByText(/不代表所有模型可用/)).toBeTruthy()
  expect(screen.getByText(/不代表实时主动探测/)).toBeTruthy()
  expect(screen.getByText('流式结果未知')).toBeTruthy()
  expect(screen.getByText('1,400 ms')).toBeTruthy()
  expect(screen.getByText('9,200 ms')).toBeTruthy()
  expect(screen.queryByText('100%')).toBeNull()
  expect(read).toHaveBeenCalledWith(expect.objectContaining({view:'health'}),expect.any(AbortSignal))
})

it('keeps cost decimal precision, negative net amounts and management-account scope',async()=>{
  render(element('cost'))
  expect(await screen.findByText('24,691,357,802,469.13578 USD')).toBeTruthy()
  expect(screen.getByText('-0.00002 USD')).toBeTruthy()
  expect(screen.getByText('18,014,398,509,481.986 USD')).toBeTruthy()
  expect(screen.getByRole('heading',{name:'云枢管理账号余额'})).toBeTruthy()
  expect(screen.getByText(/管理账号范围，与上方所选期间及平台令牌范围不同/)).toBeTruthy()
  expect(screen.queryByText('Credits')).toBeNull()
})

it('keeps raw precise quotas when currency conversion and balance fail independently',async()=>{
  const data=fixture();data.cost.display={...data.cost.display,state:'error',message:'单位读取暂不可用。',deduction:null,refund:null,net:null};data.balance={...data.balance,state:'error',message:'余额读取暂不可用。',remainingQuota:null,usedQuota:null,displayRemaining:null,displayUsed:null}
  read.mockResolvedValue(data)
  render(element('cost'))
  expect(await screen.findByText('12,345,678,901,234,567,890 网关额度单位（换算未知）')).toBeTruthy()
  expect(screen.getByText('单位读取暂不可用。')).toBeTruthy()
  expect(screen.getByText('余额读取暂不可用。')).toBeTruthy()
  expect(screen.getByText('扣费待核 1 条 · 退款待核 0 条 · 读取失败')).toBeTruthy()
})

it('uses gateway units for TOKENS display and never calls them actual Token usage',async()=>{
  const data=fixture();data.cost.display={...data.cost.display,type:'TOKENS',deduction:'12345678901234567890'};read.mockResolvedValue(data)
  render(element('cost'))
  expect(await screen.findByText('12,345,678,901,234,567,890 网关额度单位')).toBeTruthy()
  expect(screen.queryByText('12,345,678,901,234,567,890 Token')).toBeNull()
})

it('preserves a successful snapshot and the server cooldown message without encouraging retries',async()=>{
  const data={...fixture(),state:'stale' as const,message:'云枢已限流，请等待 20 分钟后自动更新。'}
  read.mockResolvedValue(data)
  render(element('records'))
  const alert=await screen.findByRole('alert')
  expect(alert.textContent).toContain(data.message)
  expect(alert.textContent).toContain('以下保留上次成功快照')
  expect(alert.textContent).not.toContain('刷新重试')
  expect(screen.getByRole('table')).toBeTruthy()
})

it('keeps an old snapshot after a transport error without rendering private exception text',async()=>{
  read.mockResolvedValueOnce(fixture()).mockRejectedValue(new Error('synthetic-sensitive'))
  render(element('records'));await screen.findByRole('table')
  fireEvent.click(screen.getByRole('button',{name:'刷新云枢数据'}))
  expect(await screen.findByText('云枢数据暂不可用。 以下保留上次成功快照。')).toBeTruthy()
  expect(screen.getByRole('table')).toBeTruthy()
  expect(screen.queryByText('synthetic-sensitive')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it.each(['cost','records'] as const)('clears prior account values after a successful safe scope-change error response in %s',async view=>{
  const cleared=fixture()
  cleared.state='error';cleared.observedAt=null;cleared.message='云枢读取范围已变化，请重新核实配置。'
  cleared.sources={configured:1,verified:0,unresolved:1}
  cleared.records={...cleared.records,items:[],total:0,totalPages:1,totalObserved:0,hasMore:false}
  cleared.health={observation:'no_samples',consumeCount:0,errorCount:0,refundCount:0,streamSuccessCount:0,streamErrorCount:0,unknownOutcomeCount:0,durationSamples:0,p50Ms:null,p95Ms:null,lastSampleAt:null}
  cleared.cost={deductionQuota:null,refundQuota:null,netQuota:null,unknownDeductionCount:0,unknownRefundCount:0,display:{state:'error',observedAt:null,message:'换算数据已清除。',quotaPerUnit:null,type:null,rate:null,symbol:null,deduction:null,refund:null,net:null}}
  cleared.balance={scope:'management_account',state:'error',observedAt:null,message:'原账号余额已清除。',remainingQuota:null,usedQuota:null,displayRemaining:null,displayUsed:null}
  read.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(cleared)
  render(element(view))
  if(view==='cost') await screen.findByText('18,014,398,509,481.986 USD')
  else await screen.findByRole('table')
  fireEvent.click(screen.getByRole('button',{name:'刷新云枢数据'}))
  expect(await screen.findByText(cleared.message)).toBeTruthy()
  expect(screen.queryByText('18,014,398,509,481.986 USD')).toBeNull()
  expect(screen.queryByText('24,691,357,802,469.13578 USD')).toBeNull()
  expect(screen.queryByText('-0.00002 USD')).toBeNull()
  expect(screen.queryByText('gateway-today-1')).toBeNull()
  expect(screen.queryByRole('table')).toBeNull()
  expect(screen.queryByText(/以下保留上次成功快照/)).toBeNull()
})

it('renders signed management balances precisely in both converted and raw quota displays',async()=>{
  const data=fixture();data.balance={...data.balance,remainingQuota:'-617283945',displayRemaining:'-1234.56789'}
  const unconverted={...data,cost:{...data.cost,display:{...data.cost.display,state:'error' as const,deduction:null,refund:null,net:null}},balance:{...data.balance,displayRemaining:null,displayUsed:null}}
  read.mockResolvedValueOnce(data).mockResolvedValueOnce(unconverted)
  render(element('cost'))
  expect(await screen.findByText('-1,234.56789 USD')).toBeTruthy()
  expect(screen.getByRole('heading',{name:'云枢管理账号余额'}).closest('section')?.textContent).not.toContain('读取失败')
  fireEvent.click(screen.getByRole('button',{name:'刷新云枢数据'}))
  expect(await screen.findByText('-617,283,945 网关额度单位（换算未知）')).toBeTruthy()
  expect(screen.getByRole('heading',{name:'云枢管理账号余额'}).closest('section')?.textContent).not.toContain('读取失败')
})

it('polls only while visible and focused and releases its query on unmount',async()=>{
  vi.useFakeTimers();let focused=true;vi.spyOn(document,'hasFocus').mockImplementation(()=>focused)
  const view=render(element('health'))
  await act(async()=>{await vi.advanceTimersByTimeAsync(1)})
  expect(read).toHaveBeenCalledOnce()
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)})
  expect(read).toHaveBeenCalledTimes(2)
  focused=false;act(()=>fireEvent(window,new Event('blur')))
  await act(async()=>{await vi.advanceTimersByTimeAsync(120_000)})
  expect(read).toHaveBeenCalledTimes(2)
  view.unmount()
  await act(async()=>{await vi.advanceTimersByTimeAsync(120_000)})
  expect(read).toHaveBeenCalledTimes(2)
})
