import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { withAgentModelConnection } from '../../api/lib/agent-model-connection.js'
import { LocalModelTransportError } from '../../api/lib/local-model-broker.js'
import { chatWithTools } from '../../api/lib/ai-service.js'
import { prisma } from '../../api/lib/prisma.js'
import * as credits from '../../api/lib/credits.js'
import * as prices from '../../api/lib/billing/resolve-token-price.js'
import { generateReviewCompletion } from '../../api/lib/agent/review-completion.js'
import { registerActiveRun, deregisterActiveRun } from '../../api/lib/agent/active-runs.js'
import { NetworkStop } from '../../api/lib/agent/connection-owner.js'

const wait = vi.hoisted(() => vi.fn())
vi.mock('node:timers/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:timers/promises')>(), setTimeout: wait }))
const active: Server[] = []
async function listen(server: Server, port = 0) {
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  active.push(server)
  return (server.address() as AddressInfo).port
}
async function close(server: Server) {
  if (!server.listening) return
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}
async function vacantPort() {
  const probe = createServer()
  const port = await listen(probe)
  await close(probe)
  return port
}
afterEach(async () => {
  await Promise.all(active.splice(0).map(close))
  wait.mockReset()
  vi.restoreAllMocks()
})

it('reconnects before the original POST reaches the model and delivers its body exactly once', async () => {
  const bodies: string[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    bodies.push(Buffer.concat(chunks).toString())
    response.end('saved')
  })
  const port = await vacantPort()
  wait.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockImplementationOnce(() => listen(server, port))
  const validate = vi.fn()
  const dial = () => fetch(`http://127.0.0.1:${port}/model`, { method: 'POST', body: 'synthetic' })
  expect(await (await withAgentModelConnection(dial, new AbortController().signal, validate)).text()).toBe('saved')
  expect(bodies).toEqual(['synthetic'])
  expect(validate).toHaveBeenCalledTimes(4)
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([10_000, 10_000, 10_000, 10_000])
})

it.each(['dropped response', 'redirected to an offline host'] as const)('never replays a POST with a %s', async outcome => {
  const otherPort = await vacantPort()
  const received = vi.fn()
  const server = createServer((request, response) => {
    received()
    if (outcome === 'dropped response') request.socket.destroy()
    else { response.writeHead(307, { location: `http://127.0.0.1:${otherPort}/unreachable` }); response.end() }
  })
  const port = await listen(server)
  await expect(withAgentModelConnection(() => fetch(`http://127.0.0.1:${port}`, { method: 'POST', body: 'one' }), new AbortController().signal)).rejects.toThrow()
  expect(received).toHaveBeenCalledOnce()
  expect(wait).not.toHaveBeenCalled()
})

it('keeps rechecking an offline local connector but never replays an accepted job or revoked credential', async () => {
  const temporarilyOffline = new LocalModelTransportError(false, 'offline', true)
  const connect = vi.fn().mockRejectedValueOnce(temporarilyOffline).mockRejectedValueOnce(temporarilyOffline)
    .mockRejectedValueOnce(temporarilyOffline).mockResolvedValue('connected')
  await expect(withAgentModelConnection(connect, new AbortController().signal)).resolves.toBe('connected')
  expect(connect).toHaveBeenCalledTimes(4)
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([10_000, 10_000, 10_000])
  for (const error of [new LocalModelTransportError(true, 'delivered'), new LocalModelTransportError(false, 'revoked')]) {
    connect.mockReset().mockRejectedValue(error)
    await expect(withAgentModelConnection(connect, new AbortController().signal)).rejects.toBe(error)
    expect(connect).toHaveBeenCalledOnce()
  }
})

it('respects author cancellation and verifies ownership before reconnecting', async () => {
  const connect = vi.fn().mockRejectedValue(new LocalModelTransportError(false, 'offline', true))
  const controller = new AbortController()
  wait.mockImplementationOnce(() => controller.abort(new Error('stopped')))
  await expect(withAgentModelConnection(connect, controller.signal)).rejects.toThrow('stopped')
  const assertOwner = vi.fn().mockRejectedValue(new Error('lease changed'))
  await expect(withAgentModelConnection(connect, new AbortController().signal, assertOwner)).rejects.toThrow('lease changed')
  expect(connect).toHaveBeenCalledTimes(2)
})

it('stops after five unsuccessful reconnect attempts without starting a sixth', async () => {
  const connection = vi.fn().mockRejectedValue(new LocalModelTransportError(false, 'offline', true))
  const undelivered = vi.fn()
  await expect(withAgentModelConnection(connection, new AbortController().signal, undefined, undelivered))
    .rejects.toMatchObject({ code: 'AGENT_CONNECTION_RETRIES_EXHAUSTED' })
  expect(connection).toHaveBeenCalledTimes(6)
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual(Array(5).fill(10_000))
  expect(undelivered).toHaveBeenCalledTimes(6)
})

it.each(['agent3HumanityCritic', 'agent3ContinuityCritic'])('stops the owning task when optional review %s exhausts five reconnects', async action => {
  const runId = 'review-network'
  const controller = new AbortController()
  registerActiveRun(runId, { userId: 'author', sessionId: 'session', controller })
  try {
    vi.spyOn(prisma.user, 'findUnique').mockResolvedValue(null)
    vi.spyOn(prisma.agentGoalUsage, 'findUnique').mockResolvedValue(null)
    vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined as never)
    const create = vi.spyOn(prisma.aiUsageLog, 'create').mockResolvedValue({ id: 'review' } as never)
    vi.spyOn(prisma.aiUsageLog, 'findUnique').mockResolvedValue({ billingStatus: 'prepared', reservationExpiresAt: null } as never)
    const mark = vi.spyOn(prisma.aiUsageLog, 'updateMany').mockResolvedValue({ count: 1 })
    const settle = vi.spyOn(credits, 'consumeTokenCredits')
    const port = await vacantPort()
    const beforeRecovery = vi.fn()
    const result = generateReviewCompletion('synthetic review', 'fixture chapter', {
      userId: 'author', agentRunId: runId, novelId: 'n', chapterId: 'c', action, signal: controller.signal, explicitModelSelection: true,
      modelRuntime: { tier: 'custom', modelName: 'synthetic', provider: 'custom', label: 'test', description: '',
        baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'fixture', reasoningEffort: 'none', reasoningEfforts: ['none'],
        thinkingEnabled: false, multiplierBps: 0, visionEnabled: false, contextWindowTokens: 128000 },
    }, beforeRecovery)
    await expect(result).rejects.toBeInstanceOf(NetworkStop)
    expect(controller.signal.reason).toBeInstanceOf(NetworkStop)
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual(Array(5).fill(10_000))
    expect(create).toHaveBeenCalledOnce()
    expect(settle).not.toHaveBeenCalled()
    expect(beforeRecovery).not.toHaveBeenCalled()
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billingStatus: 'not_dispatched' }) }))
  } finally { deregisterActiveRun(runId) }
})

it.each(['valid', 'expired'] as const)('uses one original reservation through the Agent model entry point when its credit hold is %s', async hold => {
  vi.spyOn(prisma.agentGoalExecution, 'findUnique').mockResolvedValue(null)
  vi.spyOn(prisma.agentGoalUsage, 'findUnique').mockResolvedValue(null)
  vi.spyOn(prisma.user, 'findUnique').mockResolvedValue(null)
  vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined as never)
  const reserve = vi.spyOn(credits, 'reserveTokenCredits').mockResolvedValue(undefined)
  const settle = vi.spyOn(credits, 'consumeTokenCredits').mockResolvedValue({ chargedMilli: 2 } as never)
  vi.spyOn(prices, 'resolveTokenPrice').mockResolvedValue({ version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 } as never)
  const create = vi.spyOn(prisma.aiUsageLog, 'create').mockResolvedValue({ id: 'one' } as never)
  vi.spyOn(prisma.aiUsageLog, 'findUnique').mockResolvedValue({ billingStatus: 'prepared', reservationExpiresAt: hold === 'valid' ? new Date(Date.now() + 60_000) : new Date(0) } as never)
  vi.spyOn(prisma.aiUsageLog, 'update').mockResolvedValue({ id: 'one' } as never)
  const mark = vi.spyOn(prisma.aiUsageLog, 'updateMany').mockResolvedValue({ count: 1 })
  const received = vi.fn()
  const server = createServer((request, response) => {
    received(request.url)
    response.setHeader('Content-Type', 'text/event-stream')
    response.end('data: {"choices":[{"delta":{"content":"saved"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\ndata: [DONE]\n\n')
  })
  const port = await vacantPort()
  wait.mockImplementationOnce(() => listen(server, port))
  const result = chatWithTools({ model: 'synthetic-agent', provider: 'custom', providerApiKey: 'synthetic',
    providerBaseUrl: `http://127.0.0.1:${port}/v1`, messages: [{ role: 'user', content: 'synthetic' }], tools: [],
    usageLog: { userId: 'owner', agentRunId: 'run', action: 'workspaceAgent' } })
  if (hold === 'valid') {
    await expect(result).resolves.toMatchObject({ content: 'saved' })
    expect(received).toHaveBeenCalledExactlyOnceWith('/v1/chat/completions')
    expect(settle).toHaveBeenCalledOnce()
  } else {
    await expect(result).rejects.toMatchObject({ code: 'TEXT_REQUEST_RESERVATION_EXPIRED' })
    expect(received).not.toHaveBeenCalled()
    expect(settle).not.toHaveBeenCalled()
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billingStatus: 'not_dispatched' }) }))
  }
  expect(create).toHaveBeenCalledOnce()
  expect(reserve).toHaveBeenCalledOnce()
})
