import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import app from '../../api/app.js'
import { env } from '../../api/config/env.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import * as appReleases from '../../api/lib/app-releases.js'
import * as credits from '../../api/lib/credits.js'
import * as flags from '../../api/lib/agent2-feature-flags.js'
import * as context from '../../api/lib/agent/context.js'
import { prisma } from '../../api/lib/prisma.js'
import * as state from '../../api/lib/agent/runtime-state.js'
import { deleteAgentSessionData, startLoopRun, stopLoopRun } from '../../api/lib/agent/run-service.js'
import { enqueueRequest } from '../../api/lib/agent/request-queue.js'
import { createDeviceHost, type DeviceObservation } from '../../src/features/studio/agent/device-execution-host'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'
import { DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS } from '../support/durable-test-lifecycle.js'

const originalRollout = env.agentDurableRolloutUserIds
afterEach(() => {
  env.agentDurableRolloutUserIds = originalRollout
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function ready(f: { userId: string; runId: string; rootId: string }) {
  env.agentDurableRolloutUserIds = []
  vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
  await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'completed' } })
  await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { status: 'completed' } })
  vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined)
  vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
    baseUrl: 'https://provider.invalid/v1', apiKey: 'synthetic-only', reasoningEffort: 'high', reasoningEfforts: ['none', 'high'],
    reasoningParameterMode: 'native', thinkingEnabled: false, visionEnabled: false, contextWindowTokens: null })
  const features = flags.resolveAgent2FeatureFlags(f.userId)
  vi.spyOn(flags, 'resolveAgent2FeatureFlags').mockReturnValue({ ...features, storyCompiler: true, humanityQuality: true })
  vi.spyOn(context, 'assembleContext').mockImplementation(async input => ({ messages: [{ role: 'system', content: '合成原始任务边界' }, { role: 'user', content: input.prompt }],
    skillRoute: null, availableSkillVersions: [], timings: {} }))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No supplier is allowed in this bootstrap matrix') }))
  await prisma.user.update({ where: { id: f.userId }, data: { phoneVerifiedAt: new Date() } })
  const deviceId = 'local-' + randomUUID()
  const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId } })
  await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
    deviceName: 'Synthetic device', expiresAt: new Date(Date.now() + 3600_000) } })
  return { Authorization: 'Bearer ' + buildSessionTokens(f.userId, tokenVersion, deviceId).accessToken, 'X-Chevoink-Device': deviceId }
}

const base = '/api/agent/device-runs'
const prompt = '帮我看看这一段开头有什么悬念？'
const followups = ['先说最重要的一处。', '补充一下，别改原文。']
const answer = '信封是干的，收信人却刚淋过雨。'

describe.runIf(available)('admitted device executions without an owner', () => {
  it('requires a working device only when the effective plan admits a new device root', () => fixture(async f => {
    const headers = await ready(f)
    vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
    const send = () => request(app).post('/api/agent/runs').set(headers).set('X-Chevoink-Agent-Execution', '1;device=unavailable')
      .send({ novelId: f.novelId, sessionId: f.sessionId, prompt, mode: 'build', modelTier: 'speed', clientRequestId: randomUUID() })
    const free = await send()
    expect(free.status).toBe(409)
    expect(free.body.error.code).toBe('DEVICE_EXECUTION_UNAVAILABLE')
    const owner = { userId: f.userId }
    expect(await prisma.agentRun.count({ where: owner })).toBe(1)
    expect(await prisma.agentTaskRoot.count({ where: owner })).toBe(1)
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { ...owner, dailyAllowanceMilli: 100000, membershipPlan: 'pro69',
      subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000),
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const pro = await send()
    expect(pro.status).toBe(200)
    expect(pro.body.data.executionLocation).toBe('cloud')
    expect(await prisma.agentRun.count({ where: owner })).toBe(2)
    expect(fetch).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it('rejects a stale background tab after the login cookie switches devices', () => fixture(async f => {
    const headers = await ready(f)
    const selected = { ...headers, 'X-Chevoink-Device': 'previous-device' }
    const scope = { novelId: f.novelId, sessionId: f.sessionId, mode: 'build' as const }
    const { runId } = await startLoopRun(f.userId, { ...scope, prompt, modelTier: 'speed' },
      { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const listing = await request(app).get(base).set(selected)
    expect(listing.status).toBe(401)
    expect(listing.body.data).toBeUndefined()
    const claim = await request(app).post(base + '/' + runId + '/claim').set(selected).send({ claimId: randomUUID() })
    expect(claim.status).toBe(401)
    expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId } })).toMatchObject({ epoch: 0n, ownerId: null })
    expect((await request(app).get(base).set(headers)).body.data.runs).toEqual([runId])
    expect(fetch).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each(['stop', 'delete'])('honors author %s between device claim and the first frame', action => fixture(async f => {
    const headers = await ready(f)
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt },
      { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const { taskRootId } = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
    const initialize = state.initializeExecutionState
    const intercepted = vi.spyOn(state, 'initializeExecutionState').mockImplementationOnce(async (owner, input) => {
      if (action === 'stop') await stopLoopRun(f.userId, runId)
      else await deleteAgentSessionData(f.userId, f.sessionId)
      return initialize(owner, input)
    })
    const claim = () => request(app).post(base + '/' + runId + '/claim').set(headers).send({ claimId: randomUUID() })
    const first = await claim()
    expect(intercepted).toHaveBeenCalledOnce()
    expect(first.body.success).toBe(false)
    expect((await claim()).body.success).toBe(false)
    expect((await request(app).get(base).set(headers)).body.data.runs).toEqual([])
    const run = await prisma.agentRun.findUnique({ where: { id: runId } })
    if (action === 'stop') expect(run?.status).toBe('paused')
    else expect(run).toBeNull()
    expect(await prisma.agentExecutionFrame.count({ where: { taskRootId: taskRootId! } })).toBe(0)
    expect(await prisma.agentProviderAttempt.count({ where: { runId } })).toBe(0)
    expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId, kind: 'usage' } })).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each(['missing', 'construction', 'script', 'old module', 'lost claim', 'live inputs'])(
    'recovers the original root once through HTTP and the shared device driver after %s', scenario => fixture(async f => {
      const headers = await ready(f)
      const scope = { novelId: f.novelId, sessionId: f.sessionId, mode: 'build' as const }
      const { runId } = await startLoopRun(f.userId, { ...scope, prompt, modelTier: 'speed' },
        { humanOrigin: 'http', clientPlacementProtocol: 1 })
      const admission = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, include: { taskRoot: true, executionLease: true } })
      expect(admission).toMatchObject({ status: 'queued', startedAt: null, taskRoot: { executionLocation: 'device' },
        executionLease: { enabled: true, epoch: 0n, ownerId: null } })
      const taskRootId = admission.taskRoot!.id
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId, type: 'execution.bootstrap.admitted' } })).toBe(1)
      expect(await prisma.agentExecutionFrame.count({ where: { taskRootId } })).toBe(0)
      expect(await prisma.agentProviderAttempt.count({ where: { runId } })).toBe(0)
      expect(await prisma.agentOperation.count({ where: { taskRootId } })).toBe(0)
      expect(fetch).not.toHaveBeenCalled()
      const live = scenario === 'live inputs'
      // Both pending messages share a short reply phase, followed by the
      // original analysis with the updated directions and original pricing.
      const turns = live ? ['好，我只看最关键的一处，不改正文。', answer] : [answer]
      if (live) {
        for (const [i, text] of followups.entries()) {
          const id = randomUUID()
          const send = () => enqueueRequest(f.userId, id, { ...scope, prompt: text, modelTier: i ? 'standard' : 'speed' }, 'http', runId)
          const first = await send()
          expect(first.targetRunId).toBe(runId)
          expect(await send()).toEqual(first)
        }
      }

      // Only replace the browser transport and the supplier. Discovery, device
      // authentication, placement, claims, effects, settlement and delivery are real.
      const requests: string[] = []
      const supplier: string[] = []
      const failures: string[] = []
      let claims = 0
      vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
        if (String(path).startsWith('https://provider.invalid/')) {
          supplier.push(String(init.body))
          const payload = { choices: [{ delta: { content: turns[supplier.length - 1] ?? 'Unexpected dispatch' }, finish_reason: 'stop' }], usage: { prompt_tokens: 35, completion_tokens: 10 } }
          return new Response('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (!path.startsWith(base)) throw new Error('Unexpected external fetch')
        requests.push(path)
        const http = init.method === 'POST' ? request(app).post(path) : request(app).get(path)
        http.set(init.headers as Record<string, string>)
        if (init.body) http.send(JSON.parse(String(init.body)))
        const reply = await http
        if (reply.status !== 200) failures.push([reply.status, reply.body.error?.code].join(' '))
        if (path.endsWith('/claim') && reply.status === 200) {
          claims++
          if (scenario === 'lost claim' && claims === 1) throw new TypeError('Dropped after commit')
        }
        return new Response(reply.text, { status: reply.status })
      })
      const events: DeviceObservation['event'][] = []
      const worker = { terminate: vi.fn(), postMessage: vi.fn() } as unknown as Worker
      vi.stubGlobal('Worker', scenario === 'missing' ? undefined : class {})
      const host = createDeviceHost({ base, headers, pending: new Set(), status: () => {}, observe: value => events.push(value.event),
        makeWorker: () => {
          if (scenario === 'construction') throw new Error('Blocked')
          return worker
        } })
      try {
        if (scenario === 'old module') worker.onmessage!(new MessageEvent('message', { data: { type: 'boot', protocol: 1 } }))
        else if (scenario !== 'missing' && scenario !== 'construction') worker.onerror!(new Event('error') as ErrorEvent)
        expect(await host.ready()).toBe(true)
        expect(requests[0]).toBe(base)
        if (scenario === 'lost claim') {
          await vi.waitFor(() => expect(events).toContain('claim'), { timeout: 8_000 })
          expect(supplier).toHaveLength(0)
          expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId } })).toMatchObject({ epoch: 1n, enabled: true })
          await prisma.agentRunLease.update({ where: { runId }, data: { expiresAt: new Date(0) } })
        }
        for (let i = 0; i < 8; i++) host.wake()
        await vi.waitFor(() => {
          expect(failures).toEqual([])
          expect(events).toContain('released')
        }, { timeout: 15_000 })
        expect(events.filter(event => event === 'acquired')).toHaveLength(1)
      } finally { host.close() }
      expect(claims).toBe(scenario === 'lost claim' ? 2 : 1)
      expect(supplier).toHaveLength(turns.length)
      if (live) {
        expect(supplier[0]).toContain('作者在任务进行中发来了补充')
        expect(supplier[1]).toContain(turns[0])
        expect(supplier[1]).toContain('刚才的插话已回应')
      }
      const completed = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
      expect(completed).toMatchObject({ status: 'completed', taskRootId, modelTier: 'speed',
        modelPriceSnapshot: admission.modelPriceSnapshot, startedAt: expect.any(Date) })
      expect(await prisma.agentRun.count({ where: { taskRootId } })).toBe(1)
      const frames = await prisma.agentExecutionFrame.findMany({ where: { taskRootId }, orderBy: { revision: 'asc' } })
      expect(frames.length).toBeGreaterThan(1)
      for (let i = 1; i < frames.length; i++) expect(frames[i].previousHash).toBe(frames[i - 1].snapshotHash)
      const attempts = await prisma.agentProviderAttempt.findMany({ where: { runId }, include: { usageReceipt: true } })
      expect(attempts).toHaveLength(turns.length)
      expect(new Set(attempts.map(attempt => attempt.requestHash)).size).toBe(turns.length)
      const charges = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId, kind: 'usage' } })
      expect(charges).toHaveLength(turns.length)
      for (const attempt of attempts) {
        expect(attempt).toMatchObject({ status: 'succeeded', ownerEpoch: BigInt(claims), model: 'fixture',
          usageReceipt: { settlementStatus: 'settled', promptTokens: 35, completionTokens: 10 } })
        expect(charges).toContainEqual(expect.objectContaining({
          idempotencyKey: 'operation:' + attempt.operationId, requestTokens: 35, responseTokens: 10,
        }))
      }
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId, type: 'credit.settled' } })).toBe(turns.length)
      const operations = await prisma.agentOperation.findMany({ where: { taskRootId }, select: { action: true, kind: true } })
      expect(operations.filter(op => op.kind === 'provider')).toEqual(turns.map(() => ({ kind: 'provider', action: 'workspaceAgent' })))
      expect(operations.filter(op => op.kind === 'tool')).toEqual([])
      const messages = await prisma.agentMessage.findMany({ where: { runId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
      const prompts = live ? [prompt, ...followups] : [prompt]
      expect(messages.filter(row => row.role === 'user').map(row => row.parts)).toEqual(prompts.map(text => [{ type: 'text', text }]))
      for (const content of turns) expect(JSON.stringify(messages.filter(row => row.role === 'assistant')).split(content)).toHaveLength(2)
      const indices = prompts.map(text => supplier[0].indexOf(text))
      expect(indices.every((i, j) => i >= 0 && (!j || i > indices[j - 1]))).toBe(true)
      if (live) expect(await prisma.agentQueuedRequest.count({ where: { sessionId: f.sessionId, status: 'in_run_consumed' } })).toBe(2)
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)
})
