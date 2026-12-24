// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MyStyles } from '../../src/features/studio/components/StyleShelf'
import StyleLearningDialog from '../../src/features/studio/components/StyleLearningDialog'
import { getPublicStyles, startStyleMergeApi, getStyleWorkspace, getStyleSamples, startStyleLearningApi, changeStyleLearningApi, changePublicationApi, changePersonalStyleApi } from '../../src/features/studio/style-learning-api'
import { PublicStyles } from '../../src/features/studio/components/PublicStyles'
import type { StyleLearningWorkspace, StyleModelSelection } from '../../shared/contracts/style-learning'

vi.mock('../../src/features/studio/style-learning-api', () => ({ getPublicStyles:vi.fn(), startStyleMergeApi:vi.fn(), getStyleWorkspace: vi.fn(), getStyleSamples: vi.fn(), startStyleLearningApi: vi.fn(), changeStyleLearningApi: vi.fn(), changePublicationApi: vi.fn(), changePersonalStyleApi: vi.fn() }))
const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
let state: StyleLearningWorkspace
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open') } })
  state = { privateStyleEnabled: true, samples: [{ id: 'p', sourceId: 's', name: '剧本', createdAt: '2026-09-11T00:00:00Z', files: [{ name: '剧本.md', chars: 999 }], canLearn: true, chars: 999 }], jobs: [] }
  vi.mocked(getStyleWorkspace).mockImplementation(async () => structuredClone(state))
  vi.mocked(getStyleSamples).mockResolvedValue({ exact: true, files: [{ name: '剧本.md', content: '甲：走。乙：等等。' }] })
})
afterEach(() => {
  cleanup()
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow); else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose); else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})
function setup() {
  const onClose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } })
  const view = (model?: StyleModelSelection) => <QueryClientProvider client={client}><StyleLearningDialog novelId="n" model={model} onClose={onClose} /></QueryClientProvider>
  const { rerender } = render(view({ modelTier: 'speed', customModelId: null, reasoningEffort: 'high' }))
  return { onClose, updateSelection: (model?: StyleModelSelection) => rerender(view(model)) }
}
function StyleShelves() {
  const workspace = useQuery({queryKey:['studio','n','style-learning'],queryFn:()=>getStyleWorkspace('n')})
  return workspace.data ? <>
    <MyStyles workspace={workspace.data} select={()=>{}}/>
    <PublicStyles workspace={workspace.data} novelId="n"/>
  </> : null
}
it('shows the author’s published rules and reuses the exact live personal record to stop and enable', async () => {
  state.published = [{ sourceId:'s', id:'own-public', title:'我的公开版本' }]
  state.jobs = [{ id: 'j', profileId: 'p', status: 'ready', revision: 4, enabled: true, processed: 1, total: 1, pauseRequested: false, modelLabel: 'fixture', rules: [{ dimension: '对白', rule: '当前规则', evidence: '甲：走。' }], reports: [], error: null, updatedAt: '2026-09-11T00:00:00Z' }]
  vi.mocked(getPublicStyles).mockResolvedValue({items:[
    {id:'own-public',title:'我的公开版本',author:'作者',mine:{sourceId:'s'},rules:[{dimension:'对白',rule:'已公开规则'}]},
    {id:'other-public',title:'另一作者的公开版本',author:'其他作者',rules:[{dimension:'对白',rule:'公开对白'}]},
  ],next:null})
  vi.mocked(changeStyleLearningApi).mockImplementation(async (_novel,id,input) => {
    const job = state.jobs.find(job=>job.id===id)!
    job.enabled = input.action==='enable'; job.revision++
    return structuredClone(job)
  })
  const client = new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})
  render(<QueryClientProvider client={client}><StyleShelves/></QueryClientProvider>)
  const publicRow = await screen.findByRole('button',{name:/我的公开版本/})
  const privateRow = screen.getByRole('button',{name:/剧本/})
  expect(within(publicRow).getByText('使用中')).toBeTruthy()
  expect(within(privateRow).getByText('使用中')).toBeTruthy()
  fireEvent.click(publicRow)
  expect(screen.getByText('已公开规则')).toBeTruthy()
  expect(screen.queryByText('甲：走。')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'停止使用'}))
  await waitFor(()=>expect(changeStyleLearningApi).toHaveBeenCalledWith('n','j',{action:'disable',revision:4}))
  await waitFor(()=>expect(within(publicRow).queryByText('使用中')).toBeNull())
  expect(within(privateRow).queryByText('使用中')).toBeNull()
  fireEvent.click(publicRow)
  fireEvent.click(screen.getByRole('button',{name:'用于本作品'}))
  await waitFor(()=>expect(changeStyleLearningApi).toHaveBeenCalledWith('n','j',{action:'enable',revision:5,rules:state.jobs[0].rules}))
  await waitFor(()=>expect(within(publicRow).getByText('使用中')).toBeTruthy())
  expect(within(privateRow).getByText('使用中')).toBeTruthy()
  expect(changePublicationApi).not.toHaveBeenCalled()
  expect(changePersonalStyleApi).not.toHaveBeenCalled()
  expect(startStyleLearningApi).not.toHaveBeenCalled()
})
it('uses a cross-book personal reference when an owned publication belongs to another work', async () => {
  state.otherStyles = [{id:'other-profile',sourceId:'source-b',name:'其他作品文笔',novelId:'b',novelTitle:'另一本书',enabled:true,result:{jobId:'b-job',revision:6}}]
  vi.mocked(getPublicStyles).mockResolvedValue({items:[{id:'own-b',mine:{sourceId:'source-b'},title:'跨作品公开版本',author:'作者',rules:[{dimension:'对白',rule:'公开对白'}]}],next:null})
  vi.mocked(changePersonalStyleApi).mockImplementation(async (_novel,input) => {
    state.otherStyles![0].enabled = input.action==='apply'
    return {ok:true}
  })
  const client = new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})
  render(<QueryClientProvider client={client}><StyleShelves/></QueryClientProvider>)
  const row=await screen.findByRole('button',{name:/跨作品公开版本/})
  expect(within(row).getByText('使用中')).toBeTruthy()
  fireEvent.click(row)
  fireEvent.click(screen.getByRole('button',{name:'停止使用'}))
  await waitFor(()=>expect(changePersonalStyleApi).toHaveBeenCalledWith('n',{action:'remove',jobId:'b-job',revision:6}))
  await waitFor(()=>expect(within(row).queryByText('使用中')).toBeNull())
  fireEvent.click(row)
  fireEvent.click(screen.getByRole('button',{name:'用于本作品'}))
  await waitFor(()=>expect(changePersonalStyleApi).toHaveBeenCalledWith('n',{action:'apply',jobId:'b-job',revision:6}))
  await waitFor(()=>expect(within(row).getByText('使用中')).toBeTruthy())
  expect(changePublicationApi).not.toHaveBeenCalled()
  expect(changeStyleLearningApi).not.toHaveBeenCalled()
})
it('does not analyze on upload/list; previews only on explicit action and requires consent', async () => {
  setup()
  await screen.findByText('剧本.md')
  expect(startStyleLearningApi).not.toHaveBeenCalled()
  expect(getStyleSamples).not.toHaveBeenCalled()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(/极速|学习模型|选择模型/)).toBeNull()
  expect(screen.getByRole('checkbox', {name:'同意发送原文并使用当前模型进行学习'})).toBeTruthy()
  const start = screen.getByRole('button', { name: '开始分段学习' }) as HTMLButtonElement
  expect(start.disabled).toBe(true)
  fireEvent.click(screen.getByLabelText('查看原文 剧本.md'))
  await screen.findByText('甲：走。乙：等等。')
  fireEvent.click(screen.getByRole('checkbox'))
  await waitFor(() => expect(start.disabled).toBe(false))
  fireEvent.click(start)
  await waitFor(() => expect(startStyleLearningApi).toHaveBeenCalledWith('n', expect.objectContaining({ consent: true, profileId: 'p', model: { modelTier: 'speed', customModelId: null, reasoningEffort: 'high' } })))
})
it('uses the live composer selection when it arrives after the sample, without a separate picker', async () => {
  const { updateSelection } = setup()
  updateSelection(undefined)
  await screen.findByText('剧本.md')
  const start = screen.getByRole('button', { name: '开始分段学习' }) as HTMLButtonElement
  expect(start.disabled).toBe(true)
  const model: StyleModelSelection = { modelTier: 'custom', customModelId: 'writer-id', reasoningEffort: 'low' }
  updateSelection(model)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(/writer-id|极速|学习模型/)).toBeNull()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(start)
  await waitFor(() => expect(startStyleLearningApi).toHaveBeenCalledWith('n', expect.objectContaining({ model, consent: true })))
})
it('legacy sources are visible but cannot be silently learned', async () => {
  state.samples[0].canLearn = false
  setup()
  await screen.findByText(/这是旧版统计画像/)
  expect(screen.queryByRole('button', { name: '开始分段学习' })).toBeNull()
  expect(startStyleLearningApi).not.toHaveBeenCalled()
})
it('shows evidence and sends edited rules only after confirmation', async () => {
  state.jobs = [{ id: 'j', profileId: 'p', status: 'ready', revision: 4, enabled: false, processed: 1, total: 1, pauseRequested: false, modelLabel: 'fixture', rules: [{ dimension: '对白', rule: '短促对白', evidence: '甲：走。' }], reports: [{ chunk: 1, rules: [{ dimension: '对白', rule: '短促对白', evidence: '甲：走。' }] }], error: null, updatedAt: '2026-09-11T00:00:00Z' }]
  setup()
  await screen.findByRole('button', { name: '用于本作品' })
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByText('甲：走。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name: '编辑'}))
  expect((screen.getByRole('button', { name: '保存并使用' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByText(/fixture|学习模型/)).toBeNull()
  expect(changeStyleLearningApi).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: '对白' }), { target: { value: '用行动推动短对白' } })
  fireEvent.click(screen.getByRole('button', { name: '保存并使用' }))
  await waitFor(() => expect(changeStyleLearningApi).toHaveBeenCalledWith('n', 'j', { action: 'enable', revision: 4, rules: [{ dimension: '对白', rule: '用行动推动短对白', evidence: '甲：走。' }] }))
})
it('shows load errors and restores body scrolling on close', async () => {
  vi.mocked(getStyleWorkspace).mockRejectedValue(new Error('无法读取'))
  const { onClose } = setup()
  await screen.findByText('无法读取')
  expect(document.body.style.overflow).toBe('hidden')
  fireEvent.click(screen.getByRole('button', { name: '关闭文笔库' }))
  expect(onClose).toHaveBeenCalledOnce()
  cleanup()
  expect(document.body.style.overflow).not.toBe('hidden')
})

it('keeps the author in control of saved samples after disabling style use', async () => {
  state.privateStyleEnabled = false
  setup()
  fireEvent.click(await screen.findByRole('button', { name: '删除文笔库' }))
  const confirm = await screen.findByRole('button', {name: '删除文笔库'}) as HTMLButtonElement
  expect(confirm.disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox'), {target: {value:'确定删除'}})
  expect(confirm.disabled).toBe(false)
  expect(screen.queryByRole('button', { name: '开始分段学习' })).toBeNull()
})

it('returns to the same source list when deletion of a merged style is cancelled', async () => {
  state.jobs = [{ id: 'merged', profileId: 'p', status: 'ready', revision: 1, enabled: false, processed: 1, total: 1,
    pauseRequested: false, modelLabel: '', rules: [], reports: [], error: null, updatedAt: '',
    merge: { sources: [{ name: '近岸独白' }, { name: '寒夜群像', author: '云江' }], unavailable: false, questions: [] } }]
  const { onClose } = setup()
  fireEvent.click(await screen.findByRole('button', { name: '来源' }))
  fireEvent.click(screen.getByRole('button', { name: '删除文笔库' }))
  fireEvent.click(await screen.findByRole('button', { name: '取消' }))
  expect((await screen.findByRole('button', { name: '来源' })).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('近岸独白')).toBeTruthy()
  expect(screen.getByText('寒夜群像')).toBeTruthy()
  expect(onClose).not.toHaveBeenCalled()
})

it('requires fresh consent after the composer changes model', async () => {
  const { updateSelection } = setup()
  fireEvent.click(await screen.findByRole('checkbox'))
  updateSelection({modelTier:'custom',customModelId:'another',reasoningEffort:'low'})
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  expect((screen.getByRole('button',{name:'开始分段学习'}) as HTMLButtonElement).disabled).toBe(true)
})

it('keeps one-segment learning indeterminate until the first result', async () => {
  state.jobs = [{ id: 'j', profileId: 'p', status: 'processing', revision: 6, enabled: false, processed: 0, total: 1,
    currentArticle: '渡口.md', pauseRequested: false, modelLabel: 'fixture', rules: [], reports: [],
    error: null, updatedAt: '2026-09-11T00:00:00Z' }]
  setup()
  const bar = await screen.findByRole('progressbar')
  expect(bar.getAttribute('aria-valuenow')).toBeNull()
  expect(bar.getAttribute('data-mode')).toBe('single')
  expect(bar.querySelector('.studio-study-glide')).toBeTruthy()
  expect(screen.queryByText(/0 \/ 1 段|渡口.md/)).toBeNull()
  expect(screen.getByText('渡口').parentElement?.textContent).toBe('正在分析《渡口》的叙述视角')
})

it.each(['close','outside','Escape'] as const)('minimizes on %s without stopping the learning job', async method => {
  state.jobs = [{ id:'j', profileId:'p', status:'processing', revision:4, enabled:false, processed:0, total:2,
    currentArticle:'《渡口》.md', currentFocus:'对白', pauseRequested:false, modelLabel:'fixture', rules:[], reports:[],
    error:null, updatedAt:'2026-09-11T00:00:00Z' }]
  const {onClose} = setup()
  const dialog = await screen.findByRole('dialog',{name:'学习文笔'})
  expect(dialog.textContent).toContain('正在分析《渡口》的人物对白')
  if (method === 'outside') fireEvent.click(dialog, {clientX: -5,clientY: -5})
  else if (method === 'Escape') fireEvent(dialog, new Event('cancel',{cancelable:true}))
  else fireEvent.click(screen.getByRole('button',{name:'关闭学习文笔'}))
  expect(onClose).toHaveBeenCalledOnce()
  expect(screen.queryByText('确认退出')).toBeNull()
  expect(changeStyleLearningApi).not.toHaveBeenCalled()
})

it('rotates only real topics of the current focus, leaving the count to the server', async () => {
  const {default: StyleStudyDialog} = await import('../../src/features/studio/components/StyleStudyDialog')
  vi.useFakeTimers()
  try {
    const job = { id:'j',profileId:'p',status:'processing' as const, revision:4, enabled:false, processed:0, total:2,
      currentArticle:'渡口.md', currentFocus:'对白' as const, pauseRequested:false, modelLabel:'fixture', rules:[], reports:[],
      error:null, updatedAt:'2026-09-11T00:00:00Z' }
    const props = {job,name:'新书',busy:false,enabled:true,error:'',onClose:vi.fn(),onChange:vi.fn()}
    const {rerender} = render(<StyleStudyDialog {...props}/>)
    const dialog = screen.getByRole('dialog')
    act(() => vi.advanceTimersByTime(4000))
    expect(dialog.textContent).toContain('正在分析《渡口》的人物语气')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0')
    rerender(<StyleStudyDialog {...props} job={{...job,processed:1,currentArticle:'长街.txt',currentFocus:'场景与格式'}}/>)
    expect(dialog.textContent).toContain('正在分析《长街》的场景描写')
    rerender(<StyleStudyDialog {...props} job={{...job,status:'paused'}}/>)
    act(() => vi.advanceTimersByTime(8000))
    expect(dialog.textContent).toContain('已暂停')
    expect(dialog.textContent).not.toContain('正在分析')
    expect(props.onChange).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('offers one direct retry for the interrupted segment, keeping earlier progress and a short cost hint', async () => {
  state.jobs = [{ id: 'j', profileId: 'p', status: 'interrupted', revision: 6, enabled: false, processed: 1, total: 3,
    currentArticle: '渡口', pauseRequested: false, modelLabel: 'fixture', billing: 'provider', rules: [], reports: [],
    error: '模型分析格式或原文依据未通过校验', updatedAt: '2026-09-11T00:00:00Z' }]
  const { onClose } = setup()
  const bar = await screen.findByRole('progressbar')
  expect(bar.getAttribute('aria-valuenow')).toBe('1')
  expect(bar.getAttribute('aria-valuemax')).toBe('3')
  expect(bar.getAttribute('data-running')).toBe('false')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByText(/校验|无法核对|同意重试/)).toBeNull()
  expect(screen.getByText('重试可能再次计费')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name:'退出学习'}))
  expect(screen.queryByRole('button', {name: /关闭/})).toBeNull()
  expect(screen.getByRole('button', {name:'确认退出'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name:'取消'}))
  expect(onClose).not.toHaveBeenCalled()
  expect(changeStyleLearningApi).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'重试'}))
  await waitFor(() => expect(changeStyleLearningApi).toHaveBeenCalledWith('n', 'j', {action:'retry', revision:6, consent:true}))
  expect(changeStyleLearningApi).toHaveBeenCalledTimes(1)
  expect(startStyleLearningApi).not.toHaveBeenCalled()
})

it('shows the author’s other books alongside local styles without carrying their switches', () => {
  state.samples = []
  state.otherStyles = [
    { id: 'a', name: '清秋', novelId:'novel-a', novelTitle:'秋水', enabled:false, result:{jobId:'ja',revision:2} },
    { id: 'b', name: '山林', novelId:'novel-a', novelTitle:'秋水', enabled:false },
  ]
  const select = vi.fn()
  const { rerender } = render(<MyStyles workspace={state} select={select}/>)
  expect(screen.queryByText('还没有自己的文笔')).toBeNull()
  fireEvent.click(screen.getByRole('button', {name:/清秋.*来自《秋水》.*已学习/}))
  expect(select).toHaveBeenCalledWith('a')
  expect(screen.getByRole('button', {name:/山林.*未学习/})).toBeTruthy()
  expect(screen.queryByText(/使用中/)).toBeNull()
  state.otherStyles[0].enabled = true
  rerender(<MyStyles workspace={state} select={select}/>)
  expect(screen.getByRole('button', {name:/清秋.*使用中/})).toBeTruthy()
})

it('distinguishes unlearned samples from finished rules even when they are not enabled', () => {
  const select = vi.fn()
  state.samples.push({ ...state.samples[0], id:'new', sourceId:'s2', name:'短篇' })
  state.jobs = [{ id: 'j', profileId: 'p', status: 'ready', revision: 2, enabled: false, processed: 1, total: 1,
    pauseRequested: false, modelLabel: 'fixture', rules: [{ dimension:'对白', rule:'用短句', evidence:'甲：走。' }],
    reports: [], error: null, updatedAt: '2026-09-11T00:00:00Z' }]
  const { rerender } = render(<MyStyles workspace={state} select={select}/>)
  fireEvent.click(screen.getByRole('button', {name: /短篇.*未学习/}))
  expect(select).toHaveBeenCalledWith('new')
  expect(screen.getByRole('button', {name: /剧本.*已学习/})).toBeTruthy()
  expect(screen.queryByText(/使用中/)).toBeNull()
  state.jobs[0].enabled = true
  rerender(<MyStyles workspace={state} select={select}/>)
  expect(screen.getByRole('button', {name: /剧本.*使用中/}).querySelector('svg')).toBeTruthy()
  expect(screen.queryByText('已学习')).toBeNull()
  state.jobs[0].enabled = false
  state.jobs[0].status = 'paused'
  rerender(<MyStyles workspace={state} select={select}/>)
  expect(screen.getByRole('button', {name: /剧本.*已暂停/})).toBeTruthy()
})

it('opens a blank new style even if the first sample is learning or interrupted', async () => {
  state.jobs = [{id:'job',profileId:'p',status:'interrupted',revision:1,enabled:false,processed:0,total:2,
    pauseRequested:false,modelLabel:'fixture',rules:[],reports:[],error:'中断',updatedAt:'2026-09-11T00:00:00Z'}]
  const client = new QueryClient()
  client.setQueryData(['studio','n'],{novel:{title:'渡口'},chapters:[]})
  render(<QueryClientProvider client={client}><StyleLearningDialog initialId="new" novelId="n" onClose={vi.fn()}/></QueryClientProvider>)
  expect(await screen.findByText('上传文章或书籍')).toBeTruthy()
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('《渡口》文笔')
  expect(screen.queryByText('退出学习')).toBeNull()
  expect(changeStyleLearningApi).not.toHaveBeenCalled()
})

it('explains the composer model, distillation and both billing paths without checking consent', async () => {
  const {onClose} = setup()
  const box = await screen.findByRole('checkbox',{name:'同意发送原文并使用当前模型进行学习'})
  const tip = screen.getByRole('button',{name:'文笔学习与计费说明'})
  fireEvent.click(tip)
  const text = (await screen.findByRole('tooltip')).textContent
  for (const phrase of ['输入框里选中的模型','文笔蒸馏','用于本作品','内置模型','自定义模型不扣','服务商']) expect(text).toContain(phrase)
  expect((box as HTMLInputElement).checked).toBe(false)
  fireEvent.keyDown(tip,{key:'Escape'})
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(box)
  fireEvent.click(tip)
  fireEvent.click(tip)
  expect((box as HTMLInputElement).checked).toBe(true)
  expect(startStyleLearningApi).not.toHaveBeenCalled()
})

it('explains saving originals separately from learning, without toggling consent or leaking the tip into another source', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const onClose = vi.fn()
  render(<QueryClientProvider client={client}><StyleLearningDialog novelId="n" initialId="new" onClose={onClose}/></QueryClientProvider>)
  const consent = () => screen.getByRole('checkbox', { name: '同意用我创作的原文学习文笔' }) as HTMLInputElement
  const tip = () => screen.getByRole('button', { name: '原文使用说明' })
  await screen.findByText('上传文章或书籍')
  for (const tab of ['上传文章或书籍', '从当前作品选章']) {
    fireEvent.click(screen.getByText(tab))
    fireEvent.click(tip())
    const text = (await screen.findByRole('tooltip')).textContent
    for (const phrase of ['自己创作', '不消耗创作额度', '开始学习', '输入框里选中的模型', '不会分享原文']) expect(text).toContain(phrase)
    expect(consent().checked).toBe(false)
    fireEvent.keyDown(tip(), { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(consent())
    fireEvent.click(tip())
    fireEvent.click(tip())
    expect(consent().checked).toBe(true)
  }
  expect(onClose).not.toHaveBeenCalled()
  expect(startStyleLearningApi).not.toHaveBeenCalled()
})

it('selects public and private rules, requires consent for this model, keeps the original upload and work tabs separate',async()=>{
  const rule={dimension:'对白' as const,rule:'多用短句',evidence:'原文'}
  state.jobs=[{id:'job',profileId:'p',status:'ready',revision:2,processed:1,total:1,enabled:true,error:null,
    pauseRequested:false,modelLabel:'sample',reports:[],rules:[rule],updatedAt:'2026-12-21'}]
  vi.mocked(getPublicStyles).mockResolvedValue({items:[
    {id:'my-pub',author:'自己',title:'自己的公开副本',mine:{sourceId:'s'},rules:[rule]},
    {id:'pub',author:'小乔',title:'雨巷',rules:[rule]},
  ],next:null})
  vi.mocked(startStyleMergeApi).mockResolvedValue({profileId:'new-result'})
  const client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}})
  const view=(tier:'standard'|'speed')=><QueryClientProvider client={client}><StyleLearningDialog novelId="n" initialId="new"
    model={{modelTier:tier,customModelId:null,reasoningEffort:'low'}} onClose={vi.fn()}/></QueryClientProvider>
  const {rerender}=render(view('speed'))
  fireEvent.click(await screen.findByText('整合文笔'))
  fireEvent.click(await screen.findByText('剧本'))
  const start=screen.getByRole('button',{name:'开始整合'}) as HTMLButtonElement
  expect(start.disabled).toBe(true)
  fireEvent.click(await screen.findByText('雨巷'))
  expect(screen.queryByText('自己的公开副本')).toBeNull()
  const consent=screen.getByRole('checkbox',{name:'同意使用当前模型整合文笔'}) as HTMLInputElement
  fireEvent.click(consent)
  expect(start.disabled).toBe(false)
  rerender(view('standard'))
  expect(consent.checked).toBe(false)
  fireEvent.click(consent)
  fireEvent.click(start)
  await waitFor(()=>expect(startStyleMergeApi).toHaveBeenCalledTimes(1))
  const input=vi.mocked(startStyleMergeApi).mock.calls[0][1]
  expect(input).toMatchObject({model:{modelTier:'standard'},consent:true,sources:[{kind:'mine',id:'job',revision:2},{kind:'public',id:'pub'}]})
  expect(JSON.stringify(input)).not.toContain('原文')
})
it('restores an unanswered questionnaire on reopen and submits the complete choices without repeating analysis',async()=>{
  const choice=(id:number)=>({ids:[id],label:'写法'+id,from:'例'+id,rules:['写法'+id]})
  state.jobs=[{id:'waiting',profileId:'p',status:'choosing',revision:4,enabled:false,processed:1,total:1,pauseRequested:false,modelLabel:'',
    rules:[],reports:[],error:null,updatedAt:'',merge:{sources:[],unavailable:false,questions:[
      {question:'谁来讲？',options:[choice(0),choice(1)]},{question:'对白呢？',options:[choice(2),choice(3)]}]}}]
  setup()
  fireEvent.click(await screen.findByText('写法1'))
  expect((screen.getByText('完成整合') as HTMLButtonElement).disabled).toBe(true)
  cleanup()
  setup()
  await waitFor(()=>expect((screen.getByLabelText(/写法1/) as HTMLInputElement).checked).toBe(true))
  fireEvent.click(screen.getByText('写法2'))
  fireEvent.click(screen.getByText('完成整合'))
  await waitFor(()=>expect(changeStyleLearningApi).toHaveBeenCalledWith('n','waiting',{revision:4,action:'finishMerge',answers:[1,0]}))
  expect(startStyleMergeApi).not.toHaveBeenCalled()
})
