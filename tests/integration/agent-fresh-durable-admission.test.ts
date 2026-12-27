import { chooseNewExecutionPlacement } from '../../api/lib/agent/execution-placement.js'
import { chooseDeviceToolWindow } from '../../shared/contracts/agent-device-tool-window.js'
import { nextDeviceEffect } from '../../shared/contracts/agent-device-effect.js'
import { acquireDeviceRunLease, releaseRunLease, withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { readDeviceModelToolWork } from '../../api/lib/agent/runtime-device-tool-window.js'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import request from 'supertest'
import app from '../../api/app.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import { actOnQueuedRequest } from '../../api/lib/agent/request-queue.js'
import { agentExecutionProtocolHeader, readHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import type { Response as ExpressResponse } from 'express'
vi.mock('../../api/lib/agent/loop.js', () => ({ executeAgentRun: vi.fn(async () => {}) }))
vi.mock('../../api/lib/agent/runtime-bootstrap.js', async importOriginal => ({ ...await importOriginal<typeof import('../../api/lib/agent/runtime-bootstrap.js')>(), dispatchFreshDurableRun: vi.fn(async () => {}) }))
import { prisma, DataAccessError } from '../../api/lib/prisma.js'
import * as credits from '../../api/lib/credits.js'
import * as localTransport from '../../api/lib/local-model-transport.js'
import { LocalModelTransportError } from '../../api/lib/local-model-broker.js'
import { encryptSecret } from '../../api/lib/secret-box.js'
import { getAgentDefinition } from '../../api/lib/agent/agents.js'
import * as context from '../../api/lib/agent/context.js'
import * as flags from '../../api/lib/agent2-feature-flags.js'
import * as modelRecovery from '../../api/lib/agent/runtime-model-recovery.js'
import * as executor from '../../api/lib/agent/runtime-executor.js'
import * as prices from '../../api/lib/billing/resolve-token-price.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { executeAgentRun } from '../../api/lib/agent/loop.js'
import { startLoopRun, initializePersistedLoopRun, continueLoopRun, stopLoopRun, recoverDurableLoopRuns } from '../../api/lib/agent/run-service.js'
import * as runService from '../../api/lib/agent/run-service.js'
import * as appReleases from '../../api/lib/app-releases.js'
import * as lifecycle from '../../api/lib/model-lifecycle.js'
import { runDueAgentSchedules, updateAgentSchedule } from '../../api/lib/agent/productivity.js'
import { scheduleTriggerKey } from '../../api/lib/agent/runtime-schedule-source.js'
import { withConnectionOwner } from '../../api/lib/agent/connection-owner.js'
import { dispatchFreshDurableRun, pauseFreshBootstrap, readFreshBootstrapAdmission } from '../../api/lib/agent/runtime-bootstrap.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { novelPlanHash } from '../../api/lib/agent/novel-plan-contract.js'
import * as executionState from '../../api/lib/agent/runtime-state.js'
import { loadDurableEvents, isDurablePauseResumed, publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { listLoopSessionMessages } from '../../api/lib/agent/session-messages.js'
import { taskSpecSchema } from '../../shared/contracts/task-spec-contracts.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'
import { streamDurableRun } from '../../api/lib/agent/runtime-stream.js'
import type { AgentStreamEvent } from '../../shared/contracts/index.js'
import { env } from '../../api/config/env.js'
import { createAgentGoal, actOnAgentGoal, readAgentGoal } from '../../api/lib/agent/goal-service.js'
import { superviseAgentGoal } from '../../api/lib/agent/goal-supervisor.js'
import { createDurableTestLifecycle, DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS, type DurableTestLifecycle } from '../support/durable-test-lifecycle.js'
import { startDurableTestCpuProfile } from '../support/durable-test-cpu.js'

const realBootstrap = await vi.importActual<typeof import('../../api/lib/agent/runtime-bootstrap.js')>('../../api/lib/agent/runtime-bootstrap.js')
const originalRollout = env.agentDurableRolloutUserIds
const originalGoalEnabled = env.agentGoalEnabled
class StreamResponse extends EventEmitter {
  writableEnded = false
  destroyed = false
  chunks: string[] = []
  writeHead = vi.fn()
  flushHeaders = vi.fn()
  write(chunk: string) { this.chunks.push(chunk); return true }
  end() { this.writableEnded = true }
  destroy() { this.destroyed = true }
}
afterEach(() => {
  env.agentDurableRolloutUserIds = originalRollout; env.agentGoalEnabled = originalGoalEnabled
  vi.mocked(dispatchFreshDurableRun).mockReset().mockResolvedValue(undefined)
  vi.clearAllMocks(); vi.restoreAllMocks()
})

async function ready(f: { userId: string; runId: string; rootId: string }, reviewEffort: 'none' | 'low' = 'none') {
  env.agentDurableRolloutUserIds = [f.userId]
  await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'completed' } })
  await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { status: 'completed' } })
  vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined)
  vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
    baseUrl: 'https://provider.invalid/v1', apiKey: 'synthetic-only', reasoningEffort: 'high', reasoningEfforts: [reviewEffort, 'high'],
    reasoningParameterMode: 'native', thinkingEnabled: false, visionEnabled: false, contextWindowTokens: null })
  const features = flags.resolveAgent2FeatureFlags(f.userId)
  vi.spyOn(flags, 'resolveAgent2FeatureFlags').mockReturnValue({ ...features, storyCompiler: true, humanityQuality: true })
  vi.spyOn(context, 'assembleContext').mockImplementation(async input => ({ messages: [{ role: 'system', content: '合成原始任务边界' }, { role: 'user', content: input.prompt }],
    skillRoute: null, availableSkillVersions: [], timings: {} }))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No supplier is allowed in this bootstrap matrix') }))
}

const unknownUsage = (userId: string, novelId: string, runId: string) => prisma.aiUsageLog.create({ data: {
  userId, novelId, agentRunId: runId, targetType: 'agentRun', targetId: runId, providerType: 'text', providerMode: 'platform',
  modelName: 'fixture', action: 'agent', modelTier: 'speed', billingStatus: 'pending_usage', usageSource: 'unknown', durationMs: 1,
} })

/** CI exposes failure annotations without requiring restricted raw logs.
 * Observe the actual adapter calls; do not substitute an execution outcome. */
function observeBootstrapFailures(lifecycle?: DurableTestLifecycle) {
  const failures: Array<{ stage: string; message: string; code?: string }> = []
  const record = (stage: string, error: unknown) => failures.push({ stage, message: error instanceof Error ? error.message : String(error),
    ...(error instanceof DataAccessError ? { code: error.code } : {}) })
  const initialize = runService.initializePersistedLoopRun, execute = runService.executePersistedLoopRun
  vi.spyOn(runService, 'initializePersistedLoopRun').mockImplementation(async (...args) => {
    try { return await (lifecycle ? lifecycle.phase('runtime.seed', () => initialize(...args)) : initialize(...args)) } catch (error) { record('initialize', error); throw error }
  })
  vi.spyOn(runService, 'executePersistedLoopRun').mockImplementation(async (...args) => {
    try { return await (lifecycle ? lifecycle.phase('step', () => execute(...args)) : execute(...args)) } catch (error) { record('execute', error); throw error }
  })
  return failures
}

async function bootstrapDiagnostic(runId: string, failures: ReturnType<typeof observeBootstrapFailures>) {
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true, errorMessage: true, taskRootId: true } })
  const frame = run.taskRootId ? await prisma.agentExecutionFrame.findFirst({ where: { taskRootId: run.taskRootId }, orderBy: { revision: 'desc' }, select: { snapshot: true } }) : null
  const snapshot = frame?.snapshot && typeof frame.snapshot === 'object' && !Array.isArray(frame.snapshot) ? frame.snapshot : null
  const operations = run.taskRootId ? await prisma.agentOperation.findMany({ where: { taskRootId: run.taskRootId },
    select: { kind: true, action: true, status: true, effectReceipt: { select: { result: true } } }, orderBy: { createdAt: 'asc' } }) : []
  const bootstrapPause = await prisma.agentExecutionOutbox.findFirst({ where: { runId, type: 'execution.bootstrap.paused' },
    orderBy: { sequence: 'desc' }, select: { payload: true } })
  return JSON.stringify({ ...run, failures, bootstrapPause: bootstrapPause?.payload, phase: snapshot?.phase, pendingOperationId: snapshot?.pendingOperationId,
    operations: operations.map(item => ({ kind: item.kind, action: item.action, status: item.status,
      result: (JSON.stringify(item.effectReceipt?.result) ?? '').slice(0, 600) })) })
}

describe.runIf(available)('fresh native admission and unstarted bootstrap', () => {
  it('names a default window from the first author prompt before device dispatch', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const session = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '未命名作品 写作会话' } })
    const result = await startLoopRun(f.userId, { sessionId: session.id, novelId: f.novelId, mode: 'build',
      prompt: '先帮我设计一下封面并且应用。' }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    expect(result.sessionTitle).toBe('设计并应用封面')
    expect((await prisma.agentSession.findUniqueOrThrow({ where: { id: session.id } })).title).toBe(result.sessionTitle)
  }))

  it('admits a fresh Free device task from the verified capability even outside the historical durable rollout', () => fixture(async f => {
    await ready(f)
    env.agentDurableRolloutUserIds = []
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const admitted = await startLoopRun(f.userId, {
      sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好',
    }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    expect(admitted).toMatchObject({ observerIndependent: true, status: 'queued' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId }, include: { taskRoot: true } })
    expect(run.taskRoot).toMatchObject({ executionLocation: 'device', placementProtocolVersion: 1 })
    expect(await prisma.agentExecutionOutbox.findUnique({ where: { eventKey: 'bootstrap:' + run.taskRootId } })).not.toBeNull()
    expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
    expect(executeAgentRun).not.toHaveBeenCalled()
  }))


  it.each([['free', undefined, true, null], ['pro69', undefined, true, null],
    ['pro69', '2', true, null], ['pro69', '1', false, null], ['free', '1', true, 'device'],
    ['pro69', '1', true, 'cloud']] as const)(
    'keeps %s HTTP compatibility with header %s and test qualification %s', (plan, protocol, qualified, location) => fixture(async f => {
      await ready(f)
      env.agentDurableRolloutUserIds = []
      await prisma.user.update({ where: { id: f.userId }, data: { phoneVerifiedAt: new Date() } })
      vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(qualified)
      vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(qualified)
      const window = credits.getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
        periodStartedAt: window.startedAt, periodEndsAt: window.endsAt, membershipPlan: plan,
        subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000) } })
      const post = request(app).post('/api/agent/runs').set('Cookie', 'chevoink_session=' + buildSessionTokens(f.userId, 0).accessToken)
      if (protocol) post.set(agentExecutionProtocolHeader, protocol)
      const result = await post.send({ sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好' })
      expect(result.status).toBe(200)
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: result.body.data.runId }, include: { taskRoot: true } })
      if (location) {
        expect(run.taskRoot).toMatchObject({ executionLocation: location, placementProtocolVersion: 1 })
        expect(result.body.data).toMatchObject({ observerIndependent: true })
      } else {
        expect(run.taskRoot).toBeNull()
        expect(result.body.data.observerIndependent).toBeUndefined()
      }
      expect(fetch).not.toHaveBeenCalled()
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each([['free', 'pro69', 6900], ['plus', 'ultra', 49900]] as const)(
    'updates %s admission and activity after upgrade to %s while preserving the old device task',
    (before, after, amountFen) => fixture(async f => {
      await ready(f)
      vi.mocked(credits.assertCreditAccess).mockRestore()
      vi.mocked(credits.getModelTierRuntime).mockRestore()
      vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
      vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
      await prisma.user.update({ where: { id: f.userId }, data: { phoneVerifiedAt: new Date() } })
      const policy = await prisma.creditSystemSetting.findUniqueOrThrow({ where: { id: 'global' } })
      await prisma.creditSystemSetting.update({ where: { id: 'global' }, data: { formalMembershipAt: new Date(0) } })
      const oldTier = 'builtin_' + randomUUID().replaceAll('-', '').slice(0, 16) as const
      const newTier = 'builtin_' + randomUUID().replaceAll('-', '').slice(0, 16) as const
      const rule = { name: '套餐时段', enabled: true, startDate: null, endDate: null, weekdays: [0, 1, 2, 3, 4, 5, 6],
        allDay: true, startTime: '00:00', endTime: '00:00', multiplierBps: 5000 }
      try {
        for (const [tier, allowed, discounted] of [[oldTier, before, before], [newTier, after, after]] as const) {
          await prisma.aiModelConfig.create({ data: { key: tier, tier, provider: 'openai-compatible',
            displayName: tier, modelName: tier, baseUrl: 'https://provider.invalid/v1', apiKeyCiphertext: encryptSecret('synthetic-only'),
            metadata: { allowedPlans: [allowed], publicFeatures: ['后台自定义标签'], reasoningEfforts: ['low'], defaultReasoningEffort: 'low',
              activities: { revision: 1, timezone: 'UTC', rules: [{ ...rule, id: tier, allowedPlans: [discounted] }] } } } })
        }
        await credits.ensureCreditAccount(f.userId)
        const expires = new Date(Date.now() + 7 * 86400_000)
        if (before === 'plus') await prisma.creditAccount.update({ where: { userId: f.userId }, data: {
          membershipPlan: 'plus', subscriptionStartedAt: new Date(Date.now() - 86400_000), subscriptionEndsAt: expires } })
        const nextSession = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '升级后任务' } })
        const cookie = 'chevoink_session=' + buildSessionTokens(f.userId, 0).accessToken
        const summary = async () => (await request(app).get('/api/credits/summary').set('Cookie', cookie).expect(200)).body.data
        const start = (sessionId: string, modelTier: string) => request(app).post('/api/agent/runs')
          .set('Cookie', cookie).set(agentExecutionProtocolHeader, '1')
          .send({ sessionId, novelId: f.novelId, mode: 'build', prompt: '你好', modelTier, reasoningEffort: 'low', modelSelectionExplicit: true })
        expect((await summary()).models).toEqual(expect.arrayContaining([
          expect.objectContaining({ tier: newTier, available: false, membershipOnly: true, planRestricted: true, multiplier: 1, publicFeatures: ['后台自定义标签'] }),
          expect.objectContaining({ tier: oldTier, available: true, multiplier: 0.5 }),
        ]))
        expect((await start(nextSession.id, newTier).expect(403)).body.error.code).toBe('MODEL_PLAN_REQUIRED')
        const oldRun = (await start(f.sessionId, oldTier).expect(200)).body.data
        expect(oldRun).toMatchObject({ status: 'queued', executionLocation: 'device' })
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: oldRun.runId } })).toMatchObject({ modelTier: oldTier, modelPriceSnapshot: { multiplierBps: 5000 } })
        await stopLoopRun(f.userId, oldRun.runId)

        const { applyVerifiedMembershipPurchase } = await import('../../api/lib/membership-purchases.js')
        const paidAt = new Date()
        await applyVerifiedMembershipPurchase({ kind: 'subscription', userId: f.userId, id: randomUUID(),
          amountFen, paidAt, plan: after, channel: 'wechat',
          ...(before === 'plus' ? { upgradeQuote: { from: 'plus', endsAt: expires, amountFen } } : {}) }, paidAt)
        const newRun = (await start(nextSession.id, newTier).expect(200)).body.data
        expect(newRun).toMatchObject({ executionLocation: 'cloud', observerIndependent: true })
        const afterUpgrade = await summary()
        expect(afterUpgrade.plan).toBe(after)
        expect(afterUpgrade.models).toEqual(expect.arrayContaining([
          expect.objectContaining({ tier: newTier, available: true, multiplier: 0.5 }),
          expect.objectContaining({ tier: oldTier, available: false, planRestricted: true, multiplier: 1 }),
        ]))
        const newStored = await prisma.agentRun.findUniqueOrThrow({ where: { id: newRun.runId }, include: { taskRoot: true } })
        expect(newStored).toMatchObject({ modelTier: newTier, modelPriceSnapshot: { multiplierBps: 5000 }, taskRoot: { executionLocation: 'cloud' } })
        const continued = await continueLoopRun(f.userId, oldRun.runId, { modelTier: newTier, reasoningEffort: 'low' })
        expect(continued).toMatchObject({ runId: oldRun.runId, executionLocation: 'device' })
        const deviceId = randomUUID()
        await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion: 0,
          deviceName: 'Synthetic upgrade', expiresAt: new Date(Date.now() + 3600_000) } })
        const lease = await acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion: 0 }, { runId: continued.runId, claimId: randomUUID() })
        try {
          await runService.activatePersistedDeviceRun(lease)
          const state = await loadExecutionState(f.userId, continued.runId)
          expect(state.configuration.model).toMatchObject({ tier: oldTier, tokenPrice: { multiplierBps: 5000 } })
          const supplier = vi.fn(async (_url: string, init?: RequestInit) => {
            expect(JSON.parse(String(init?.body)).model).toBe(oldTier)
            const frame = { choices: [{ delta: { content: '旧任务原模型已继续。' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 20, completion_tokens: 5 } }
            return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } })
          })
          vi.stubGlobal('fetch', supplier)
          const signal = new AbortController().signal
          for (let step = 0; step < 8 && !supplier.mock.calls.length; step++) {
            const cursor = await readDeviceEffectCursor(lease)
            const work = cursor.turn.modelToolWork ? await readDeviceModelToolWork(lease, cursor) : null
            await executor.advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal, undefined,
              work ? chooseDeviceToolWindow(work) : undefined)
          }
          expect(supplier).toHaveBeenCalledOnce()
        } finally { await releaseRunLease(lease) }
      } finally {
        const model = { key: { in: [oldTier, newTier] } }
        await prisma.$transaction([
          prisma.aiModelConfigVersion.deleteMany({ where: { model } }),
          prisma.aiModelConfig.deleteMany({ where: model }),
        ])
        await prisma.creditSystemSetting.update({ where: { id: 'global' }, data: { formalMembershipAt: policy.formalMembershipAt } })
      }
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each([{ oldProtocol: true }, { oldProtocol: false }])(
    'uses the original queued compatibility after an edit and repeated send ($oldProtocol)', ({ oldProtocol }) => fixture(async f => {
      await ready(f)
      env.agentDurableRolloutUserIds = []
      await prisma.user.update({ where: { id: f.userId }, data: { phoneVerifiedAt: new Date() } })
      vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
      const id = randomUUID()
      const cookie = 'chevoink_session=' + buildSessionTokens(f.userId, 0).accessToken
      const input = { sessionId: f.sessionId, novelId: f.novelId, mode: 'build' as const, prompt: '你好' }
      const enqueue = (newClient: boolean) => {
        const post = request(app).post('/api/agent/queue').set('Cookie', cookie)
        if (newClient) post.set(agentExecutionProtocolHeader, '1')
        return post.send({ id, input })
      }
      expect((await enqueue(!oldProtocol)).status).toBe(200)
      expect((await enqueue(oldProtocol)).status).toBe(200)
      const original = await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
      expect(readHumanAdmission(original.payload)?.grant.clientPlacementProtocol).toBe(oldProtocol ? undefined : 1)
      const prompt = '先给出本章计划，等我确认后再写'
      await actOnQueuedRequest(f.userId, f.sessionId, id, 'edit', original.revision, prompt)
      const edited = await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
      expect(readHumanAdmission(edited.payload)?.grant.clientPlacementProtocol).toBe(oldProtocol ? undefined : 1)
      const result = await startLoopRun(f.userId, { ...input, prompt }, { humanOrigin: 'http',
        ...(oldProtocol ? { clientPlacementProtocol: 1 } : {}), queuedRequest: { id, revision: edited.revision } })
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: result.runId }, include: { taskRoot: true } })
      if (oldProtocol) expect(run.taskRoot).toBeNull()
      else expect(run.taskRoot).toMatchObject({ executionLocation: 'device', placementProtocolVersion: 1,
        specSnapshot: { scope: { writingConfirmationPlan: 1, authorEffects: { manuscript: false } } } })
      expect(fetch).not.toHaveBeenCalled()
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each([['old existing window', false, false], ['new existing window', true, false], ['new window', true, true]] as const)(
    'freezes the initial HTTP client protocol for a goal in %s', (_label, compatible, newWindow) => fixture(async f => {
      await ready(f)
      env.agentDurableRolloutUserIds = []
      env.agentGoalEnabled = true
      await prisma.user.update({ where: { id: f.userId }, data: { phoneVerifiedAt: new Date() } })
      vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
      const assignment = vi.spyOn(appReleases, 'readWritingWorkflowCapabilities')
        .mockResolvedValue({ chapterReviewWorkflow: true, sequentialWriting: true, agentReviewReadback: true })
      const endpoint = newWindow ? '/api/agent/goals' : '/api/agent/sessions/' + f.sessionId + '/goals'
      const cookie = 'chevoink_session=' + buildSessionTokens(f.userId, 0).accessToken
      const body = { requestId: randomUUID(), objective: '请核对作品设置。', options: { mode: 'build' },
        ...(newWindow ? { novelId: f.novelId } : {}) }
      const create = (newClient: boolean) => {
        const post = request(app).post(endpoint).set('Cookie', cookie)
        if (newClient) post.set(agentExecutionProtocolHeader, '1')
        return post.send(body)
      }
      const result = await create(compatible)
      expect(result.status).toBe(200)
      const { id, sessionId } = result.body.data
      assignment.mockResolvedValue({ chapterReviewWorkflow: false, sequentialWriting: false, agentReviewReadback: false })
      const retry = await create(!compatible)
      expect(retry.status).toBe(200)
      expect(retry.body.data.id).toBe(id)
      const original = await prisma.agentGoalRevision.findUniqueOrThrow({ where: { goalId_revision: { goalId: id, revision: 1 } } })
      if (compatible) expect(original.request).toMatchObject({ nativeAdmission: { version: 3, placementProtocolVersion: 1, agentReviewReadback: 1 } })
      else expect(original.request).not.toHaveProperty('nativeAdmission')
      await superviseAgentGoal(f.userId, sessionId, id)
      const target = await prisma.agentGoal.findUniqueOrThrow({ where: { id } })
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: target.currentRunId! }, include: { taskRoot: true } })
      if (compatible) {
        expect(run.taskRoot).toMatchObject({ executionLocation: 'device', placementProtocolVersion: 1 })
        expect(taskSpecSchema.parse(run.taskSpec).scope.agentReviewReadback).toBe(1)
      } else expect(run.taskRoot).toBeNull()
      expect(fetch).not.toHaveBeenCalled()
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each([undefined, 1] as const)('keeps author-confirmation planning local with a durable manuscript fence (writing protocol %s)', agentWritingProtocol => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    const deviceId = 'confirmation-' + randomUUID()
    await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
      deviceName: 'Synthetic confirmation test', expiresAt: new Date(Date.now() + 3600_000) } })
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId,
      mode: 'build', prompt: '先给出本章计划，等我确认后再写', agentWritingProtocol,
    }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const root = await prisma.agentTaskRoot.findFirstOrThrow({ where: { runs: { some: { id: runId } } } })
    expect(root.executionLocation).toBe('device')
    const lease = await acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId, claimId: randomUUID() })
    try {
      await runService.activatePersistedDeviceRun(lease)
      const state = await loadExecutionState(f.userId, runId)
      const task = taskSpecSchema.parse(state.originalSpec)
      expect(task).toMatchObject({ intent: 'plan', writingPacing: 'proposal_only',
        scope: { writingConfirmationPlan: 1, authorEffects: { manuscript: false } } })
      expect(task.scope.writing).toBeUndefined()
      const names = state.configuration.tools.map(tool => tool.function.name)
      expect(names).toEqual(expect.arrayContaining(['chapter_read', 'plan_save', 'ask_user']))
      for (const denied of ['chapter_write', 'chapter_edit_range', 'chapter_create', 'task_spawn', 'task_scope_bind']) {
        expect(names).not.toContain(denied)
      }

      const { readEffectiveNativeTooling } = await import('../../api/lib/agent/native-tool-policy.js')
      for (const contentWrite of ['deny', 'allow']) {
        await prisma.agentSession.update({ where: { id: f.sessionId }, data: { toolPolicy: { contentWrite } } })
        const effective = await withRunLease(lease, tx => readEffectiveNativeTooling(tx, lease, state.configuration, task))
        expect(effective.toolAuthority.some(grant => grant.name === 'chapter_write')).toBe(false)
        expect(effective.toolAuthority.some(grant => grant.name === 'plan_save')).toBe(contentWrite === 'allow')
      }

      const before = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      const supplier = vi.fn(async () => {
        const call = { index: 0, id: 'unapproved-write', type: 'function', function: {
          name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '不应保存。' }),
        } }
        const payload = { choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 25, completion_tokens: 8 } }
        return new Response('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } })
      })
      vi.stubGlobal('fetch', supplier)
      const signal = new AbortController().signal
      for (let step = 0; step < 8 && !supplier.mock.calls.length; step++) {
        const cursor = await readDeviceEffectCursor(lease)
        const work = cursor.turn.modelToolWork ? await readDeviceModelToolWork(lease, cursor) : null
        await executor.advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal, undefined,
          work ? chooseDeviceToolWindow(work) : undefined)
      }
      expect(supplier).toHaveBeenCalledOnce()
      const { executeDurableToolStep } = await import('../../api/lib/agent/runtime-tool-step.js')
      expect(await executeDurableToolStep(lease, signal, 'unapproved-write')).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(before)
    } finally { await releaseRunLease(lease) }
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it('keeps all three owned document handles and their reader visible even without projected chat history', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    const deviceId = 'file-window-' + randomUUID()
    await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
      deviceName: 'file window test', expiresAt: new Date(Date.now() + 3600_000) } })
    const { storeAgentAttachment, resolveManagedAttachmentPath } = await import('../../api/lib/agent-attachment-storage.js')
    const { docx, paragraph } = await import('../unit/novel-import-parser.fixtures.js')
    const { unlink } = await import('node:fs/promises')
    const attachments = []
    for (let index = 0; index < 3; index++) {
      const dataUrl = 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' + docx(paragraph('synthetic-document-' + index)).toString('base64')
      const file = await storeAgentAttachment({ userId: f.userId, kind: 'file', name: 'fixture-' + index + '.docx', dataUrl })
      attachments.push(file)
      onTestFinished(() => unlink(resolveManagedAttachmentPath(file.url)!))
    }
    const requests: Array<{ tools: Array<{ function: { name: string } }>; messages: unknown[] }> = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '已了解文件。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 5 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }))
    async function dispatch(prompt: string, files?: typeof attachments) {
      const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt,
        attachments: files }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
      const lease = await acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId: admitted.runId, claimId: randomUUID() })
      try {
        await runService.activatePersistedDeviceRun(lease)
        const cursor = await readDeviceEffectCursor(lease)
        const work = await readDeviceModelToolWork(lease, cursor)
        if (!work) throw Error('Expected normal bounded device catalog')
        expect(work.requested).toContain('read_file')
        expect(chooseDeviceToolWindow({ ...work, requested: work.requested.filter(name => name !== 'read_file') }).names).not.toContain('read_file')
        const before = requests.length
        for (let step = 0; step < 8 && requests.length === before; step++) {
          const cursor = await readDeviceEffectCursor(lease)
          const current = await readDeviceModelToolWork(lease, cursor)
          await executor.advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), new AbortController().signal, undefined,
            current ? chooseDeviceToolWindow(current) : undefined)
        }
        expect(requests.length).toBe(before + 1)
        const actual = requests.at(-1)!
        expect(actual.tools.map(tool => tool.function.name)).toContain('read_file')
        for (const file of attachments) expect(JSON.stringify(actual.messages)).toContain(file.url)
      } finally { await releaseRunLease(lease) }
      await prisma.agentRun.update({ where: { id: admitted.runId }, data: { status: 'completed' } })
      await prisma.agentTaskRoot.update({ where: { id: lease.taskRootId }, data: { status: 'completed' } })
      return admitted.runId
    }
    const originalRunId = await dispatch('你好', attachments)
    // The fixture intentionally assembles only the new author prompt: the old
    // conversation (including all initial attachment parts) is absent from
    // model history, as after a compacted history boundary.
    await dispatch('这些文档有哪些？')
    const { readSessionFileReferences } = await import('../../api/lib/agent/session-attachment-inventory.js')
    expect(await readSessionFileReferences(prisma, { ...f, sessionId: randomUUID() })).toEqual([])
    expect(await readSessionFileReferences(prisma, { ...f, userId: randomUUID() })).toEqual([])
    const source = await prisma.agentMessage.findFirstOrThrow({ where: { runId: originalRunId, role: 'user' } })
    // Old source remains discoverable even after the recent metadata limit.
    for (let row = 0; row < 5; row++) {
      await prisma.agentMessage.create({ data: { sessionId: f.sessionId, runId: originalRunId, role: 'user',
        parts: Array.from({ length: 5 }, (_, index) => ({ type: 'attachment', kind: 'file', name: 'newer-' + row + '-' + index + '.docx',
          url: '/api/uploads/agent-attachments/' + f.userId + '/' + randomUUID() + '.docx' })) } })
    }
    // DATABASE now() owns creation time. A slow application clock must not
    // hide committed uploads. An explicit frame boundary remains authoritative.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(source.createdAt.getTime() - 5000))
      const recent = await readSessionFileReferences(prisma, f)
      expect(recent.map(file => file.url)).not.toContain(attachments[0].url)
      expect(recent).toHaveLength(24)
      expect(await readSessionFileReferences(prisma, f, new Date())).toEqual([])
      const pinned = await readSessionFileReferences(prisma, f, source.createdAt)
      expect(pinned.map(file => file.url).sort()).toEqual(attachments.map(file => file.url).sort())
    } finally { vi.useRealTimers() }
    const { readFileTool } = await import('../../api/lib/agent/tools/attachment-tools.js')
    const readContext = { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, runId: f.runId,
      chapterId: f.chapterId, callId: 'fixture-file-read', mode: 'build' as const, creativeFreedom: 'balanced' as const,
      qualityMode: 'premium' as const, emit: () => {}, signal: new AbortController().signal }
    const { sessionMessageReadTool } = await import('../../api/lib/agent/tools/session-history-tools.js')
    const historical = await sessionMessageReadTool.execute(readContext, { messageId: source.id, offset: 0, maxChars: 8000 })
    for (const file of attachments) expect(historical.output).toContain(file.url)
    expect(historical.output).not.toContain('newer-')
    expect((await readFileTool.execute(readContext, { url: '/api/uploads/agent-attachments/invalid/../../bad.docx' })).outcome).toBe('failed')
    for (const [index, file] of attachments.entries()) {
      expect((await readFileTool.execute(readContext, { url: file.url })).output).toContain('synthetic-document-' + index)
    }
    await expect(readFileTool.execute({ ...readContext, userId: randomUUID() }, { url: attachments[0].url })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it('loads a normally authorized tool omitted from the first device model window without changing the original task', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    const deviceId = 'fg1-' + randomUUID()
    await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
      deviceName: 'tool window test', expiresAt: new Date(Date.now() + 3600_000) } })
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好' }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const lease = await acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId: admitted.runId, claimId: randomUUID() })
    await runService.activatePersistedDeviceRun(lease)
    const original = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    expect(original.specSnapshot).toMatchObject({ scope: { capabilityCatalog: { kind: 'full' }, deviceToolWindowProtocol: 1 } })

    const providerRequests: Array<{ tools: Array<{ function: { name: string } }>; messages: unknown[] }> = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
      providerRequests.push(JSON.parse(String(init.body)))
      const lookUp = providerRequests.length === 1
      const reader = { id: 'open-authorized-tool', name: 'execution_context_read',
        arguments: JSON.stringify({ toolNames: lookUp ? '["volume_list"]' : ['structure_outline'] }) }
      const calls = lookUp ? [reader] : [{ id: 'read-volumes', name: 'volume_list', arguments: '{}' }, reader]
      const payload = { choices: [{ delta: { tool_calls: calls.map((call, index) => ({
        index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments },
      })) }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 35, completion_tokens: 10 } }
      return new Response('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }))
    async function plan() {
      const cursor = await readDeviceEffectCursor(lease)
      const work = await readDeviceModelToolWork(lease, cursor)
      if (!work) throw Error('A new device task must expose the effective large tool window')
      return { work, choice: chooseDeviceToolWindow(work) }
    }
    const signal = new AbortController().signal
    async function submitUntilProvider(count: number) {
      for (let step = 0; step < 8; step += 1) {
        const cursor = await readDeviceEffectCursor(lease)
        expect(nextDeviceEffect(cursor.turn)).toEqual({ kind: 'model' })
        const current = await plan()
        expect(await executor.advanceDeviceExecution(lease, { kind: 'model' }, signal, undefined, current.choice)).toBe('progress')
        if (providerRequests.length === count) return current
      }
      throw Error('Model did not run from the confirmed device context')
    }
    const first = await submitUntilProvider(1)
    expect(first.work.tools.some(tool => tool.name === 'volume_list')).toBe(true)
    expect(first.choice.names).not.toContain('volume_list')
    expect(providerRequests[0].tools.map(tool => tool.function.name)).toEqual(first.choice.names)
    expect(JSON.stringify(providerRequests[0].messages)).toContain('toolNames')
    expect(await executor.advanceDeviceExecution(lease, { kind: 'tool', callId: 'open-authorized-tool' }, signal)).toBe('progress')
    const second = await submitUntilProvider(2)
    expect(second.work.requested).toContain('volume_list')
    expect(second.choice.names).toContain('volume_list')
    expect(await executor.advanceDeviceExecution(lease, { kind: 'tool', callId: 'read-volumes' }, signal)).toBe('progress')
    expect(await prisma.agentOperation.findFirst({ where: { taskRootId: lease.taskRootId, action: 'volume_list', status: 'succeeded' } })).not.toBeNull()
    // Provider-local tool IDs can repeat across separate model requests.
    expect(await executor.advanceDeviceExecution(lease, { kind: 'tool', callId: 'open-authorized-tool' }, signal)).toBe('progress')
    const third = await plan()
    expect(third.work.requested).toEqual(['structure_outline', 'volume_list'])
    expect(third.choice.names).toEqual(expect.arrayContaining(['structure_outline', 'volume_list']))
    expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })).inputHash).toBe(original.inputHash)
    expect(providerRequests).toHaveLength(2)
  }), 35_000)

  it('finishes the same device task after deferring a missing chapter bridge and handing it to another device', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    async function createDevice() {
      const id = 'bridge-' + randomUUID()
      await prisma.accountDeviceSession.create({ data: { id, userId: f.userId, tokenVersion, deviceName: 'bridge fixture', expiresAt: new Date(Date.now() + 3600_000) } })
      return { deviceId: id, userId: f.userId, tokenVersion }
    }
    const [a, b] = await Promise.all([createDevice(), createDevice()])
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, mode: 'build', prompt: '你好' },
      { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const firstLease = await acquireDeviceRunLease(a, { runId, claimId: randomUUID() })
    await runService.activatePersistedDeviceRun(firstLease)
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const calls = [[{ id: 'open-bridge', name: 'execution_context_read', arguments: JSON.stringify({ toolNames: ['chapter_bridge_commit', 'chapter_read'] }) }],
      [{ id: 'bridge', name: 'chapter_bridge_commit', arguments: '{}' }, { id: 'chapter', name: 'chapter_read', arguments: JSON.stringify({ chapterId: chapter.id }) }]]
    let supplierCall = 0
    const supplier = vi.fn(async (_url: unknown, init: RequestInit) => {
      const tools = (JSON.parse(String(init.body)).tools ?? []) as Array<{ function: { name: string } }>
      const planned = calls[supplierCall++]
      for (const call of planned ?? []) expect(tools.some(tool => tool.function.name === call.name)).toBe(true)
      const delta = planned ? { tool_calls: planned.map((call, index) => ({ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })) }
        : { content: '已读取合成章节。' }
      const payload = { choices: [{ delta, finish_reason: planned ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 35, completion_tokens: 10 } }
      return new Response('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    })
    vi.stubGlobal('fetch', supplier)
    const signal = new AbortController().signal
    async function step(lease: typeof firstLease) {
      const cursor = await readDeviceEffectCursor(lease)
      const intent = nextDeviceEffect(cursor.turn)
      const work = cursor.turn.modelToolWork ? await readDeviceModelToolWork(lease, cursor) : null
      const state = await executor.advanceDeviceExecution(lease, intent, signal, undefined, work ? chooseDeviceToolWindow(work) : undefined)
      return { intent, state }
    }
    let deferred = false
    for (let index = 0; index < 12 && !deferred; index++) {
      const result = await step(firstLease)
      expect(result.state).toBe('progress')
      deferred = result.intent.kind === 'tool' && result.intent.callId === 'bridge'
    }
    expect(deferred).toBe(true)
    await publishDurableEvents(f.userId, runId)
    const beforeTakeover = (await loadDurableEvents(f.userId, runId, 0)).at(-1)!.seq
    await releaseRunLease(firstLease)
    const secondLease = await acquireDeviceRunLease(b, { runId, claimId: randomUUID() })
    expect(secondLease.epoch).toBeGreaterThan(firstLease.epoch)
    await expect(readDeviceEffectCursor(firstLease)).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
    let stopped = false
    for (let index = 0; index < 8 && !stopped; index++) stopped = (await step(secondLease)).state === 'stopped'
    expect(stopped).toBe(true)
    await publishDurableEvents(f.userId, runId)
    const events = await loadDurableEvents(f.userId, runId, beforeTakeover)
    expect(events.filter(event => event.type === 'run.finished')).toEqual([expect.objectContaining({ runId, status: 'succeeded' })])
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'completed', taskRootId: firstLease.taskRootId })
    expect(await prisma.agentOperation.count({ where: { taskRootId: firstLease.taskRootId, action: 'chapter_bridge_commit' } })).toBe(0)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toMatchObject({ revision: chapter.revision, content: chapter.content })
    expect(supplier).toHaveBeenCalledTimes(3)
  }), 55_000)

  it('replays real device ink in order and keeps a bound manuscript request open without a write receipt', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    const deviceId = 'fg1-' + randomUUID()
    await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
      deviceName: 'manuscript receipt test', expiresAt: new Date(Date.now() + 3600_000) } })
    const before = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId,
      mode: 'build', prompt: '先读取本章。把以下正文完整写入并替换原正文，收到章节保存回执后才报告完成。\n窗外的灯熄了，她从台阶走回门口。',
    }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const firstText = '墨'.repeat(2047) + '🖋继续。'
    const finishProvider = Promise.withResolvers<void>()
    const encoder = new TextEncoder()
    const providerFrame = (payload: unknown) => encoder.encode('data: ' + JSON.stringify(payload) + '\n\n')
    const providerFetch = vi.fn(async () => new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(providerFrame({ choices: [{ delta: { content: firstText } }] }))
        await finishProvider.promise
        controller.enqueue(providerFrame({ choices: [{ delta: { content: '已保存本章。' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 35, completion_tokens: 10 } }))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', providerFetch)
    const lease = await acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId, claimId: randomUUID() })
    await runService.activatePersistedDeviceRun(lease)
    const signal = new AbortController().signal
    const drive = async () => {
      for (let step = 0; step < 8; step += 1) {
        const cursor = await readDeviceEffectCursor(lease)
        const work = cursor.turn.modelToolWork ? await readDeviceModelToolWork(lease, cursor) : null
        const result = await executor.advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal, undefined,
          work ? chooseDeviceToolWindow(work) : undefined)
        if (result === 'stopped') return
      }
      throw Error('Device did not reach the original completion decision')
    }
    const working = drive()
    let firstSeq = 0
    try {
      await vi.waitFor(async () => {
        await publishDurableEvents(f.userId, runId)
        const observed = await loadDurableEvents(f.userId, runId, 0)
        const parts = observed.filter(event => event.type === 'text.delta')
        expect(parts.map(event => event.delta)).toEqual(['墨'.repeat(2047), '🖋继续。'])
        expect(observed.some(event => event.type === 'text.final' || event.type === 'run.finished')).toBe(false)
        firstSeq = parts.at(-1)!.seq
      }, { timeout: 12_000, interval: 120 })
    } finally {
      finishProvider.resolve()
      await working
    }
    await publishDurableEvents(f.userId, runId)
    const replay = await loadDurableEvents(f.userId, runId, firstSeq)
    expect(replay.filter(event => event.type === 'text.delta' || event.type === 'text.final').map(event => event.type))
      .toEqual(['text.delta', 'text.final'])
    expect(replay.find(event => event.type === 'text.final')).toMatchObject({ text: firstText + '已保存本章。' })
    expect(replay.some(event => event.type === 'run.finished')).toBe(false)
    expect(providerFetch).toHaveBeenCalledTimes(1)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: before.revision, content: before.content })
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, include: { taskRoot: true } })).toMatchObject({
      status: 'paused', taskRoot: { status: 'paused', executionLocation: 'device' },
    })
  }), 35_000)

  it('keeps a device task waiting across a long 429 cooldown until interrupted', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    const deviceId = 'fg1-' + randomUUID()
    await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
      deviceName: 'original rate-limit test', expiresAt: new Date(Date.now() + 3600_000) } })
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好' }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const providerFetch = vi.fn(async () => new Response('{"error":{"message":"Synthetic retry later"}}', {
      status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' },
    }))
    vi.stubGlobal('fetch', providerFetch)
    const lease = await acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId, claimId: randomUUID() })
    await runService.activatePersistedDeviceRun(lease)
    const controller = new AbortController()
    const task = (async () => {
      for (let step = 0; step < 8; step++) {
        const cursor = await readDeviceEffectCursor(lease)
        const work = cursor.turn.modelToolWork ? await readDeviceModelToolWork(lease, cursor) : null
        await executor.advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), controller.signal, undefined,
          work ? chooseDeviceToolWindow(work) : undefined)
      }
    })()
    try {
      await vi.waitFor(async () => {
        expect(await prisma.agentExecutionOutbox.findFirst({ where: { runId, type: 'agent.wait' } }))
          .toMatchObject({ payload: { reason: 'model' } })
      }, { timeout: 8000 })
    } finally {
      controller.abort(new Error('device interrupted'))
      await expect(task).rejects.toThrow('device interrupted')
    }
    const original = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId } })
    expect(original).toMatchObject({ status: 'failed', result: { outcome: 'failed', result: { httpStatus: 429 } } })
    const cursor = await readDeviceEffectCursor(lease)
    expect(nextDeviceEffect(cursor.turn)).toEqual({ kind: 'reconcile', operationId: original.operationId })
    expect(await prisma.agentExecutionOutbox.count({ where: { runId, type: 'run.paused' } })).toBe(0)
    expect(await prisma.agentProviderAttempt.findMany({ where: { runId } })).toEqual([original])
    expect(providerFetch).toHaveBeenCalledOnce()
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'running', taskRootId: lease.taskRootId })
  }), 30_000)

  it('records an offline scheduled occurrence once and preserves the next due time while its device task is still queued', () => fixture(async f => {
    await ready(f)
    env.agentDurableRolloutUserIds = []
    const eligibility = vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    vi.spyOn(lifecycle, 'freshSystemModelTier').mockResolvedValue('speed')
    const now = new Date()
    const originalDueAt = new Date(+now - 1000)
    const schedule = await prisma.agentSchedule.create({ data: {
      userId: f.userId, sessionId: f.sessionId, novelId: f.novelId, name: '合成离线定时任务', prompt: '你好',
      cadenceMinutes: 10, nextRunAt: originalDueAt,
    } })
    await Promise.all([runDueAgentSchedules(now), runDueAgentSchedules(now)])
    const queued = await prisma.agentSchedule.findUniqueOrThrow({ where: { id: schedule.id } })

    expect(queued.lastRunId).toBeTruthy()
    expect(queued.nextRunAt).toEqual(new Date(+originalDueAt + 10 * 60_000))
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: queued.lastRunId! }, include: { taskRoot: true } })
    expect(run.status).toBe('queued')
    expect(run.taskRoot).toMatchObject({ executionLocation: 'device', placementProtocolVersion: 1 })
    expect(taskSpecSchema.parse(run.taskSpec).scope.agentReviewReadback).toBe(1)
    const event = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: scheduleTriggerKey(schedule.id, originalDueAt) } })
    expect(event).toMatchObject({ runId: run.id, type: 'execution.schedule.triggered', payload: { scheduledAt: originalDueAt.toISOString() } })
    expect(await prisma.agentRun.count({ where: { id: { not: f.runId }, userId: f.userId } })).toBe(1)
    await expect(prisma.$transaction(tx => readFreshBootstrapAdmission(tx, f.userId, run.id))).resolves.toMatchObject({ run: { id: run.id } })
    await runDueAgentSchedules(new Date(+queued.nextRunAt + 500))
    const stillDue = await prisma.agentSchedule.findUniqueOrThrow({ where: { id: schedule.id } })
    expect(stillDue).toMatchObject({ nextRunAt: queued.nextRunAt, lastRunId: run.id })
    for (const enabled of [true, false]) {
      eligibility.mockResolvedValue(enabled)
      await updateAgentSchedule(f.userId, schedule.id, { nextRunAt: originalDueAt.toISOString() })
      await runDueAgentSchedules(now)
      expect(await prisma.agentSchedule.findUniqueOrThrow({ where: { id: schedule.id } }))
        .toMatchObject({ lastRunId: run.id, nextRunAt: queued.nextRunAt, lockedAt: null })
      expect(await prisma.agentRun.count({ where: { id: { not: f.runId }, userId: f.userId } })).toBe(1)
    }
    expect(await prisma.agentProviderAttempt.count({ where: { runId: run.id } })).toBe(0)
    expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
    expect(executeAgentRun).not.toHaveBeenCalled()
  }), 30_000)

  it('uses only the effective entitlement across upcoming, expired, refunded and due downgrade terms', () => fixture(async f => {
    await ready(f)
    const cloud = vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
    const device = vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(true)
    const window = credits.getCreditWindow()
    const owner = { where: { userId: f.userId } }
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const before = new Date(Date.now() - 3600_000)
    const after = new Date(Date.now() + 3600_000)
    const later = new Date(Date.now() + 7200_000)
    const cases = [
      { membershipPlan: 'pro69', subscriptionStartedAt: after, subscriptionEndsAt: later, expected: 'device' },
      { membershipPlan: 'pro149', subscriptionStartedAt: before, subscriptionEndsAt: before, expected: 'device' },
      { membershipPlan: 'free', subscriptionStartedAt: null, subscriptionEndsAt: null, expected: 'device' },
      { membershipPlan: 'ultra', subscriptionStartedAt: before, subscriptionEndsAt: after, pendingMembershipPlan: 'plus', expected: 'cloud' },
      { membershipPlan: 'ultra', subscriptionStartedAt: before, subscriptionEndsAt: before, pendingMembershipPlan: 'plus', expected: 'device' },
    ] as const
    for (const { expected, ...entitlement } of cases) {
      await prisma.creditAccount.update({ ...owner, data: { pendingMembershipPlan: null, pendingSubscriptionEndsAt: entitlement.pendingMembershipPlan ? later : null, ...entitlement } })
      const placement = await prisma.$transaction(tx => chooseNewExecutionPlacement(tx, f.userId))
      expect(placement).toEqual({ executionLocation: expected, placementProtocolVersion: 1 })
    }
    cloud.mockResolvedValue(false)
    device.mockResolvedValue(false)
    expect(await prisma.$transaction(tx => chooseNewExecutionPlacement(tx, f.userId))).toBeUndefined()
  }), 15_000)

  it('finishes a cloud task with all observers closed and replays from the same saved cursor', () => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt, membershipPlan: 'pro69',
      subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000) } })
    const admitted = await withConnectionOwner(f.userId, () => startLoopRun(f.userId, {
      sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好',
    }, { humanOrigin: 'http', clientPlacementProtocol: 1 }))
    expect(admitted).toHaveProperty('observerIndependent', true)
    expect(admitted.connectionStopToken).toBeUndefined()
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId }, include: { taskRoot: true } })
    expect(run.taskRoot).toMatchObject({ executionLocation: 'cloud', placementProtocolVersion: 1 })
    expect(await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } }))
      .toMatchObject({ executionLocation: null, placementProtocolVersion: null })
    // A queued legacy run without a process would return unconfirmed. This
    // path refuses the transport stop based on the admitted root itself.
    expect(await runService.stopDisconnectedRun(f.userId, run.id, randomUUID())).toEqual({ status: 'changed' })
    expect(await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 }))
      .toMatchObject({ activeRunId: run.id, observerIndependent: true })

    let resolveProvider!: () => void
    const modelWait = new Promise<void>(resolve => { resolveProvider = resolve })
    const fetcher = vi.fn(async () => {
      await modelWait
      return new Response('data: {"choices":[{"delta":{"content":"你好。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\ndata: [DONE]\n\n')
    })
    vi.stubGlobal('fetch', fetcher)
    const observer = new StreamResponse()
    const stream = runService.streamLoopRun(f.userId, run.id, 0, observer as unknown as ExpressResponse)
    const work = realBootstrap.dispatchFreshDurableRun(f.userId, run.id)
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce(), { timeout: 8000 })
      await vi.waitFor(() => expect(observer.chunks.some(chunk => chunk.includes('event: run.started'))).toBe(true), { timeout: 8000 })
      expect(await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 }))
        .toMatchObject({ activeRunId: run.id, observerIndependent: true })
      const cursor = observer.chunks.flatMap(chunk => [...chunk.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]))).at(-1)!
      observer.emit('close')
      await stream
      expect(cursor).toBeGreaterThan(0)
      resolveProvider()
      await work
      const replay = new StreamResponse()
      await runService.streamLoopRun(f.userId, run.id, cursor, replay as unknown as ExpressResponse)
      expect(replay.chunks.join('')).toContain('event: run.finished')
      expect(replay.chunks.join('')).toContain('你好。')
      expect(await prisma.agentProviderAttempt.count({ where: { runId: run.id } })).toBe(1)
      expect(fetcher).toHaveBeenCalledOnce()
    } finally {
      observer.emit('close')
      resolveProvider()
      await Promise.allSettled([stream, work])
    }
  }), 30_000)

  it.each([[503, '继续'], [402, '请另外解释标题'], [400, '换一个思路']] as const)(
    'processes a fresh prompt after HTTP %s without retrying the stopped run (%s)', (status, prompt) => fixture(async f => {
      await ready(f)
      vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
      const window = credits.getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
        periodStartedAt: window.startedAt, periodEndsAt: window.endsAt, membershipPlan: 'pro69',
        subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000) } })
      const start = (prompt: string) => startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt },
        { humanOrigin: 'http', clientPlacementProtocol: 1 })
      const fetcher = vi.fn()
        .mockResolvedValueOnce(Response.json({ error: status === 402 ? { code: 'insufficient_quota' } : { message: 'synthetic' } },
          { status, headers: { 'Retry-After': '60' } }))
        .mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"新请求已处理。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\ndata: [DONE]\n\n'))
      vi.stubGlobal('fetch', fetcher)
      // Simulate the stopped run losing its retry window. A normal 503 now keeps waiting.
      if (status === 503) vi.spyOn(modelRecovery, 'recoverTransientModel').mockResolvedValueOnce(null)
      const first = await start('原请求')
      await realBootstrap.dispatchFreshDurableRun(f.userId, first.runId)
      const old = await prisma.agentRun.findUniqueOrThrow({ where: { id: first.runId } })
      expect(['paused', 'failed']).toContain(old.status)
      const failed = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: old.id, status: 'failed' } })
      const fresh = await start(prompt)
      expect(fresh.runId).not.toBe(old.id)
      await realBootstrap.dispatchFreshDurableRun(f.userId, fresh.runId)
      const result = await prisma.agentRun.findUniqueOrThrow({ where: { id: fresh.runId } })
      expect(result.taskRootId).not.toBe(old.taskRootId)
      expect(result.status).toBe('completed')
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).messages.at(-1).content).toContain(prompt)
      expect(await prisma.agentProviderAttempt.findUnique({ where: { id: failed.id } })).toEqual(failed)
      const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })
      expect(history.interruption).toBeFalsy()
      expect(history.messages.flatMap(message => message.parts)).toContainEqual(expect.objectContaining({ type: 'text', text: '新请求已处理。' }))
    }), 30000)

  it.each(['fresh', 'resumed', 'automatic', 'manual'] as const)('finishes a %s cloud task when the supplier encodes tool names as a JSON string', scenario => fixture(async f => {
    await ready(f)
    vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt, membershipPlan: 'pro69',
      subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000) } })
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好' },
      { humanOrigin: 'http', clientPlacementProtocol: 1 })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, include: { taskRoot: true } })
    expect(run.taskRoot).toMatchObject({ executionLocation: 'cloud', specSnapshot: { scope: { cloudToolWindowProtocol: 1 } } })
    const toolCalls = [
      { index: 0, id: 'load-tools', type: 'function', function: { name: 'execution_context_read', arguments: JSON.stringify({ toolNames: '["volume_list"]' }) } },
      { index: 1, id: 'read-chapter', type: 'function', function: { name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) } },
    ]
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: toolCalls }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 35, completion_tokens: 10 } }) + '\n\ndata: [DONE]\n\n'))
    // Model a saved interruption after rejection, before the cloud worker retries.
    if (scenario === 'manual') vi.spyOn(modelRecovery, 'recoverTransientModel').mockResolvedValueOnce(null)
    if (scenario === 'automatic' || scenario === 'manual') fetcher.mockResolvedValueOnce(Response.json({
      error: { message: 'synthetic outage after tool completion' },
      ...(scenario === 'automatic' ? { usage: { prompt_tokens: 0, completion_tokens: 0 } } : {}),
    }, { status: 503, headers: scenario === 'manual' ? { 'Retry-After': '50' } : {} }))
    fetcher.mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"你好。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\ndata: [DONE]\n\n'))
    vi.stubGlobal('fetch', fetcher)
    if (scenario === 'resumed') {
      vi.spyOn(executor, 'runReviewedDurableExecution').mockImplementationOnce(async (lease, signal) => {
        for (let step = 0; step < 8; step++) {
          const result = await executor.executeDurableStep(lease, signal)
          if (result.kind === 'model') throw new DataAccessError(409, 'SYNTHETIC_TOOL_STEP_PAUSE', 'Pause after the saved model turn')
        }
        throw new Error('Expected the first model turn before pausing')
      })
    }
    await realBootstrap.dispatchFreshDurableRun(f.userId, runId)
    let terminalRunId = runId
    if (scenario === 'resumed') {
      const paused = await loadExecutionState(f.userId, runId)
      expect(paused.frame.state).toMatchObject({ phase: 'idle', pendingOperationId: null, messages: expect.arrayContaining([
        expect.objectContaining({ role: 'assistant', toolCalls: expect.arrayContaining([expect.objectContaining({ id: 'load-tools' })]) }),
      ]) })
      expect(fetcher).toHaveBeenCalledOnce()
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
      const resumed = await resumeDurableTask({ userId: f.userId, runId, pauseEventId: pause.id, refreshRejectedModel: true })
      expect(resumed.taskRootId).toBe(run.taskRoot!.id)
      terminalRunId = resumed.run.id
      await runService.executePersistedLoopRun(f.userId, terminalRunId)
    }
    if (scenario === 'manual') {
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
      const resumed = await resumeDurableTask({ userId: f.userId, runId, pauseEventId: pause.id, refreshRejectedModel: true })
      terminalRunId = resumed.run.id
      await runService.executePersistedLoopRun(f.userId, terminalRunId)
    }
    const operations = await prisma.agentOperation.findMany({ where: { taskRootId: run.taskRoot!.id, kind: 'tool' },
      select: { action: true, status: true } })
    expect(operations).toEqual(expect.arrayContaining([
      { action: 'execution_context_read', status: 'succeeded' },
      { action: 'chapter_read', status: 'succeeded' },
    ]))
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: terminalRunId } })).toMatchObject({ status: 'completed' })
    const count = scenario === 'automatic' || scenario === 'manual' ? 3 : 2
    expect(operations.filter(op => op.action === 'chapter_read')).toHaveLength(1)
    expect(operations.filter(op => op.action === 'execution_context_read')).toHaveLength(1)
    const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })
    expect(history.interruption).toBeFalsy()
    expect(history.messages.flatMap(message => message.parts).filter(part => part.type === 'text' && part.text === '你好。')).toHaveLength(1)
    expect(await prisma.agentProviderAttempt.count({ where: { runId } })).toBe(scenario === 'resumed' ? 1 : scenario === 'manual' ? 2 : count)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: run.taskRoot!.id } } })).toBe(count)
    expect(fetcher).toHaveBeenCalledTimes(count)
  }), 30_000)

  it('keeps a Pro cloud task and its exact unsent local model attempt until the original connector is available', () => fixture(async f => {
    await ready(f)
    vi.mocked(credits.getModelTierRuntime).mockRestore()
    vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
    const creditWindow = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000, membershipPlan: 'pro149',
      periodStartedAt: creditWindow.startedAt, periodEndsAt: creditWindow.endsAt,
      subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000) } })
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
    const modelId = randomUUID()
    const connectorKey = localTransport.newConnectorToken(modelId)
    await prisma.aiModelConfig.create({ data: { id: modelId, key: 'user:' + f.userId + ':' + modelId, ownerUserId: f.userId,
      provider: 'local-openai', displayName: 'Synthetic original connector', modelName: 'original-local-model', baseUrl: 'http://127.0.0.1:19101/v1',
      enabled: true, selectable: true, multiplierBps: 0, apiKeyCiphertext: encryptSecret(connectorKey),
      metadata: { connectorOwnerTokenVersion: tokenVersion, reasoningEfforts: ['none'], defaultReasoningEffort: 'none',
        capabilityValidation: { tools: 'verified' }, visionEnabled: false, contextWindowTokens: 65536 } } })
    const available = vi.spyOn(localTransport, 'assertLocalModelReady')
      .mockRejectedValue(new LocalModelTransportError(false, 'synthetic offline', true))
    const supplier = vi.spyOn(localTransport, 'localModelFetch').mockImplementation(async () => {
      return new Response('data: {"choices":[{"delta":{"content":"原模型已经恢复。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":25,"completion_tokens":7}}\n\ndata: [DONE]\n\n')
    })
    const admitted = await withConnectionOwner(f.userId, () => startLoopRun(f.userId, {
      sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好', modelTier: 'custom',
      customModelId: modelId, modelSelectionExplicit: true, reasoningEffort: 'none',
    }, { humanOrigin: 'http', clientPlacementProtocol: 1 }))
    expect(admitted.observerIndependent).toBe(true)
    expect(admitted.connectionStopToken).toBeUndefined()
    await realBootstrap.dispatchFreshDurableRun(f.userId, admitted.runId)
    const original = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId }, include: { taskRoot: true } })
    expect(original).toMatchObject({ status: 'running', taskRoot: { executionLocation: 'cloud', placementProtocolVersion: 1 } })
    const unsent = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: original.id } })
    expect(unsent).toMatchObject({ status: 'prepared', dispatchedAt: null, provider: 'local-openai', model: 'original-local-model' })
    expect(supplier).not.toHaveBeenCalled()
    expect(await prisma.agentProviderUsageReceipt.count({ where: { attemptId: unsent.id } })).toBe(0)
    available.mockResolvedValue(undefined)
    await runService.executePersistedLoopRun(f.userId, original.id)
    const [settled] = await prisma.agentProviderAttempt.findMany({ where: { runId: original.id } })
    expect(settled).toMatchObject({ id: unsent.id, requestHash: unsent.requestHash, operationId: unsent.operationId, status: 'succeeded' })
    expect(supplier).toHaveBeenCalledOnce()
    const receipt = await prisma.agentProviderUsageReceipt.findUniqueOrThrow({ where: { attemptId: unsent.id } })
    expect(receipt).toMatchObject({ settlementStatus: 'settled', promptTokens: 25, completionTokens: 7 })
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      status: 'completed', taskRootId: original.taskRootId, customModelId: modelId,
    })
  }), 35_000)

  it('keeps the server Studio catalog discoverable without a cloud placement', () => fixture(async f => {
    await ready(f)
    env.agentDurableRolloutUserIds = []
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const turns: string[][] = []
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      turns.push(request.tools.map((tool: { function: { name: string } }) => tool.function.name))
      const delta = turns.length === 1
        ? { tool_calls: [{ index: 0, id: 'lookup', type: 'function', function: { name: 'execution_context_read',
            arguments: JSON.stringify({ toolNames: ['volume_list'] }) } }] }
        : { content: '可以把第一卷写成他独自离家的故事。' }
      const response = { choices: [{ delta, finish_reason: turns.length === 1 ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 35, completion_tokens: 10 } }
      return new Response('data: ' + JSON.stringify(response) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId,
      prompt: '聊聊第一卷的方向', mode: 'build', agentWritingProtocol: 1 }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
    await realBootstrap.dispatchFreshDurableRun(f.userId, runId)
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, include: { taskRoot: true } })
    expect(run.taskRoot).toMatchObject({ executionLocation: null, placementProtocolVersion: null,
      specSnapshot: { scope: { serverToolWindowProtocol: 1 } } })
    expect(run.status).toBe('completed')
    expect(turns).toHaveLength(2)
    expect(turns[0]).toContain('execution_context_read')
    expect(turns[0]).not.toContain('volume_list')
    expect(turns[1]).toContain('volume_list')
  }), 30000)

  it.each([
    ['翻译“创建并安装一个写作技能”', 'Create and install a writing skill.'],
    ['我想创作一部轻松幻想小说。', '可以写一家只给迷路旅客过夜的旅店，或一名给云朵投信的邮差。'],
  ])('allows a single direct studio reply without forcing setup or installation for %s', (prompt, answer) => fixture(async f => {
    await ready(f)
    env.agentDurableRolloutUserIds = []
    await prisma.chapter.deleteMany({ where: { novelId: f.novelId, authorId: f.userId } })
    const original = await prisma.novel.update({ where: { id: f.novelId }, data: {
      chapterCount: 0, wordCount: 0, summary: '', displayTitle: null, tagNames: [],
    } })
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      expect(request.tool_choice).not.toBe('required')
      expect(request.tools.map((tool: { function: { name: string } }) => tool.function.name)).toContain('chapter_read')
      const frame = { choices: [{ delta: { content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 6 } }
      return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const run = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId,
      prompt, mode: 'build', agentWritingProtocol: 1 }, { humanOrigin: 'http' })
    await realBootstrap.dispatchFreshDurableRun(f.userId, run.runId)
    const state = await loadExecutionState(f.userId, run.runId)
    expect(state.frame.state.phase).toBe('completed')
    expect(state.frame.state.messages.at(-1)).toMatchObject({ role: 'assistant', content: answer })
    expect(state.frame.state.messages.some(message => message.role === 'tool')).toBe(false)
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).toMatchObject({
      title: original.title, displayTitle: null, summary: '', tagNames: [], chapterCount: 0,
    })
    expect(fetcher).toHaveBeenCalledOnce()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each([
    { protocol: 'chat', source: 'footer' },
    { protocol: 'terra', source: 'footer' },
    { protocol: 'chat', source: 'visible-offer' },
    { protocol: 'terra', source: 'skip' },
  ] as const)('carries a $protocol $source suggestion decision from the same model request to history', ({ protocol, source }) => fixture(async f => {
    await ready(f)
    const terra = protocol === 'terra'
    if (terra) {
      const runtime = await credits.getModelTierRuntime('speed', f.userId)
      vi.mocked(credits.getModelTierRuntime).mockResolvedValue({ ...runtime, modelName: 'gpt-6.1-terra', baseUrl: 'https://yunshu.chevolink.com/v1' })
    }
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const answer = source === 'footer' ? '你好。' : '渡桥放在第一卷收尾。\n下一步建议：把渡桥段落分成三个场景。'
    const nextPrompt = source === 'footer' ? '帮我想一个短篇故事的开头' : '帮我把渡桥段落分成三个场景。'
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      const system = (terra ? request.input : request.messages).find((item: { role?: string }) => item.role === 'system')
      const marker = String(system?.content).match(/\[\[CHEVOINK_NEXT_PROMPT_[a-f0-9]{8}\]\]/u)?.[0]
      expect(marker).toBeTruthy()
      const proposal = source === 'skip' ? '[[CHEVOINK_NO_NEXT_PROMPT]]' : nextPrompt
      const text = source === 'visible-offer' ? answer : [answer, [marker, proposal].join(' ')].join(terra ? '\r\n  ' : '\n')
      const frame = terra ? { type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
      ], usage: { input_tokens: 20, output_tokens: 5 } } }
        : { choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5 } }
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`)
    })
    vi.stubGlobal('fetch', fetcher)
    const run = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: source === 'footer' ? '你好' : '渡桥段落放在哪一卷合适？', mode: 'build',
      predictNextPrompt: true }, { humanOrigin: 'http' })
    await realBootstrap.dispatchFreshDurableRun(f.userId, run.runId)
    const state = await loadExecutionState(f.userId, run.runId)
    expect(state.frame.state).toMatchObject({ phase: 'completed' })
    const candidate = state.frame.state.messages.at(-1)
    expect(candidate).toMatchObject({ role: 'assistant', content: answer })
    if (source === 'footer') expect(candidate).toMatchObject({ nextPrompt })
    else expect(candidate).not.toHaveProperty('nextPrompt')
    if (source === 'skip') expect(candidate).toMatchObject({ nextPromptSuppressed: true })
    const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
    const events = await loadDurableEvents(f.userId, run.runId, 0)
    expect(events.filter(event => event.type === 'text.final')).toEqual([expect.objectContaining({ text: answer })])
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    if (source === 'footer') expect(events.at(-1)).toMatchObject({ nextPrompt })
    else expect(events.at(-1)).not.toHaveProperty('nextPrompt')
    const saved = await prisma.agentMessage.findFirstOrThrow({ where: { runId: run.runId, role: 'assistant' } })
    expect(saved.parts).toEqual([{ type: 'text', text: answer }])
    expect(history.nextPrompt).toEqual(source === 'footer' ? { runId: run.runId, text: nextPrompt } : undefined)
    expect(history.messages.find(message => message.id === saved.id)?.parts).toEqual(saved.parts)
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(terra ? 'https://yunshu.chevolink.com/v1/responses' : 'https://provider.invalid/v1/chat/completions', expect.any(Object))
  }))

  it('saves a verified plan and omits the prediction when the model returns no footer', ({ onTestFinished }) => fixture(async f => {
    await ready(f)
    // Admission and both model turns read this profile. Give the fixture the real
    // plan tool without persisting unrelated schemas on every durable step.
    const orchestrator = getAgentDefinition('orchestrator')
    const originalTools = orchestrator.tools
    onTestFinished(() => { orchestrator.tools = originalTools })
    orchestrator.tools = ['plan_save']
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const title = '渡桥情节', answer = '渡桥情节计划已保存。'
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      const afterTool = request.messages.some((message: { role: string }) => message.role === 'tool')
      expect(request.tools.map((tool: { function: { name: string } }) => tool.function.name).sort()).toEqual(['execution_context_read', 'plan_save'])
      const choice = afterTool ? { delta: { content: answer }, finish_reason: 'stop' } : { delta: { tool_calls: [{
        index: 0, id: 'call_save_plan', function: { name: 'plan_save', arguments: JSON.stringify({ title, content: '渡桥发生在第一卷收尾。', planKind: 'outline' }) },
      }] }, finish_reason: 'tool_calls' }
      const frame = { choices: [choice], usage: { prompt_tokens: 20, completion_tokens: 5 } }
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`)
    })
    vi.stubGlobal('fetch', fetcher)
    const run = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '请制定并保存渡桥情节计划。', mode: 'build',
      predictNextPrompt: true }, { humanOrigin: 'http' })
    await realBootstrap.dispatchFreshDurableRun(f.userId, run.runId)
    const state = await loadExecutionState(f.userId, run.runId)
    expect(state.frame.state.phase).toBe('completed')
    expect(state.frame.state.messages.at(-1)).not.toHaveProperty('nextPrompt')
    const plan = await prisma.agentArtifact.findFirstOrThrow({ where: { runId: run.runId, artifactType: 'chapterPlan' } })
    expect(plan).toMatchObject({ title, content: '渡桥发生在第一卷收尾。' })
    const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
    expect(history.nextPrompt).toBeUndefined()
    const finished = (await loadDurableEvents(f.userId, run.runId, 0)).at(-1)
    expect(finished).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(finished).not.toHaveProperty('nextPrompt')
    expect(fetcher).toHaveBeenCalledTimes(2)
  }))


  it.each(['read receipt', 'folder version', 'changed folder version', 'cutoff', 'missing field', 'premature answer', 'read then stop', 'saved on later correction', 'no save', 'paused again', 'repeated folder read', 'higher capacity'] as const)('checks delivery after a chapter outline attempt (using %s)', source => fixture(async f => {
    await ready(f)
    const orchestrator = getAgentDefinition('orchestrator')
    const originalTools = orchestrator.tools
    onTestFinished(() => { orchestrator.tools = originalTools })
    orchestrator.tools = ['plan_read', 'plan_save']
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const parent = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan',
      title: '渡口总纲', content: '船工保管回执。灰衣信使的身份未知。风铃响两声表示涨潮。', metadata: { savedAsPlan: true, planKind: 'outline' } } })
    const folderVersion = novelPlanHash(parent)
    const cutoff = ['cutoff', 'premature answer', 'read then stop', 'saved on later correction', 'no save', 'paused again', 'repeated folder read', 'higher capacity'].includes(source)
    const repeatedFolder = source === 'repeated folder read'
    const unsaved = source === 'no save' || source === 'paused again' || repeatedFolder
    if (source === 'higher capacity') {
      const originalLimit = env.aiTextOutputLimitExplicit
      env.aiTextOutputLimitExplicit = false
      onTestFinished(() => { env.aiTextOutputLimitExplicit = originalLimit })
      const runtime = vi.mocked(credits.getModelTierRuntime).getMockImplementation()!
      vi.mocked(credits.getModelTierRuntime).mockImplementation(async (...args) => ({ ...await runtime(...args), maxOutputTokens: 12000 }))
    }
    const malformed = cutoff || source === 'missing field'
    const readParent = source === 'read receipt' || malformed
    const changed = source === 'changed folder version'
    if (!readParent) {
      vi.mocked(context.assembleContext).mockImplementationOnce(async input => ({
        messages: [{ role: 'system', content: '合成原始任务边界' }, { role: 'user', content: input.prompt }],
        planFolderVersions: [{ id: parent.id, hash: folderVersion }], skillRoute: null, availableSkillVersions: [], timings: {},
      }))
    }
    const title = '第二十一章细纲 · 两声风铃'
    const content = '## 第一场：归还回执\n船工在渡口把原回执交还守灯人，请他只记录日期差异。守灯人留下收据，先送乘客过河，避免误了末班渡船。\n\n## 第二场：风铃两响\n守灯人与灰衣信使到堤岸核验响声。潮水将涨，信使只提供见闻，守灯人没有给他的身份下结论。\n\n## 第三场：护住缺页线索\n两人把回执收入木匣，返程时发现账本缺页的断线夹着一小截红绳。守灯人决定天亮后查验能取得同样红绳的人。'
    const target = { kind: 'future', targetOrderIndex: 21 }
    const save = { title, content, planKind: 'detail', parentPlanId: parent.id, target }
    const turns = [
      ...(readParent ? [{ id: 'read-parent', name: 'plan_read', args: { planId: parent.id } }] : []),
      { id: 'stale-save', name: 'plan_save', args: malformed ? { title } : { ...save, expectedParentPlanHash: '0'.repeat(64) } },
      ...(source === 'read then stop' ? [{ id: 'read-again', name: 'plan_read', args: { planId: parent.id } }] : []),
      ...(['premature answer', 'read then stop', 'saved on later correction', 'no save', 'paused again'].includes(source) ? [null] : []),
      // Keep the former two premature closings as the late-save success
      // case. For a genuine stall the provider must withhold the call
      // throughout direct, section and verification guidance.
      ...(repeatedFolder ? Array.from({ length: 4 }, (_, n) => [
        { id: 'same-folder-' + n, name: 'plan_read', args: { planId: parent.id } }, null,
      ]).flat() : unsaved ? [undefined, undefined, undefined] : source === 'saved on later correction' ? [undefined] : []),
      { id: 'save-complete', name: 'plan_save', args: save },
    ]
    const recoveryText = '我已核对总纲版本，现在保存完整细纲。'
    const final = changed ? '父大纲发生变化，细纲尚未保存。' : '**第二十一章细纲已保存。** 章末以缺页上的红绳承接下一章。'
    let turn = 0
    const requests: Array<{ tool_choice?: string; messages: unknown[]; max_tokens: number }> = []
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      const at = turn++
      const call = turns[at]
      const truncated = cutoff && call?.id === 'stale-save'
      const saving = call?.id === 'save-complete'
      if (changed && saving) await prisma.agentArtifact.update({ where: { id: parent.id }, data: { content: '作者更新后的全书大纲' } })
      const choice = call ? { delta: { ...(saving ? { content: recoveryText } : {}),
        tool_calls: [{ index: 0, id: call.id, type: 'function', function: { name: call.name, arguments: truncated ? '{"content":"截断残稿' : JSON.stringify(call.args) } }] },
      finish_reason: truncated ? 'length' : 'tool_calls' } : { delta: { content: call === null ? '参数未写完，细纲尚未保存，请重新授权。' : final }, finish_reason: 'stop' }
      const frame = { choices: [choice], usage: { prompt_tokens: 30, completion_tokens: 10 } }
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`)
    })
    vi.stubGlobal('fetch', fetcher)
    const { runId } = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build',
      prompt: '写第二十一章细纲并保存。写三场：归还回执、核对风铃、章末留下账本缺页。只写细纲。' },
    { humanOrigin: 'http' })
    await realBootstrap.dispatchFreshDurableRun(f.userId, runId)
    const state = await loadExecutionState(f.userId, runId)
    expect(state.originalSpec).toMatchObject({ intent: 'plan', scope: { authorEffects: { artifact: true, manuscript: false } } })
    const saved = await prisma.agentArtifact.findMany({ where: { runId, artifactType: 'chapterPlan' } })
    if (unsaved) {
      const beforeResume = repeatedFolder ? 10 : 6
      expect(saved).toEqual([])
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('paused')
      expect(requests).toHaveLength(beforeResume)
      // The first successful folder read allows a version conflict report.
      // After a premature closing, the persisted repair reminder requires
      // a native correction even when another identical read intervenes.
      if (repeatedFolder) {
        expect(requests.slice(2).map(request => request.tool_choice === 'required'))
          .toEqual([true, false, true, true, true, true, true, true])
        for (const index of [4, 6, 8]) expect(JSON.stringify(requests[index].messages)).toContain('执行器恢复提示')
      } else expect(requests.slice(2).every(request => request.tool_choice === 'required')).toBe(true)
      expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(beforeResume)
      const events = await loadDurableEvents(f.userId, runId, 0)
      expect(events.some(event => event.type === 'run.finished')).toBe(false)
      expect(JSON.stringify(events)).not.toMatch(/细纲已保存|请重新授权/)
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
      let resumed = await resumeDurableTask({ userId: f.userId, runId, pauseEventId: pause.id })
      if (source === 'paused again') {
        await stopLoopRun(f.userId, resumed.run.id)
        const again = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: resumed.run.id, type: 'run.paused' } })
        resumed = await resumeDurableTask({ userId: f.userId, runId: resumed.run.id, pauseEventId: again.id })
        expect(requests).toHaveLength(beforeResume)
      }
      await runService.executePersistedLoopRun(f.userId, resumed.run.id)
      expect((await loadExecutionState(f.userId, resumed.run.id)).frame.state.phase).toBe('completed')
      expect(JSON.stringify(requests[beforeResume].messages)).not.toMatch(/细纲已保存|请重新授权/)
      expect(await prisma.agentArtifact.findMany({ where: { runId: resumed.run.id, artifactType: 'chapterPlan' } }))
        .toMatchObject([{ title, content }])
      return
    }
    expect(state.frame.state.phase).toBe('completed')
    expect(saved).toMatchObject(changed ? [] : [{ title, content, metadata: { parentPlanId: parent.id, parentPlanHash: folderVersion, target } }])
    const attempts = await prisma.agentOperation.findMany({ where: { originRunId: runId, action: 'plan_save' },
      select: { status: true, effectReceipt: { select: { result: true } } }, orderBy: { createdAt: 'asc' } })
    if (malformed) {
      expect(requests[2].tool_choice).toBe('required')
      const admittedLimit = source === 'higher capacity' ? 12000 : env.aiTextMaxOutputTokens
      expect(requests[0].max_tokens).toBe(admittedLimit)
      expect(requests[2].max_tokens).toBe(admittedLimit)
      expect(requests.at(-1)?.max_tokens).toBe(admittedLimit)
      if (source === 'read then stop') {
        expect(requests[4].tool_choice).toBe('required')
        expect(JSON.stringify(requests[4].messages)).toContain('执行器恢复提示')
      }
      const correction = JSON.stringify(requests[2].messages)
      expect(correction).toContain('重新生成完整参数')
      expect(correction).toContain('planKind=detail')
      expect(correction).not.toMatch(/截断残稿|禁止补齐参数后执行/)
      expect(requests.at(-1)?.tool_choice).not.toBe('required')
      if (source === 'premature answer') {
        expect(requests[3].tool_choice).toBe('required')
        expect(JSON.stringify(requests[3].messages)).toContain('执行器恢复提示')
      }
    }
    expect(attempts).toMatchObject([
      { status: 'failed', effectReceipt: { result: { effectApplied: false, code: cutoff ? 'TOOL_ARGUMENTS_INCOMPLETE' : malformed ? 'TOOL_SCHEMA_INVALID' : 'PLAN_PARENT_STALE' } } },
      changed ? { status: 'failed', effectReceipt: { result: { effectApplied: false, code: 'PLAN_PARENT_STALE' } } }
        : { status: 'succeeded', effectReceipt: { result: { planAfter: { id: saved[0].id } } } },
    ])
    await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
    const events = await loadDurableEvents(f.userId, runId, 0)
    if (source === 'premature answer' || source === 'read then stop') expect(JSON.stringify(events)).not.toContain('请重新授权')
    const failed = events.findIndex(event => event.type === 'tool.result' && event.callId === 'stale-save' && !event.ok)
    const report = events.findIndex(event => event.type === 'text.final' && event.text === recoveryText)
    const savedAt = events.findIndex(event => event.type === 'tool.result' && event.callId === 'save-complete' && event.ok === !changed)
    expect(failed).toBeGreaterThanOrEqual(0)
    expect(report).toBeGreaterThan(failed)
    expect(savedAt).toBeGreaterThan(report)
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(fetcher).toHaveBeenCalledTimes(turns.length + 1)
  }), 30_000)

  it.each(['separate silent turns', 'same silent turn', 'separate speaking turns', 'same speaking turn'] as const)('replays only streamed model prose around saved outlines in %s', scenario => fixture(async f => {
    await ready(f)
    const orchestrator = getAgentDefinition('orchestrator')
    const originalTools = orchestrator.tools
    onTestFinished(() => { orchestrator.tools = originalTools })
    orchestrator.tools = ['plan_read', 'plan_save']
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const parent = await prisma.agentArtifact.create({ data: {
      runId: f.runId, artifactType: 'chapterPlan', title: '合成总纲', content: '过桥之后回信。', metadata: { savedAsPlan: true, planKind: 'outline' },
    } })
    const save = (n: number) => ({ id: `outline-${n}`, name: 'plan_save', args: {
      title: `第${n}章情节计划`, content: `合成情节${n}：信使检查封条。`, planKind: 'outline',
    } })
    const read = (id: string) => ({ id, name: 'plan_read', args: { planId: parent.id } })
    const sameTurn = scenario.startsWith('same')
    const speaks = scenario.includes('speaking')
    const plans = sameTurn ? [[read('research')], [save(19), read('reference'), save(20)]]
      : [[read('research')], [save(19), read('reference')], [save(20)]]
    const authorText = ['总纲以过桥和回信串起两章。', '上一份已保存，接下来写第二份。']
    const final = '两份情节计划已保存。'
    let index = 0
    const fetcher = vi.fn(async () => {
      const turn = index++
      const calls = plans[turn]
      const content = speaks ? authorText[turn - 1] : undefined
      const usage = { prompt_tokens: 20, completion_tokens: 5 }
      const frames = calls ? [{ choices: [{ delta: { tool_calls: calls.map((call, offset) => ({ index: offset, id: call.id, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) } })) } }] },
      { choices: [{ delta: { content }, finish_reason: 'tool_calls' }], usage }]
        : [{ choices: [{ delta: { content: final }, finish_reason: 'stop' }], usage }]
      return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
    vi.stubGlobal('fetch', fetcher)
    const run = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build',
      prompt: '查看总纲后，依次制定并保存第十九和第二十章的情节计划。',
    }, { humanOrigin: 'http' })
    await realBootstrap.dispatchFreshDurableRun(f.userId, run.runId)
    expect((await loadExecutionState(f.userId, run.runId)).frame.state.phase).toBe('completed')
    const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
    const events = await loadDurableEvents(f.userId, run.runId, 0)
    const at = (type: string, id: string) => events.findIndex(event => event.type === type && 'callId' in event && event.callId === id)
    const journal = events.flatMap(event => 'callId' in event ? [{ type: event.type, callId: event.callId,
      ...('toolName' in event ? { tool: event.toolName } : {}), ...('ok' in event ? { ok: event.ok } : {}) }] : [])
    expect(journal, JSON.stringify(journal)).toEqual(expect.arrayContaining(['research', 'outline-19', 'outline-20']
      .map(callId => expect.objectContaining({ type: 'tool.result', callId, ok: true }))))
    expect(at('tool.result', 'research'), JSON.stringify(journal)).toBeGreaterThanOrEqual(0)
    expect(at('tool.result', 'outline-19')).toBeGreaterThan(at('tool.result', 'research'))
    expect(at('tool.result', 'outline-20')).toBeGreaterThan(at('tool.result', 'outline-19'))
    const prose = [...(speaks ? authorText.slice(0, sameTurn ? 1 : 2) : []), final]
    expect(events.flatMap(event => event.type === 'text.final' && event.text ? [event.text] : [])).toEqual(prose)
    expect(history.messages.filter(message => message.role === 'assistant').flatMap(message => message.parts
      .flatMap(part => part.type === 'text' ? [part.text] : []))).toEqual(prose)
    if (speaks) {
      const firstReport = events.findIndex(event => event.type === 'text.final' && event.text === authorText[0])
      expect(firstReport).toBeGreaterThan(at('tool.result', 'research'))
      expect(firstReport).toBeLessThan(at('tool.call', 'outline-19'))
      if (!sameTurn) {
        const secondReport = events.findIndex(event => event.type === 'text.final' && event.text === authorText[1])
        expect(secondReport).toBeGreaterThan(at('tool.result', 'outline-19'))
        expect(secondReport).toBeLessThan(at('tool.call', 'outline-20'))
      }
    }
    expect(fetcher).toHaveBeenCalledTimes(plans.length + 1)
  }), 30_000)

  it.each(['fresh', 'resumed'] as const)('starts the %s live clock at the same activation as history', scenario => fixture(async f => {
    await ready(f)
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '你好' }, { humanOrigin: 'http' })
    await initializePersistedLoopRun(f.userId, admitted.runId)
    const initial = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    let runId = initial.id, previousElapsed = 0
    if (scenario === 'resumed') {
      const first = vi.spyOn(executor, 'runReviewedDurableExecution').mockImplementationOnce(async lease => ({
        kind: 'needs_attention', reason: '合成暂停前边界', frame: (await loadExecutionState(lease.userId, lease.runId)).frame,
      }))
      await runService.executePersistedLoopRun(f.userId, runId)
      first.mockRestore()
      await stopLoopRun(f.userId, runId)
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
      const paused = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
      const pausedTiming = paused.messages.find(message => message.runId === runId)?.runTiming
      expect(pausedTiming).toMatchObject({ activeSince: null, status: 'paused' })
      previousElapsed = pausedTiming!.elapsedMs!
      expect(previousElapsed).toBeGreaterThan(0)
      runId = (await resumeDurableTask({ userId: f.userId, runId, pauseEventId: pause.id })).run.id
    }
    const response = new StreamResponse()
    const stream = streamDurableRun(f.userId, runId, 0, response as unknown as ExpressResponse, f.sessionId)
    const streamed = (): AgentStreamEvent[] => response.chunks.flatMap(chunk => chunk.split('\n')
      .flatMap(line => line.startsWith('data: ') ? [JSON.parse(line.slice(6)) as AgentStreamEvent] : []))
    let resolveProvider!: () => void
    const providerGate = new Promise<void>(resolve => { resolveProvider = resolve })
    const fetcher = vi.fn(async () => {
      await providerGate
      return new Response('data: {"choices":[{"delta":{"content":"你好。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\ndata: [DONE]\n\n')
    })
    vi.stubGlobal('fetch', fetcher)
    let work: ReturnType<typeof runService.executePersistedLoopRun> | undefined
    try {
      await vi.waitFor(() => expect(streamed().find(event => event.type === 'run.started')).toMatchObject({
        durableTiming: { sourceRunId: runId, activeSince: null, elapsedMs: previousElapsed },
      }), { timeout: 4000 })
      await new Promise(resolve => setTimeout(resolve, 5000))
      expect(fetcher).not.toHaveBeenCalled()
      expect(streamed().some(event => event.durableTiming?.activeSince)).toBe(false)
      work = runService.executePersistedLoopRun(f.userId, runId)
      await vi.waitFor(() => expect(streamed().find(event => event.type === 'execution.progress' && event.durableTiming?.activeSince)).toBeTruthy(), { timeout: 5000 })
      const live = streamed().find(event => event.type === 'execution.progress' && event.durableTiming?.activeSince)!
      const activated = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
      const initialEvent = (await loadDurableEvents(f.userId, runId, 0)).find(event => event.type === 'run.started')!
      expect(initialEvent).not.toHaveProperty('durableTiming')
      expect(streamed().find(event => event.type === 'run.started')?.ts).toBe(initialEvent.ts)
      expect(activated.startedAt!.getTime() - Date.parse(initialEvent.ts)).toBeGreaterThanOrEqual(5000)
      expect(live.durableTiming).toMatchObject({ activeSince: activated.startedAt!.toISOString(), elapsedMs: previousElapsed, status: 'running' })
      const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
      expect(history.messages.find(message => message.runId === initial.id)?.runTiming).toEqual(live.durableTiming)
      resolveProvider()
      await work
      await stream
      const terminal = streamed().find(event => event.type === 'run.finished')?.durableTiming
      const after = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
      expect(terminal).toMatchObject({ status: 'finished', activeSince: null })
      expect(terminal).toEqual(after.messages.find(message => message.runId === initial.id)?.runTiming)
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      resolveProvider()
      response.emit('close')
      await Promise.allSettled([stream, work])
    }
  }), 30_000)

  it('does not opt a fresh durable HTTP task into legacy terminal response schemas', () => fixture(async f => {
    const runtime = { tier: 'speed' as const, multiplierBps: 0, provider: 'fixture', modelName: 'fixture-main',
      baseUrl: 'https://provider.invalid/v1', apiKey: null, reasoningEffort: 'high' as const, reasoningEfforts: ['high' as const],
      visionEnabled: false, contextWindowTokens: 128000 }
    vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined)
    vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(runtime)
    env.agentDurableRolloutUserIds = [f.userId]
    const session = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '新持久问答' } })
    const result = await startLoopRun(f.userId, { novelId: f.novelId, sessionId: session.id, chapterId: f.chapterId,
      prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: result.runId } })
    expect(run.runtimeProtocolVersion).toBe(1)
    const spec = taskSpecSchema.parse(run.taskSpec)
    expect(spec.responseDeliveryProtocol).toBeUndefined()
    const { getToolsForMode } = await import('../../api/lib/agent/tools/registry.js')
    const { restrictToolsToTask } = await import('../../api/lib/agent/tool-authority.js')
    expect(restrictToolsToTask(getToolsForMode('build'), spec).some(tool => tool.name === 'task_respond')).toBe(false)
  }))

  it('a fresh add-volumes confirmation in an old session freezes only named creates and executes the real durable create path', () => fixture(async f => {
    await ready(f)
    vi.mocked(flags.resolveAgent2FeatureFlags).mockReturnValue({ ...flags.resolveAgent2FeatureFlags(f.userId), volume: true })
    const before = await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })
    await prisma.agentMessage.create({ data: { runId: f.runId, sessionId: f.sessionId, role: 'assistant', parts: [{ type: 'text',
      text: '请在目录里新增三个空卷，卷名是《第二卷 渡桥》《第三卷 灯塔》《第四卷 归港》。之后还可以挂细纲和核对卷序。' }] } })
    const admitted = await startLoopRun(f.userId, { novelId: f.novelId, sessionId: f.sessionId, prompt: '你帮我加', mode: 'build' }, { humanOrigin: 'http' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    const spec = taskSpecSchema.parse(run.taskSpec)
    expect(run.id).not.toBe(f.runId)
    expect(spec.scope.authorEffects).toMatchObject({ manuscript: false, structure: false, artifact: false })
    expect(spec.scope.volumeCreateIntent?.targets.map(target => target.title)).toEqual(['渡桥', '灯塔', '归港'])
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).taskSpec).toEqual(before.taskSpec)
    const state = await initializePersistedLoopRun(f.userId, run.id)
    expect(state.configuration.toolAuthority.find(tool => tool.name === 'volume_create')?.permission).toBe('allow')
    expect(state.configuration.toolAuthority.some(tool => tool.name === 'volume_update')).toBe(true)
    const { acquireRunLease } = await import('../../api/lib/agent/runtime-lease.js')
    const { saveExecutionState } = await import('../support/native-tool-test-state.js')
    const { executeDurableToolStep } = await import('../../api/lib/agent/runtime-tool-step.js')
    const lease = await acquireRunLease({ userId: f.userId, runId: run.id, ownerId: 'named-volume-fixture', claimId: randomUUID() })
    const current = await loadExecutionState(f.userId, run.id)
    await saveExecutionState(lease, { expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash,
      snapshot: { ...current.frame.state, messages: [...current.frame.state.messages, { role: 'assistant', content: null, toolCalls: ['渡桥', '灯塔', '归港', '渡桥'].map((title, index) => ({ id: `create-${index}`, name: 'volume_create', arguments: JSON.stringify({ title }) })) }] } })
    for (let index = 0; index < 4; index++) expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { observedState: { kind: 'volume' } } })
    expect(await prisma.volume.count({ where: { novelId: f.novelId } })).toBe(4)
    expect((await prisma.volume.findMany({ where: { novelId: f.novelId }, orderBy: { orderIndex: 'asc' } })).slice(1).map(volume => volume.title)).toEqual(['渡桥', '灯塔', '归港'])
    expect(await prisma.chapter.count({ where: { novelId: f.novelId } })).toBe(1)
    expect(fetch).not.toHaveBeenCalled()
  }))

  it('retains original HTTP bootstrap event identity after later goal activation binding', () => fixture(async f => {
    await ready(f)
    env.agentGoalEnabled = true
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    await pauseFreshBootstrap(f.userId, admitted.runId, 'SYNTHETIC_FAILURE')
    await continueLoopRun(f.userId, admitted.runId)
    await initializePersistedLoopRun(f.userId, admitted.runId)
    const history = await loadDurableEvents(f.userId, admitted.runId, 0)
    const originalPause = history.find(event => event.type === 'run.paused')!
    await stopLoopRun(f.userId, admitted.runId)
    const goal = await createAgentGoal(f.userId, { sessionId: f.sessionId }, { requestId: randomUUID(), objective: '保留原任务', options: { mode: 'build' } })
    try {
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
      // Replay the existing activation binding shape, not a new native issuer.
      await prisma.agentGoalExecution.create({ data: { goalId: goal.id, goalRevision: 1, epoch: 1n, continuationIndex: 1,
        runId: run.id, taskRootId: run.taskRootId, trigger: 'author', sourceEventId: `activation:${goal.id}:${run.id}` } })
      expect((await prisma.$transaction(tx => readFreshBootstrapAdmission(tx, f.userId, run.id))).goalSource).toBeNull()
      expect(await isDurablePauseResumed(f.userId, run.id, originalPause.seq)).toBe(true)
      await publishDurableEvents(f.userId, run.id)
      expect((await loadDurableEvents(f.userId, run.id, 0)).at(-1)?.type).toBe('run.paused')
      expect(fetch).not.toHaveBeenCalled()
    } finally { await prisma.agentGoal.delete({ where: { id: goal.id } }) }
  }))

  it.each(['http', 'legacy-http', 'unmarked-http', 'internal', 'rollout-disabled', 'tampered-command', 'altered-start'] as const)('first goal %s uses its original creation authority, never a user-role inference', scenario => fixture(async f => {
    await ready(f)
    env.agentGoalEnabled = true
    if (scenario === 'rollout-disabled') env.agentDurableRolloutUserIds = []
    const objective = '完整重写第一章正文。'
    const requestId = randomUUID()
    const goal = await createAgentGoal(f.userId, { sessionId: f.sessionId }, { requestId, objective,
      options: { mode: 'build', chapterId: f.chapterId, qualityMode: 'balanced', creativeFreedom: 'balanced' } },
    scenario === 'internal' ? undefined : { authenticatedHttp: true })
    try {
      if (scenario === 'legacy-http' || scenario === 'unmarked-http') {
        const revision = await prisma.agentGoalRevision.findUniqueOrThrow({ where: { goalId_revision: { goalId: goal.id, revision: 1 } } })
        const request = revision.request as { nativeAdmission: { envelope: object }; [key: string]: unknown }
        const { nativeAdmission, ...options } = request
        const historical = runtimeJson({ ...options, ...(scenario === 'legacy-http'
          ? { nativeAdmission: { version: 1, origin: 'http', envelope: nativeAdmission.envelope } } : {}) }).value
        await prisma.agentGoalRevision.update({ where: { goalId_revision: { goalId: goal.id, revision: 1 } }, data: { request: historical,
          authorityHash: runtimeJson({ objective: revision.objective, request: historical, novelId: f.novelId, userId: f.userId }).hash } })
      }
      if (scenario === 'tampered-command') await prisma.agentGoalCommand.update({ where: { userId_requestId: { userId: f.userId, requestId } }, data: { requestHash: '0'.repeat(64) } })
      await superviseAgentGoal(f.userId, f.sessionId, goal.id)
      if (scenario === 'tampered-command') {
        expect(await prisma.agentGoalExecution.count({ where: { goalId: goal.id } })).toBe(0)
        expect((await readAgentGoal(f.userId, f.sessionId))?.status).toBe('blocked')
        expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
        return
      }
      const binding = await prisma.agentGoalExecution.findFirstOrThrow({ where: { goalId: goal.id } })
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: binding.runId } })
      if (scenario === 'internal' || scenario === 'rollout-disabled' || scenario === 'unmarked-http') {
        expect(run.runtimeProtocolVersion).toBe(0)
        expect(taskSpecSchema.parse(run.taskSpec).scope.continuityReportProtocol).toBeUndefined()
        expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
        return
      }
      expect(run).toMatchObject({ runtimeProtocolVersion: 1, status: 'queued', taskRootId: binding.taskRootId })
      const scope = taskSpecSchema.parse(run.taskSpec).scope
      expect(scope.writingCoordinationProtocol).toBe(scenario === 'legacy-http' ? 1 : 2)
      if (scenario === 'legacy-http') expect(scope.continuityReportProtocol).toBeUndefined()
      else expect(scope.continuityReportProtocol).toBe(5)
      expect(binding).toMatchObject({ trigger: 'author', continuationIndex: 1, sourceEventId: `${goal.id}:1:1` })
      if (scenario === 'altered-start') {
        await prisma.agentRun.update({ where: { id: run.id }, data: { startRequest: { ...run.startRequest as object, qualityMode: 'premium' } } })
        await expect(prisma.$transaction(tx => readFreshBootstrapAdmission(tx, f.userId, run.id))).rejects.toMatchObject({ code: 'RUNTIME_BOOTSTRAP_SOURCE_REQUIRED' })
        expect(context.assembleContext).not.toHaveBeenCalled()
      } else {
        const initialized = await initializePersistedLoopRun(f.userId, run.id)
        expect(initialized.frame.state.messages.some(message => message.content === objective)).toBe(true)
        expect((await prisma.agentGoalExecution.findUniqueOrThrow({ where: { runId: run.id } })).taskRootId).toBe(run.taskRootId)
      }
      expect(executeAgentRun).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    } finally { await prisma.agentGoal.delete({ where: { id: goal.id } }) }
  }))

  it.each(['bootstrap-error', 'goal-pause'] as const)('first goal %s resumes the same unstarted root via the real goal control', scenario => fixture(async f => {
    await ready(f)
    env.agentGoalEnabled = true
    const goal = await createAgentGoal(f.userId, { sessionId: f.sessionId }, { requestId: randomUUID(), objective: '写第2至6章正文。',
      options: { mode: 'build' }, limits: { activeTimeLimitMs: 60_000 } }, { authenticatedHttp: true })
    try {
      await superviseAgentGoal(f.userId, f.sessionId, goal.id)
      const original = await prisma.agentRun.findFirstOrThrow({ where: { goalExecution: { goalId: goal.id } } })
      expect(original.runtimeProtocolVersion).toBe(1)
      expect(original.startRequest).not.toHaveProperty('creativeFreedom')
      expect(original.taskSpec).toMatchObject({ creativeFreedom: 'stable' })
      const budget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: original.taskRootId! } })
      if (scenario === 'bootstrap-error') {
        vi.mocked(context.assembleContext).mockRejectedValueOnce(new Error('synthetic initialization failure'))
        await realBootstrap.dispatchFreshDurableRun(f.userId, original.id)
      } else {
        const active = (await readAgentGoal(f.userId, f.sessionId))!
        await actOnAgentGoal(f.userId, f.sessionId, goal.id, { requestId: randomUUID(), expectedStateVersion: active.stateVersion, action: 'pause' })
      }
      const paused = (await readAgentGoal(f.userId, f.sessionId))!
      expect(paused.status).toBe(scenario === 'goal-pause' ? 'paused' : 'blocked')
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: original.id } })).status).toBe('paused')
      await expect(continueLoopRun(f.userId, original.id)).rejects.toMatchObject({ code: 'GOAL_RESUME_REQUIRED' })
      env.agentDurableRolloutUserIds = []
      const resumed = await actOnAgentGoal(f.userId, f.sessionId, goal.id, { requestId: randomUUID(), expectedStateVersion: paused.stateVersion, action: 'resume' })
      expect(resumed).toMatchObject({ phase: 'executing', activeSince: expect.any(String) })
      expect(resumed.activeTimeMs).toBe(paused.activeTimeMs)
      await superviseAgentGoal(f.userId, f.sessionId, goal.id)
      expect(await prisma.agentGoalExecution.count({ where: { goalId: goal.id } })).toBe(1)
      expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: original.taskRootId! } })).toEqual(budget)
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: original.id } })).status).toBe('queued')
      const current = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
      expect((await prisma.agentGoalExecution.findUniqueOrThrow({ where: { runId: original.id } })).epoch).toBe(current.epoch)
      await initializePersistedLoopRun(f.userId, original.id)
      expect(await prisma.agentExecutionState.count({ where: { taskRootId: original.taskRootId! } })).toBe(1)
      expect(await prisma.aiUsageLog.count({ where: { userId: f.userId } })).toBe(0)
      await prisma.agentGoal.update({ where: { id: goal.id }, data: { activeSince: new Date(Date.now() - 60_001) } })
      await superviseAgentGoal(f.userId, f.sessionId, goal.id)
      expect((await readAgentGoal(f.userId, f.sessionId))?.status).toBe('budget_limited')
      expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: original.id } })).enabled).toBe(false)
      expect(fetch).not.toHaveBeenCalled()
    } finally { await prisma.agentGoal.delete({ where: { id: goal.id } }) }
  }))

  it.each(['bounded-write', 'conversation', 'research', 'internal', 'rollout-disabled'] as const)('%s freezes identity before dispatch, without upgrading old runs', scenario => fixture(async f => {
    await ready(f)
    if (scenario === 'rollout-disabled') env.agentDurableRolloutUserIds = []
    const prompt = scenario === 'bounded-write' ? '续写下一章正文。' : scenario === 'research' ? '联网搜索《合成作品》，研究叙事技巧。' : '你好'
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, prompt, mode: 'build' },
      scenario === 'internal' ? {} : { humanOrigin: 'http' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    const spec = taskSpecSchema.parse(run.taskSpec)
    if (scenario === 'internal' || scenario === 'rollout-disabled') {
      expect(run.runtimeProtocolVersion).toBe(0)
      expect(run.taskRootId).toBeNull()
      expect(spec.scope.capabilityCatalog).toBeUndefined()
      expect(executeAgentRun).toHaveBeenCalledWith(expect.objectContaining({ runId: run.id }))
      return
    }
    expect(run).toMatchObject({ runtimeProtocolVersion: 1, status: 'queued', taskRootId: spec.id })
    expect(dispatchFreshDurableRun).toHaveBeenCalledWith(f.userId, run.id)
    expect(executeAgentRun).not.toHaveBeenCalled()
    expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: run.id } })).enabled).toBe(true)
    expect(await prisma.agentExecutionState.count({ where: { taskRootId: spec.id } })).toBe(0)
    const source = await prisma.$transaction(tx => readFreshBootstrapAdmission(tx, f.userId, run.id))
    expect(source.root.requestSnapshot).toEqual([{ type: 'text', text: prompt }])
    if (scenario === 'bounded-write') expect(spec.scope).toMatchObject({ writingCoordinationProtocol: 2, continuityReportProtocol: 5 })
    else expect(spec.scope.writingCoordinationProtocol).toBeUndefined()
    const initial = await initializePersistedLoopRun(f.userId, run.id)
    expect(initial.originalSpec).toEqual(source.root.specSnapshot)
    expect(initial.frame.state.messages.at(-1)?.content).toBe(prompt)
    expect(initial.configuration.tools.map(tool => tool.function.name)).toEqual(initial.configuration.toolAuthority.map(tool => tool.name))
    const before = { configuration: initial.head.configurationHash, frame: initial.frame.snapshotHash, budget: await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: spec.id } }) }
    vi.mocked(context.assembleContext).mockRejectedValueOnce(new Error('A saved frame must not assemble again'))
    expect((await initializePersistedLoopRun(f.userId, run.id)).head.configurationHash).toBe(before.configuration)
    expect((await loadExecutionState(f.userId, run.id)).frame.snapshotHash).toBe(before.frame)
    expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: spec.id } })).toEqual(before.budget)
    expect(await pauseFreshBootstrap(f.userId, run.id, 'SYNTHETIC_FAILURE')).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  }))

  it.each(['bootstrap-error', 'user-stop', 'tampered-resume'] as const)('%s preserves the original request/budget and resumes without replaying an old terminal event', scenario => fixture(async f => {
    await ready(f)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    const root = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: run.taskRootId! } })
    const budget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: root.id } })
    if (scenario === 'user-stop') await stopLoopRun(f.userId, run.id)
    else {
      vi.mocked(context.assembleContext).mockRejectedValueOnce(new DataAccessError(409, 'SYNTHETIC_CONTEXT_UNAVAILABLE', 'synthetic'))
      await realBootstrap.dispatchFreshDurableRun(f.userId, run.id)
    }
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('paused')
    env.agentDurableRolloutUserIds = [] // stopping rollout never rewrites an admitted task
    const continued = await continueLoopRun(f.userId, run.id)
    expect(continued.runId).toBe(run.id)
    expect(continued.eventStartSeq).toBeGreaterThan(0)
    expect(await loadDurableEvents(f.userId, run.id, continued.eventStartSeq!)).toEqual([])
    const history = await loadDurableEvents(f.userId, run.id, 0)
    const paused = history.find(event => event.type === 'run.paused')!
    expect(history.at(-1)).toMatchObject({ type: 'run.started', authorContinue: { afterSeq: paused.seq } })
    expect(await isDurablePauseResumed(f.userId, run.id, paused.seq)).toBe(true)
    expect(await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })).toEqual({ ...root, status: 'active' })
    expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: root.id } })).toEqual(budget)
    expect(await prisma.agentOperation.count({ where: { taskRootId: root.id } })).toBe(0)
    expect(await prisma.aiUsageLog.count({ where: { agentRunId: run.id } })).toBe(0)
    expect(await prisma.agentExecutionFrame.count({ where: { taskRootId: root.id } })).toBe(0)
    expect(await prisma.agentMessage.count({ where: { runId: run.id, role: 'user' } })).toBe(1)
    expect(fetch).not.toHaveBeenCalled()
    if (scenario === 'tampered-resume') {
      const source = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: `bootstrap-resume:${(await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: run.id, type: 'execution.bootstrap.paused' } })).id}` } })
      await prisma.agentExecutionOutbox.update({ where: { id: source.id }, data: { payload: { ...(source.payload as object), inputHash: '0'.repeat(64) } } })
      await expect(isDurablePauseResumed(f.userId, run.id, paused.seq)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    } else {
      await stopLoopRun(f.userId, run.id)
      await publishDurableEvents(f.userId, run.id)
      const stopped = (await loadDurableEvents(f.userId, run.id, continued.eventStartSeq!)).at(-1)!
      expect(stopped.type).toBe('run.paused')
      expect(await isDurablePauseResumed(f.userId, run.id, stopped.seq)).toBe(false)
    }
  }))

  it.each(['foreign', 'tampered-request', 'operation', 'unknown-usage', 'missing-legacy-source'] as const)('%s cannot acquire a fresh bootstrap recovery', scenario => fixture(async f => {
    await ready(f)
    if (scenario === 'missing-legacy-source') {
      await expect(pauseFreshBootstrap(f.userId, f.runId, 'FAILURE')).rejects.toMatchObject({ code: 'RUNTIME_BOOTSTRAP_SOURCE_REQUIRED' })
      return
    }
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    if (scenario === 'foreign') {
      await expect(prisma.$transaction(tx => readFreshBootstrapAdmission(tx, 'foreign-owner', run.id))).rejects.toThrow()
      return
    }
    if (scenario === 'tampered-request') await prisma.agentRun.update({ where: { id: run.id }, data: { startRequest: { prompt: '修改其他章节' } } })
    if (scenario === 'operation') await prisma.agentOperation.create({ data: { id: randomUUID(), taskRootId: run.taskRootId!, originRunId: run.id,
      operationKey: 'never-replay', kind: 'provider', action: 'chat', inputSnapshot: {}, inputHash: runtimeJson({}).hash } })
    if (scenario === 'unknown-usage') await unknownUsage(f.userId, f.novelId, run.id)
    await expect(pauseFreshBootstrap(f.userId, run.id, 'FAILURE')).rejects.toMatchObject({ code: scenario === 'tampered-request' ? 'RUNTIME_BOOTSTRAP_SOURCE_REQUIRED' : 'RUNTIME_STATE_REQUIRED' })
    const assembleCalls = vi.mocked(context.assembleContext).mock.calls.length
    await realBootstrap.dispatchFreshDurableRun(f.userId, run.id)
    expect(context.assembleContext).toHaveBeenCalledTimes(assembleCalls)
    expect(await prisma.agentExecutionState.count({ where: { taskRootId: run.taskRootId! } })).toBe(0)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('queued')
    expect(fetch).not.toHaveBeenCalled()
  }))

  it('discovers a queued no-frame admission and dispatches the original native task only once', () => fixture(async f => {
    await ready(f)
    const failures = observeBootstrapFailures()
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    // Admission dispatch is intentionally async. Let its no-op fixture finish
    // before the recovery scan becomes the sole real dispatcher for this case.
    await vi.waitFor(() => expect(dispatchFreshDurableRun).toHaveBeenCalledWith(f.userId, admitted.runId))
    const execute = vi.spyOn(executor, 'runReviewedDurableExecution').mockImplementation(async lease => ({ kind: 'needs_attention', reason: 'synthetic boundary', frame: (await loadExecutionState(lease.userId, lease.runId)).frame }))
    // Discovery is global: another parallel fixture can precede this owner.
    // Exercise this exact source, never spend the one-shot mock on a peer run.
    vi.mocked(dispatchFreshDurableRun).mockImplementation(async (userId, runId) => {
      if (runId === admitted.runId) await realBootstrap.dispatchFreshDurableRun(userId, runId)
    })
    expect(await recoverDurableLoopRuns()).toContainEqual({ runId: admitted.runId, status: 'dispatched' })
    expect(execute, await bootstrapDiagnostic(admitted.runId, failures)).toHaveBeenCalledTimes(1)
    expect(executeAgentRun).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  }))

  it('a Stop during context assembly revokes the original admission before any frame or provider request', () => fixture(async f => {
    await ready(f)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const original = vi.mocked(context.assembleContext).getMockImplementation()!
    vi.mocked(context.assembleContext).mockImplementationOnce(async input => { await blocked; return original(input) })
    const work = realBootstrap.dispatchFreshDurableRun(f.userId, admitted.runId)
    try {
      await vi.waitFor(() => expect(context.assembleContext).toHaveBeenCalledTimes(1))
      await stopLoopRun(f.userId, admitted.runId)
    } finally { release() }
    await work
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    expect(run.status).toBe('paused')
    expect(await prisma.agentExecutionState.count({ where: { taskRootId: run.taskRootId! } })).toBe(0)
    expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: run.id } })).enabled).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  }))

  it.each(['fee-race', 'stop-after-lease'] as const)('%s is rechecked inside the original lease before the first frame', scenario => fixture(async f => {
    await ready(f)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    const budget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: run.taskRootId! } })
    const initialize = executionState.initializeExecutionState
    vi.spyOn(executionState, 'initializeExecutionState').mockImplementationOnce(async (lease, input) => {
      expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: run.id } })).ownerId).toBe(lease.ownerId)
      if (scenario === 'stop-after-lease') await stopLoopRun(f.userId, run.id)
      else await unknownUsage(f.userId, f.novelId, run.id)
      return initialize(lease, input)
    })
    await realBootstrap.dispatchFreshDurableRun(f.userId, run.id)
    expect(await prisma.agentExecutionState.count({ where: { taskRootId: run.taskRootId! } })).toBe(0)
    expect(await prisma.agentExecutionFrame.count({ where: { taskRootId: run.taskRootId! } })).toBe(0)
    expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: run.taskRootId! } })).toEqual(budget)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(scenario === 'stop-after-lease' ? 'paused' : 'queued')
    expect(await prisma.aiUsageLog.count({ where: { agentRunId: run.id } })).toBe(scenario === 'fee-race' ? 1 : 0)
    expect(fetch).not.toHaveBeenCalled()
  }))

  it('a real DB-backed Continue stream waits for initialization instead of closing on its previous pause', () => fixture(async f => {
    await ready(f)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    await stopLoopRun(f.userId, admitted.runId)
    const resumed = await continueLoopRun(f.userId, admitted.runId)
    const response = new StreamResponse()
    const pending = streamDurableRun(f.userId, admitted.runId, resumed.eventStartSeq!, response as unknown as ExpressResponse)
    try {
      await vi.waitFor(() => expect(response.writeHead).toHaveBeenCalled())
      expect(response.writableEnded).toBe(false)
      await initializePersistedLoopRun(f.userId, admitted.runId)
      await vi.waitFor(() => expect(response.chunks.join('')).toContain(`id: ${resumed.eventStartSeq! + 1}\nevent: run.started`), { timeout: 2000, interval: 10 })
      expect(response.writableEnded).toBe(false)
    } finally { response.emit('close'); await pending }
    expect(fetch).not.toHaveBeenCalled()
  }))

  it('two dispatchers share the original frame and cannot overlap a live executor', () => fixture(async f => {
    await ready(f)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt: '你好', mode: 'build' }, { humanOrigin: 'http' })
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const execute = vi.spyOn(executor, 'runReviewedDurableExecution').mockImplementation(async lease => {
      await blocked
      return { kind: 'needs_attention', reason: 'synthetic boundary', frame: (await loadExecutionState(lease.userId, lease.runId)).frame }
    })
    const first = realBootstrap.dispatchFreshDurableRun(f.userId, admitted.runId)
    try {
      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
      await realBootstrap.dispatchFreshDurableRun(f.userId, admitted.runId)
      expect(execute).toHaveBeenCalledTimes(1)
      expect(await prisma.agentTaskRoot.count({ where: { userId: f.userId, status: 'active' } })).toBe(1)
    } finally { release(); await first }
    expect(context.assembleContext).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
  }))

  it('current read-only policy narrows a fresh frozen writing catalog before the first model request', () => fixture(async f => {
    await ready(f)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, prompt: '续写下一章正文。', mode: 'build' }, { humanOrigin: 'http' })
    await prisma.agentSession.update({ where: { id: f.sessionId }, data: { sandboxMode: 'read_only' } })
    const initial = await initializePersistedLoopRun(f.userId, admitted.runId)
    expect(initial.configuration.toolAuthority.some(grant => grant.name === 'chapter_write')).toBe(false)
    expect(initial.configuration.tools.some(tool => tool.function.name === 'chapter_write')).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  }))

  async function runFreshWriter(reviewEffort: 'none' | 'low', signal: AbortSignal) {
    const lifecycle = createDurableTestLifecycle(signal, entry => console.info('[durable-quality-stage]', JSON.stringify(entry)))
    // Keep sampling opt-in: the timing control and covered run use the same
    // assertions without inspector startup cost.
    const stopCpu = process.env.CHEVOINK_TEST_CPU_PROFILE === '1' ? await startDurableTestCpuProfile() : undefined
    try { await fixture(async f => {
    await ready(f, reviewEffort)
    const failures = observeBootstrapFailures(lifecycle)
    // The derivative is owned by the native executor, not a parallel legacy job.
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    vi.spyOn(prices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
      rateCardId: 'fresh-writer-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
    const content = '他停在原地，尚未行动。'
    const scene = { purpose: '等候', goal: '保留当前位置', obstacle: '尚未行动', choice: '继续等待', cost: '耗费时间', turn: '停在原地',
      entryState: {}, exitState: {}, styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }
    let mainCalls = 0, criticCalls = 0
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      lifecycle.mockRequest()
      const body = JSON.parse(String(init.body))
      expect(body.model).toBe('fixture')
      let delta: object
      if (body.tools) {
        expect(body.reasoning_effort).toBe('high')
        mainCalls++
        if (mainCalls > 2) throw Error('Fresh completion must not request another main-model loop')
        const visible = body.tools.map((tool: { function: { name: string } }) => tool.function.name)
        for (const name of ['story_compiler_prepare', 'scene_task_build', 'chapter_read', 'chapter_write', 'chapter_bridge_commit']) expect(visible).toContain(name)
        delta = mainCalls === 1 ? { tool_calls: [
          { index: 0, id: 'fresh-prepare', type: 'function', function: { name: 'story_compiler_prepare', arguments: JSON.stringify({ chapterId: f.chapterId, intentSummary: '完整重写第一章正文' }) } },
          { index: 1, id: 'fresh-scenes', type: 'function', function: { name: 'scene_task_build', arguments: JSON.stringify({ tasks: [scene] }) } },
          { index: 2, id: 'fresh-read', type: 'function', function: { name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) } },
          { index: 3, id: 'fresh-writer', type: 'function', function: { name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content }) } },
          { index: 4, id: 'fresh-quality', type: 'function', function: { name: 'quality_analyze', arguments: JSON.stringify({ chapterId: f.chapterId }) } },
          { index: 5, id: 'fresh-continuity', type: 'function', function: { name: 'continuity_validate', arguments: JSON.stringify({ chapterId: f.chapterId }) } },
          { index: 6, id: 'fresh-commit', type: 'function', function: { name: 'chapter_bridge_commit', arguments: JSON.stringify({ chapterSummary: '仍停在原地' }) } },
        ] } : { content: '第一章已保存并完成核对。' }
      } else {
        criticCalls++
        expect(body.reasoning_effort).toBe(reviewEffort)
        expect(body.thinking?.type).not.toBe('enabled')
        if (criticCalls > 2) throw Error('A successful current-version report must not be paid twice')
        expect(body.messages[1].content).toContain(content)
        delta = { content: '{"findings":[]}' }
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const admitted = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, prompt: '完整重写第一章正文。', mode: 'build', qualityMode: 'balanced' }, { humanOrigin: 'http' })
    const initial = await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })
    expect(taskSpecSchema.parse(initial.taskSpec).scope).toMatchObject({ writingCoordinationProtocol: 2, continuityReportProtocol: 5 })
    await realBootstrap.dispatchFreshDurableRun(f.userId, admitted.runId)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: admitted.runId } })).status,
      await bootstrapDiagnostic(admitted.runId, failures)).toBe('completed')
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content, revision: 2 })
    const compilation = await prisma.storyCompilation.findFirstOrThrow({ where: { runId: admitted.runId }, include: { bridge: true } })
    expect(compilation).toMatchObject({ status: 'completed', bridge: { committedAt: expect.any(Date) }, validation: { independentCheck: 'complete', checkedRevision: 2 } })
    expect(await prisma.chapterQualityReport.findFirstOrThrow({ where: { runId: admitted.runId } })).toMatchObject({ chapterRevision: 2 })
    expect(criticCalls).toBe(2)
    expect(mainCalls).toBeGreaterThanOrEqual(1)
    expect(await prisma.agentOperation.count({ where: { taskRootId: initial.taskRootId!, kind: 'tool', action: 'chapter_write' } })).toBe(1)
    expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId, kind: 'usage' } })).toBe(fetcher.mock.calls.length)
    expect(executeAgentRun).not.toHaveBeenCalled()
    }, undefined, '修改本章', { lifecycle })
    } finally { if (stopCpu) console.info('[durable-quality-cpu]', JSON.stringify(await stopCpu())) }
  }

  it('runs a genuine fresh writer through real read, coordinated body/reviews/commit and natural completion',
    { timeout: DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS }, ({ signal }) => runFreshWriter('none', signal))
  it('runs a genuine fresh writer with low review reasoning through natural completion',
    { timeout: DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS }, ({ signal }) => runFreshWriter('low', signal))
})
