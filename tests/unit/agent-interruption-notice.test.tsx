// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentInterruptionNotice } from '../../src/features/studio/agent/components/AgentInterruptionNotice'

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

it('counts failed retries within the task across a remount, caps at five minutes, and isolates another task', async () => {
  vi.useFakeTimers()
  const at = '2026-12-01T10:00:00Z'
  vi.setSystemTime(new Date(at))
  const retry = vi.fn(async () => {})
  const row = (identity: string) => <AgentInterruptionNotice code="ai_provider_quota_exceeded" message="额度不足" at={at} identity={identity} retry={retry} />
  let view = render(row('task-a'))
  expect(screen.getByText('所选模型供应商额度耗尽。可换其它可用模型，或等待管理员恢复后重试。')).toBeTruthy()
  for (let attempt = 0; attempt < 22; attempt++) {
    const seconds = Math.min(300, (attempt + 1) * 15)
    const button = screen.getByRole('button', { name: `重试（${seconds}秒）` })
    expect(button).toHaveProperty('disabled', true)
    fireEvent.click(button)
    expect(retry).toHaveBeenCalledTimes(attempt)
    await act(() => vi.advanceTimersByTimeAsync(seconds * 1000))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    if (attempt === 0) { view.unmount(); view = render(row('task-a')) }
  }
  view.rerender(row('task-b'))
  expect(screen.getByRole('button', { name: '重试' })).toHaveProperty('disabled', false)
})
