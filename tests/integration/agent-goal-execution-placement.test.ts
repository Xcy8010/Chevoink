import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../api/config/env.js'
import { prisma } from '../../api/lib/prisma.js'
import * as appReleases from '../../api/lib/app-releases.js'
import * as credits from '../../api/lib/credits.js'
import * as context from '../../api/lib/agent/context.js'
import { executeAgentRun } from '../../api/lib/agent/loop.js'
import { actOnAgentGoal, createAgentGoal, readAgentGoal } from '../../api/lib/agent/goal-service.js'
import { superviseAgentGoal } from '../../api/lib/agent/goal-supervisor.js'
import * as runs from '../../api/lib/agent/run-service.js'
import { activatePersistedDeviceRun } from '../../api/lib/agent/run-service.js'
import { loadDurableEvents, publishCommittedHistory } from '../../api/lib/agent/runtime-event-projection.js'
import { finalizeDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { prepareOperation } from '../../api/lib/agent/runtime-operations.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { acquireDeviceRunLease, acquireRunLease, releaseRunLease, withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { dispatchFreshDurableRun } from '../../api/lib/agent/runtime-bootstrap.js'
import { loadExecutionState, saveExecutionState } from '../../api/lib/agent/runtime-state.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'
import { DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS } from '../support/durable-test-lifecycle.js'

vi.mock('../../api/lib/agent/loop.js', () => ({ executeAgentRun: vi.fn(async () => {}) }))
vi.mock('../../api/lib/agent/runtime-bootstrap.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/runtime-bootstrap.js')>(),
  dispatchFreshDurableRun: vi.fn(async () => {}),
}))

const originalGoalEnabled = env.agentGoalEnabled
const originalRollout = env.agentDurableRolloutUserIds
const objective = '完整重写第一章正文。'

afterEach(() => {
  env.agentGoalEnabled = originalGoalEnabled
  env.agentDurableRolloutUserIds = originalRollout
  vi.mocked(dispatchFreshDurableRun).mockClear()
  vi.mocked(executeAgentRun).mockClear()
})

async function startGoal(f: { userId: string; runId: string; rootId: string; sessionId: string; chapterId: string }, plan: string, qualified = true, goalObjective = objective, compatibleClient = true) {
  env.agentGoalEnabled = true
  env.agentDurableRolloutUserIds = qualified ? [] : [f.userId]
  await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'completed' } })
  await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { status: 'completed' } })
  const window = credits.getCreditWindow()
  await prisma.creditAccount.create({ data: {
    userId: f.userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt,
    membershipPlan: plan, subscriptionStartedAt: new Date(Date.now() - 3600_000), subscriptionEndsAt: new Date(Date.now() + 3600_000),
  } })
  vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(qualified)
  vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(qualified)
  vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined)
  vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture',
    modelName: 'fixture', baseUrl: 'https://provider.invalid/v1', apiKey: 'synthetic-only', reasoningEffort: 'high',
    reasoningEfforts: ['high'], reasoningParameterMode: 'native', thinkingEnabled: false, visionEnabled: false, contextWindowTokens: null })
  vi.spyOn(context, 'assembleContext').mockImplementation(async input => ({
    messages: [{ role: 'user', content: input.prompt }], skillRoute: null, availableSkillVersions: [], timings: {},
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Synthetic goal placement test disallows provider requests') }))
  const goal = await createAgentGoal(f.userId, { sessionId: f.sessionId },
    { requestId: randomUUID(), objective: goalObjective, options: { mode: 'build', chapterId: f.chapterId, qualityMode: 'balanced', creativeFreedom: 'balanced' } }, { authenticatedHttp: true, ...(compatibleClient ? { clientPlacementProtocol: 1 } : {}) })
  await superviseAgentGoal(f.userId, f.sessionId, goal.id)
  const saved = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
  expect(saved).toMatchObject({ status: 'active', phase: 'executing', continuationIndex: 1, reasonCode: null })
  expect(saved.currentRunId).toBeTruthy()
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: saved.currentRunId! }, include: { goalExecution: true, taskRoot: true } })
  expect(run.goalExecution).toMatchObject({ goalId: goal.id, taskRootId: run.taskRootId })
  return { goal, run }
}

async function registerDevice(userId: string) {
  const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenVersion: true } })
  const deviceId = 'goal-' + randomUUID()
  await prisma.accountDeviceSession.create({ data: { id: deviceId, userId, tokenVersion, deviceName: 'Synthetic goal device',
    expiresAt: new Date(Date.now() + 3600_000) } })
  return { userId, deviceId, tokenVersion }
}


async function settleGoalRound(f: Parameters<typeof startGoal>[0], plan: string) {
  // The original round gives a short response, while the goal domain can
  // independently see that the cover has not been applied.
  const { goal, run } = await startGoal(f, plan, true, '请把这张图片设置为作品封面。')
  const rootId = run.taskRootId!
  const claimId = randomUUID()
  let lease
  if (run.taskRoot?.executionLocation === 'device') {
    lease = await acquireDeviceRunLease(await registerDevice(f.userId), { runId: run.id, claimId })
    await activatePersistedDeviceRun(lease)
  } else {
    await runs.initializePersistedLoopRun(f.userId, run.id)
    lease = await acquireRunLease({ userId: f.userId, runId: run.id, ownerId: 'synthetic-goal-round', claimId })
  }
  const current = await loadExecutionState(f.userId, run.id)
  const candidate = await saveExecutionState(lease, { expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash,
    snapshot: { ...current.frame.state, messages: [...current.frame.state.messages, { role: 'assistant', content: '已核对当前作品的封面状态。' }] } })
  const completion = await finalizeDurableTask(lease, { expectedRevision: candidate.revision, expectedHash: candidate.snapshotHash })
  expect(completion.kind).toBe('completed')
  return { goal, run, rootId, lease, current, completion }
}

describe.runIf(available)('goal execution placement in isolated PostgreSQL', () => {
  it.each([
    ['free', 'device'], ['plus', 'device'], ['pro69', 'cloud'], ['pro149', 'cloud'], ['pro299', 'cloud'], ['ultra', 'cloud'],
  ])('freezes a newly scheduled %s goal on %s', (plan, location) => fixture(async f => {
    const { goal, run } = await startGoal(f, plan)
    expect(run.taskRoot).toMatchObject({ executionLocation: location, placementProtocolVersion: 1 })
    if (location === 'device') expect((await readAgentGoal(f.userId, f.sessionId))?.activeSince).toBeNull()
    const source = await prisma.agentGoalRevision.findFirstOrThrow({ where: { goalId: goal.id, revision: 1 } })
    expect(source.request).toMatchObject({ nativeAdmission: { version: 3, placementProtocolVersion: 1 } })
    await vi.waitFor(() => {
      if (location === 'device') expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
      else expect(dispatchFreshDurableRun).toHaveBeenCalledWith(f.userId, run.id)
    })
    expect(executeAgentRun).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each([['plus', 'pro299', 'device'], ['ultra', 'free', 'cloud']])(
    'continues the completed %s round after moving to %s without rerouting', (plan, nextPlan, location) => fixture(async f => {
      const { goal, run, rootId, lease, current, completion } = await settleGoalRound(f, plan)
      const original = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
      const rootBudget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: rootId } })
      if (location === 'device') await publishCommittedHistory(f.userId, run.id)
      const archived = await loadDurableEvents(f.userId, run.id, 0)
      if (location === 'device') expect(archived.at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
      else expect(archived).toEqual([])
      await prisma.creditAccount.update({ where: { userId: f.userId }, data: { membershipPlan: nextPlan } })
      vi.mocked(credits.getModelTierRuntime).mockClear()
      const dispatch = vi.spyOn(runs, 'dispatchPlacedGoalContinuation').mockResolvedValue(undefined)
      try {
        await Promise.all([superviseAgentGoal(f.userId, f.sessionId, goal.id), superviseAgentGoal(f.userId, f.sessionId, goal.id)])
        const saved = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
        expect(saved).toMatchObject({ epoch: original.epoch, currentRevision: original.currentRevision, continuationIndex: 2, phase: 'executing' })
        if (location === 'device') expect(saved.activeSince).toBeNull()
        const next = await prisma.agentRun.findUniqueOrThrow({ where: { id: saved.currentRunId! },
          include: { taskRoot: true, goalExecution: true } })
        expect(next).toMatchObject({ status: 'queued', taskRootId: rootId, modelTier: run.modelTier,
          customModelId: run.customModelId, reasoningEffort: run.reasoningEffort, modelPriceSnapshot: run.modelPriceSnapshot,
          taskRoot: { executionLocation: location, inputHash: run.taskRoot!.inputHash, status: 'active' },
          goalExecution: { goalId: goal.id, epoch: original.epoch, trigger: 'goal_auto' } })
        expect(next.id).not.toBe(run.id)
        expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: rootId } })).toEqual(rootBudget)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: rootId, type: 'goal.continuation.admitted' } })).toBe(1)
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: rootId } } })).toBe(0)
        expect(credits.getModelTierRuntime).not.toHaveBeenCalled()
        expect(fetch).not.toHaveBeenCalled()
        if (location === 'device') expect(dispatch).not.toHaveBeenCalled()
        else expect(dispatch).toHaveBeenCalledExactlyOnceWith(f.userId, next.id)

        const resumed = await loadExecutionState(f.userId, next.id)
        expect(resumed.frame).toMatchObject({ revision: completion.frame.revision + 1, previousHash: completion.frame.snapshotHash,
          state: { phase: 'idle', turn: completion.frame.state.turn, nextOperationSequence: completion.frame.state.nextOperationSequence } })
        expect(resumed.frame.state.messages.slice(0, -1)).toEqual(completion.frame.state.messages)
        expect(resumed.head.configurationHash).toEqual(current.head.configurationHash)
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } })).toEqual({ status: 'completed' })
        await expect(withRunLease(lease, async () => true)).rejects.toMatchObject({ code: 'GOAL_EXECUTION_FENCED' })
        const successor = location === 'device'
          ? await acquireDeviceRunLease(await registerDevice(f.userId), { runId: next.id, claimId: randomUUID() })
          : await acquireRunLease({ userId: f.userId, runId: next.id, ownerId: 'synthetic-goal-successor', claimId: randomUUID() })
        try {
          if (location === 'device') await activatePersistedDeviceRun(successor)
          const request = runtimeJson({ synthetic: 'successor-accepted-provider' })
          const operation = await prepareOperation(successor, { key: 'exec:' + resumed.frame.state.nextOperationSequence,
            kind: 'provider', action: 'primary_text', input: request.value })
          const pending = await saveExecutionState(successor, {
            expectedRevision: resumed.frame.revision, expectedHash: resumed.frame.snapshotHash,
            snapshot: { ...resumed.frame.state, phase: 'awaiting_operation', pendingOperationId: operation.id,
              turn: resumed.frame.state.turn + 1, nextOperationSequence: resumed.frame.state.nextOperationSequence + 1 },
          })
          const observation = { source: 'reported', promptTokens: 120, completionTokens: 17, cacheHitTokens: null, cacheMissTokens: null }
          await prisma.agentProviderAttempt.create({ data: { id: randomUUID(), operationId: operation.id, attemptKey: 'synthetic-successor',
            runId: next.id, ownerEpoch: successor.epoch, provider: 'fixture', model: 'fixture',
            requestHash: request.hash, requestSnapshot: request.value, status: 'succeeded', dispatchedAt: new Date(),
            usageReceipt: { create: { ...observation, observationHash: runtimeJson(observation).hash, settlementStatus: 'settled' } },
          } })
          await publishCommittedHistory(f.userId, next.id)
          const followupEvents = await loadDurableEvents(f.userId, next.id, 0)
          expect(followupEvents.some(item => item.type === 'run.finished')).toBe(false)
          expect(followupEvents.at(-1)).toMatchObject({ runId: next.id, type: 'execution.progress', stage: 'model', revision: pending.revision })
        } finally { await releaseRunLease(successor) }

        await publishCommittedHistory(f.userId, run.id)
        const replay = await loadDurableEvents(f.userId, run.id, 0)
        const terminal = replay.at(-1)
        expect(terminal).toMatchObject({ runId: run.id, type: 'run.finished', status: 'succeeded',
          outputSummary: '已核对当前作品的封面状态。', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } })
        if (location === 'device') expect(replay).toEqual(archived)
        expect(await loadDurableEvents(f.userId, run.id, terminal!.seq - 1)).toEqual([terminal])
        expect(await loadDurableEvents(f.userId, run.id, terminal!.seq)).toEqual([])
      } finally { dispatch.mockRestore() }
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each(['unknown-usage', 'explicit-cancel', 'changed-manuscript', 'unresolved-provider'] as const)(
    'keeps the completed original round fenced on %s', reason => fixture(async f => {
      const { goal, run, rootId, completion } = await settleGoalRound(f, 'free')
      const original = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
      let attemptId: string | undefined
      if (reason === 'unknown-usage') {
        await prisma.agentGoalUsage.create({ data: { goalId: goal.id, runId: run.id, status: 'unknown', sourceKey: randomUUID() } })
      } else if (reason === 'explicit-cancel') {
        await actOnAgentGoal(f.userId, f.sessionId, goal.id,
          { requestId: randomUUID(), expectedStateVersion: original.stateVersion, action: 'cancel' }, { authenticatedHttp: true })
      } else if (reason === 'changed-manuscript') {
        await prisma.novel.update({ where: { id: run.novelId }, data: { manuscriptRevision: { increment: 1 } } })
      } else {
        const request = runtimeJson({ synthetic: 'unknown-provider-result' })
        const opId = randomUUID()
        attemptId = randomUUID()
        await prisma.agentOperation.create({ data: { id: opId, operationKey: 'synthetic-unknown', taskRootId: rootId, originRunId: run.id,
          kind: 'provider', action: 'primary_text', inputHash: request.hash, inputSnapshot: request.value, status: 'unknown' } })
        await prisma.agentProviderAttempt.create({ data: { id: attemptId, attemptKey: 'synthetic', operationId: opId, runId: run.id,
          ownerEpoch: 1n, provider: 'fixture', model: 'fixture', requestHash: request.hash, requestSnapshot: request.value, status: 'unknown', dispatchedAt: new Date() } })
      }
      await superviseAgentGoal(f.userId, f.sessionId, goal.id)
      const saved = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
      expect(saved).toMatchObject({ currentRunId: run.id, continuationIndex: 1,
        ...(reason === 'explicit-cancel' ? { status: 'cancelled' } : { status: 'active', phase: 'reconciling' }) })
      expect((await loadExecutionState(f.userId, run.id)).frame.snapshotHash).toEqual(completion.frame.snapshotHash)
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: rootId, type: 'goal.continuation.admitted' } })).toBe(0)
      if (attemptId) expect(await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: attemptId } }))
        .toMatchObject({ status: 'unknown', result: null })
      expect(fetch).not.toHaveBeenCalled()
    }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each(['free', 'pro69'])('continues to admit legacy %s goals after server test enrollment', plan => fixture(async f => {
    const { goal, run } = await startGoal(f, plan, true, objective, false)
    expect(run.taskRoot).toBeNull()
    const source = await prisma.agentGoalRevision.findFirstOrThrow({ where: { goalId: goal.id, revision: 1 } })
    expect(source.request).not.toHaveProperty('nativeAdmission')
    expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it('preserves the old durable rollout for a goal without test qualification', () => fixture(async f => {
    const { goal, run } = await startGoal(f, 'free', false)
    expect(run.taskRoot).toMatchObject({ executionLocation: null, placementProtocolVersion: null })
    const source = await prisma.agentGoalRevision.findFirstOrThrow({ where: { goalId: goal.id, revision: 1 } })
    expect(source.request).toMatchObject({ nativeAdmission: { version: 2 } })
    await vi.waitFor(() => expect(dispatchFreshDurableRun).toHaveBeenCalledWith(f.userId, run.id))
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it('parks an unfinished goal whose placed execution already ended without dispatching a replacement', () => fixture(async f => {
    const { goal, run } = await startGoal(f, 'free')
    await prisma.agentRun.update({ where: { id: run.id }, data: { status: 'completed' } })
    await prisma.agentTaskRoot.update({ where: { id: run.taskRootId! }, data: { status: 'completed' } })
    vi.mocked(credits.getModelTierRuntime).mockClear()
    await superviseAgentGoal(f.userId, f.sessionId, goal.id)
    const parked = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
    expect(parked).toMatchObject({ currentRunId: run.id, continuationIndex: 1, phase: 'reconciling',
      reasonCode: 'GOAL_RECONCILIATION_REQUIRED', nextEligibleAt: null })
    await superviseAgentGoal(f.userId, f.sessionId, goal.id)
    expect(await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })).toEqual(parked)
    expect(await prisma.agentGoalExecution.count({ where: { goalId: goal.id } })).toBe(1)
    expect(credits.getModelTierRuntime).not.toHaveBeenCalled()
    expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
    expect(executeAgentRun).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)


  it('reopens a paused uninitialized device goal on the same queued run without cloud dispatch', () => fixture(async f => {
    const { goal, run } = await startGoal(f, 'plus')
    const beforePause = await readAgentGoal(f.userId, f.sessionId)
    const paused = await actOnAgentGoal(f.userId, f.sessionId, goal.id,
      { requestId: randomUUID(), expectedStateVersion: beforePause!.stateVersion, action: 'pause' }, { authenticatedHttp: true })
    await prisma.creditAccount.update({ where: { userId: f.userId }, data: { membershipPlan: 'pro69' } })
    await actOnAgentGoal(f.userId, f.sessionId, goal.id,
      { requestId: randomUUID(), expectedStateVersion: paused.stateVersion, action: 'resume' }, { authenticatedHttp: true })
    const current = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
    expect(current).toMatchObject({ phase: 'executing', continuationIndex: 1, currentRunId: run.id })
    const revived = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id }, include: { goalExecution: true, taskRoot: true } })
    expect(revived).toMatchObject({ status: 'queued', taskRoot: { id: run.taskRootId, executionLocation: 'device' },
      goalExecution: { epoch: current.epoch }, modelPriceSnapshot: run.modelPriceSnapshot })
    expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it('counts only the valid device lease window when B takes over before the supervisor', () => fixture(async f => {
    const { goal, run } = await startGoal(f, 'free')
    const read = () => prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
    const budget = () => prisma.agentGoalBudget.findUniqueOrThrow({ where: { goalId: goal.id } })
    await superviseAgentGoal(f.userId, f.sessionId, goal.id)
    expect(await read()).toMatchObject({ currentRunId: run.id, activeSince: null })
    expect((await budget()).activeTimeMs).toBe(0n)

    const a = await registerDevice(f.userId)
    const aLease = await acquireDeviceRunLease(a, { runId: run.id, claimId: randomUUID() })
    await activatePersistedDeviceRun(aLease)
    const frame = (await loadExecutionState(f.userId, run.id)).frame
    expect((await read()).activeSince).toBeInstanceOf(Date)
    const started = new Date(Date.now() - 60_000)
    const expired = new Date(started.getTime() + 30_000)
    await prisma.agentGoal.update({ where: { id: goal.id }, data: { activeSince: started } })
    await prisma.agentRunLease.update({ where: { runId: run.id }, data: { expiresAt: expired } })

    const b = await registerDevice(f.userId)
    const bLease = await acquireDeviceRunLease(b, { runId: run.id, claimId: randomUUID() })
    expect(bLease.epoch).toBeGreaterThan(aLease.epoch)
    expect((await budget()).activeTimeMs).toBe(30_000n)
    expect(await read()).toMatchObject({ currentRunId: run.id, activeSince: null })
    await superviseAgentGoal(f.userId, f.sessionId, goal.id)
    expect((await budget()).activeTimeMs).toBe(30_000n)

    await activatePersistedDeviceRun(bLease)
    expect((await loadExecutionState(f.userId, run.id)).frame.snapshotHash).toBe(frame.snapshotHash)
    expect((await read()).activeSince!.getTime()).toBeGreaterThan(expired.getTime())
    await expect(releaseRunLease(aLease)).resolves.toBe(false)
    expect((await read()).activeSince).toBeInstanceOf(Date)
    await expect(releaseRunLease(bLease)).resolves.toBe(true)
    expect((await read()).activeSince).toBeNull()
    expect((await budget()).activeTimeMs).toBeGreaterThanOrEqual(30_000n)
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)


  it('does not resume or create an attempt while the original goal usage is unknown', () => fixture(async f => {
    const { goal, run } = await startGoal(f, 'free')
    const beforePause = await readAgentGoal(f.userId, f.sessionId)
    const paused = await actOnAgentGoal(f.userId, f.sessionId, goal.id,
      { requestId: randomUUID(), expectedStateVersion: beforePause!.stateVersion, action: 'pause' }, { authenticatedHttp: true })
    const evidence = { sourceKey: 'fixture-unknown:' + run.id, runId: run.id, goalId: goal.id, status: 'unknown', reservedTokens: 21n }
    await prisma.agentGoalUsage.create({ data: evidence })
    await expect(actOnAgentGoal(f.userId, f.sessionId, goal.id,
      { requestId: randomUUID(), expectedStateVersion: paused.stateVersion, action: 'resume' }, { authenticatedHttp: true }))
      .rejects.toMatchObject({ code: 'GOAL_RECONCILIATION_REQUIRED' })
    expect(await prisma.agentGoalUsage.findUnique({ where: { sourceKey: evidence.sourceKey } })).toMatchObject(evidence)
    expect(await prisma.agentGoalExecution.count({ where: { goalId: goal.id } })).toBe(1)
    expect(await prisma.agentProviderAttempt.count({ where: { runId: run.id } })).toBe(0)
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)


  it('reopens the exact paused device root after an upgrade, with the old model, price, budget and epoch fence', () => fixture(async f => {
    const { goal, run } = await startGoal(f, 'free')
    const a = await registerDevice(f.userId)
    const lease = await acquireDeviceRunLease(a, { runId: run.id, claimId: randomUUID() })
    await activatePersistedDeviceRun(lease)
    const saved = await loadExecutionState(f.userId, run.id)
    const budget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: lease.taskRootId } })
    const beforePause = await readAgentGoal(f.userId, f.sessionId)
    const paused = await actOnAgentGoal(f.userId, f.sessionId, goal.id,
      { requestId: randomUUID(), expectedStateVersion: beforePause!.stateVersion, action: 'pause' }, { authenticatedHttp: true })
    await prisma.creditAccount.update({ where: { userId: f.userId }, data: { membershipPlan: 'ultra' } })
    vi.mocked(credits.getModelTierRuntime).mockClear()
    vi.mocked(credits.assertCreditAccess).mockClear()
    const resume = { requestId: randomUUID(), expectedStateVersion: paused.stateVersion, action: 'resume' as const }
    const accepted = await actOnAgentGoal(f.userId, f.sessionId, goal.id, resume, { authenticatedHttp: true })
    expect(await actOnAgentGoal(f.userId, f.sessionId, goal.id, resume, { authenticatedHttp: true })).toEqual(accepted)
    const nextGoal = await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } })
    const resumed = await prisma.agentRun.findUniqueOrThrow({ where: { id: nextGoal.currentRunId! }, include: { goalExecution: true } })
    expect(resumed).toMatchObject({ taskRootId: run.taskRootId, status: 'queued', modelTier: run.modelTier,
      modelPriceSnapshot: run.modelPriceSnapshot, goalExecution: { goalId: goal.id, epoch: nextGoal.epoch, continuationIndex: 2 } })
    expect(resumed.id).not.toBe(run.id)
    const frame = await loadExecutionState(f.userId, resumed.id)
    expect(frame.frame.snapshotHash).toBe(saved.frame.snapshotHash)
    expect(frame.head.configurationHash).toBe(saved.head.configurationHash)
    expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: lease.taskRootId } })).toEqual(budget)
    expect(credits.getModelTierRuntime).not.toHaveBeenCalled()
    expect(credits.assertCreditAccess).not.toHaveBeenCalled()
    expect(dispatchFreshDurableRun).not.toHaveBeenCalled()
    await expect(withRunLease(lease, async () => true)).rejects.toMatchObject({ code: 'GOAL_EXECUTION_FENCED' })
    await expect(acquireRunLease({ userId: f.userId, runId: resumed.id, claimId: randomUUID(), ownerId: 'cloud-fixture' }))
      .rejects.toMatchObject({ code: 'RUNTIME_EXECUTION_LOCATION_MISMATCH' })
    const b = await registerDevice(f.userId)
    await expect(acquireDeviceRunLease(b, { runId: resumed.id, claimId: randomUUID() })).resolves.toMatchObject({ taskRootId: lease.taskRootId })
    expect(await prisma.agentProviderAttempt.count({ where: { runId: { in: [run.id, resumed.id] } } })).toBe(0)
  }), DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)
})
