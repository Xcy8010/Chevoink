// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn(), reorder: vi.fn(), update: vi.fn(), lifecycle: vi.fn(), archive: vi.fn(), restore: vi.fn(), diagnostic: vi.fn() }))
vi.mock('../../src/features/admin/api', () => ({ getAdminModelManagement: mocks.get, createAdminModel: mocks.create, reorderAdminModels: mocks.reorder, updateAdminModel: mocks.update, getAdminModelLifecyclePreview: mocks.lifecycle, archiveAdminModel: mocks.archive, restoreAdminModel: mocks.restore, startAdminModelDiagnostic: mocks.diagnostic, getAdminModelDiagnostic: mocks.diagnostic, cancelAdminModelDiagnostic: mocks.diagnostic }))
import { clearAdminModelHistoryDrafts } from '../../src/features/admin/components/AdminModelDraftRecovery'
import AdminModelsPage from '../../src/features/admin/pages/AdminModelsPage'
import { WeightedRoutesEditor } from '../../src/features/admin/components/WeightedRoutesEditor'
import { useLiveConfiguration } from '@/app/live-configuration'
const row = (id: string, tier: 'speed' | 'builtin_0123456789abcdef', displayName: string) => ({ id, tier, displayName, revision: 1, archivedAt: null as string | null, archiveReason: null as string | null, sortOrder: 0, modelKind: 'text', provider: 'openai', modelName: 'fixture', baseUrl: 'https://fixture.invalid/v1', multiplier: 1,
  enabled: true, selectable: true, isDefault: id === 'a', apiKeyConfigured: true, requestCount: 0, requestTokens: 0, responseTokens: 0,
  reasoningEfforts: ['high'], defaultReasoningEffort: 'high', visionEnabled: false, contextWindowTokens: 128000, configurationReady: true, updatedAt: '' })
function LocationProbe() { const location = useLocation(); return <><span data-testid="location">{location.pathname}{location.search}</span><Link to="/admin/users">前往用户列表</Link></> }
function LiveUpdates() {
  useLiveConfiguration(useQueryClient(), 'authenticated', 'admin')
  return null
}
function mount(initial = '/admin/models', stream = false) { const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } }); return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[initial]}>{stream && <LiveUpdates />}<AdminModelsPage /><LocationProbe /></MemoryRouter></QueryClientProvider>) }
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(window, 'scrollTo').mockImplementation(() => {}); vi.spyOn(window, 'confirm').mockReturnValue(true); mocks.get.mockResolvedValue({ models: [row('a', 'speed', '极速'), row('b', 'builtin_0123456789abcdef', '动态模型')], trend: [] }); mocks.create.mockResolvedValue({ id: 'new', tier: 'builtin_fedcba9876543210' }); mocks.reorder.mockResolvedValue({ ok: true }); mocks.update.mockResolvedValue({ ok: true }) })
afterEach(() => { cleanup(); clearAdminModelHistoryDrafts(); vi.restoreAllMocks() })

it('refreshes live pricing at the promotion boundary without overwriting an open draft', async () => {
  const now = Date.now()
  const model = { ...row('a', 'speed', '极速'), multiplier: 0, baseMultiplier: 0,
    freePromotion: { endsAt: new Date(now + 600).toISOString(), afterMultiplier: 1.8 } }
  mocks.get
    .mockResolvedValueOnce({ models: [model], modelPricesAsOf: new Date(now).toISOString(), trend: [] })
    .mockResolvedValue({ models: [{ ...model, multiplier: 1.8 }], modelPricesAsOf: new Date(now + 600).toISOString(), trend: [] })
  mount('/admin/models?model=a&section=billing')
  await screen.findByText('当前生效倍率 0x')
  fireEvent.change(screen.getByLabelText('到期 Credits 倍率'), { target: { value: '2.3' } })

  await screen.findByText('当前生效倍率 1.8x', {}, { timeout: 2500 })
  expect((screen.getByLabelText('到期 Credits 倍率') as HTMLInputElement).value).toBe('2.3')
  expect(mocks.get).toHaveBeenCalledTimes(2)
})

it('coalesces server model changes and updates an open catalog without reloading', async () => {
  const streams: EventTarget[] = []
  vi.stubGlobal('EventSource', class extends EventTarget {
    close() {}
    constructor() { super(); streams.push(this) }
  })
  try {
    mount('/admin/models', true)
    await screen.findByText('极速')
    expect(streams).toHaveLength(1)
    mocks.get.mockResolvedValue({ models: [row('a', 'speed', '新版极速')], trend: [] })
    streams[0].dispatchEvent(new Event('models'))
    streams[0].dispatchEvent(new Event('models'))
    await screen.findByText('新版极速')
    expect(mocks.get).toHaveBeenCalledTimes(2)
  } finally {
    cleanup()
    vi.unstubAllGlobals()
  }
})
it('defaults tester selection off and exposes it only for enabled text models hidden from ordinary users', async () => {
  mount('/admin/models?model=a&section=basic')
  const ordinary = await screen.findByRole('checkbox', { name: '允许用户选择' })
  expect(screen.queryByRole('checkbox', { name: '允许测试员选择' })).toBeNull()
  fireEvent.click(ordinary)
  const tester = screen.getByRole('checkbox', { name: '允许测试员选择' }) as HTMLInputElement
  expect(tester.checked).toBe(false)
  expect((screen.getByRole('checkbox', { name: '设为默认' }) as HTMLInputElement).checked).toBe(false)
  fireEvent.click(tester)
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('a', expect.objectContaining({ enabled: true, selectable: false, testerSelectable: true, isDefault: false })))
})
it('clears the tester-only flag when ordinary selection is restored or service is disabled', async () => {
  mocks.get.mockResolvedValue({ models: [{ ...row('a', 'speed', '极速'), selectable: false, isDefault: false, testerSelectable: true }], trend: [] })
  mount('/admin/models?model=a&section=basic')
  expect((await screen.findByRole('checkbox', { name: '允许测试员选择' }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: '允许用户选择' }))
  expect(screen.queryByRole('checkbox', { name: '允许测试员选择' })).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: '允许用户选择' }))
  expect((screen.getByRole('checkbox', { name: '允许测试员选择' }) as HTMLInputElement).checked).toBe(false)
  fireEvent.click(screen.getByRole('checkbox', { name: '允许测试员选择' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '启用服务' }))
  expect(screen.queryByRole('checkbox', { name: '允许测试员选择' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('a', expect.objectContaining({ enabled: false, selectable: false, testerSelectable: false, isDefault: false })))
})
it('saves image fallback routes independently of optional image weighted admission', async () => {
  mocks.get.mockResolvedValue({ models: [{ ...row('image', 'speed', '备用生图配置'), modelKind: 'image_generation', tier: 'tool_image', selectable: false, isDefault: false }], trend: [] })
  mount('/admin/models?model=image&section=routes')
  await screen.findByText('图片生成备用线路')
  expect(screen.getByRole('button', { name: /权重线路/ }).getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByText('此工具使用基本配置中的独立地址和密钥。')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '添加供应商线路' }))
  fireEvent.change(screen.getByLabelText('模型 ID'), { target: { value: 'backup-image' } })
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-image-key' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('image', expect.objectContaining({
    weightedRoutes: undefined, routes: [{ label: '线路 1', enabled: true, provider: 'openai', modelName: 'backup-image', baseUrl: 'https://fixture.invalid/v1', apiKey: 'synthetic-image-key' }],
  })))
})
it('restores and saves builtin protocol declarations without replacing unknown capabilities with guesses', async () => {
  mocks.get.mockResolvedValue({ models: [{ ...row('a', 'speed', '极速'), reasoningParameterMode: 'native', outputTokenParameter: 'max_completion_tokens', thinkingEnabled: false }], trend: [] })
  mount(); await screen.findByText('极速')
  fireEvent.click(screen.getByRole('button', { name: /^编辑 / }))
  fireEvent.click(screen.getByRole('button', { name: '能力与参数' }))
  expect(screen.queryByRole('spinbutton', { name: /上下文窗口/ })).toBeNull()
  expect((screen.getByRole('combobox', { name: '推理参数协议' }) as HTMLSelectElement).value).toBe('native')
  expect((screen.getByRole('combobox', { name: '输出上限参数' }) as HTMLSelectElement).value).toBe('max_completion_tokens')
  expect((screen.getByRole('combobox', { name: 'thinking 参数' }) as HTMLSelectElement).value).toBe('disabled')
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('a', expect.objectContaining({ reasoningParameterMode: 'native', outputTokenParameter: 'max_completion_tokens', thinkingEnabled: false })))
})
it('edits Fetch as an independent tool and submits its dedicated endpoint without changing the text catalog', async () => {
  mocks.get.mockResolvedValue({ webToolBaseMilli: 2000, models: [{ ...row('fetch', 'speed', 'Fetch tool'), tier: 'tool_fetch', modelKind: 'web_fetch',
    provider: 'deepseek', modelName: 'deepseek-fetch', baseUrl: 'https://api.deepseek.com', selectable: false, isDefault: false }], trend: [] })
  mount()
  const title = await screen.findByText('Fetch tool')
  expect(title.closest('article')!.textContent).toContain('Fetch')
  fireEvent.click(within(title.closest('article')!).getByRole('button', { name: '编辑 Fetch tool' }))
  expect(screen.getByRole('combobox', { name: '网页工具协议' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '计费' }))
  fireEvent.change(document.querySelector('[name="model-multiplier-fetch"]')!, { target: { value: '1.25' } })
  expect(screen.getByText(/保存后费用：2.5 Credits/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '基本配置' }))
  fireEvent.change(document.querySelector('[name="model-endpoint-fetch"]')!, { target: { value: 'https://api.deepseek.com/v1/tools/fetch' } })
  fireEvent.click(document.querySelector('section.fixed button') ?? screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('fetch', expect.objectContaining({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1/tools/fetch', apiKey: undefined, multiplier: 1.25 })))
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.reorder).not.toHaveBeenCalled()
})
it('reuses the editor for creation with a complete expected catalog order and no UI-only form fields', async () => {
  mount(); await screen.findByText('动态模型')
  fireEvent.click(screen.getByRole('button', { name: '添加内置模型' }))
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '新模型' } })
  fireEvent.change(screen.getByRole('textbox', { name: '模型 ID' }), { target: { value: 'new-fixture' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Base URL' }), { target: { value: 'https://fixture.invalid/v1' } })
  fireEvent.change(screen.getByPlaceholderText('填写服务密钥'), { target: { value: 'test-key' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce())
  expect(mocks.create.mock.calls[0][0]).toMatchObject({ displayName: '新模型', modelName: 'new-fixture', isDefault: false, expectedOrder: ['a', 'b'] })
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('limitedFree')
  expect(mocks.update).not.toHaveBeenCalled()
})
it('keeps accessible ordering bounds, surfaces a stale-order failure and refreshes the catalog', async () => {
  mocks.reorder.mockRejectedValue(new Error('模型列表已变化'))
  mount(); await screen.findByText('动态模型')
  fireEvent.click(screen.getByRole('button', { name: '调整目录顺序' }))
  expect(screen.getByRole('button', { name: '上移 极速' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: '下移 动态模型' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '上移 动态模型' }))
  await screen.findByRole('alert')
  expect(mocks.reorder).toHaveBeenCalledWith(['b', 'a'], ['a', 'b'])
  expect(screen.getByRole('alert').textContent).toContain('模型列表已变化')
  await waitFor(() => expect(mocks.get.mock.calls.length).toBeGreaterThan(1))
})
it('fences another editor while a save response is pending', async () => {
  let finish!: (value: { ok: true }) => void
  mocks.update.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  mount(); await screen.findByText('动态模型')
  fireEvent.click(screen.getAllByRole('button', { name: /^编辑 / })[0])
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce())
  expect(screen.queryByRole('button', { name: '编辑 动态模型' })).toBeNull()
  expect(screen.getByRole('button', { name: '返回模型列表' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '正在保存…' }))
  expect(mocks.update).toHaveBeenCalledOnce()
  await act(async () => { finish({ ok: true }) })
  await waitFor(() => expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull())
})
it('edits image quality on a free-form relay alias, saves custom values and restores them after refresh', async () => {
  let image = { ...row('image', 'speed', '图片生成模型'), modelKind: 'image_generation', tier: 'tool_image', provider: 'relay-provider',
    modelName: 'free-image-alias', imageQuality: { supportedValues: ['auto', 'high', 'proxy-old'], defaultValue: 'proxy-old' as string | null } }
  mocks.get.mockImplementation(async () => ({ models: [image], trend: [] }))
  mocks.update.mockImplementation(async (_id: string, payload: Record<string, unknown>) => { image = { ...image, ...payload }; return { ok: true } })
  mount(); await screen.findByText('图片生成模型')
  fireEvent.click(screen.getByRole('button', { name: /^编辑 / }))
  expect(screen.queryByRole('combobox', { name: '推理参数协议' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '能力与参数' }))
  expect(screen.getByText('较高质量通常增加耗时和费用，具体取决于上游。')).toBeTruthy()
  expect((screen.getByRole('combobox', { name: '默认图片质量' }) as HTMLSelectElement).value).toBe('proxy-old')
  for (const name of ['自动 (auto)', '低 (low)', '中 (medium)', '高 (high)', '超高 (xhigh)', '最高 (max)']) expect(screen.getByRole('checkbox', { name })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '基本配置' }))
  fireEvent.change(screen.getByRole('textbox', { name: '模型 ID' }), { target: { value: 'renamed-unlisted-relay' } })
  fireEvent.click(screen.getByRole('button', { name: '能力与参数' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '最高 (max)' }))
  fireEvent.change(screen.getByRole('textbox', { name: '自定义质量值（逗号分隔）' }), { target: { value: 'proxy-ultra-v2, other-quality' } })
  fireEvent.change(screen.getByRole('combobox', { name: '默认图片质量' }), { target: { value: 'proxy-ultra-v2' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('image', expect.objectContaining({ modelName: 'renamed-unlisted-relay',
    imageQuality: { supportedValues: ['auto', 'high', 'max', 'proxy-ultra-v2', 'other-quality'], defaultValue: 'proxy-ultra-v2' } })))
  expect(mocks.update.mock.calls[0][1]).not.toHaveProperty('imageQualityCustomValues')
  fireEvent.click(await screen.findByRole('button', { name: /^编辑 / }))
  expect(mocks.get.mock.calls.length).toBeGreaterThan(1)
  fireEvent.click(screen.getByRole('button', { name: '能力与参数' }))
  expect((screen.getByRole('combobox', { name: '默认图片质量' }) as HTMLSelectElement).value).toBe('proxy-ultra-v2')
  expect((screen.getByRole('textbox', { name: '自定义质量值（逗号分隔）' }) as HTMLInputElement).value).toBe('proxy-ultra-v2, other-quality')
  expect((screen.getByRole('checkbox', { name: '最高 (max)' }) as HTMLInputElement).checked).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: '默认图片质量' }), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith('image', expect.objectContaining({ imageQuality: {
    supportedValues: ['auto', 'high', 'max', 'proxy-ultra-v2', 'other-quality'], defaultValue: null,
  } })))
})
it('keeps legacy image quality undeclared when its existing model is saved without changing quality', async () => {
  mocks.get.mockResolvedValue({ models: [{ ...row('legacy-image', 'speed', '旧图片模型'), tier: 'tool_image', modelKind: 'image_generation' }], trend: [] })
  mount(); await screen.findByText('旧图片模型')
  fireEvent.click(screen.getByRole('button', { name: /^编辑 / }))
  fireEvent.click(screen.getByRole('button', { name: '能力与参数' }))
  expect((screen.getByRole('combobox', { name: '默认图片质量' }) as HTMLSelectElement).value).toBe('')
  expect(screen.getByRole('option', { name: '不传此参数' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce())
  expect(JSON.parse(JSON.stringify(mocks.update.mock.calls[0][1]))).not.toHaveProperty('imageQuality')
})

it('edits independent weighted candidates and restores server IDs after refresh without changing legacy routes or protocols', async () => {
  const oldRoute = { id: '11111111-1111-4111-8111-111111111111', label: '原线路', provider: 'old-relay', modelName: 'old-alias', baseUrl: 'https://old.invalid', enabled: true, apiKeyConfigured: true }
  let model = { ...row('a', 'speed', '权重测试'), routes: [oldRoute], weightedRoutes: { primaryWeight: 100, candidates: [] as Array<Record<string, unknown>> } }
  mocks.get.mockImplementation(async () => ({ models: [model], trend: [] }))
  mocks.update.mockImplementation(async (_id: string, payload: Record<string, unknown>) => {
    const config = payload.weightedRoutes as { primaryWeight: number; candidates: Array<Record<string, unknown>> }
    model = { ...model, weightedRoutes: { primaryWeight: config.primaryWeight,
      candidates: config.candidates.map(({ apiKey: _secret, ...route }) => ({ ...route, id: 'server-stable-id', apiKeyConfigured: true })) } }
    return { ok: true }
  })
  mount(); await screen.findByText('权重测试'); fireEvent.click(screen.getByRole('button', { name: /^编辑 / }))
  fireEvent.click(screen.getByRole('button', { name: '线路' }))
  fireEvent.click(screen.getByRole('button', { name: /^权重线路（/ }))
  expect(screen.getByRole('spinbutton', { name: '主配置及原线路的入口概率 (%)' }).getAttribute('value')).toBe('100')
  expect(screen.queryByRole('textbox', { name: '权重线路名称' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '添加权重线路' }))
  fireEvent.change(screen.getByRole('spinbutton', { name: '主配置及原线路的入口概率 (%)' }), { target: { value: '40' } })
  fireEvent.change(screen.getByRole('spinbutton', { name: '线路入口概率 (%)' }), { target: { value: '60' } })
  fireEvent.change(screen.getByRole('textbox', { name: '权重线路供应商' }), { target: { value: 'custom-provider' } })
  fireEvent.change(screen.getByRole('textbox', { name: '权重线路模型 ID' }), { target: { value: 'free-form/model-alias' } })
  fireEvent.change(screen.getByRole('textbox', { name: '权重线路 Base URL' }), { target: { value: 'https://free.invalid/custom' } })
  fireEvent.change(screen.getByLabelText('权重线路 API Key'), { target: { value: 'offline-weighted-secret' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('a', expect.objectContaining({ weightedRoutes: { primaryWeight: 40, candidates: [expect.objectContaining({
    weight: 60, provider: 'custom-provider', modelName: 'free-form/model-alias', apiKey: 'offline-weighted-secret', baseUrl: 'https://free.invalid/custom',
  })] }, routes: [expect.objectContaining({ id: oldRoute.id, enabled: true, provider: oldRoute.provider })] })))
  fireEvent.click(await screen.findByRole('button', { name: /^编辑 / }))
  fireEvent.click(screen.getByRole('button', { name: '线路' }))
  fireEvent.click(screen.getByRole('button', { name: /^权重线路（/ }))
  expect(screen.getByRole('spinbutton', { name: '主配置及原线路的入口概率 (%)' }).getAttribute('value')).toBe('40')
  fireEvent.click(screen.getByRole('button', { name: '编辑权重线路 1' }))
  expect(screen.getByLabelText('权重线路 API Key').getAttribute('value')).toBe('')
  fireEvent.change(screen.getByRole('textbox', { name: '权重线路名称' }), { target: { value: '编辑后线路' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith('a', expect.objectContaining({ weightedRoutes: { primaryWeight: 40, candidates: [expect.objectContaining({ id: 'server-stable-id', label: '编辑后线路' })] } })))
  fireEvent.click(await screen.findByRole('button', { name: /^编辑 / })); fireEvent.click(screen.getByRole('button', { name: '线路' })); fireEvent.click(screen.getByRole('button', { name: /^权重线路（/ })); fireEvent.click(screen.getByRole('button', { name: '移除权重线路' }))
  expect(screen.getByRole('spinbutton', { name: '主配置及原线路的入口概率 (%)' }).getAttribute('value')).toBe('100')
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith('a', expect.objectContaining({ weightedRoutes: { primaryWeight: 100, candidates: [] } })))
})

it('displays the same exact decimal total used by weighted input validation', () => {
  const defaults = { provider: 'custom', modelName: 'alias', baseUrl: 'https://fixture.invalid' }
  render(<WeightedRoutesEditor defaults={defaults} onChange={vi.fn()} value={{ primaryWeight: 0.01,
    candidates: [0.01, 99.98].map(weight => ({ ...defaults, label: '线路', weight })) }} />)
  expect(screen.getByText('合计 100%')).toBeTruthy()
})

it.each(['search', 'fetch'] as const)('saves and reopens the complete YunShu %s endpoint without returning the key', async operation => {
  const baseUrl = `https://yunshu.chevolink.com/v1/tools/${operation}`
  let model = { ...row('tool', 'speed', '云枢工具'), tier: `tool_${operation}`, modelKind: `web_${operation}`, provider: 'deepseek', modelName: `deepseek-${operation}`, baseUrl, selectable: false, isDefault: false }
  mocks.get.mockImplementation(async () => ({ models: [model], trend: [] }))
  mocks.update.mockImplementation(async (_id: string, payload: Record<string, unknown>) => { model = { ...model, ...payload }; return { ok: true } })
  mount(); await screen.findByText('云枢工具')
  fireEvent.click(screen.getByRole('button', { name: /^编辑 / }))
  expect((screen.getByRole('textbox', { name: 'Base URL' }) as HTMLInputElement).value).toBe(baseUrl)
  fireEvent.change(screen.getByRole('textbox', { name: '供应商' }), { target: { value: 'deepseek_YunShu' } })
  fireEvent.change(screen.getByRole('combobox', { name: '网页工具协议' }), { target: { value: 'deepseek' } })
  expect(screen.queryByRole('option', { name: 'bocha' }) !== null).toBe(operation === 'search')
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('tool', expect.objectContaining({ provider: 'deepseek_YunShu', webToolProtocol: 'deepseek', baseUrl, apiKey: undefined })))
  fireEvent.click(await screen.findByRole('button', { name: /^编辑 / }))
  expect((screen.getByRole('textbox', { name: 'Base URL' }) as HTMLInputElement).value).toBe(baseUrl)
  expect((screen.getByRole('textbox', { name: '供应商' }) as HTMLInputElement).value).toBe('deepseek_YunShu')
  expect((screen.getByRole('combobox', { name: '网页工具协议' }) as HTMLSelectElement).value).toBe('deepseek')
})


it('starts with a compact untested list, filters into the URL and preserves the list context after editing', async () => {
  mount('/admin/models?q=动态&status=true')
  await screen.findByRole('button', { name: '编辑 动态模型' })
  expect(screen.queryByRole('button', { name: '编辑 极速' })).toBeNull()
  expect(screen.queryByRole('button', { name: '上移 极速' })).toBeNull()
  expect(screen.queryByText('累计请求')).toBeNull()
  expect(screen.getByRole('button', {name:'检测与调用'})).toBeTruthy()
  expect(screen.queryByRole('button', {name:'操作'})).toBeNull()
  expect(screen.getByText('查看全平台用量与费用').getAttribute('href')).toBe('/admin/tokens')
  fireEvent.click(screen.getByRole('button', { name: '编辑 动态模型' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByTestId('location').textContent).toContain('model=b')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('动态模型')
  fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }))
  expect(screen.getByRole('textbox', { name: '搜索模型' }).getAttribute('value')).toBe('动态')
  expect(screen.getByTestId('location').textContent).toContain('q=%E5%8A%A8%E6%80%81')
  expect(screen.queryByRole('button', { name: '编辑 极速' })).toBeNull()
})

it('retains draft across sections, cancelled return and cancelled cross-admin navigation, without writing secrets to URL', async () => {
  mount('/admin/models?model=a&section=basic')
  await screen.findByRole('textbox', { name: '显示名称' })
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '未保存的名称' } })
  fireEvent.change(screen.getByLabelText('替换 API Key'), { target: { value: 'offline-sensitive-draft' } })
  fireEvent.click(screen.getByRole('button', { name: '能力与参数' }))
  fireEvent.click(screen.getByRole('button', { name: '基本配置' }))
  expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('未保存的名称')
  vi.mocked(window.confirm).mockReturnValue(false)
  fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }))
  expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('未保存的名称')
  fireEvent.click(screen.getByRole('link', { name: '前往用户列表' }))
  expect(screen.getByTestId('location').textContent).toContain('/admin/models')
  expect(screen.getByLabelText('替换 API Key').getAttribute('value')).toBe('offline-sensitive-draft')
  expect(screen.getByTestId('location').textContent).not.toContain('offline-sensitive-draft')
  const beforeUnload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(beforeUnload)
  expect(beforeUnload.defaultPrevented).toBe(true)
  expect(mocks.update).not.toHaveBeenCalled()
})

it('shows only one existing route editor and keeps hidden route drafts in the saved payload', async () => {
  const routes = [1, 2, 3].map(index => ({ id: `route-${index}`, label: `账号 ${index}`, provider: `provider-${index}`, modelName: `alias-${index}`, baseUrl: 'https://fixture.invalid/v1', enabled: true, apiKeyConfigured: true }))
  mocks.get.mockResolvedValue({ models: [{ ...row('a', 'speed', '多线路'), routes }], trend: [] })
  mount('/admin/models?model=a&section=routes')
  await screen.findByRole('button', { name: '编辑线路 1' })
  expect(screen.queryByRole('textbox', { name: '线路名称' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '编辑线路 1' }))
  expect(screen.getAllByRole('textbox', { name: '线路名称' })).toHaveLength(1)
  fireEvent.change(screen.getByRole('textbox', { name: '线路名称' }), { target: { value: '保留账号一草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '编辑线路 2' }))
  expect(screen.getByRole('textbox', { name: '线路名称' }).getAttribute('value')).toBe('账号 2')
  fireEvent.click(screen.getByRole('button', { name: '编辑线路 1' }))
  expect(screen.getByRole('textbox', { name: '线路名称' }).getAttribute('value')).toBe('保留账号一草稿')
  fireEvent.click(screen.getByRole('button', { name: '基本配置' }))
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('a', expect.objectContaining({ routes: [expect.objectContaining({ id: 'route-1', label: '保留账号一草稿' }), expect.objectContaining({ id: 'route-2', label: '账号 2' }), expect.objectContaining({ id: 'route-3' })] })))
})

it('locates required field errors and retains the draft after a server rejection', async () => {
  mount('/admin/models?model=a&section=basic')
  await waitFor(() => expect((screen.getByRole('textbox', { name: '显示名称' }) as HTMLInputElement).value).toBe('极速'))
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '' } })
  expect((screen.getByRole('textbox', { name: '显示名称' }) as HTMLInputElement).value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: '计费' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '计费' }).getAttribute('aria-current')).toBe('page'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存配置' })) })
  expect(mocks.update).not.toHaveBeenCalled()
  await screen.findByRole('alert')
  const requiredField = await screen.findByRole('textbox', { name: '显示名称' })
  expect(requiredField.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => {
    const field = screen.getByRole('textbox', { name: '显示名称' })
    expect(field.closest('fieldset')?.disabled).toBe(false)
    expect(document.activeElement).toBe(field)
  })
  expect(mocks.update).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '重试草稿' } })
  mocks.update.mockRejectedValueOnce(new Error('服务端配置冲突'))
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('服务端配置冲突'))
  expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('重试草稿')
})

it('tests the exact saved model via the diagnostic shortcut and from the editor and renders the upstream receipt', async () => {
  mocks.get.mockResolvedValue({ models: [row('a', 'speed', '极速')], trend: [] })
  mocks.diagnostic.mockImplementation(async (_id, input) => ({
    id: input.requestKey, requestKey: input.requestKey, mode: 'connection', modelConfigId: 'a', configRevision: '1', modelName: 'fixture',
    provider: 'openai', modelKind: 'text', status: 'succeeded', stale: false, createdAt: '2026-11-01T00:00:00Z',
    checks: [], upstreamHttpStatus: 200, metrics: { totalMs: 148, outputTokens: 2 }, fee: { status: 'unknown' }, livePolicy: { enabled: false },
  }))
  mount()
  fireEvent.click(await screen.findByRole('button', {name:'检测与调用'}))
  const test = await screen.findByRole('button', { name: '测试连接 极速' })
  expect(screen.getByTestId('location').textContent).toContain('section=usage')
  expect(mocks.diagnostic).not.toHaveBeenCalled()
  fireEvent.click(test)
  let dialog = await screen.findByRole('dialog', { name: '测试连接 · 极速' })
  expect(await within(dialog).findByText('连接测试通过')).toBeTruthy()
  expect(within(dialog).getByText('200')).toBeTruthy()
  expect(within(dialog).getByText('148 ms')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }))
  fireEvent.click(await screen.findByRole('button', { name: '编辑 极速' }))
  fireEvent.click(screen.getByRole('button', { name: '检测与调用' }))
  expect((await screen.findByText('查看此模型的调用记录')).getAttribute('href')).toBe('/admin/tokens?tab=calls&model=fixture')
  fireEvent.click(screen.getByRole('button', { name: '测试连接 极速' }))
  dialog = await screen.findByRole('dialog', { name: '测试连接 · 极速' })
  expect(await within(dialog).findByText('连接测试通过')).toBeTruthy()
  expect(mocks.diagnostic).toHaveBeenCalledTimes(2)
  for (const [id, input] of mocks.diagnostic.mock.calls) {
    expect(id).toBe('a')
    expect(input).toMatchObject({ mode: 'connection', expectedRevision: '1', requestKey: expect.any(String) })
  }
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.create).not.toHaveBeenCalled()
})


it('rejects native cross-path Back before the router observes it and returns through existing history entries', async () => {
  window.history.replaceState({ idx: 4 }, '', '/admin/models?model=a')
  mount('/admin/models?model=a&section=basic')
  await screen.findByRole('textbox', { name: '显示名称' })
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '保留浏览器返回草稿' } })
  vi.mocked(window.confirm).mockReturnValue(false)
  const go = vi.spyOn(window.history, 'go').mockImplementation(() => {})
  const replace = vi.spyOn(window.history, 'replaceState')
  const push = vi.spyOn(window.history, 'pushState')
  const routerObserver = vi.fn()
  window.addEventListener('popstate', routerObserver)
  window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 2 } }))
  expect(go).toHaveBeenCalledWith(2)
  expect(routerObserver).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('保留浏览器返回草稿')
  // The browser's restoration event must not trigger a second confirmation.
  window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 4 } }))
  expect(window.confirm).toHaveBeenCalledOnce()
  vi.mocked(window.confirm).mockReturnValue(true)
  window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 2 } }))
  expect(routerObserver).toHaveBeenCalledOnce()
  window.removeEventListener('popstate', routerObserver)
  window.history.replaceState(null, '', '/')
})


it('recovers the latest name and credential drafts if a rejected native Back remounts the route, then clears on discard', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity }, mutations: { retry: false } } })
  client.setQueryData(['admin', 'me'], { id: 'fixture-admin-a' })
  const renderPage = () => render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/admin/models?model=a']}><AdminModelsPage /></MemoryRouter></QueryClientProvider>)
  window.history.replaceState({ idx: 1 }, '', '/admin/models?model=a')
  const first = renderPage()
  await screen.findByRole('textbox', { name: '显示名称' })
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '第一版草稿' } })
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '最终浏览器返回草稿' } })
  fireEvent.change(screen.getByLabelText('替换 API Key'), { target: { value: 'offline-memory-only-draft' } })
  vi.mocked(window.confirm).mockReturnValue(false)
  vi.spyOn(window.history, 'go').mockImplementation(() => {})
  window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 0 } }))
  first.unmount()
  // BrowserRouter may commit the earlier route listener's update before the
  // existing history entry is restored, causing a real component remount.
  const restored = renderPage()
  await waitFor(() => expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('最终浏览器返回草稿'))
  expect(screen.getByLabelText('替换 API Key').getAttribute('value')).toBe('offline-memory-only-draft')
  expect(screen.getByText('有未保存的修改', { exact: false })).toBeTruthy()
  vi.mocked(window.confirm).mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }))
  restored.unmount()
  renderPage()
  await screen.findByRole('textbox', { name: '显示名称' })
  expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('极速')
  expect(screen.getByLabelText('替换 API Key').getAttribute('value')).toBe('')
  expect(mocks.update).not.toHaveBeenCalled()
  window.history.replaceState(null, '', '/')
})

it.each(['changed-version', 'different-admin', 'logout'] as const)('handles rejected-navigation recovery for %s without losing ownership or overwriting configuration', async scenario => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity }, mutations: { retry: false } } })
  client.setQueryData(['admin', 'me'], { id: 'fixture-admin-a' })
  const renderPage = () => render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/admin/models?model=a']}><AdminModelsPage /></MemoryRouter></QueryClientProvider>)
  window.history.replaceState({ idx: 1 }, '', '/admin/models?model=a')
  const first = renderPage()
  await screen.findByRole('textbox', { name: '显示名称' })
  fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: '原管理员未保存草稿' } })
  fireEvent.change(screen.getByLabelText('替换 API Key'), { target: { value: 'offline-owner-only-draft' } })
  vi.mocked(window.confirm).mockReturnValue(false)
  vi.spyOn(window.history, 'go').mockImplementation(() => {})
  window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 0 } }))
  first.unmount()
  if (scenario === 'changed-version') client.setQueryData(['admin', 'models'], { models: [{ ...row('a', 'speed', '服务端已更新名称'), updatedAt: '2026-11-01T13:00:00Z' }], trend: [] })
  if (scenario === 'different-admin') client.setQueryData(['admin', 'me'], { id: 'fixture-admin-b' })
  if (scenario === 'logout') clearAdminModelHistoryDrafts()
  renderPage()
  await screen.findByRole('textbox', { name: '显示名称' })
  if (scenario === 'changed-version') {
    expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('原管理员未保存草稿')
    expect(screen.getByRole('status').textContent).toContain('配置已变化')
    expect(client.getQueryData<{ models: Array<{ displayName: string }> }>(['admin', 'models'])?.models[0].displayName).toBe('服务端已更新名称')
  } else {
    expect(screen.getByRole('textbox', { name: '显示名称' }).getAttribute('value')).toBe('极速')
    expect(screen.getByLabelText('替换 API Key').getAttribute('value')).toBe('')
  }
  expect(mocks.update).not.toHaveBeenCalled()
  window.history.replaceState(null, '', '/')
})


it('archives through explicit impact preview with same-fee replacement and preserves the required audit reason', async () => {
  mocks.lifecycle.mockResolvedValue({ id: 'a', revision: 1, displayName: '极速', archivedAt: null, modelKind: 'text', isDefault: true, systemRoles: ['speed'], previewHash: 'a'.repeat(64), historyAttribution: 'tier', impact: { queued: 2, running: 1, paused: 1, historicalCalls: 12, assignments: 1, queuedRequests: 1, goals: 1, schedules: 1, imports: 0 }, candidates: [{ id: 'b', revision: 1, displayName: '动态模型', modelKind: 'text', eligible: true, reasons: [] }, { id: 'expensive', revision: 1, displayName: '不同费率', modelKind: 'text', eligible: false, reasons: ['生效费率不同'] }] })
  mocks.archive.mockResolvedValue({ id: 'a', revision: 2, archived: true })
  mount('/admin/models?model=a&section=changes')
  await screen.findByRole('button', { name: '预览归档影响' })
  expect(mocks.archive).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '预览归档影响' }))
  await screen.findByRole('combobox', { name: '必要用途的替代配置' })
  expect(screen.getByRole('option', { name: /不同费率/ }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: '确认归档' }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: '必要用途的替代配置' }), { target: { value: 'b' } })
  fireEvent.change(screen.getByRole('textbox', { name: '操作原因' }), { target: { value: '移除重复配置' } })
  fireEvent.click(screen.getByRole('button', { name: '确认归档' }))
  await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith('a', { expectedRevision: 1, previewHash: 'a'.repeat(64), reason: '移除重复配置', replacementId: 'b', replacementRevision: 1 }))
  expect(mocks.update).not.toHaveBeenCalled()
})

it('keeps archived rows out of the active list and opens their read-only detail without enabling save', async () => {
  mocks.get.mockResolvedValue({ models: [{ ...row('a', 'speed', '已归档模型'), archivedAt: '2026-11-01T12:00:00Z' }], trend: [] })
  mount()
  await screen.findByText('0 项匹配')
  expect(screen.queryByRole('button', { name: '编辑 已归档模型' })).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'筛选'}))
  fireEvent.click(screen.getByRole('button', { name: '已归档' }))
  await screen.findByRole('button', { name: '编辑 已归档模型' })
  fireEvent.click(screen.getByRole('button', { name: '编辑 已归档模型' }))
  expect(screen.getByRole('button', { name: '保存配置' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('textbox', { name: '显示名称' }).closest('fieldset')?.disabled).toBe(true)
})

it('saves model and activity package scopes independently with all, single and multiple choices', async () => {
  const activity = { id: 'member-night', name: '会员夜间活动', enabled: true, startDate: null, endDate: null,
    weekdays: [0, 1, 2, 3, 4, 5, 6], allDay: false, startTime: '22:00', endTime: '06:00', multiplierBps: 5000,
    allowedPlans: ['plus', 'pro149'] }
  mocks.get.mockResolvedValue({ models: [{ ...row('a', 'speed', '极速'), activities: {
    revision: 1, timezone: 'Asia/Shanghai', rules: [activity],
  } }], trend: [] })
  mount('/admin/models?model=a&section=basic')
  const modelScope = within(await screen.findByRole('group', { name: '套餐开放范围' }))
  const all = modelScope.getByRole('button', { name: '全部套餐' })
  const pro = modelScope.getByRole<HTMLInputElement>('checkbox', { name: 'Pro 69' })
  const ultra = modelScope.getByRole<HTMLInputElement>('checkbox', { name: 'Ultra' })
  expect(all.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(pro)
  expect(pro.checked).toBe(true)
  expect(all.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(ultra)
  expect(pro.checked && ultra.checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '计费' }))
  const activityScope = within(screen.getByRole('group', { name: '活动套餐范围' }))
  expect(activityScope.getByRole<HTMLInputElement>('checkbox', { name: 'Plus' }).checked).toBe(true)
  expect(activityScope.getByRole<HTMLInputElement>('checkbox', { name: 'Pro 149' }).checked).toBe(true)
  fireEvent.click(activityScope.getByRole('button', { name: '全部套餐' }))
  expect(activityScope.getByRole<HTMLInputElement>('checkbox', { name: 'Plus' }).checked).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('a', expect.objectContaining({
    allowedPlans: ['pro69', 'ultra'], activities: expect.objectContaining({
      rules: [{ ...activity, allowedPlans: null }],
    }),
  })))
})
