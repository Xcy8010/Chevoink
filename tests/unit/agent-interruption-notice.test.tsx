// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ToastProvider } from '../../src/components/ui/Toast'
import * as feedback from '../../src/features/feedback/api'
import { pauseExplanation } from '../../shared/agent-interruption'
import { AgentInterruptionNotice } from '../../src/features/studio/agent/components/AgentInterruptionNotice'

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

it.each(['model_receipt_pending', 'ai_provider_quota_exceeded', 'server_timeout'])('deduplicates only in flight for %s, ignoring old cooldowns', async code => {
  localStorage.setItem('chevoink:agent:retry:task-a', JSON.stringify({ attempts: 20, lastClick: Date.now() }))
  let finish!: () => void
  const retry = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const row = <AgentInterruptionNotice code={code} message="等待恢复" at={new Date().toISOString()} identity="task-a" retry={retry} />
  const view = render(row)
  const button = screen.getByRole('button', { name: code === 'model_receipt_pending' ? '核对并继续' : '重试' })
  act(() => { fireEvent.click(button); fireEvent.click(button) })
  expect(retry).toHaveBeenCalledOnce()
  expect(button).toHaveProperty('disabled', true)
  await act(async () => finish())
  expect(button).toHaveProperty('disabled', false)
  view.unmount()
  render(row)
  fireEvent.click(screen.getByRole('button', { name: code === 'model_receipt_pending' ? '核对并继续' : '重试' }))
  expect(retry).toHaveBeenCalledTimes(2)
  await act(async () => finish())
})

it.each([
  ['provider_routes_exhausted', '模型供应商过于繁忙，请稍后重试', true],
  ['provider_auth_error', '供应商模型认证失败，请联系管理员或稍后重试。', true],
  ['connection_lost', '失败详情不应成为外部请求。', false],
])('opens the existing feedback form with diagnostics for %s', (code, message, retryOffered) => {
  const send = vi.spyOn(feedback, 'submitFeedback')
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const at = new Date().toISOString()
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentInterruptionNotice code={code} message={message} at={at} identity={code} runId="synthetic-run"
      retry={retryOffered ? async () => {} : undefined} />
  </ToastProvider></QueryClientProvider>)
  const button = screen.getByRole('button', { name: '反馈' })
  const retry = screen.queryByRole('button', { name: /重试/ })
  if (retryOffered) {
    expect(pauseExplanation(code)).toBe(message)
    expect(button.nextElementSibling).toBe(retry)
    expect(retry).toHaveProperty('disabled', false)
  } else {
    expect(retry).toBeNull()
  }
  fireEvent.click(button)
  expect(screen.getByRole('heading', { name: '问题反馈' })).toBeTruthy()
  const field = screen.getByRole('textbox', { name: /问题描述/ }) as HTMLTextAreaElement
  expect(field.value).toContain('错误代码：' + code)
  expect(field.value).toContain('运行 ID：synthetic-run')
  expect(field.value).toContain('发生时间：' + at)
  expect(field.value).toContain(retryOffered ? message : '无法连接，请检查你的互联网。')
  expect(send).not.toHaveBeenCalled()
  view.unmount()
  client.clear()
  send.mockRestore()
})

it.each([
  ['approval_timeout', '等待确认的时间到了。你的进度已经保留。', 'Agent 等待你确认操作超时，请重试。'],
  [null, '执行遇到异常，已暂停并保留原始进度。继续前将核对未确认操作，不会自动重复执行。', '任务执行中断，请重试。'],
  [null, '任务停在了上一步……', '任务执行中断，请重试。'],
  ['needs_input', '任务停在了上一步。你可以补充要求，或稍后重试。', '任务执行中断，请重试。'],
  ['model_stalled', '模型连续几次没有写出新内容，任务停在了上一步。', '模型连续多次没有生成新内容，请调整要求或重试。'],
  [null, '服务器重启了，这次任务停在了上一步。已经保存的内容还在。', '服务重启中断了任务，请重试。'],
])('updates historical interruption copy for %s', (code, previous, current) => {
  render(<AgentInterruptionNotice code={code} message={previous} at={null} identity="historical-pause" />)
  expect(screen.getByText(current)).toBeTruthy()
  if (code) expect(pauseExplanation(code)).toBe(current)
})

it.each(['model_receipt_pending', 'AI_PROVIDER_QUOTA_USAGE_PENDING', 'provider_service_receipt_pending',
  'MODEL_RETRY_BLOCKED', 'credits_settlement_pending'])('submits an actual retry for %s', async code => {
  const retry = vi.fn(async () => {})
  render(<AgentInterruptionNotice code={code} message="等待核对" at={code === 'model_receipt_pending' ? new Date().toISOString() : null} identity={code} retry={retry} />)
  expect(screen.queryByRole('button', { name: '核对状态' })).toBeNull()
  expect(screen.queryByText(/重试会先核对上次结果/)).toBeNull()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: code === 'model_receipt_pending' ? '核对并继续' : '重试' })))
  expect(retry).toHaveBeenCalledOnce()
})

it('shows authentication failures as model service errors', () => {
  render(<AgentInterruptionNotice code="AI_PROVIDER_AUTH_ERROR" message="上游请求失败" at={null} identity="provider-auth" />)
  expect(screen.getByText('供应商模型认证失败，请联系管理员或稍后重试。')).toBeTruthy()
})

it('leaves provider credentials and URLs out of the diagnostic draft', () => {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider>
    <AgentInterruptionNotice code="PROVIDER_ERROR" message="模型连接失败 https://example.test/secret api_key=secret-code"
      at={null} identity="synthetic-secret" />
  </ToastProvider></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: '反馈' }))
  const field = screen.getByRole('textbox', { name: /问题描述/ }) as HTMLTextAreaElement
  expect(field.value).toContain('模型连接失败')
  expect(field.value).not.toContain('example.test')
  expect(field.value).not.toContain('secret-code')
  view.unmount()
  client.clear()
})

it.each(['MODEL_CONFIGURATION_CHANGED', 'model_configuration_changed', 'CUSTOM_MODEL_NOT_FOUND'])('offers immediate continuation after correcting %s', async code => {
  const retry = vi.fn(async () => {})
  render(<AgentInterruptionNotice code={code} message="任务执行中断，请重试。" at={new Date().toISOString()} identity="config" retry={retry} />)
  expect(screen.getByText(/自定义模型/)).toBeTruthy()
  expect(screen.queryByText(/重试/)).toBeNull()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '继续' })))
  expect(retry).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
})

it.each(['save_conflict', 'server_timeout'])('resumes %s immediately without a warning or cooldown', async code => {
  let finish!: () => void
  const retry = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const row = <AgentInterruptionNotice code={code} message="旧版保存失败提示" at={new Date().toISOString()} identity="progress" retry={retry} />
  const mounted = render(row)
  expect(screen.queryByText('旧版保存失败提示')).toBeNull()
  expect(screen.queryByRole('button', { name: '反馈' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  fireEvent.click(screen.getByRole('button', { name: '正在重试' }))
  expect(retry).toHaveBeenCalledOnce()
  await act(async () => finish())
  mounted.unmount()
  render(row)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(retry).toHaveBeenCalledTimes(2)
  await act(async () => finish())
})

it('keeps retry immediate when only a historical run_paused message survives', () => {
  render(<AgentInterruptionNotice code="run_paused" message="保存进度时发生冲突，已保留确认的结果。请重试以继续原任务。"
    identity="legacy-progress" at={new Date().toISOString()} retry={async () => {}} />)
  expect(screen.queryByText(/保存进度时发生冲突/)).toBeNull()
  expect(screen.getByRole('button', { name: '重试' })).toHaveProperty('disabled', false)
})

it.each(['needs_input', 'run_paused', null])('bypasses even a saved retry countdown for a resumable generic %s interruption', async code => {
  const identity = 'interrupted-' + code
  localStorage.setItem('chevoink:agent:retry:' + identity, JSON.stringify({ attempts: 5, lastClick: Date.now() - 5000 }))
  const retry = vi.fn(async () => {})
  render(<AgentInterruptionNotice code={code} message="任务执行中断，请重试。" at={new Date().toISOString()} identity={identity} retry={retry} />)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('任务执行中断，请重试。')).toBeNull()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '重试' })))
  expect(retry).toHaveBeenCalledOnce()
})

it('keeps pending usage visible and does not treat a fresh timestamp or reload as progress', async () => {
  const retry = vi.fn(async () => {})
  const row = (at: string) => <AgentInterruptionNotice code="model_receipt_pending" identity="one" at={at} retry={retry} message="旧提示" />
  const view = render(row('2026-12-17T03:11:13Z'))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '核对并继续' })))
  view.rerender(row('2026-12-17T03:12:14Z'))
  expect(screen.getByText('上次模型请求结果及用量待核对，已保存进度仍在。安全继续后，新请求正常计费。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '再次重试' })).toBeNull()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '核对并继续' })))
  view.unmount()
  render(row('2026-12-17T03:12:14Z'))
  expect(screen.getByRole('button', { name: '核对并继续' })).toBeTruthy()
  expect(retry).toHaveBeenCalledTimes(2)
})
