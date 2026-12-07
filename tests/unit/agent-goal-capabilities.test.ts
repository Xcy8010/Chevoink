import { afterEach, describe, expect, it, vi } from 'vitest'

import { continueAgentLoopRun, fetchAgentGoalCapabilities, startAgentLoopRun } from '../../src/features/studio/agent/agentApi'
import { DEVICE_EXECUTION_WAKE_EVENT } from '../../src/features/studio/agent/device-execution-client'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('agent goal capability gate', () => {
  it('reads the authenticated feature capability envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ success: true, requestId: 'request-1', data: { enabled: true } }),
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchAgentGoalCapabilities()).resolves.toEqual({ enabled: true })
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/agent/goal-capabilities'), expect.objectContaining({ credentials: 'include' }))
  })

  it('keeps a disabled capability disabled', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ success: true, requestId: 'request-2', data: { enabled: false } }),
    }))

    await expect(fetchAgentGoalCapabilities()).resolves.toEqual({ enabled: false })
  })
})

it('wakes the device only for server-admitted device work and legacy continuation', async () => {
  const page = new EventTarget()
  const wake = vi.fn()
  page.addEventListener(DEVICE_EXECUTION_WAKE_EVENT, wake)
  vi.stubGlobal('window', page)
  const result = { runId: 'original', sessionId: 'window', runGoalId: null, status: 'queued', streamUrl: '/stream' }
  const reply = (executionLocation?: 'cloud' | 'device') => ({
    ok: true, text: async () => JSON.stringify({ success: true, data: { ...result, executionLocation } }),
  })
  const fetcher = vi.fn().mockResolvedValueOnce(reply('cloud')).mockResolvedValueOnce(reply('device'))
    .mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply('cloud'))
  vi.stubGlobal('fetch', fetcher)

  expect(await startAgentLoopRun({ novelId: 'novel', sessionId: 'window', mode: 'build', prompt: '继续创作' })).toMatchObject({
    runId: 'original', executionLocation: 'cloud',
  })
  expect(wake).not.toHaveBeenCalled()
  expect(await continueAgentLoopRun('original')).toMatchObject({ executionLocation: 'device' })
  expect(wake).toHaveBeenCalledTimes(1)
  expect(await continueAgentLoopRun('original')).toEqual(result)
  expect(wake).toHaveBeenCalledTimes(2)
  expect(await continueAgentLoopRun('original')).toMatchObject({ executionLocation: 'cloud' })
  expect(wake).toHaveBeenCalledTimes(2)
})
