// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../src/components/ui/Toast'
import * as clipboard from '../../src/lib/clipboard'
import { AgentPanel } from '../../src/features/studio/agent/components/AgentPanel'
import { WorkConversationContext } from '../../src/features/studio/components/work-conversation-context'
import WorkPerspective from '../../src/features/studio/components/WorkPerspective'
import { discardAgentRunHistory, discardAgentSessionHistory, readSessionMessagesCache, restoreActiveRunHistory, useAgentStore } from '../../src/features/studio/agent/agentStore'
import type { AgentUIMessage } from '../../shared/contracts/agent-events'

function seedPanelModels(client: QueryClient, sessionId: string, novelId = 'book') {
  client.setQueryData(['agent', 'model-assignments', 'novel:' + novelId, novelId + ':' + sessionId], { effective: {} })
  client.setQueryData(['credits', 'summary'], { models: [{ tier: 'speed', label: '极速', available: true, selectedByDefault: true,
    reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', multiplier: 1 }] })
}

const remote = vi.hoisted(() => ({ changed: undefined as undefined | ((id: string) => void) }))
vi.mock('../../src/features/studio/agent/useAgentGoalStream', () => {
  const connect = vi.fn(), disconnect = vi.fn()
  return { useAgentGoalStream: (_snapshot: unknown, changed: (id: string) => void) => { remote.changed = changed; return { connect, disconnect } } }
})

afterEach(() => {
  cleanup()
  useAgentStore.getState().resetRun()
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('copies only the selected saved task ID from the top menu', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const copy = vi.spyOn(clipboard, 'copyToClipboard').mockResolvedValue(true)
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: null })))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const panel = (sessionId: string | null, sessionResolving = false) => <QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} sessionResolving={sessionResolving}
      ensureSession={async () => 'created-task'} onRenameTask={vi.fn()} />
  </ToastProvider></QueryClientProvider>

  try {
    const view = render(panel('previous-task', true))
    const menu = screen.getByRole('button', { name: '任务操作' })
    const action = () => screen.getByRole('button', { name: '复制任务 ID' })
    fireEvent.click(menu)
    expect(action()).toHaveProperty('disabled', true)
    view.rerender(panel(null))
    expect(action()).toHaveProperty('disabled', true)
    expect(copy).not.toHaveBeenCalled()

    view.rerender(panel('current-task'))
    fireEvent.click(action())
    expect(copy).toHaveBeenCalledExactlyOnceWith('current-task')
    expect(menu.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(menu)
    expect(await screen.findByText('任务 ID 已复制，可在对话里让 Agent 读取该任务的上下文。')).toBeTruthy()
    copy.mockResolvedValueOnce(false)
    fireEvent.click(menu)
    fireEvent.click(action())
    expect(await screen.findByText('复制失败，请手动选择文本复制。')).toBeTruthy()
    view.unmount()
    client.clear()
  } finally {
    copy.mockRestore()
  }
})

it('hides activity in an empty task and moves it to the composer for an existing conversation when the side dock is not visible', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: null })))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const sessionId = 'dock-task'
  useAgentStore.getState().restoreMessages([], sessionId)
  useAgentStore.setState({
    todos: [{ content: '核对章节', status: 'pending' }],
    workspaceActivities: [{ callId: 'write', toolName: 'chapter_write', label: '第一章', chapterId: 'one', before: '', after: '正文', deltaChars: 2, status: 'done' }],
  })
  const toggle = vi.fn()
  function panel(activityDock?: 'expanded' | 'collapsed') {
    return <QueryClientProvider client={client}><ToastProvider>
      <WorkConversationContext.Provider value={{ collapsed: false, expand: () => {}, activityDock }}>
        <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} pendingReviewCount={3} taskStatus={{ available: true, dockId: 'side-dock', toggle }} />
      </WorkConversationContext.Provider>
    </ToastProvider></QueryClientProvider>
  }
  const view = render(panel('collapsed'))
  expect(screen.queryByRole('button', { name: '展开任务状态' })).toBeNull()
  expect(screen.queryByRole('button', { name: '待办进度' })).toBeNull()
  expect(screen.queryByTitle(/悬停查看正文变更/)).toBeNull()
  view.rerender(panel('expanded'))
  expect(screen.queryByRole('button', { name: /展开任务状态|折叠任务状态/ })).toBeNull()
  expect(toggle).not.toHaveBeenCalled()
  act(() => useAgentStore.setState({ messages: [{
    id: 'first-author-message', role: 'user', createdAt: '2026-12-03T00:00:00Z', parts: [{ type: 'text', text: '请检查第一章' }],
  }] }))
  view.rerender(panel('expanded'))
  const status = screen.getByRole('button', { name: '折叠任务状态' })
  const todos = () => screen.queryByRole('button', { name: '待办进度' })
  const changes = () => screen.queryByTitle(/悬停查看正文变更/)
  expect(status.getAttribute('aria-controls')).toBe('side-dock')
  expect(todos()).toBeNull()
  expect(changes()).toBeNull()
  for (const state of ['collapsed', undefined] as const) {
    view.rerender(panel(state))
    expect(status.getAttribute('aria-expanded')).toBe('false')
    expect(status.hasAttribute('disabled')).toBe(state === undefined)
    expect(todos()).toBeTruthy()
    expect(changes()).toBeTruthy()
  }
  fireEvent.click(todos()!)
  expect(screen.getByRole('dialog', { name: '任务待办列表' })).toBeTruthy()
  view.rerender(panel('expanded'))
  expect(todos()).toBeNull()
  expect(changes()).toBeNull()
  expect(screen.queryByRole('dialog', { name: '任务待办列表' })).toBeNull()
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: vi.fn() })
  try {
    vi.useFakeTimers()
    view.rerender(panel('collapsed'))
    fireEvent.click(todos()!)
    view.rerender(panel('expanded'))
    const track = view.container.querySelector('[data-agent-capsule-track]')!
    expect(track.hasAttribute('inert')).toBe(true)
    expect(track.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByRole('dialog', { name: '任务待办列表' })).toBeNull()
    act(() => vi.advanceTimersByTime(100))
    expect(track.querySelectorAll('.agent-activity-capsule')).toHaveLength(2)
    view.rerender(panel('collapsed'))
    act(() => vi.advanceTimersByTime(250))
    expect(todos()).toBeTruthy()
    expect(changes()).toBeTruthy()
    view.rerender(panel('expanded'))
    act(() => vi.advanceTimersByTime(250))
    expect(track.querySelector('[data-agent-activity]')).toBeNull()
  } finally {
    if (original) Object.defineProperty(Element.prototype, 'animate', original)
    else Reflect.deleteProperty(Element.prototype, 'animate')
  }
})

it('keeps the loaded timeline visible on the first render of a remote activity header', async () => {
  const sessionId = 'reader', runId = 'remote-turn'
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: null })))
  const row = (id: string) => ({ id, runId: id, role: 'user' as const, createdAt: '', parts: [{ type: 'text' as const, text: id }] })
  const history = [row('正在阅读的旧消息')]
  useAgentStore.getState().restoreMessages(history, sessionId)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const requestTiming = { status: 'running' as const, activeSince: new Date().toISOString(), elapsedMs: 0, lastSeq: 0 }
  act(() => restoreActiveRunHistory([...history, { ...row(runId), requestTiming }], runId, sessionId))
  expect(screen.queryByRole('status', { name: '正在载入对话' })).toBeNull()
  expect(screen.getByText('正在阅读的旧消息').closest('[style*="display: none"]')).toBeNull()
  await waitFor(() => expect(document.querySelector('[data-author-timer]')).toBeTruthy(), { timeout: 3000 })
  const timer = document.querySelector('[data-author-timer]')!
  expect(timer.querySelector('[data-clock-ticking]')).toBeTruthy()
  expect(timer.nextElementSibling).toBe(screen.getByText('正在思考').closest('[role="status"]'))
  const apply = useAgentStore.getState().applyEvent
  const ts = new Date().toISOString(), messageId = 'opening'
  const sample = { type: 'context.usage' as const, seq: 3, ts, estimatedTokens: 205349, contextWindowTokens: 258000, compactAtTokens: 228000 }
  act(() => apply({ ...sample, runId }))
  expect(screen.queryByText(/已估算本轮上下文/)).toBeNull()
  act(() => apply({ type: 'message.start', runId, seq: 4, ts, role: 'assistant', messageId }))
  act(() => apply({ type: 'reasoning.delta', runId, seq: 5, ts, messageId, delta: 'PRIVATE_REASONING', activity: true }))
  expect(screen.queryByText(/模型思考中/)).toBeNull()
  expect(screen.queryByText('PRIVATE_REASONING')).toBeNull()
  expect(screen.getByText('正在思考')).toBeTruthy()
  act(() => apply({ type: 'text.delta', runId, seq: 6, ts, messageId, delta: '我先核对细纲。' }))
  expect(screen.queryByText('正在思考')).toBeNull()
  await waitFor(() => expect(screen.getByText('我先核对细纲。')).toBeTruthy())
  // A silent model can be retrying internally. No extra stream event is needed.
  expect(await screen.findByText('正在思考', {}, { timeout: 3000 })).toBeTruthy()
  act(() => apply({ type: 'tool.call', runId, seq: 7, ts, messageId, callId: 'lookup', toolName: 'chapter_read', title: '查看章节', args: {} }))
  await waitFor(() => expect(screen.queryByText('正在思考')).toBeNull())
  act(() => apply({ type: 'run.paused', runId, seq: 8, ts, reason: 'provider_service_unavailable' }))
  expect(screen.queryByText('正在思考')).toBeNull()
})

it('reoffers only readable suggestion text after Tab acceptance and clearing', () => {
  const sessionId = 'synthetic-session', novelId = 'synthetic-novel'
  const suggestion = '帮我写一版《合成作品》的全书大纲和第一卷细纲。'
  const nextPrompt = { runId: 'synthetic-completed-run', text: JSON.stringify({ text: suggestion, cover: 'applied' }) }
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ success: true, data: null })))
  vi.stubGlobal('fetch', fetch)
  const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(queryClient, sessionId, novelId)
  queryClient.setQueryData(['agent', 'window-configuration', sessionId], { configuration: { creativeFreedom: 'balanced', model: null } })
  useAgentStore.getState().restoreMessages([], sessionId, null, nextPrompt)
  useAgentStore.setState({ currentTurn: 6, usage: { ...useAgentStore.getState().usage, totalTokens: 268_471 } })

  render(<QueryClientProvider client={queryClient}><ToastProvider>
    <AgentPanel novelId={novelId} novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  expect(screen.queryByText(/第 6 轮|268,471 tokens/u)).toBeNull()
  expect(screen.getByRole('button', { name: '新建任务对话' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '展开或收起历史任务对话' })).toBeTruthy()
  const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
  const offer = () => screen.queryByRole('button', { name: '补全建议：' + suggestion })
  expect(offer()).toBeTruthy()
  editor.focus()
  expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(false)
  expect(editor.textContent).toBe(suggestion)
  expect(offer()).toBeNull()

  editor.replaceChildren(document.createElement('br'))
  fireEvent.input(editor)
  expect(offer()).toBeTruthy()
  expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(false)
  expect(editor.textContent).toBe(suggestion)
  expect(fetch.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true)

  act(() => { useAgentStore.getState().restoreMessages([], 'another-session', null, { runId: 'another-run', text: '另一任务的建议' }) })
  editor.replaceChildren(document.createElement('br'))
  fireEvent.input(editor)
  expect(offer()).toBeNull()
  expect(screen.queryByRole('button', { name: '补全建议：另一任务的建议' })).toBeNull()
})

it.each(['custom', 'lite'] as const)('keeps %s usable on a depleted wallet and sends the restored choice on retry', async tier => {
  const sessionId = 'free-' + tier, runId = 'paused-' + tier
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(client, sessionId)
  const model = { modelTier: tier, ...(tier === 'custom' ? { customModelId: 'own' } : {}), reasoningEffort: 'high' }
  const assignments = { effective: tier === 'lite' ? { main: { selection: model } } : {} }
  client.setQueryData(['agent', 'model-assignments', 'novel:book', 'book:' + sessionId], assignments)
  const windowData = { sessionId, novelId: 'book', revision: 1, configuration: { creativeFreedom: 'balanced', model: tier === 'custom' ? model : null } }
  client.setQueryData(['agent', 'window-configuration', sessionId], windowData)
  const capabilities = { reasoningEfforts: ['high'], defaultReasoningEffort: 'high' }
  client.setQueryData(['credits', 'custom-models'], { models: [{ id: 'own', revision: 7, enabled: true, apiKeyConfigured: true, displayName: 'GLM', ...capabilities }] })
  const summary = { totalRemaining: 0, balance: 0, reserved: 0, models: [
    { tier: 'speed', label: '极速', available: true, selectedByDefault: true, multiplier: 1, ...capabilities },
    { tier: 'lite', label: '免费', available: true, multiplier: 0, ...capabilities },
  ] }
  client.setQueryData(['credits', 'summary'], summary)
  const submitted = vi.fn()
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/continue')) submitted(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ success: true, data: String(url).endsWith('/configuration') ? windowData
      : String(url).endsWith('/continue') ? { runId: 'next', sessionId, status: 'queued' }
      : String(url).includes('model-assignments') ? assignments : String(url).includes('credits') ? summary : null }))
  })
  useAgentStore.getState().restoreMessages([], sessionId)
  useAgentStore.getState().noteResumeableRun(runId, { code: 'credits_exhausted', message: '本期额度已用尽', at: new Date(0).toISOString() })
  const coverWriter = vi.fn()
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} onCoverModelSelection={coverWriter} />
  </ToastProvider></QueryClientProvider>)
  await waitFor(() => expect(coverWriter).toHaveBeenLastCalledWith(model))
  expect(screen.queryByText('本期额度已用完')).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: /^重试/ }))
  await waitFor(() => expect(submitted).toHaveBeenCalledWith(expect.objectContaining({
    ...model, creditRecoveryOnly: true, ...(tier === 'custom' ? { customModelRevision: 7 } : {}),
  })))
  await waitFor(() => expect(useAgentStore.getState().runId).toBe('next'))
  act(() => {
    client.setQueryData(['credits', 'summary'], { ...summary })
    client.setQueryData(['agent', 'window-configuration', sessionId], { ...windowData,
      configuration: { ...windowData.configuration, model: { modelTier: 'speed' } } })
  })
  await waitFor(() => expect(screen.getAllByText('极速').length).toBeGreaterThan(0))
  expect(screen.queryByText('本期额度已用完')).toBeNull()
})

it.each(['needs_input', 'credits_exhausted', 'CREDITS_EXHAUSTED', 'run_failed'] as const)('shows only the bottom credit card on an exhausted %s pause', async code => {
  const sessionId = 'limit-' + code, runId = 'quota-' + code
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(client, sessionId)
  let summary = { ...client.getQueryData<object>(['credits', 'summary']), totalRemaining: 0, balance: 0, reserved: 0 }
  client.setQueryData(['credits', 'summary'], summary)
  vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify({ success: true, data: String(url).includes('credits') ? summary : null })))
  useAgentStore.getState().restoreMessages([], sessionId)
  useAgentStore.getState().noteResumeableRun(runId, { code, message: '任务执行中断，请重试。', at: new Date().toISOString() })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  act(() => useAgentStore.setState({ composerDraft: '', composerReferences: [], composerAttachments: [] }))
  expect(await screen.findByText('本期额度已用完')).toBeTruthy()
  expect(screen.queryByText('任务执行中断，请重试。')).toBeNull()
  expect(screen.queryByText(/你已达到使用上限/)).toBeNull()
  expect(screen.queryByRole('button', { name: /^重试/ })).toBeNull()
  act(() => useAgentStore.getState().noteResumeableRun(runId, { code: 'model_receipt_pending',
    message: '模型连接中断，上一次请求的结果尚未确认。', at: new Date().toISOString() }))
  expect(await screen.findByText('上次模型请求结果及用量待核对，已保存进度仍在。安全继续后，新请求正常计费。')).toBeTruthy()
  expect(screen.getByText('本期额度已用完')).toBeTruthy()
  act(() => useAgentStore.getState().noteResumeableRun(runId, { code, message: '任务执行中断，请重试。', at: new Date().toISOString() }))
  // Refetch and the cache must agree once credits have actually recovered.
  summary = { ...summary, totalRemaining: 100, balance: 100 }
  await client.cancelQueries({ queryKey: ['credits', 'summary'] })
  act(() => { client.setQueryData(['credits', 'summary'], summary) })
  expect(await screen.findByRole('button', { name: /^重试/ })).toBeTruthy()
  expect(screen.queryByText('本期额度已用完')).toBeNull()
})

it.each([false, true])('shows thinking after a plan receipt only while the Agent is working (saved=%s)', async saved => {
  const sessionId = 'failed-plan-gap', runId = 'plan-gap-run', messageId = 'dm-' + 'f'.repeat(48)
  const ts = new Date().toISOString()
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: null })))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  useAgentStore.getState().beginRun(runId, '保存第二十一章细纲。', sessionId)
  act(() => useAgentStore.getState().applyEvent({ type: 'run.started', seq: 1, ts, runId,
    agent: { title: '合成 Agent', type: 'orchestrator', model: 'speed' }, mode: 'build' }))
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  act(() => {
    const { applyEvent } = useAgentStore.getState()
    applyEvent({ type: 'tool.call', seq: 2, ts, runId, messageId, callId: 'plan', toolName: 'plan_save', title: '保存计划', args: { title: '第二十一章细纲' } })
    applyEvent({ type: 'tool.result', seq: 3, ts, runId, messageId, callId: 'plan', toolName: 'plan_save', ok: saved, summary: saved ? '已保存' : '合成保存失败',
      ...(saved ? { display: { kind: 'planFile' as const, artifactId: 'plan-id', title: '第二十一章细纲', content: '第一场。' } } : {}) })
  })
  const step = await screen.findByRole('button', { name: saved ? /已.*第二十一章细纲/ : '保存《第二十一章细纲》' })
  const thinking = await screen.findByText('正在思考', {}, { timeout: 3000 })
  expect(thinking.classList.contains('agent-processing-shimmer')).toBe(true)
  act(() => useAgentStore.getState().applyEvent({ type: 'tool.call', seq: 4, ts, runId, messageId,
    callId: 'check', toolName: 'memory_search', title: '核对设定', args: {} }))
  expect(await screen.findByRole('button', { name: '正在查找作品设定' })).toBe(step)
  expect(step.querySelector('[data-activity-running]')).toBeTruthy()
  expect(screen.queryByText('正在思考')).toBeNull()
  act(() => {
    const { applyEvent } = useAgentStore.getState()
    applyEvent({ type: 'tool.result', seq: 5, ts, runId, messageId, callId: 'check', toolName: 'memory_search', ok: false, summary: '合成查找失败' })
    applyEvent({ type: 'run.paused', seq: 6, ts, runId, reason: 'needs_input' })
  })
  expect(screen.queryByText('正在思考')).toBeNull()
  expect(useAgentStore.getState().phase).toBe('paused')
})

it.each([true, false])('hands the resumed thinking animation to a visible tool (same run ID: %s)', async sameRun => {
  const sessionId = sameRun ? 'paused-session-legacy' : 'paused-session-durable'
  const pausedRunId = 'paused-run', runId = sameRun ? pausedRunId : 'continued-run'
  const streams: EventTarget[] = []
  const encode = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  let accept!: (response: Response) => void
  const continuation = new Promise<Response>(resolve => { accept = resolve })
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); if (url.includes(runId)) streams.push(this) }
    close() {}
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input).includes('/continue') ? continuation : Promise.resolve(encode(null))))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(client, sessionId)
  client.setQueryData(['agent', 'window-configuration', sessionId], { configuration: { creativeFreedom: 'balanced', model: null } })
  client.setQueryData(['credits', 'summary'], { models: [] })
  const ts = new Date().toISOString()
  useAgentStore.getState().restoreMessages([
    { id: 'author', runId: pausedRunId, role: 'user', createdAt: ts, parts: [{ type: 'text', text: '请检查本章' }] },
    { id: 'old-answer', runId: pausedRunId, role: 'assistant', createdAt: ts, parts: [{ type: 'text', text: '已读到旧稿' }] },
  ], sessionId)
  useAgentStore.getState().noteResumeableRun(pausedRunId)
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)

  // Unauthenticated panels share an in-memory composer in this test file.
  act(() => useAgentStore.setState({ composerDraft: '', composerReferences: [], composerAttachments: [] }))
  const continueButton = screen.getByRole('button', { name: '继续运行' })
  expect(continueButton).toHaveProperty('disabled', false)
  fireEvent.click(continueButton)
  const thinking = await screen.findByText('正在思考')
  expect(thinking.classList.contains('agent-processing-shimmer')).toBe(true)
  const oldTurn = document.querySelector('[data-agent-author-turn]')
  expect(oldTurn).toBeTruthy()
  expect(oldTurn!.compareDocumentPosition(thinking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const cursor = sameRun ? 8 : 0
  await act(async () => accept(encode({ runId, sessionId, status: 'running', ...(sameRun ? { eventStartSeq: cursor } : {}) })))
  expect(streams).toHaveLength(1)
  const emit = (type: string, seq: number, data: object = {}) => streams[0].dispatchEvent(
    new MessageEvent(type, { data: JSON.stringify({ type, runId, ts, seq, ...data }) }))
  act(() => {
    if (sameRun) emit('run.finished', cursor, { status: 'failed' })
    emit('run.started', cursor + 1, { agent: { title: '合成续跑' } })
    emit('message.start', cursor + 2, { messageId: 'new-answer', role: 'assistant' })
    emit('reasoning.delta', cursor + 3, { messageId: 'new-answer', delta: '模拟内部推理', activity: true })
  })
  await waitFor(() => expect(useAgentStore.getState().lastSeq).toBe(cursor + 3))
  if (sameRun) {
    // History can still contain the tool active at the pause boundary.
    const restoredTool: AgentUIMessage = { id: 'history-read', role: 'assistant', runId, createdAt: ts,
      parts: [{ type: 'tool-call', callId: 'resume-read', status: 'running', toolName: 'chapter_read', title: '核对章节', args: {} }] }
    act(() => useAgentStore.setState(state => ({ messages: state.messages.some(message => message.id === 'old-answer')
      ? state.messages.map(message => message.id === 'old-answer' ? { ...message, parts: [...message.parts, ...restoredTool.parts] } : message)
      : [...state.messages.slice(0, -1), restoredTool, ...state.messages.slice(-1)] })))
    await waitFor(() => expect(document.querySelector('[data-activity-running]')).toBeTruthy())
  }
  if (sameRun) {
    expect(screen.queryByText('正在思考')).toBeNull()
    expect(document.querySelector('.agent-activity-step .agent-processing-shimmer')).toBeTruthy()
  } else {
    expect(screen.getByText('正在思考')).toBe(thinking)
  }
  act(() => emit('text.delta', cursor + 4, { messageId: 'new-answer', delta: '本章' }))
  await waitFor(() => expect(screen.queryByText('正在思考')).toBeNull())
  act(() => {
    emit('text.final', cursor + 5, { messageId: 'new-answer', text: '本章复查完毕。' })
    emit('run.finished', cursor + 6, { status: 'succeeded', artifacts: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })
  })
  expect(screen.queryByText('运行中', { exact: true })).toBeNull()
  expect(useAgentStore.getState().runningSessionIds.has(sessionId)).toBe(false)
  expect(useAgentStore.getState().phase).toBe('succeeded')
  expect(document.querySelector('[data-task-header]')?.textContent).not.toContain('已完成')
  client.clear()
})

it.each(['plain', 'reference', 'edit', 'removed', 'deleted'] as const)('sends viewer quotes to the real HTTP entrypoint without implicit edit scope (%s)', async mode => {
  const sessionId = 'selection-' + mode
  const submitted = vi.fn()
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  seedPanelModels(client, sessionId)
  const config = { sessionId, novelId: 'book', revision: 1, configuration: { creativeFreedom: 'balanced', model: null } }
  client.setQueryData(['agent', 'window-configuration', sessionId], config)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/api/agent/runs')) {
      submitted(JSON.parse(String(init?.body)))
      if (mode === 'deleted' && submitted.mock.calls.length === 1) return new Response(JSON.stringify({ success: false, error: { code: 'CHAPTER_NOT_FOUND', message: '原章节已删除' } }), { status: 404 })
    }
    return new Response(JSON.stringify({ success: true, data: url.endsWith('/api/agent/runs') ? { runId: 'next', sessionId, status: 'queued' }
      : url.endsWith('/configuration') ? config : null }))
  })
  useAgentStore.getState().restoreMessages([], sessionId)
  const editRange = { chapterId: 'original', start: 287, end: 288 }
  const chip = { id: 'chip', kind: 'chapter' as const, name: '旧章', startLine: 1, endLine: 1, text: '「', offset: 0,
    ...(mode === 'reference' ? { excerpt: true, source: { id: 'original', spans: [
      { side: 'current' as const, startLine: 1, endLine: 1, startOffset: 287, endOffset: 288 },
    ] } } : { editRange }) }
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" chapterId="current" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const second = { id: 'other-quote', kind: 'chapter' as const, name: '乙章', startLine: 3, endLine: 3, text: '引文二', offset: 0, excerpt: true,
    source: { id: 'chapter-b', spans: [{ side: 'current' as const, startLine: 3, endLine: 3, startOffset: 18, endOffset: 21 }] } }
  const withQuote = mode !== 'plain' && mode !== 'removed'
  const draft = withQuote ? '第一个引用替换标点，第二个引用只参考' : '写下一章，别用「」'
  act(() => useAgentStore.setState({ composerDraft: draft,
    composerReferences: mode === 'plain' ? [] : mode === 'removed' ? [chip] : [chip, second], composerAttachments: [] }))
  if (mode === 'removed') fireEvent.click(screen.getByLabelText('移除选文 旧章'))
  expect(document.querySelector('[data-composer-reference]')).toBeNull()
  expect(screen.queryByText('仅改选区')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(useAgentStore.getState().runId).toBe('next'))
  expect(submitted).toHaveBeenCalledTimes(mode === 'deleted' ? 2 : 1)
  expect(submitted).toHaveBeenNthCalledWith(1, expect.objectContaining({
    chapterId: 'current', selection: null, agentWritingProtocol: 1,
  }))
  const sentPrompt = submitted.mock.calls[0][0].prompt as string
  if (withQuote) {
    expect(sentPrompt).toContain('[用户引用 1｜章节：旧章；来源ID：original；位置：当前稿 L1 字符偏移[287,288)')
    expect(sentPrompt).toContain('[用户引用 2｜章节：乙章；来源ID：chapter-b；位置：当前稿 L3 字符偏移[18,21)')
    expect(sentPrompt.indexOf('[/用户引用 1]')).toBeLessThan(sentPrompt.indexOf('[用户引用 2｜'))
    expect(sentPrompt.endsWith(draft)).toBe(true)
    const visible = document.querySelector('[data-agent-author-turn]')?.textContent ?? ''
    expect(visible).toContain('[引用 1｜章节：旧章]')
    expect(visible).toContain('[引用 2｜章节：乙章]')
    expect(visible).not.toContain('来源ID')
    expect(visible).not.toContain('字符偏移')
    expect(visible).not.toContain('[/用户引用')
  } else expect(sentPrompt).toBe(draft)
  if (mode === 'deleted') expect(submitted).toHaveBeenNthCalledWith(2, expect.objectContaining({
    chapterId: null, selection: null, prompt: sentPrompt,
  }))
  client.clear()
})

it.each([['', 'queued'], ['接着合并第二卷', 'queued'], ['只检查，不要再合并', 'queued'], ['继续检查已保存的章节', 'completed']])('recovers a saved progress conflict via retry or a fresh prompt [%s, %s]', async (prompt, status) => {
  const sessionId = 'paused-merge-session', runId = 'paused-merge'
  const submitted = vi.fn()
  const openedStream = vi.fn()
  vi.stubGlobal('EventSource', class extends EventTarget { constructor(url: string) { super(); openedStream(url) }; close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  seedPanelModels(client, sessionId)
  const config = { sessionId, novelId: 'book', revision: 1, configuration: { creativeFreedom: 'balanced', model: null } }
  client.setQueryData(['agent', 'window-configuration', sessionId], config)
  const originalMessage = { id: 'original-message', runId, role: 'assistant' as const, createdAt: '2026-12-24T00:00:00Z', parts: [{ type: 'text' as const, text: '已保存章节' }] }
  const canonical = { id: 'continuation-message', runId: 'next', role: 'user' as const, createdAt: '2026-12-24T01:00:00Z', liveInput: true as const, parts: [{ type: 'text' as const, text: prompt }] }
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const run = url.endsWith('/continue') || url.endsWith('/api/agent/runs')
    if (run) submitted(url, JSON.parse(String(init?.body ?? '{}')))
    if (status === 'completed' && submitted.mock.calls.length && url.includes('/messages?')) {
      return new Response(JSON.stringify({ success: true, data: { messages: [originalMessage, canonical], activeRunId: null } }))
    }
    return new Response(JSON.stringify({ success: true, data: run ? { runId: 'next', sessionId, status, ...(prompt ? { resumed: true, messageId: 'continuation-message', messageCreatedAt: '2026-12-24T01:00:00Z' } : {}) }
      : url.endsWith('/configuration') ? config : null }))
  })
  useAgentStore.getState().restoreMessages([originalMessage], sessionId)
  useAgentStore.getState().noteResumeableRun(runId, { code: 'save_conflict', message: '保存进度时发生冲突', at: new Date().toISOString() })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  act(() => useAgentStore.setState({ composerDraft: '', composerReferences: [], composerAttachments: [] }))
  expect(screen.getByText(/保存进度时发生冲突/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '重试', exact: true })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '继续运行' })).toBeNull()
  expect(screen.getByRole('button', { name: '发送' })).toHaveProperty('disabled', true)
  if (prompt) {
    const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
    editor.textContent = prompt
    fireEvent.input(editor)
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
  } else fireEvent.click(screen.getByRole('button', { name: '重试' }))
  if (status === 'completed') {
    await waitFor(() => expect(useAgentStore.getState().messages.some(message => message.id === 'continuation-message')).toBe(true))
    expect(openedStream).not.toHaveBeenCalled()
    expect(useAgentStore.getState().phase).not.toBe('starting')
  } else await waitFor(() => expect(useAgentStore.getState().runId).toBe('next'))
  expect(submitted).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(prompt ? '/api/agent/runs' : '/api/agent/runs/' + runId + '/continue'),
    prompt ? expect.objectContaining({ prompt, sessionId, resumeRunId: runId }) : expect.anything())
  if (prompt) {
    expect(useAgentStore.getState().messages.map(message => message.id)).toEqual(['original-message', 'continuation-message'])
    expect(useAgentStore.getState().messages.at(-1)).toMatchObject({ role: 'user', runId: 'next', liveInput: true, parts: [{ type: 'text', text: prompt }] })
    expect(screen.getAllByText(prompt)).toHaveLength(1)
  }
  client.clear()
})

it('refreshes a stale Continue button without replaying a request or displaying a server error', async () => {
  const sessionId = 'stale-continue-session', runId = 'old-paused-run'
  const ts = new Date().toISOString()
  const message = { id: 'current-answer', runId: 'current-run', role: 'assistant', createdAt: ts,
    parts: [{ type: 'text' as const, text: '最新一轮已经完成。' }] }
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/continue')) return new Response(JSON.stringify({
      success: false, error: { code: 'STALE_RESUME_TARGET', message: '请刷新后继续最新任务。' },
    }), { status: 409 })
    return new Response(JSON.stringify({ success: true, data: url.includes('/messages') ? { messages: [message] } : null }))
  })
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(client, sessionId)
  client.setQueryData(['agent', 'window-configuration', sessionId], { configuration: { creativeFreedom: 'balanced', model: null } })
  client.setQueryData(['credits', 'summary'], { models: [] })
  useAgentStore.getState().restoreMessages([], sessionId)
  useAgentStore.getState().noteResumeableRun(runId)
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  act(() => useAgentStore.setState({ composerDraft: '', composerReferences: [], composerAttachments: [] }))
  fireEvent.click(screen.getByRole('button', { name: '继续运行' }))
  expect(await screen.findByText('最新一轮已经完成。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '继续运行' })).toBeNull()
  expect(screen.queryByText('请刷新后继续最新任务。')).toBeNull()
  expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/continue'))).toHaveLength(1)
  client.clear()
})

it.each([false, true])('offers the next instruction after visible text settles, independent of history (live reply: %s)', async liveReply => {
  const sessionId = 'completion-session', runId = 'cover-turn', novelId = 'book'
  const runStreams: EventTarget[] = []
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); if (url.includes(runId)) runStreams.push(this) }
    close() {}
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(client, sessionId, novelId)
  client.setQueryData(['agent', 'window-configuration', sessionId], { configuration: { creativeFreedom: 'balanced', model: null } })
  restoreActiveRunHistory([], runId, sessionId, null, null, 0)
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId={novelId} novelName="合成作品" sessionId={sessionId} voiceScopeKey={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const nextPrompt = '帮我先建立全书大纲。'
  const option = () => screen.queryByRole('button', { name: '补全建议：' + nextPrompt })
  expect(option()).toBeNull()
  expect(runStreams).toHaveLength(1)
  if (liveReply) {
    const apply = useAgentStore.getState().applyEvent
    const base = { ts: new Date().toISOString(), messageId: 'final', runId }
    act(() => {
      apply({ ...base, type: 'message.start', role: 'assistant', seq: 1 })
      apply({ ...base, type: 'text.final', asReasoning: false, text: '合成细纲已保存。'.repeat(4), seq: 2 })
    })
  }
  act(() => { runStreams[0].dispatchEvent(new MessageEvent('run.finished', { data: JSON.stringify({
    type: 'run.finished', runId, seq: 3, ts: new Date().toISOString(), status: 'succeeded',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, artifacts: [], nextPrompt,
  }) })) })
  expect(useAgentStore.getState().nextPrompt).toEqual({ runId, text: nextPrompt })
  if (liveReply) {
    expect(useAgentStore.getState().textRevealTargets.final).toBeTruthy()
    expect(option()).toBeNull()
    expect(document.querySelector('[data-task-header]')?.textContent).not.toContain('回复中')
    expect(screen.queryByRole('button', { name: '复制回复' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Agent 提示词' }).getAttribute('contenteditable')).toBe('true')
    // Avoid repeated full accessibility-tree scans starving animation frames under coverage.
    await waitFor(() => expect(useAgentStore.getState().textRevealTargets.final).toBeFalsy(), { timeout: 5000 })
    await waitFor(() => expect(option()).toBeTruthy(), { timeout: 3000 })
    expect(document.querySelector('[data-task-header]')?.textContent).not.toContain('已完成')
    expect(screen.getByRole('button', { name: '复制回复' })).toBeTruthy()
  }
  expect(option()).toBeTruthy()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/next-prompt'))).toBe(false)
})

it.each(['draft', 'another task', 'new turn', 'restored same turn', 'request fails'] as const)(
  'keeps completion usable while a missing prediction is generated: %s', async scenario => {
    const sessionId = 'local-completion-' + scenario.replaceAll(' ', '-'), runId = 'model-omission'
    const text = '帮我设计一张封面，再设为作品封面。'
    vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    let release!: (response: Response) => void
    const endpoint = `/api/agent/sessions/${sessionId}/runs/${runId}/next-prompt`
    const fetch = vi.fn<typeof globalThis.fetch>((url, options) => {
      if (String(url).endsWith(endpoint) && options?.method === 'POST') return new Promise(resolve => { release = resolve })
      return new Promise(() => {})
    })
    vi.stubGlobal('fetch', fetch)
    const posts = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/next-prompt'))
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
    seedPanelModels(client, sessionId)
    client.setQueryData(['agent', 'window-configuration', sessionId], { configuration: { creativeFreedom: 'balanced', model: null } })
    const store = useAgentStore.getState()
    const history = [{ id: 'final', role: 'assistant' as const, runId, createdAt: new Date().toISOString(), parts: [{ type: 'text' as const, text: '已保存作品资料。' }] }]
    store.restoreMessages(history, sessionId)
    const panel = (id: string) => <QueryClientProvider client={client}><ToastProvider>
      <AgentPanel novelId="book" novelName="合成作品" sessionId={id} voiceScopeKey={id} ensureSession={async () => id} />
    </ToastProvider></QueryClientProvider>
    const view = render(panel(sessionId))
    expect(posts()).toHaveLength(0)
    const finish = { type: 'run.finished' as const, seq: 1, runId, ts: new Date().toISOString(), status: 'succeeded' as const,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, artifacts: [], outputSummary: '' }
    act(() => {
      store.beginRun(runId, '完善资料', sessionId)
      store.applyEvent(finish)
      store.applyEvent(finish)
    })
    expect(posts()).toHaveLength(1)
    expect(useAgentStore.getState().phase).toBe('succeeded')
    const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
    expect(editor.getAttribute('contenteditable')).toBe('true')
    if (scenario === 'draft') {
      editor.textContent = '我想先写大纲'
      fireEvent.input(editor)
    } else if (scenario === 'another task') {
      view.rerender(panel('other-session'))
    } else if (scenario === 'new turn') {
      act(() => store.beginRun('new-run', '另一轮请求', sessionId))
    } else if (scenario === 'restored same turn') {
      act(() => store.restoreMessages(history, sessionId, null, undefined, runId))
    }
    await act(async () => release(scenario === 'request fails' ? new Response(null, { status: 503 })
      : new Response(JSON.stringify({ success: true, data: { nextPrompt: text } }))))
    if (scenario === 'draft') {
      expect(editor.textContent).toBe('我想先写大纲')
      expect(screen.queryByRole('button', { name: '补全建议：' + text })).toBeNull()
      editor.replaceChildren(document.createElement('br'))
      fireEvent.input(editor)
    }
    if (scenario === 'draft' || scenario === 'restored same turn') {
      expect(useAgentStore.getState().nextPrompt).toEqual({ runId, text })
      expect(screen.getByRole('button', { name: '补全建议：' + text })).toBeTruthy()
      editor.focus()
      fireEvent.keyDown(editor, { key: 'Tab' })
      expect(editor.textContent).toBe(text)
    } else {
      expect(useAgentStore.getState().nextPrompt).toBeNull()
    }
    expect(posts()).toHaveLength(1)
  })

it.each(['same task', 'switch away'] as const)('reopens a pending prediction with a read-only request: %s', async scenario => {
  const sessionId = 'refresh-during-supplement', runId = 'already-completed'
  const text = '帮我把封面设为作品的正式封面。'
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  let release!: (value: Response) => void
  const fetch = vi.fn<typeof globalThis.fetch>((resource, init) => {
    const url = String(resource)
    if (url.endsWith('/next-prompt')) {
      expect(init?.method ?? 'GET').toBe('GET')
      return new Promise(resolve => { release = resolve })
    }
    if (url.includes('/messages?') && url.includes(sessionId)) return Promise.resolve(response({
      messages: [{ id: 'latest', runId, role: 'assistant', createdAt: new Date().toISOString(), parts: [{ type: 'text', text: '已生成候选封面。' }] }],
      activeRunId: null, runGoalId: null, pendingNextPromptRunId: runId,
    }))
    return new Promise(() => {})
  })
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  seedPanelModels(client, sessionId)
  client.setQueryData(['agent', 'window-configuration', sessionId], { configuration: { creativeFreedom: 'balanced', model: null } })
  const panel = (id: string) => <QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={id} voiceScopeKey={id} ensureSession={async () => id} />
  </ToastProvider></QueryClientProvider>
  const view = render(panel(sessionId))
  await waitFor(() => expect(release).toBeTypeOf('function'))
  const reads = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/next-prompt'))
  expect(reads()).toHaveLength(1)
  const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
  expect(editor.getAttribute('contenteditable')).toBe('true')
  editor.textContent = '我想先核对大纲'
  fireEvent.input(editor)
  if (scenario === 'switch away') {
    view.rerender(panel('another-task'))
    expect(reads()[0][1]?.signal?.aborted).toBe(true)
  }
  await act(async () => release(response({ nextPrompt: text })))
  if (scenario === 'same task') {
    expect(useAgentStore.getState().nextPrompt).toEqual({ runId, text })
    expect(editor.textContent).toBe('我想先核对大纲')
    editor.replaceChildren(document.createElement('br'))
    fireEvent.input(editor)
    expect(screen.getByRole('button', { name: '补全建议：' + text })).toBeTruthy()
  } else expect(useAgentStore.getState().nextPrompt).toBeNull()
  expect(reads()).toHaveLength(1)
})

it.each(['乙设备后发的补充。', '请继续'])('fills an earlier remote interjection and waits on %s without resetting the running timer', async prompt => {
  const sessionId = 'same-run-interjections', runId = 'same-live-run', novelId = 'interjection-work'
  const encode = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  const times = [60_000, 30_000, 15_000].map(ago => new Date(Date.now() - ago).toISOString())
  const original = { id: 'original', role: 'user' as const, runId, createdAt: times[0], parts: [{ type: 'text' as const, text: '写开头。' }],
    requestTiming: { status: 'running' as const, activeSince: times[0], elapsedMs: 900, lastSeq: 0 } }
  const oldAnswer: AgentUIMessage = { id: 'original-progress', role: 'assistant', runId, createdAt: times[0],
    parts: [{ type: 'text', text: '我正在核对旧稿。' }] }
  const first = { id: 'live-from-device-a', role: 'user' as const, runId, liveInput: true as const, createdAt: times[1],
    parts: [{ type: 'text' as const, text: '甲设备先发的补充。' }] }
  let second: typeof first | undefined
  let liveInputRevision = 0
  const failure = '补充未送达，引用无读取权限，请核对设置'
  let releaseAdmission!: () => void
  const admission = new Promise<void>(resolve => { releaseAdmission = resolve })
  let releaseReconciliation!: (response: Response) => void
  const delayed = new Promise<Response>(resolve => { releaseReconciliation = resolve })
  const streams: EventTarget[] = []
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); if (url.includes(runId)) streams.push(this) }
    close() {}
  })
  const head = () => ({ latestRunId: runId, latestRunStatus: 'running', historyRevision: 'fixed-active-revision',
    ...(second ? { liveInputMessageId: second.id, liveInputRevision: liveInputRevision || undefined } : {}) })
  let reads = 0
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (resource, init) => {
    const url = String(resource)
    if (url.endsWith('/configuration')) return encode({ sessionId, novelId, title: '', revision: 0, configuration: { creativeFreedom: 'balanced', model: null } })
    if (url.endsWith('/queue') && init?.method === 'POST') {
      const request = JSON.parse(String(init.body)) as { id: string; targetRunId: string; input: { prompt: string } }
      expect(request.targetRunId).toBe(runId)
      expect(request.input).not.toHaveProperty('modelTier')
      expect(request.input).not.toHaveProperty('reasoningEffort')
      expect(request.input).not.toHaveProperty('composerModelPicked')
      second = { ...first, id: 'live-' + request.id, createdAt: times[2], parts: [{ type: 'text', text: request.input.prompt }] }
      return admission.then(() => encode({ id: request.id, targetRunId: runId, messageId: second!.id, messageCreatedAt: second!.createdAt }))
    }
    if (url.endsWith('/queue')) return encode({ ...head(), items: [] })
    if (url.includes('/messages?runLimit=10')) {
      reads++
      if (liveInputRevision) return encode({ historyHead: head(), activeRunId: runId, messages: [original, oldAnswer,
        { ...first, contextLabels: [{ kind: 'chapter', offset: 0, name: failure }] }, second] })
      return second ? delayed : encode({ historyHead: head(), activeRunId: runId, messages: [original, oldAnswer] })
    }
    return encode(null)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  client.setQueryData(['credits', 'summary'], { models: [] })
  client.setQueryData(['agent', 'window-configuration', sessionId], { sessionId, novelId, revision: 0, configuration: { creativeFreedom: 'balanced', model: null } })
  useAgentStore.getState().restoreMessages([], sessionId)
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId={novelId} novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  await waitFor(() => expect(streams).toHaveLength(1))
  const timer = await waitFor(() => {
    const item = document.querySelector('[data-author-timer]')
    expect(item?.querySelector('[data-clock-ticking]')).toBeTruthy()
    return item
  }, { timeout: 3000 })
  const readCount = reads
  const activeTool = '.agent-activity-step :is(.agent-processing-shimmer, [data-activity-ink], [data-agent-tool-motion])'
  act(() => streams[0].dispatchEvent(new MessageEvent('tool.call', { data: JSON.stringify({
    type: 'tool.call', runId, ts: new Date().toISOString(), seq: useAgentStore.getState().lastSeq + 1,
    messageId: oldAnswer.id, callId: 'old-read', toolName: 'chapter_read', title: '核对章节', args: {},
  }) })))
  expect(document.querySelector(activeTool)).toBeTruthy()
  const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
  editor.textContent = prompt
  fireEvent.input(editor)
  fireEvent.click(screen.getByRole('button', { name: '发送到当前任务' }))
  const expectToolOnly = () => {
    expect(screen.queryByText('正在思考')).toBeNull()
    expect(document.querySelector('[data-activity-running]')).toBeTruthy()
    expect(document.querySelector(activeTool)).toBeTruthy()
  }
  expectToolOnly()
  expect(screen.getByText(prompt, { selector: '[data-agent-author-turn] div' })).toBeTruthy()
  const ts = new Date().toISOString(), seq = useAgentStore.getState().lastSeq
  const emit = (type: string, offset: number, data: object) => streams[0].dispatchEvent(
    new MessageEvent(type, { data: JSON.stringify({ ...data, type, seq: seq + offset, runId, ts }) }))
  act(() => emit('text.final', 1, { messageId: oldAnswer.id, text: '旧稿已经核对完毕。' }))
  expectToolOnly()
  expect(screen.queryByText('已收到', { exact: true })).toBeNull()
  expect(screen.queryByText('已收到，继续当前任务')).toBeNull()

  await act(async () => releaseAdmission())
  await waitFor(() => expect(useAgentStore.getState().messages.some(message => message.id === second?.id)).toBe(true))
  expectToolOnly()
  expect(screen.queryByText(/^已收到(?:，继续当前任务)?$/u)).toBeNull()
  expect(screen.queryByText('甲设备先发的补充。')).toBeNull()
  await waitFor(() => expect(reads).toBe(readCount + 1))
  await act(async () => releaseReconciliation(encode({ historyHead: head(), activeRunId: runId, messages: [original, oldAnswer, first, second] })))
  const remoteText = await screen.findByText('甲设备先发的补充。')
  const localText = screen.getByText(prompt)
  expect(remoteText.compareDocumentPosition(localText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  liveInputRevision = 1
  const refresh = () => client.refetchQueries({ queryKey: ['agent-queue', sessionId], exact: true })
  await act(async () => { await refresh() })
  expect(await screen.findByText(failure)).toBeTruthy()
  await act(async () => { await refresh() })
  expect(reads).toBe(readCount + 2)
  expect(useAgentStore.getState().messages.map(message => message.id)).toEqual([original.id, oldAnswer.id, first.id, second!.id])
  expect(document.querySelector('[data-author-timer]')).toBe(timer)
  expect(timer?.querySelector('[data-clock-ticking]')).toBeTruthy()
  expect(streams).toHaveLength(1)

  act(() => {
    emit('message.start', 2, { messageId: 'live-reply-both', role: 'assistant' })
    emit('reasoning.delta', 3, { messageId: 'live-reply-both', delta: '内部思考。', activity: true })
  })
  expectToolOnly()
  if (prompt === '请继续') {
    const args = { chapterId: 'fixture-chapter', content: '合成续写正文' }
    act(() => emit('tool.call', 4, { messageId: 'live-reply-both', callId: 'continued-write', toolName: 'chapter_append', args }))
    expect(await screen.findByRole('button', { name: /正在写入/u })).toBeTruthy()
  } else {
    act(() => emit('text.final', 4, { messageId: 'live-reply-both', text: '收到两条补充，我会继续写。' }))
    expect(await screen.findByText('收到两条补充，我会继续写。')).toBeTruthy()
  }
  expect(screen.queryByText('正在思考')).toBeNull()
  expect(screen.queryByText('已收到', { exact: true })).toBeNull()
  expect(screen.queryByText('已收到，继续当前任务')).toBeNull()
  expect(useAgentStore.getState().runId).toBe(runId)
  client.clear()
})

it('restores the author interjection and its reply in a finished run with execution history folded', async () => {
  const runId = 'completed-run-with-reply', sessionId = 'refresh-live-reply', novelId = 'book-with-reply'
  const saved = (id: string, role: AgentUIMessage['role'], text: string, index: number): AgentUIMessage => ({
    id, runId, role, createdAt: new Date(1760000000000 + index * 1000).toISOString(), parts: [{ type: 'text', text }],
    runTiming: { elapsedMs: 11_000, activeSince: null, status: 'finished', lastSeq: 10 },
  })
  const tool = saved('read-chapter', 'assistant', '', 1)
  tool.parts = [{ type: 'tool-call', callId: 'reading', toolName: 'chapter_read', title: '核对现有章节', status: 'success', args: {} }]
  const history = [saved('original', 'user', '写这一章。', 0), tool,
    { ...saved('live-question', 'user', '插一句，船停在哪里？', 2), liveInput: true },
    saved('live-reply-answer', 'assistant', '船停在北岸，我接着写。', 3),
    saved('final', 'assistant', '章节已经写完。', 4)]
  const head = { latestRunId: runId, latestRunStatus: 'completed', historyRevision: 'completed-with-reply' }
  const encode = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async resource => {
    const url = String(resource)
    if (url.endsWith('/queue')) return encode({ ...head, items: [] })
    return encode(url.includes('/messages?') ? { historyHead: head, activeRunId: null, messages: history } : null)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  useAgentStore.getState().restoreMessages([], null)
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId={novelId} novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const question = await screen.findByText('插一句，船停在哪里？')
  const reply = await screen.findByText('船停在北岸，我接着写。')
  const final = await screen.findByText('章节已经写完。')
  expect(reply.closest('[hidden], [aria-hidden="true"], [style*="display: none"]')).toBeNull()
  expect(question.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(reply.compareDocumentPosition(final) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(document.querySelector('[data-author-timer] [aria-expanded="false"], [data-author-timer][aria-expanded="false"]')).toBeTruthy()
  client.clear()
})

it('observes another device starting the open conversation once and preserves an unsent draft', async () => {
  const sessionId = 'remote-session', runId = 'remote-run', novelId = 'remote-book'
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const connections: string[] = []
  const streams: EventTarget[] = []
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); connections.push(url); streams.push(this) }
    close() {}
  })
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  let latest: string | null = null
  let status = 'running'
  let revision = '0'
  const prompt = { id: 'remote-message', runId, role: 'user', createdAt: new Date().toISOString(), parts: [{ type: 'text', text: '手机上发来的需求' }] }
  let subsequentHistory: unknown
  let observerRead: Promise<Response> | null = null
  let releaseHistory!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { releaseHistory = resolve })
  const fetch = vi.fn<typeof globalThis.fetch>(async resource => {
    const url = String(resource)
    if (url.endsWith('/queue')) return response({ latestRunId: latest, latestRunStatus: latest ? status : null, historyRevision: revision, items: [] })
    if (url.includes('/messages?runLimit=10')) return observerRead ?? (subsequentHistory ? response(subsequentHistory) : pending)
    return response(null)
  })
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  useAgentStore.getState().restoreMessages([], sessionId)
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId={novelId} novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
  editor.textContent = '本机未发送的草稿'
  fireEvent.input(editor)
  await waitFor(() => expect(client.getQueryData(['agent-queue', sessionId])).toMatchObject({ items: [], latestRunId: null }))
  latest = runId
  act(() => remote.changed?.(sessionId))
  const historyReads = () => fetch.mock.calls.filter(([u]) => String(u).includes('/messages?runLimit=10')).length
  await waitFor(() => expect(historyReads()).toBe(1))
  await act(async () => { remote.changed?.(sessionId); await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(historyReads()).toBe(1)
  await act(async () => releaseHistory(response({ activeRunId: runId, messages: [prompt] })))
  await waitFor(() => expect(connections.filter(url => url.includes(runId))).toHaveLength(1))
  expect(useAgentStore.getState().messages[0]?.parts).toEqual([{ type: 'text', text: '手机上发来的需求' }])
  expect(await screen.findByText('手机上发来的需求', {}, { timeout: 3000 })).toBeTruthy()
  const emit = (stream: EventTarget, type: string, data: Record<string, unknown>) =>
    stream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify({ runId, type, ts: new Date().toISOString(), ...data }) }))
  const start = { agent: { title: '本轮', type: 'orchestrator', model: 'speed' }, mode: 'build' }
  act(() => emit(streams[0], 'run.started', { ...start, seq: 1 }))
  status = 'paused'
  revision = 'stale-pause'
  let settleObserver!: (response: Response) => void
  observerRead = new Promise(resolve => { settleObserver = resolve })
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(historyReads()).toBe(2))
  // Same run ID and live phase, but a new, accepted SSE start happened after
  // this request was sent. The delayed pause belongs to the previous attempt.
  act(() => emit(streams[0], 'run.started', { ...start, seq: 2 }))
  await act(async () => settleObserver(response({ historyHead: { latestRunId: runId, latestRunStatus: status, historyRevision: revision },
    activeRunId: null, resumeRunId: runId, messages: [prompt] })))
  expect(useAgentStore.getState()).toMatchObject({ runId, phase: 'running', resumeableRunId: null })
  observerRead = null
  revision = 'stale-mismatched-head'
  subsequentHistory = { historyHead: { latestRunId: 'old', latestRunStatus: 'paused', historyRevision: revision },
    activeRunId: null, messages: [{ ...prompt, runId: 'old' }] }
  await act(async () => remote.changed?.(sessionId))
  await waitFor(() => expect(historyReads()).toBe(3))
  expect(useAgentStore.getState()).toMatchObject({ runId, phase: 'running', resumeableRunId: null })
  status = 'paused'
  revision = '1'
  subsequentHistory = { activeRunId: null, resumeRunId: runId, messages: [prompt] }
  act(() => { emit(streams[0], 'run.paused', { seq: 6, reason: 'author' }); remote.changed?.(sessionId) })
  await waitFor(() => expect(useAgentStore.getState().resumeableRunId).toBe(runId))
  status = 'running'
  revision = '2'
  subsequentHistory = { activeRunId: runId, activeRunReplayAfterSeq: 7, messages: [prompt] }
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(connections.at(-1)).toContain('/stream?since=7'))
  expect(useAgentStore.getState().messages.filter(message => message.role === 'user')).toHaveLength(1)

  const answer = { ...prompt, id: 'answer', role: 'assistant', parts: [{ type: 'text', text: '续跑后的答复' }] }
  status = 'completed'
  revision = '3'
  subsequentHistory = { activeRunId: null, messages: [prompt, answer] }
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(useAgentStore.getState().messages.at(-1)?.id).toBe('answer'))
  // A deletion can edit an older turn while the newest run ID and status remain identical.
  revision = '4'
  subsequentHistory = { activeRunId: null, messages: [answer] }
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(useAgentStore.getState().messages.map(message => message.id)).toEqual(['answer']))
  latest = null
  revision = '5'
  subsequentHistory = { activeRunId: null, messages: [] }
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(useAgentStore.getState().messages).toEqual([]))
  expect(editor.textContent).toBe('本机未发送的草稿')
  const posted = fetch.mock.calls.filter(([, options]) => options?.method === 'POST')
  expect(posted).toEqual([])
  const reads = fetch.mock.calls.filter(([url]) => String(url).endsWith('/next-prompt'))
  expect(reads.map(([url]) => new URL(String(url), 'http://localhost').pathname))
    .toEqual([`/api/agent/sessions/${sessionId}/runs/${runId}/next-prompt`])
})

it('rebuilds an independently observed run only after the server confirms an expired reconnect cursor', async () => {
  const sessionId = 'stale-cursor', runId = 'peer-run'
  const head = { latestRunId: runId, latestRunStatus: 'running', historyRevision: 'r1', items: [] }
  const message = { id: 'prompt', role: 'user' as const, runId, createdAt: new Date().toISOString(), parts: [{ type: 'text' as const, text: '对照草稿' }] }
  const connections: string[] = []
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); connections.push(url) }
    close() {}
  })
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  const fetch = vi.fn<typeof globalThis.fetch>(async resource => {
    const url = String(resource)
    if (url.endsWith('/queue')) return response(head)
    if (url.includes('/run-status?')) return response({ statuses: { [sessionId]: { runId, status: 'running' } } })
    if (url.includes('/messages?')) return response({ historyHead: head, activeRunId: runId, observerIndependent: true,
      activeRunLastSeq: 5, activeRunHistoryThroughSeq: 5, messages: [message] })
    return response(null)
  })
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  client.setQueryData(['agent-queue', sessionId], head)
  restoreActiveRunHistory([message], runId, sessionId, null, null, 10, 10)
  useAgentStore.setState({ lastSeq: 10 })
  vi.useFakeTimers()
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  expect(connections[0]).toContain('since=10')
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(connections.at(-1)).toContain('since=10')
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(connections.at(-1)).toContain('/peer-run/stream?sync=1')
  expect(useAgentStore.getState()).toMatchObject({ runId, activeSessionId: sessionId, lastSeq: 0, messages: [message] })
  expect(fetch.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true)
  view.unmount()
  client.clear()
})

it('keeps previously opened pages at completion and reconciles a confirmed deletion inside the loaded range', async () => {
  const sessionId = 'older-remote-settlement'
  const rows = Array.from({ length: 14 }, (_, i) => ({ id: 'msg-' + i, runId: 'run-' + i, role: 'user',
    createdAt: new Date(Date.UTC(2025, 0, i + 1)).toISOString(), parts: [{ type: 'text', text: '合成记录 ' + i }] }))
  let visible = rows
  let head = { latestRunId: 'run-13', latestRunStatus: 'running', historyRevision: 'active' }
  const limits: number[] = []
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('fetch', vi.fn(async (resource: RequestInfo | URL) => {
    const url = new URL(String(resource), 'http://localhost')
    if (url.pathname.endsWith('/queue')) return response({ ...head, items: [] })
    if (!url.pathname.endsWith('/messages')) return response(null)
    const limit = Number(url.searchParams.get('runLimit'))
    const earlier = url.searchParams.get('before')
    const candidates = earlier ? visible.filter(row => row.createdAt < earlier) : visible
    const messages = candidates.slice(-limit)
    if (!earlier && limit !== 1) limits.push(limit)
    return response({ historyHead: earlier ? undefined : head, messages, activeRunId: head.latestRunStatus === 'running' ? head.latestRunId : null,
      pagination: { hasMore: candidates.length > limit, earliestRunStartedAt: messages[0]?.createdAt } })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="older-book" novelName="Test" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: '加载更早对话' }))
  await screen.findByText('合成记录 0')
  head = { ...head, latestRunStatus: 'completed', historyRevision: 'completed' }
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(useAgentStore.getState().runId).toBeNull())
  expect(limits.at(-1)).toBe(14)
  expect(useAgentStore.getState().messages.map(row => row.id)).toEqual(rows.map(row => row.id))
  visible = rows.filter(row => row.id !== 'msg-2')
  head = { ...head, historyRevision: 'delete-old-message' }
  act(() => remote.changed?.(sessionId))
  await waitFor(() => expect(useAgentStore.getState().messages.map(row => row.id)).toEqual(visible.map(row => row.id)))
})

it('shows saved rows from a pending older page and reconciles it after the reader moves farther back', async () => {
  const sessionId = 'pending-older-page'
  const row = (id: string, day: string, text: string) => ({
    id, runId: 'run-' + id, role: 'user', createdAt: `2026-11-${day}T00:00:00Z`, parts: [{ type: 'text', text }],
  })
  const recent = row('recent', '05', '最近消息')
  const saved = row('saved', '03', '已保存的旧消息')
  const oldest = row('oldest', '01', '更早一页的消息')
  let complete = false
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', async (resource: RequestInfo | URL) => {
    const url = new URL(String(resource), 'http://localhost')
    if (!url.pathname.endsWith('/messages')) return response(null)
    const before = url.searchParams.get('before')
    if (!before) return response({ messages: [recent], activeRunId: null, pagination: { hasMore: true, earliestRunStartedAt: recent.createdAt } })
    if (before === saved.createdAt) return response({ messages: [oldest], activeRunId: null, pagination: { hasMore: false, earliestRunStartedAt: oldest.createdAt } })
    return response({ messages: complete ? [{ ...saved, parts: [{ type: 'text', text: '补齐后的旧消息' }] }] : [saved],
      historySyncPending: complete ? undefined : true, activeRunId: null, pagination: { hasMore: true, earliestRunStartedAt: saved.createdAt } })
  })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)

  fireEvent.click(await screen.findByRole('button', { name: '加载更早对话' }))
  await screen.findByText('已保存的旧消息')
  fireEvent.click(screen.getByRole('button', { name: '加载更早对话' }))
  await screen.findByText('更早一页的消息')
  complete = true
  fireEvent.click(screen.getByRole('button', { name: '重试', exact: true }))
  await screen.findByText('补齐后的旧消息')
  expect(screen.queryByText('部分更早的对话仍待同步。')).toBeNull()
  expect(useAgentStore.getState().messages.map(message => message.id)).toEqual([oldest.id, saved.id, recent.id])
})

it('automatically recovers a temporary history read failure after reload', async () => {
  const sessionId = 'transient-history'
  const message = { id: 'm-reload', runId: 'r-reload', role: 'user' as const, createdAt: '',
    parts: [{ type: 'text' as const, text: '重新显示已保存的对话' }] }
  let reads = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', async (resource: unknown) => {
    if (!String(resource).includes('/messages?runLimit=10')) return new Response(JSON.stringify({ success: true, data: null }))
    if (++reads === 1) return new Response(null, { status: 503 })
    return new Response(JSON.stringify({ success: true, data: { messages: [message], activeRunId: null } }))
  })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="reload-book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  await screen.findByText('重新显示已保存的对话')
  expect(reads).toBe(2)
  expect(screen.queryByText('对话记录暂未同步。')).toBeNull()
})

it('applies a completed reply after pending projection even when the history revision is unchanged', async () => {
  const sessionId = 'pending-history-projection'
  const head = { latestRunId: 'completed-run', latestRunStatus: 'completed', historyRevision: 'same-revision' }
  const saved = { id: 'saved-input', runId: head.latestRunId, role: 'user', createdAt: '2026-11-28T00:00:00Z',
    parts: [{ type: 'text', text: '已经保存的需求' }] }
  const reply = { ...saved, id: 'late-reply', role: 'assistant', parts: [{ type: 'text', text: '补齐后的答复' }] }
  let complete = false
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const requests = vi.fn<typeof globalThis.fetch>(async resource => {
    const url = String(resource)
    if (url.endsWith('/queue')) return response({ ...head, items: [] })
    if (url.includes('/messages?runLimit=10')) return response({
      activeRunId: null, historyHead: head, messages: complete ? [saved, reply] : [saved], historySyncPending: complete ? undefined : true,
    })
    return response(null)
  })
  vi.stubGlobal('fetch', requests)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)

  await screen.findByText('已经保存的需求')
  await screen.findByText('部分对话仍待同步。')
  complete = true
  act(() => remote.changed?.(sessionId))
  await screen.findByText('补齐后的答复')
  expect(screen.queryByText('部分对话仍待同步。')).toBeNull()
  expect(useAgentStore.getState().messages.map(message => message.id)).toEqual([saved.id, reply.id])
  expect(requests.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0)
})

it.each([false, true])('retries the same message history in place after a failed read (cached=%s)', async cached => {
  const sessionId = 'retry-history-' + cached
  const row = { id: 'm1', runId: 'r1', role: 'user' as const, createdAt: '', parts: [{ type: 'text' as const, text: '已保存的对话' }] }
  if (cached) {
    useAgentStore.getState().restoreMessages([row], sessionId)
    useAgentStore.getState().resetRun()
  }
  let reads = 0
  const fetch = vi.fn<typeof globalThis.fetch>(async resource => {
    if (String(resource).includes('/messages?runLimit=10')) {
      if (++reads <= 2) return new Response(null, { status: 503 })
      return new Response(JSON.stringify({ success: true, data: { messages: [row], activeRunId: null } }))
    }
    return new Response(JSON.stringify({ success: true, data: null }))
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="retry-book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  await screen.findByText('对话记录暂未同步。')
  expect(Boolean(screen.queryByText('已保存的对话'))).toBe(cached)
  const editor = screen.getByRole('textbox', { name: 'Agent 提示词' })
  editor.textContent = '保留我的草稿'
  fireEvent.input(editor)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(screen.queryByText('对话记录暂未同步。')).toBeNull())
  await screen.findByText('已保存的对话')
  expect(reads).toBe(3)
  expect(screen.getByRole('textbox', { name: 'Agent 提示词' })).toBe(editor)
  expect(editor.textContent).toBe('保留我的草稿')
})

it.each([
  { cached: false, concurrent: false }, { cached: true, concurrent: false }, { cached: true, concurrent: true },
])('coalesces the initial 50-turn history and applies a concurrent revision (cache=$cached, concurrent=$concurrent)', async ({ cached, concurrent }) => {
  const sessionId = `opening-${cached}-${concurrent}`
  const first = { latestRunId: 'first', latestRunStatus: 'completed', historyRevision: '1' }
  const second = { ...first, latestRunId: 'second', historyRevision: '2' }
  let head = first
  const message = (id: string) => ({ id, role: 'user' as const, runId: id, createdAt: new Date().toISOString(), parts: [{ type: 'text' as const, text: id }] })
  if (cached) useAgentStore.getState().restoreMessages([message('cached')], sessionId)
  useAgentStore.getState().resetRun()
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  let release!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { release = resolve })
  let reads = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(async (resource: RequestInfo | URL) => {
    const url = String(resource)
    if (url.endsWith('/queue')) return response({ ...head, items: [] })
    if (url.includes('/messages?runLimit=') && !url.includes('&before=')) return ++reads === 1 ? pending : response({ historyHead: head, activeRunId: null, messages: [message(head.latestRunId)] })
    return response(null)
  }))
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1600, 900))
  const panel = <AgentPanel novelId="opening-book" novelName="Test" sessionId={sessionId} ensureSession={async () => sessionId} />
  const workspace = (expanded: boolean) => <QueryClientProvider client={client}><ToastProvider>
    <WorkPerspective conversation={panel} conversationRail={null} inspector={null} inspectorTab="work" inspectorWidth={320} viewerWidth={600}
      rightOpen={false} onToggleRight={() => {}} onSelectInspectorTab={() => {}} activityDockExpanded={expanded} />
  </ToastProvider></QueryClientProvider>
  const view = render(workspace(true))
  measure.mockRestore()
  await waitFor(() => expect(client.getQueryData(['agent-queue', sessionId])).toMatchObject(first))
  const loading = () => screen.queryByRole('status', { name: '正在载入对话' })
  const statusLoading = () => screen.queryByRole('status', { name: '正在载入任务状态' })
  if (cached) {
    expect(useAgentStore.getState().messages[0]?.id).toBe('cached')
    await screen.findByText('cached')
    expect(loading()).toBeNull()
    expect(statusLoading()).toBeNull()
  } else {
    const delayedLoading = await screen.findByRole('status', { name: '正在载入对话' })
    expect(delayedLoading.closest('.agent-conversation-scroll')).toBeTruthy()
    expect(loading()?.querySelector('.skeleton-shimmer')).toBeTruthy()
    expect(statusLoading()?.querySelectorAll('[data-studio-dock-changes] > div')).toHaveLength(5)
    view.rerender(workspace(false))
    expect(statusLoading()).toBeNull()
    expect(loading()).toBe(delayedLoading)
    view.rerender(workspace(true))
    expect(statusLoading()).toBeTruthy()
  }
  if (concurrent) {
    head = second
    act(() => remote.changed?.(sessionId))
    await waitFor(() => expect(client.getQueryData(['agent-queue', sessionId])).toMatchObject(second))
  }
  expect(reads).toBe(1)
  await act(async () => release(response({ historyHead: first, activeRunId: null, messages: [message('first')] })))
  await waitFor(() => expect(useAgentStore.getState().messages[0]?.id).toBe(head.latestRunId))
  expect(loading()).toBeNull()
  expect(statusLoading()).toBeNull()
  // A later wake for an unchanged head also stays lightweight.
  await act(async () => { remote.changed?.(sessionId); await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(reads).toBe(concurrent ? 2 : 1)
})

it('shows fast task histories directly and returns to cached task messages without a skeleton', async () => {
  const a = 'fast-history-a', b = 'fast-history-b'
  const rows = (session: string) => Array.from({ length: 48 }, (_, index) => ({ id: `${session}-message-${index}`,
    runId: `${session}-run-${Math.floor(index / 2)}`, role: 'user' as const, createdAt: new Date().toISOString(),
    parts: [{ type: 'text' as const, text: `${session}-${index}` }] }))
  const runLimits: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async resource => {
    const url = String(resource)
    const olderSession = [a, b].find(id => url.includes(`/sessions/${id}/messages?runLimit=50&before=`))
    if (olderSession) return new Response(JSON.stringify({ success: true, data: { activeRunId: null,
      messages: rows(olderSession).slice(0, 28), pagination: { hasMore: false, earliestRunStartedAt: '2024-12-31T23:00:00.000Z' } } }))
    const session = [a, b].find(id => url.includes(`/sessions/${id}/messages?runLimit=`))
    if (session) {
      const runLimit = Number(new URL(url, 'http://local').searchParams.get('runLimit'))
      runLimits.push(`${session}:${runLimit}`)
      const all = rows(session)
      return new Response(JSON.stringify({ success: true, data: { activeRunId: null, messages: all.slice(-runLimit * 2),
        pagination: { hasMore: runLimit < 24, earliestRunStartedAt: '2025-01-01T00:00:00.000Z' } } }))
    }
    return new Response(JSON.stringify({ success: true, data: null }))
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="fast-history-book" novelName="Test" sessionId={a} ensureSession={async () => a} />
  </ToastProvider></QueryClientProvider>)
  const loading = () => screen.queryByRole('status', { name: '正在载入对话' })
  expect(loading()).toBeNull()
  await screen.findByText(a + '-47')
  expect(loading()).toBeNull()

  view.rerender(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="fast-history-book" novelName="Test" sessionId={b} ensureSession={async () => b} />
  </ToastProvider></QueryClientProvider>)
  expect(loading()).toBeNull()
  await screen.findByText(b + '-47')
  expect(loading()).toBeNull()

  view.rerender(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="fast-history-book" novelName="Test" sessionId={a} ensureSession={async () => a} />
  </ToastProvider></QueryClientProvider>)
  await screen.findByText(a + '-47')
  expect(loading()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '加载更早对话' }))
  await screen.findByText(a + '-0')
  expect(fetch.mock.calls.some(([url]) => String(url).includes(`/sessions/${a}/messages?runLimit=50&before=2025-01-01T00%3A00%3A00.000Z`))).toBe(true)
  expect(screen.getByText(a + '-47')).toBeTruthy()
  view.rerender(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="fast-history-book" novelName="Test" sessionId={b} ensureSession={async () => b} />
  </ToastProvider></QueryClientProvider>)
  await screen.findByText(b + '-47')
  view.rerender(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="fast-history-book" novelName="Test" sessionId={a} ensureSession={async () => a} />
  </ToastProvider></QueryClientProvider>)
  await screen.findByText(a + '-0')
  expect(screen.getByText(a + '-47')).toBeTruthy()
  expect(runLimits).toEqual(['fast-history-a:10', 'fast-history-b:10', 'fast-history-a:10', 'fast-history-b:10', 'fast-history-a:24'])
  expect(fetch.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true)
})

it('delays the first-visit skeleton for 120ms and does not transfer it into a fast task B', async () => {
  const sessionId = 'slow-first-history'
  const row = { id: 'slow-message', runId: 'slow-run', role: 'user' as const, createdAt: new Date().toISOString(), parts: [{ type: 'text' as const, text: '慢加载内容' }] }
  const rowB = { id: 'fast-message-b', runId: 'fast-run-b', role: 'user' as const, createdAt: new Date().toISOString(), parts: [{ type: 'text' as const, text: '切换后的快任务' }] }
  let release!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { release = resolve })
  const readStarted = Promise.withResolvers<void>()
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(async (resource: RequestInfo | URL) => {
    const url = String(resource)
    if (url.includes(`/sessions/${sessionId}/messages?runLimit=10`)) { readStarted.resolve(); return pending }
    if (url.includes('/sessions/fast-task-b/messages?runLimit=10')) return response({ activeRunId: null, messages: [rowB] })
    return response(null)
  }))
  vi.useFakeTimers()
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="slow-history-book" novelName="Test" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const loading = () => screen.queryByRole('status', { name: '正在载入对话' })
  await readStarted.promise
  expect(loading()).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(119) })
  expect(loading()).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(loading()?.querySelector('.skeleton-shimmer')).toBeTruthy()
  await act(async () => {
    view.rerender(<QueryClientProvider client={client}><ToastProvider>
      <AgentPanel novelId="slow-history-book" novelName="Test" sessionId="fast-task-b" ensureSession={async () => 'fast-task-b'} />
    </ToastProvider></QueryClientProvider>)
    await Promise.resolve()
  })
  expect(screen.getByText('切换后的快任务')).toBeTruthy()
  expect(loading()).toBeNull()
  await act(async () => release(response({ activeRunId: null, messages: [row] })))
  expect(screen.getByText('切换后的快任务')).toBeTruthy()
  expect(screen.queryByText('慢加载内容')).toBeNull()
  expect(loading()).toBeNull()
})

it.each([false, true])('preserves a retry through stale history and recovers a lost terminal SSE (same run ID: %s)', async sameRunId => {
  const sessionId = 'retry-reconnect-fixture-' + sameRunId, previous = 'paused-run'
  const retry = sameRunId ? previous : 'admitted-retry'
  const at = '2026-12-08T00:00:01Z'
  const oldInterruption = { code: 'AI_PROVIDER_RATE_LIMIT', message: '模型供应商过于繁忙，请稍后重试', at }
  const newInterruption = { code: 'AI_PROVIDER_ROUTES_EXHAUSTED', message: '模型供应商过于繁忙，请稍后重试', at }
  const message = { id: 'retry-prompt', runId: previous, role: 'user' as const, createdAt: at,
    parts: [{ type: 'text' as const, text: '合成测试任务' }] }
  const streams: EventTarget[] = []
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('EventSource', class extends EventTarget {
    onerror?: () => void
    constructor() { super(); streams.push(this) }
    close() {}
  })
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  const head = (runId: string, revision: string) => ({ latestRunId: runId, latestRunStatus: 'paused', historyRevision: revision, items: [] })
  let snapshot = head(previous, 'old')
  const fetch = vi.fn<typeof globalThis.fetch>(async resource => {
    const url = String(resource)
    if (url.endsWith('/continue')) return response({ runId: retry, status: 'running', observerIndependent: true,
      ...(sameRunId ? { eventStartSeq: 10 } : {}) })
    if (url.endsWith('/queue')) return response(snapshot)
    if (url.includes('/run-status?')) return response({ statuses: { [sessionId]: { runId: retry, status: 'paused', updatedAt: new Date().toISOString() } } })
    if (url.includes('/sessions/' + sessionId + '/messages')) return response({
      messages: [message], activeRunId: null, resumeRunId: snapshot.latestRunId, historyHead: snapshot,
      terminalRunLastSeq: snapshot.historyRevision === 'retry-paused' ? 20 : 10,
      interruption: snapshot.historyRevision === 'retry-paused' ? newInterruption : oldInterruption,
    })
    return response(null)
  })
  vi.stubGlobal('fetch', fetch)
  useAgentStore.getState().restoreMessages([message], sessionId)
  useAgentStore.getState().noteResumeableRun(previous, oldInterruption)
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  await waitFor(() => expect(client.getQueryData(['agent-queue', sessionId])).toMatchObject(snapshot))
  fireEvent.click(screen.getByRole('button', { name: '重试', exact: true }))
  await waitFor(() => expect(useAgentStore.getState().runId).toBe(retry))
  expect(screen.queryByRole('button', { name: '反馈', exact: true })).toBeNull()
  snapshot = head(previous, 'old-late')
  await act(async () => { await client.invalidateQueries({ queryKey: ['agent-queue', sessionId] }) })
  expect(useAgentStore.getState().runId).toBe(retry)
  expect(useAgentStore.getState().phase).toBe('starting')
  if (sameRunId) {
    act(() => useAgentStore.getState().syncRemoteRunStatuses({ [sessionId]: { runId: retry, status: 'paused', runGoalId: null, finishedAt: null } }))
    expect(useAgentStore.getState().phase).toBe('starting')
    act(() => (streams.at(-1) as EventTarget & { onerror?: () => void }).onerror?.())
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('/run-status?'))).toBe(true))
    expect(useAgentStore.getState().phase).toBe('starting')
  }
  snapshot = head(retry, 'retry-paused')
  if (sameRunId) await act(async () => { await client.invalidateQueries({ queryKey: ['agent-queue', sessionId] }) })
  else act(() => (streams.at(-1) as EventTarget & { onerror?: () => void }).onerror?.())
  await waitFor(() => expect(useAgentStore.getState().errorCode).toBe('AI_PROVIDER_ROUTES_EXHAUSTED'))
  expect(screen.queryByText('正在重新连接')).toBeNull()
  snapshot = head(previous, 'old-late-after-settlement')
  await act(async () => { await client.invalidateQueries({ queryKey: ['agent-queue', sessionId] }) })
  expect(useAgentStore.getState().errorCode).toBe('AI_PROVIDER_ROUTES_EXHAUSTED')
  expect(screen.getByRole('button', { name: '反馈', exact: true })).toBeTruthy()
  expect(screen.getByText('模型供应商过于繁忙，请稍后重试')).toBeTruthy()
  view.unmount()
  client.clear()
})

it.each([false, true])('clears a deleted failed round before replacement history arrives (retried: %s)', async retried => {
  const sessionId = 'synthetic-delete-interruption'
  const runId = 'failed-delete-round'
  const failed = retried ? 'failed-delete-retry' : runId
  const message = { id: 'failed-delete-author', runId, role: 'user' as const, createdAt: '2026-12-08T00:00:00Z',
    parts: [{ type: 'text' as const, text: '删除前这条失败的对话' }] }
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  let resolveHistory: ((result: Response) => void) | undefined
  const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
    const path = String(input)
    if (init?.method === 'DELETE' && path.includes('/messages/' + message.id)) {
      return Promise.resolve(response({ deleted: true, runId, ...(retried ? { dismissedRunIds: [runId, failed] } : {}) }))
    }
    if (path.includes('/sessions/' + sessionId + '/messages')) return new Promise(resolve => { resolveHistory = resolve })
    return Promise.resolve(response(null))
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', fetch)
  useAgentStore.getState().restoreMessages([message], sessionId)
  useAgentStore.getState().noteResumeableRun(failed, { code: 'AI_PROVIDER_ROUTES_EXHAUSTED',
    message: '服务拒绝', at: message.createdAt })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  expect(screen.getByText('模型供应商过于繁忙，请稍后重试')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '删除这轮对话' }))
  fireEvent.click(screen.getByRole('button', { name: '删除', exact: true }))
  await waitFor(() => expect(resolveHistory).toBeTypeOf('function'))
  expect(screen.queryByText('模型供应商过于繁忙，请稍后重试')).toBeNull()
  expect(screen.queryByText('删除前这条失败的对话')).toBeNull()
  expect(useAgentStore.getState().resumeableRunId).toBeNull()
  expect(readSessionMessagesCache(sessionId)).toBeNull()
  await act(async () => {
    resolveHistory?.(response({ messages: [], activeRunId: null, resumeRunId: null }))
  })
  view.unmount()
  client.clear()
})

it('keeps the original cached message when a retry with shared timing is deleted offscreen', () => {
  const sessionId = 'synthetic-delete-shared-timing'
  const retryId = 'retry-with-failure'
  const original: AgentUIMessage = { id: 'original-in-shared-timing', runId: 'first-attempt', role: 'user',
    createdAt: '2026-12-08T00:00:00Z', parts: [{ type: 'text', text: '原请求' }],
    runTiming: { sourceRunId: retryId, scopeId: 'root:original-task', elapsedMs: 30_000, activeSince: null, status: 'paused', lastSeq: 3 } }
  const followup: AgentUIMessage = { ...original, id: 'followup-in-shared-timing', runId: retryId,
    parts: [{ type: 'text', text: '后来补充的要求' }] }
  useAgentStore.getState().restoreMessages([original, followup], sessionId)
  useAgentStore.getState().restoreMessages([], 'another-conversation')
  discardAgentRunHistory(sessionId, retryId, [retryId, original.runId])
  expect(readSessionMessagesCache(sessionId)).toEqual([original])
})

it('ignores a history response that arrives after its task conversation was deleted', async () => {
  const sessionId = 'synthetic-delete-history-in-flight'
  const history = { messages: [{ id: 'removed-prompt', runId: 'removed-run', role: 'user',
    createdAt: '2026-12-08T00:00:00Z', parts: [{ type: 'text', text: '已经删除的内容' }] }], activeRunId: null,
    resumeRunId: 'removed-run', interruption: { code: 'provider_routes_exhausted', message: '旧的错误', at: '2026-12-08T00:00:01Z' } }
  const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
  let resolveHistory: ((result: Response) => void) | undefined
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', (input: unknown) => String(input).includes('/sessions/' + sessionId + '/messages')
    ? new Promise(resolve => { resolveHistory = resolve }) : Promise.resolve(response(null)))
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  await waitFor(() => expect(resolveHistory).toBeTypeOf('function'))
  await act(async () => {
    discardAgentSessionHistory(sessionId)
    resolveHistory?.(response(history))
  })
  expect(useAgentStore.getState().resumeableRunId).toBeNull()
  expect(screen.queryByText('模型供应商过于繁忙，请稍后重试')).toBeNull()
  expect(screen.queryByText('已经删除的内容')).toBeNull()
  expect(readSessionMessagesCache(sessionId)).toBeNull()
  view.unmount()
  client.clear()
})

it('keeps the version explicitly clicked before another window edits the model, even at zero balance', async () => {
  const sessionId = 'manual-custom', runId = 'paused-custom'
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  seedPanelModels(client, sessionId)
  const own = { id: 'own', revision: 7, enabled: true, apiKeyConfigured: true, displayName: 'Test BYOK',
    reasoningEfforts: ['high'], defaultReasoningEffort: 'high' }
  const config = { sessionId, novelId: 'book', revision: 1, configuration: { creativeFreedom: 'balanced',
    model: { modelTier: 'custom', customModelId: own.id, reasoningEffort: 'high' } } }
  client.setQueryData(['agent', 'window-configuration', sessionId], config)
  client.setQueryData(['credits', 'custom-models'], { models: [own] })
  client.setQueryData(['credits', 'summary'], { totalRemaining: 0, balance: 0, reserved: 0, models: [] })
  const submitted = vi.fn()
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/continue')) submitted(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ success: true, data: String(url).endsWith('/configuration') ? config
      : String(url).includes('model-assignments') ? { effective: {} }
      : String(url).endsWith('/continue') ? { runId: 'next', sessionId, status: 'queued' } : null }))
  })
  useAgentStore.getState().restoreMessages([], sessionId)
  useAgentStore.getState().noteResumeableRun(runId, { code: 'needs_input', message: '任务已暂停', at: new Date(0).toISOString() })
  const { container } = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
  </ToastProvider></QueryClientProvider>)
  const pick = Array.from(container.querySelectorAll('[data-composer-model-options] button')).find(el => el.textContent?.includes(own.displayName))
  expect(pick).toBeTruthy()
  fireEvent.click(pick!)
  act(() => { client.setQueryData(['credits', 'custom-models'], { models: [{ ...own, revision: 8 }] }) })
  fireEvent.click(await screen.findByRole('button', { name: /^重试/ }))
  await waitFor(() => expect(submitted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    customModelId: own.id, customModelRevision: 7,
  })))
  expect(submitted.mock.calls[0][0]).not.toHaveProperty('creditRecoveryOnly')
})
