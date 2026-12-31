// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { useShellStore } from '../../src/store/useShellStore'
import type { User } from '../../shared/contracts'
import { startAgentLoopRun, continueAgentLoopRun } from '../../src/features/studio/agent/agentApi'
import { connectionObservation } from '../../src/features/studio/agent/connection-owner'
import * as device from '../../src/features/studio/agent/device-execution-client'

const request = { novelId: 'book', sessionId: 's', mode: 'build' as const, prompt: '合成请求' }
const login = (id: string) => useShellStore.setState({ sessionUser: { id } as User })
afterEach(() => {
  connectionObservation('r', null)
  useShellStore.setState({ sessionUser: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(['start', 'continue'] as const)('discards an old %s receipt on A → B → A without waking execution or restoring ownership', async operation => {
  login('a')
  const wake = vi.spyOn(device, 'wakeDeviceExecution')
  const entered = Promise.withResolvers<void>()
  const receipt = Promise.withResolvers<Response>()
  const fetch = vi.fn(() => { entered.resolve(); return receipt.promise })
  vi.stubGlobal('fetch', fetch)
  const pending = operation === 'start' ? startAgentLoopRun(request) : continueAgentLoopRun('r')
  await entered.promise
  login('b')
  login('a')
  receipt.resolve(new Response(JSON.stringify({ success: true, data: {
    runId: 'r', status: 'running', connectionStopToken: 'synthetic', executionLocation: 'device',
  } })))
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(wake).not.toHaveBeenCalled()
  expect(connectionObservation('r')).toBeUndefined()
  expect(fetch).toHaveBeenCalledOnce()
})

it('does not send a pending prompt with another account after checking device capabilities', async () => {
  login('a')
  const preparing = Promise.withResolvers<undefined>()
  vi.spyOn(device, 'deviceExecutionClientHeaders').mockImplementation(() => preparing.promise)
  const fetch = vi.fn().mockRejectedValue(new Error('unexpected dispatch'))
  vi.stubGlobal('fetch', fetch)
  const pending = startAgentLoopRun(request)
  login('b')
  preparing.resolve(undefined)
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).not.toHaveBeenCalled()
})
