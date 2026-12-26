import { randomUUID } from 'node:crypto'
import httpRequest from 'supertest'
import app from '../../api/app.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import type { StartAgentLoopRunResponse } from '../../shared/contracts/index.js'
import { Prisma } from '@prisma/client'
import { nextDeviceEffect } from '../../shared/contracts/agent-device-effect.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { describe, expect, it, vi } from 'vitest'
import { DataAccessError, prisma } from '../../api/lib/prisma.js'
import { env } from '../../api/config/env.js'
import * as appReleases from '../../api/lib/app-releases.js'
import { STALE_PERSONALIZATION_REQUEST } from '../../api/lib/agent/runtime-personalization.js'
import { encryptSecret } from '../../api/lib/secret-box.js'
import { captureAdminModelVersion } from '../../api/lib/model-lifecycle.js'
import { getCreditWindow, getTaskCreditUsage } from '../../api/lib/credits.js'
import { advanceDeviceExecution, runDurableExecution, runReviewedDurableExecution } from '../../api/lib/agent/runtime-executor.js'
import { publishCommittedHistory } from '../../api/lib/agent/runtime-event-projection.js'
import { initializeExecutionState, loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { pauseDurableTask, pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { modelRouteRevision } from '../../api/lib/agent/runtime-model-cursor.js'
import { acquireDeviceRunLease, renewRunLease } from '../../api/lib/agent/runtime-lease.js'
import { resumeDurableTask, resumeDurableTaskInTransaction } from '../../api/lib/agent/runtime-resume.js'
import { continueLoopRun, startLoopRun } from '../../api/lib/agent/run-service.js'
import { listLoopSessionMessages } from '../../api/lib/agent/session-messages.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { recordProviderUsage } from '../../api/lib/agent/runtime-operations.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { modelPool, waitForCapacity } from '../../api/lib/agent/runtime-capacity.js'
import { publishWait } from '../../api/lib/agent/runtime-wait.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

const first = { provider: 'openrouter', model: 'fixture-denied', baseUrl: 'https://denied.invalid/v1' }
const backup = { provider: 'openrouter', model: 'fixture-healthy', baseUrl: 'https://healthy.invalid/v1' }
const selected = { source: 'candidate' as const, candidateId: 'weighted-fixture' }
const reasoningEffort = 'low' as const

describe.runIf(available)('Light Agent routing with persisted provider receipts', () => {
  it('orders ready tickets across two workers and ignores released waits', () => fixture(async free => {
    await fixture(async paid => {
      const window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: paid.userId, dailyAllowanceMilli: 100000,
        periodStartedAt: window.startedAt, periodEndsAt: window.endsAt, membershipPlan: 'plus',
        subscriptionStartedAt: new Date(Date.now() - 60000), subscriptionEndsAt: new Date(Date.now() + 3600000) } })
      const earlier = await claim(free, 'free-worker')
      const later = await claim(paid, 'paid-worker')
      const model = { provider: 'fixture', modelName: randomUUID() }
      await publishWait(earlier, 'model', modelPool(model))
      await publishWait(later, 'model', modelPool(model))
      const admitted: string[] = []
      const signal = AbortSignal.timeout(10000)
      const enter = async (lease: typeof earlier) => {
        expect(await waitForCapacity(lease, signal, model, 0, true)).toBe(false)
        admitted.push(lease.runId)
      }
      await Promise.all([enter(earlier), enter(later)])
      expect(admitted).toEqual([paid.runId, free.runId])
      expect(await prisma.agentProviderAttempt.count({ where: { runId: { in: admitted } } })).toBe(0)
    })
  }), 20000)

  it.each([
    { placement: 'cloud', rejection: 403, exhausted: false },
    { placement: 'cloud', rejection: 401, exhausted: true },
    { placement: 'device', rejection: 401, exhausted: false },
    { placement: 'device', rejection: 404, exhausted: false },
    { placement: 'cloud', rejection: 429, exhausted: false },
    { placement: 'device', rejection: 403, exhausted: true },
    { placement: 'cloud', rejection: null, exhausted: false },
    { placement: 'device', rejection: null, exhausted: false },
  ] as const)('$placement handles $rejection (all routes reject: $exhausted)', async ({ placement, rejection, exhausted }) => {
    const physical = placement === 'device' && !exhausted
    const physicalId = randomUUID()
    const alternative = { label: '备用模型', provider: backup.provider, modelName: backup.model,
      baseUrl: backup.baseUrl, apiKeyCiphertext: encryptSecret('fixture-key-healthy') }
    const config = await prisma.aiModelConfig.create({ data: {
      key: randomUUID(), tier: 'lite', enabled: true, selectable: true, provider: first.provider,
      modelName: first.model, baseUrl: first.baseUrl, apiKeyCiphertext: encryptSecret('fixture-key-denied'), displayName: '合成轻量模型',
      metadata: { reasoningEfforts: [reasoningEffort], defaultReasoningEffort: reasoningEffort,
        ...(physical ? { routes: [{ ...alternative, id: physicalId, enabled: true }] }
          : { weightedRoutes: { primaryWeight: 50, candidates: [{ ...alternative, id: selected.candidateId, weight: 50 }] } }) },
    } })
    try {
      await fixture(async f => {
        await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { executionLocation: placement, placementProtocolVersion: 1 } })
        await prisma.agentRun.update({ where: { id: f.runId }, data: {
          status: 'running', startedAt: new Date(), modelTier: 'lite', reasoningEffort, modelConfigId: config.id, modelConfigRevision: config.revision,
        } })
        const window = getCreditWindow()
        await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
        const getLease = async () => {
          if (placement === 'cloud') return claim(f)
          const user = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
          const deviceId = randomUUID()
          await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion: user.tokenVersion,
            deviceName: 'synthetic device', expiresAt: new Date(Date.now() + 60_000) } })
          return acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion: user.tokenVersion }, { runId: f.runId, claimId: randomUUID() })
        }
        const lease = await getLease()
        const weightedRoute = physical ? undefined : { source: 'primary' as const }
        const route = { provider: first.provider, model: first.model, endpoint: first.baseUrl + '/chat/completions', reasoningEffort,
          ...(weightedRoute ? { weightedRoute } : {}) }
        const messages = [{ role: 'user' as const, content: '请简短解释什么是章节标题。' }]
        await initializeExecutionState(lease, {
          configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
            model: { tier: 'lite', modelConfigId: config.id, modelConfigRevision: config.revision, provider: first.provider,
              modelName: first.model, ...(weightedRoute ? { weightedRoute } : {}), customModelId: null, reasoningEffort, routeRevision: modelRouteRevision(route),
              tokenPrice: { version: 'credits-v1-exact', modelTier: 'lite', multiplierBps: 10000 } },
            tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
          snapshot: { version: 1, turn: 0, phase: 'idle', nextOperationSequence: 0, checkpointIndex: 0,
            pendingOperationId: null, messages, successfulToolSignatures: [] },
        })
        const connectionLost = rejection === null
        const shouldPause = exhausted || connectionLost
        let backupUnavailable: boolean = exhausted
        const fetcher = vi.fn(async (_url: string, request: RequestInit) => {
          if (rejection === null) throw new Error('synthetic interrupted provider request')
          const body = JSON.parse(String(request.body))
          if (body.model === first.model && rejection === 429) return Response.json({
            error: { message: 'rate limit' }, usage: { prompt_tokens: 0, completion_tokens: 0 },
          }, { status: rejection, headers: { 'Retry-After': '1' } })
          if (body.model === first.model || backupUnavailable) return Response.json({ error: { message: 'synthetic provider rejection' } }, { status: rejection })
          const chunk = { choices: [{ delta: { content: '这是章节的名字。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 700, completion_tokens: 500 } }
          return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
        })
        vi.stubGlobal('fetch', fetcher)
        const signal = new AbortController().signal
        if (placement === 'device') {
          let progress: Awaited<ReturnType<typeof advanceDeviceExecution>> = 'progress'
          for (let effect = 0; effect < 12 && progress === 'progress'; effect++) {
            const cursor = await readDeviceEffectCursor(lease)
            progress = await advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal)
            if (!shouldPause && fetcher.mock.calls.length === 2) break
          }
          expect(progress).toBe(shouldPause ? 'stopped' : 'progress')
        } else {
          const result = connectionLost ? await runReviewedDurableExecution(lease, signal) : await runDurableExecution(lease, signal)
          expect(result).toMatchObject({ kind: shouldPause ? 'needs_attention' : 'completion_review' })
        }
        if (connectionLost) {
          expect(fetcher).toHaveBeenCalledOnce()
          expect(await prisma.agentProviderAttempt.findFirst({ where: { runId: f.runId } })).toMatchObject({ status: 'unknown' })
          expect(await prisma.agentRun.findUnique({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
          expect(await prisma.agentExecutionOutbox.findFirst({ where: { runId: f.runId, type: 'run.paused' } }))
            .toMatchObject({ payload: { reason: 'model_receipt_pending' } })
          return
        }
        const calls = fetcher.mock.calls.map(([url, request]) => ({ url, request: JSON.parse(String(request.body)) }))
        const lines = rejection === 429 ? [first, first, backup] : [first, backup]
        expect(calls.map(call => call.request.model)).toEqual(lines.map(line => line.model))
        expect(calls.map(call => call.url)).toEqual(lines.map(line => line.baseUrl + '/chat/completions'))
        expect(calls[0].request.messages).toEqual(calls[1].request.messages)
        const attempts = await prisma.agentProviderAttempt.findMany({ where: { runId: f.runId }, orderBy: { createdAt: 'asc' } })
        expect(attempts.map(attempt => attempt.status)).toEqual([...lines.slice(1).map(() => 'failed'), exhausted ? 'failed' : 'succeeded'])
        expect(attempts[0].result).toEqual({ outcome: 'failed', result: { httpStatus: rejection } })
        expect(new Set(attempts.map(attempt => attempt.operationId)).size).toBe(lines.length)
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId, idempotencyKey: 'operation:' + attempts[0].operationId } })).toBe(0)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'model.route.failed_over' } })).toBe(1)
        expect(await getTaskCreditUsage(f.userId, f.runId)).toMatchObject({ unresolvedProviderAttempts: 0 })
        if (exhausted) {
          expect(await prisma.agentRun.findUnique({ where: { id: f.runId } })).toMatchObject({
            status: 'paused', errorMessage: rejection === 401 ? '供应商模型认证失败，请联系管理员或稍后重试。' : '模型供应商过于繁忙，请稍后重试',
          })
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
          expect(pause).toMatchObject({ payload: { reason: rejection === 401 ? 'provider_auth_error' : 'provider_routes_exhausted' } })
          if (placement === 'cloud') {
            backupUnavailable = false
            const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
            await prisma.agentRun.update({ where: { id: resumed.run.id }, data: { status: 'running', startedAt: new Date() } })
            const freshLease = await claim({ userId: f.userId, runId: resumed.run.id })
            expect(await runDurableExecution(freshLease, signal)).toMatchObject({ kind: 'completion_review' })
            expect(fetcher.mock.calls.map(([, request]) => JSON.parse(String(request.body)).model))
              .toEqual([first.model, backup.model, first.model, backup.model])
            const newAttempts = await prisma.agentProviderAttempt.findMany({ where: { runId: resumed.run.id }, orderBy: { createdAt: 'asc' } })
            expect(newAttempts.map(attempt => attempt.status)).toEqual(['failed', 'succeeded'])
            expect(await getTaskCreditUsage(f.userId, resumed.run.id)).toMatchObject({ unresolvedProviderAttempts: 0 })
          }
        } else {
          expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(0n)
          const state = await loadExecutionState(f.userId, f.runId)
          expect(state.configuration.model).toMatchObject({ modelName: backup.model, tier: 'lite',
            ...(physical ? { physicalRouteId: physicalId } : { weightedRoute: selected }) })
          const fee = await prisma.creditLedgerEntry.findUnique({ where: { idempotencyKey: 'operation:' + attempts.at(-1)!.operationId } })
          expect(fee?.deltaMilli).toBeLessThan(0)
          expect(state.frame.state.messages.at(-1)).toMatchObject({ role: 'assistant', content: '这是章节的名字。' })
        }
      }, undefined, '请简短解释什么是章节标题。')
    } finally {
      await prisma.aiModelConfig.delete({ where: { id: config.id } })
    }
  }, 30_000)
})

describe.runIf(available)('Explicit retries preserve the original task and attempt receipts', () => {
  it.each([
    { placement: 'cloud', rejection: 401 },
    { placement: 'device', rejection: 401 },
    { placement: 'cloud', rejection: 401, sameRevision: true },
    { placement: 'cloud', rejection: 400 },
    { placement: 'cloud', rejection: 400, guard: 'partial' },
    { placement: 'cloud', rejection: 400, guard: 'invalid' },
    { placement: 'device', rejection: 402, guard: 'partial' },
    { placement: 'cloud', rejection: 400, guard: 'late-cost' },
    { placement: 'cloud', rejection: 400, guard: 'repaused' },
    { placement: 'cloud', rejection: 503, pendingUsage: true },
    { placement: 'device', rejection: 402, pendingUsage: true },
    { placement: 'cloud', rejection: 408, automatic: 'recover' },
    { placement: 'cloud', rejection: 429, automatic: 'recover' },
    { placement: 'device', rejection: 502, automatic: 'late' },
    { placement: 'cloud', rejection: 500, automatic: 'recover' },
    { placement: 'cloud', rejection: 500, automatic: 'missing' },
    { placement: 'device', rejection: 503, automatic: 'missing' },
    { placement: 'cloud', rejection: 504, automatic: 'recover' },
    { placement: 'cloud', rejection: 503, automatic: 'recover' },
    { placement: 'device', rejection: 502, automatic: 'recover' },
    { placement: 'cloud', rejection: 503, automatic: 'abort' },
    { placement: 'cloud', rejection: 503, automatic: 'timeout' },
    { placement: 'device', rejection: 503, automatic: 'late' },
    { placement: 'device', rejection: 503, automatic: 'corrected' },
    { placement: 'device', rejection: 503, automatic: 'resumed' },
    { placement: 'device', rejection: 503, automatic: 'stale' },
    { placement: 'cloud', rejection: 503, automatic: 'cooldown' },
    { placement: 'cloud', rejection: 429, automatic: 'lost-worker' },
    { placement: 'device', rejection: 503, automatic: 'lost-worker' },
    { placement: 'cloud', rejection: null, unsent: 'lost-worker' },
    { placement: 'device', rejection: null, unsent: 'lost-worker', database: 'P2024' },
    { placement: 'cloud', rejection: null, unsent: 'lost-worker', database: 'P2037' },
    { placement: 'cloud', rejection: null, unsent: 'lost-worker', database: 'P2028' },
    { placement: 'device', rejection: null, unsent: 'lost-worker' },
    { placement: 'cloud', rejection: null, unsent: 'recover' },
    { placement: 'cloud', rejection: null, unsent: 'credits' },
    { placement: 'cloud', rejection: null, unsent: 'collision' },
    { placement: 'cloud', rejection: 503, unsent: 'manual' },
    { placement: 'device', rejection: null, unsent: 'fresh' },
    { placement: 'cloud', rejection: null, unknown: 'stream_error' },
    { placement: 'cloud', rejection: null, unknown: 'aborted' },
    { placement: 'cloud', rejection: null, unknown: 'aborted', authorStop: true },
    { placement: 'cloud', rejection: null, unknown: 'aborted', authorStop: true, typedPrompt: true },
    { placement: 'cloud', rejection: null, unknown: 'aborted', authorStop: true, typedPrompt: true, typedPromptHttp: 'http-paused-resume-exact' },
    { placement: 'cloud', rejection: null },
    { placement: 'cloud', rejection: 503 },
    { placement: 'device', rejection: 503 },
    { placement: 'cloud', rejection: 402 },
    { placement: 'device', rejection: 402 },
  ] as const)('$placement handles retry after provider outcome $rejection ($automatic, $guard, $unsent, $unknown, $authorStop, $typedPrompt, $typedPromptHttp)', async scenario => {
    const { placement, rejection } = scenario
    const automatic = 'automatic' in scenario ? scenario.automatic : null
    const unsent = 'unsent' in scenario ? scenario.unsent : null
    const unknown = 'unknown' in scenario ? scenario.unknown : null
    const authorStop = 'authorStop' in scenario
    const typedPrompt = 'typedPrompt' in scenario
    const typedPromptHttp = 'typedPromptHttp' in scenario
    const unavailable = rejection === 503
    const quota = rejection === 402
    const setupRejected = rejection === 400
    const sameRevision = 'sameRevision' in scenario || quota && placement === 'device'
    const guard = 'guard' in scenario ? scenario.guard : null
    const pendingUsage = 'pendingUsage' in scenario || setupRejected
    const resumeOriginalModel = unavailable || sameRevision || pendingUsage
    const rejected = rejection !== null
    const tier = `builtin_${randomUUID().replaceAll('-', '').slice(0, 16)}` as const
    const config = await prisma.aiModelConfig.create({ data: { key: randomUUID(), tier, enabled: true, selectable: true,
      provider: first.provider, modelName: first.model, baseUrl: first.baseUrl, apiKeyCiphertext: encryptSecret('fixture-key-denied'),
      displayName: '合成经济模型', metadata: { reasoningEfforts: [reasoningEffort], defaultReasoningEffort: reasoningEffort } } })
    try {
      await prisma.$transaction(tx => captureAdminModelVersion(tx, config))
      await fixture(async f => {
        await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { executionLocation: placement, placementProtocolVersion: 1 } })
        await prisma.agentRun.update({ where: { id: f.runId }, data: {
          modelTier: tier, reasoningEffort, modelConfigId: config.id, modelConfigRevision: config.revision,
        } })
        const window = getCreditWindow()
        await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt,
          ...(unsent === 'fresh' ? { membershipPlan: 'pro69', subscriptionStartedAt: new Date(Date.now() - 3600_000),
            subscriptionEndsAt: new Date(Date.now() + 3600_000) } : {}) } })
        const tokenVersion = (await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })).tokenVersion
        const deviceId = randomUUID()
        if (placement === 'device') await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
          deviceName: 'synthetic device', expiresAt: new Date(Date.now() + 60_000) } })
        const getLease = (runId: string) => placement === 'cloud' ? claim({ ...f, runId })
          : acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId, claimId: randomUUID() })
        const controller = new AbortController()
        const signal = controller.signal
        const deliver = async (lease: Awaited<ReturnType<typeof getLease>>, signal = controller.signal) => {
          if (placement === 'cloud') { await runReviewedDurableExecution(lease, signal); return }
          let progress: Awaited<ReturnType<typeof advanceDeviceExecution>> = 'progress'
          for (let effect = 0; effect < 12 && progress === 'progress'; effect++) {
            const cursor = await readDeviceEffectCursor(lease)
            progress = await advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal)
          }
          expect(progress).toBe('stopped')
        }
        const lease = await getLease(f.runId)
        const recoverLease = async () => {
          await prisma.agentRunLease.update({ where: { runId: f.runId }, data: { expiresAt: new Date(0) } })
          const resumed = await getLease(f.runId)
          expect(resumed.epoch).toBeGreaterThan(lease.epoch)
          return resumed
        }
        const tokenPrice = { version: 'credits-v1-exact' as const, modelTier: tier, multiplierBps: 10000 }
        const route = { provider: first.provider, model: first.model, endpoint: first.baseUrl + '/chat/completions', reasoningEffort }
        await initializeExecutionState(lease, {
          configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
            model: { tier, modelConfigId: config.id, modelConfigRevision: config.revision, provider: first.provider,
              modelName: first.model, customModelId: null, reasoningEffort, routeRevision: modelRouteRevision(route), tokenPrice },
            tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
          snapshot: { version: 1, turn: 0, phase: 'idle', nextOperationSequence: 0, checkpointIndex: 0, pendingOperationId: null,
            messages: [{ role: 'user', content: '请简短解释什么是章节标题。' }], successfulToolSignatures: [] },
        })
        let rejectionCount = 0
        let serviceRecovered = unsent === 'lost-worker' || unsent === 'recover' || unsent === 'fresh' || unsent === 'collision'
        let answeringNewPrompt = false
        let stopStream!: () => void
        const waitForStop = new Promise<void>(resolve => { stopStream = resolve })
        let streamPaused!: () => void
        const waitingAtStop = new Promise<void>(resolve => { streamPaused = resolve })
        const fetcher = vi.fn(async (_url: string, request: RequestInit) => {
          if (JSON.parse(String(request.body)).model === first.model && !serviceRecovered) {
            if (unknown) {
              let sent = false
              return new Response(new ReadableStream({
                async pull(stream) {
                  if (!sent) {
                    sent = true
                    const first = { choices: [{ delta: authorStop ? { reasoning_content: 'synthetic unfinished reasoning' } : { content: '章节标题是' }, finish_reason: null }] }
                    stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(first) + '\n\n'))
                    return
                  }
                  if (authorStop) {
                    streamPaused()
                    await waitForStop
                  }
                  const failure = new Error(unknown === 'aborted' ? 'synthetic aborted after dispatch' : 'synthetic broken stream')
                  if (unknown === 'aborted') controller.abort(failure)
                  stream.error(failure)
                },
              }, { highWaterMark: 0 }))
            }
            if (!rejected) throw new Error('synthetic interrupted provider request')
            const error = quota ? { code: 'insufficient_quota' } : { message: 'synthetic provider rejection' }
            if (guard === 'partial') return Response.json({ error, choices: [{ message: { content: 'partial' } }] }, { status: rejection })
            if (guard === 'invalid') return Response.json({ error, usage: { prompt_tokens: -1 } }, { status: rejection })
            if (automatic || unsent === 'manual') {
              serviceRecovered = automatic === 'lost-worker' || automatic === 'recover' || automatic === 'late' || automatic === 'missing'
                || automatic === 'cooldown' || automatic === 'timeout' && ++rejectionCount === 6
              return Response.json({ error, ...(automatic === 'late' || automatic === 'missing' ? {} : { usage: { prompt_tokens: 0, completion_tokens: 0 } }) },
                { status: rejection, ...(automatic === 'cooldown' ? { headers: { 'Retry-After': '50' } }
                  : rejection === 429 ? { headers: { 'Retry-After': automatic === 'lost-worker' ? '7.001' : '3' } } : {}) })
            }
            // Manual recovery fixtures interrupt a real wait below.
            return Response.json({ error }, { status: rejection, ...(unavailable ? { headers: { 'Retry-After': '60' } } : {}) })
          }
          const content = answeringNewPrompt ? '卷名是这一卷的名称。' : '这是章节的名字。'
          const chunk = { choices: [{ delta: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 700, completion_tokens: 500 } }
          return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
        })
        vi.stubGlobal('fetch', fetcher)
        const verifyNewPrompt = async (attemptId: string) => {
          answeringNewPrompt = true
          serviceRecovered = true
          const initialCalls = fetcher.mock.calls.length
          const held = await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: attemptId } })
          const originalRollout = env.agentDurableRolloutUserIds
          env.agentDurableRolloutUserIds = [f.userId]
          vi.spyOn(appReleases, 'hasAgentCloudObserverLifetimeCapability').mockResolvedValue(true)
          vi.spyOn(appReleases, 'hasAgentDeviceRuntimeCapability').mockResolvedValue(false)
          try {
            const prompt = '请另行用一句话解释什么是卷名。'
            const fresh = await startLoopRun(f.userId, { sessionId: f.sessionId, novelId: f.novelId, prompt, mode: 'build',
              modelTier: tier, modelSelectionExplicit: true, reasoningEffort }, { humanOrigin: 'http', clientPlacementProtocol: 1 })
            const run = await vi.waitFor(async () => {
              const result = await prisma.agentRun.findUniqueOrThrow({ where: { id: fresh.runId } })
              expect(result.status).toBe('completed')
              return result
            }, { timeout: 10000 })
            expect(run.taskRootId).toBeTruthy()
            expect(run.taskRootId).not.toBe(f.rootId)
            expect((await loadExecutionState(f.userId, run.id)).frame.state.messages.at(-1)?.content).toBe('卷名是这一卷的名称。')
            expect(fetcher).toHaveBeenCalledTimes(initialCalls + 1)
            expect(JSON.parse(String(fetcher.mock.calls[initialCalls][1].body)).messages.at(-1).content).toContain(prompt)
            expect(await prisma.agentProviderAttempt.findUnique({ where: { id: held.id } })).toEqual(held)
            await expect(continueLoopRun(f.userId, f.runId)).rejects.toMatchObject({ code: 'STALE_RESUME_TARGET' })
            expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId, dispatchedAt: { not: null } } })).toBe(initialCalls)
          } finally { env.agentDurableRolloutUserIds = originalRollout }
        }
        const stopDuringWait = async (after: number, reason: 'needs_input' | 'provider_service_unavailable') => {
          const stopped = new DataAccessError(409, 'RUNTIME_LEASE_LOST', 'synthetic worker interrupted')
          const timer = vi.spyOn(await import('../../api/lib/agent/runtime-wait.js'), 'waitForAgent')
          let waits = 0
          timer.mockImplementation(async () => {
            if (++waits === after) throw stopped
            return false
          })
          try {
            await expect(deliver(lease)).rejects.toBe(stopped)
          } finally {
            timer.mockRestore()
          }
          const { frame } = await loadExecutionState(f.userId, f.runId)
          await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, reason)
        }
        if (unsent) {
          // Fault at the durable dispatch marker. Actual network requests
          // still go through the production adapter and the synthetic gateway.
          const operations = await import('../../api/lib/agent/runtime-operations.js')
          const dispatch = operations.markProviderDispatched
          const marker = vi.spyOn(operations, 'markProviderDispatched')
          const fault = Object.assign(new Error('synthetic pre-dispatch failure'), 'database' in scenario ? { code: scenario.database } : {})
          if (unsent === 'recover') marker.mockRejectedValueOnce(fault)
          if (unsent === 'credits') {
            marker.mockRejectedValueOnce(new DataAccessError(402, 'CREDITS_EXHAUSTED', 'fixture wallet rejection'))
            await expect(deliver(lease)).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED' })
            expect(fetcher).not.toHaveBeenCalled()
            const original = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId } })
            expect(original).toMatchObject({ status: 'cancelled', dispatchedAt: null })
            const { frame } = await loadExecutionState(f.userId, f.runId)
            await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, 'needs_input')
            const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
            const own = await prisma.aiModelConfig.create({ data: { key: randomUUID(), ownerUserId: f.userId,
              enabled: true, selectable: true, multiplierBps: 0, provider: backup.provider, modelName: backup.model,
              baseUrl: backup.baseUrl, apiKeyCiphertext: encryptSecret('fixture-own'), displayName: '合成自定义模型',
              metadata: { reasoningEfforts: [reasoningEffort], defaultReasoningEffort: reasoningEffort } } })
            const input = { userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true as const,
              retryModel: { modelTier: 'custom' as const, customModelId: own.id, reasoningEffort } }
            const retry = await resumeDurableTask(input)
            expect(retry.run).toMatchObject({ taskRootId: f.rootId, modelTier: 'custom', customModelId: own.id,
              modelPriceSnapshot: { modelTier: 'custom', multiplierBps: 0 } })
            expect((await resumeDurableTask(input)).run.id).toBe(retry.run.id)
            const resumed = await loadExecutionState(f.userId, retry.run.id)
            expect(resumed.frame.state.messages).toEqual(frame.state.messages)
            expect(resumed.configuration.model).toMatchObject({ tier: 'custom', customModelId: own.id, customModelRevision: own.revision })
            await prisma.agentRun.update({ where: { id: retry.run.id }, data: { status: 'running', startedAt: new Date() } })
            await deliver(await getLease(retry.run.id))
            expect(fetcher).toHaveBeenCalledOnce()
            expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).model).toBe(backup.model)
            expect(await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: original.id } })).toEqual(original)
            return
          }
          if (unsent === 'collision') {
            const rollback = new Prisma.PrismaClientKnownRequestError('synthetic conflict at dispatch marker',
              { code: 'P2034', clientVersion: Prisma.prismaVersion.client })
            marker.mockRejectedValueOnce(rollback)
            await deliver(lease)
            const initial = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId, status: 'cancelled' } })
            expect(initial).toMatchObject({ status: 'cancelled', dispatchedAt: null,
              result: { result: { dispatched: false, code: 'RUNTIME_UNSENT_SAVE_CONFLICT' } } })
            expect(fetcher).toHaveBeenCalledOnce()
            expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'run.paused' } })).toBe(0)
            expect((await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)?.content).toBe('这是章节的名字。')
            return
          }
          if (unsent === 'manual') marker.mockImplementationOnce(dispatch).mockRejectedValue(fault)
          if (unsent === 'manual') await renewRunLease(lease, 90000)
          if (unsent === 'fresh' || unsent === 'lost-worker') {
            marker.mockRejectedValueOnce(fault)
            const close = operations.markProviderNotDispatched
            vi.spyOn(operations, 'markProviderNotDispatched').mockImplementationOnce(async input => {
              const receipt = await close(input)
              controller.abort(new Error('synthetic worker stops after unsent receipt'))
              return receipt
            })
            await expect(deliver(lease)).rejects.toThrow('synthetic worker stops after unsent receipt')
            const held = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId, status: 'cancelled' } })
            if (unsent === 'lost-worker') {
              expect(fetcher).not.toHaveBeenCalled()
              const next = await recoverLease()
              await deliver(next, new AbortController().signal)
              expect(fetcher).toHaveBeenCalledOnce()
              if ('database' in scenario) expect(held.result).toMatchObject({ result: { code: scenario.database, dispatched: false } })
              expect(await prisma.agentRun.findUnique({ where: { id: f.runId } })).toMatchObject({ status: 'completed' })
              expect(await prisma.agentProviderAttempt.findUnique({ where: { id: held.id } })).toEqual(held)
              expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + held.operationId } })).toBe(0)
              expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'run.paused' } })).toBe(0)
              return
            }
            const current = await loadExecutionState(f.userId, f.runId)
            await pauseDurableTaskForAttention(lease, { expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash }, 'needs_input')
            expect(fetcher).not.toHaveBeenCalled()
            await verifyNewPrompt(held.id)
            return
          }
          if (unsent === 'manual') await stopDuringWait(6, 'needs_input')
          else await deliver(lease)
          const attempts = await prisma.agentProviderAttempt.findMany({ where: { runId: f.runId }, orderBy: { createdAt: 'asc' } })
          const cancelled = attempts.filter(attempt => attempt.status === 'cancelled')
          expect(cancelled).toHaveLength(unsent === 'manual' ? 5 : 1)
          for (const attempt of cancelled) {
            expect(attempt).toMatchObject({ dispatchedAt: null, result: {
              outcome: 'cancelled', result: { code: 'RUNTIME_PRE_DISPATCH_FAILED', dispatched: false },
            } })
            expect(await prisma.agentExecutionOutbox.findUnique({ where: { eventKey: `provider.not_dispatched:${attempt.id}` } }))
              .toMatchObject({ operationId: attempt.operationId, type: 'provider.not_dispatched' })
            expect(await prisma.agentProviderUsageReceipt.count({ where: { attemptId: attempt.id } })).toBe(0)
            expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + attempt.operationId } })).toBe(0)
          }
          expect(fetcher).toHaveBeenCalledOnce()
          expect(attempts.filter(attempt => attempt.dispatchedAt)).toHaveLength(1)
          expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'model.transient.retried' } }))
            .toBe(unsent === 'manual' ? 5 : 1)
          if (unsent === 'recover') {
            expect(attempts.map(attempt => attempt.status)).toEqual(['cancelled', 'succeeded'])
            expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
            expect((await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)?.content).toBe('这是章节的名字。')
            await publishCommittedHistory(f.userId, f.runId)
            return
          }
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
          expect(pause.payload).toMatchObject({ reason: 'needs_input' })
          const request = { userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true as const }
          const [retry, duplicate] = await Promise.all([resumeDurableTask(request), resumeDurableTask(request)])
          expect(duplicate.run.id).toBe(retry.run.id)
          expect(retry.taskRootId).toBe(f.rootId)
          expect(retry.run.id).not.toBe(f.runId)
          await prisma.agentRun.update({ where: { id: retry.run.id }, data: { status: 'running', startedAt: new Date() } })
          serviceRecovered = true
          marker.mockRestore()
          await deliver(await getLease(retry.run.id))
          expect(fetcher).toHaveBeenCalledTimes(2)
          expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).messages).toEqual(JSON.parse(String(fetcher.mock.calls[0][1].body)).messages)
          expect(await prisma.agentProviderAttempt.findUnique({ where: { id: cancelled.at(-1)!.id } })).toEqual(cancelled.at(-1))
          const recovered = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: retry.run.id } })
          expect(recovered).toMatchObject({ status: 'succeeded', dispatchedAt: expect.any(Date) })
          expect((await loadExecutionState(f.userId, retry.run.id)).frame.state.messages.at(-1)?.content).toBe('这是章节的名字。')
          await publishCommittedHistory(f.userId, retry.run.id)
          return
        }
        if (authorStop) {
          const task = deliver(lease)
          const stopped = expect(task).rejects.toThrow()
          await waitingAtStop
          try {
            await pauseDurableTask(f.userId, f.runId)
            for (let check = 0; check < 2; check++) {
              expect(await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })).toMatchObject({
                resumeRunId: f.runId, interruption: { code: 'model_receipt_pending' },
              })
              await expect(continueLoopRun(f.userId, f.runId)).rejects.toMatchObject({ code: 'MODEL_RECEIPT_PENDING' })
            }
            expect(fetcher).toHaveBeenCalledOnce()
          } finally { stopStream(); await stopped }
          const before = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId } })
          expect(before).toMatchObject({ status: 'unknown', result: { outcome: 'unknown', result: { reason: 'aborted', content: '' } } })
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
          expect(pause.payload).toMatchObject({ reason: 'user_stop' })
          const stoppedHistory = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
          expect(stoppedHistory.resumeRunId).toBe(f.runId)
          expect(stoppedHistory.interruption).toBeUndefined()
          serviceRecovered = true
          const input = { sessionId: f.sessionId, novelId: f.novelId, mode: 'build' as const, resumeRunId: f.runId,
            clientRequestId: randomUUID(), prompt: 'Please preserve the completed chapter and continue checking it.' }
          if (typedPromptHttp) await prisma.user.update({ where:{ id:f.userId }, data:{ phoneVerifiedAt:new Date() } })
          const submit = async (): Promise<StartAgentLoopRunResponse> => {
            if (typedPromptHttp) {
              const response = await httpRequest(app).post('/api/agent/runs')
                .set('Cookie', 'chevoink_session=' + buildSessionTokens(f.userId, 0).accessToken).send(input)
              expect({ status:response.status, errorCode:response.body.error?.code }).toEqual({ status:200, errorCode:undefined })
              return response.body.data
            }
            return typedPrompt ? startLoopRun(f.userId, input, { humanOrigin: 'http' }) : continueLoopRun(f.userId, f.runId)
          }
          const [retry, duplicate] = await Promise.all([submit(), submit()])
          expect(duplicate.runId).toBe(retry.runId)
          expect(await prisma.agentTaskRoot.count({ where: { sessionId: f.sessionId } })).toBe(1)
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(2)
          if (typedPrompt) {
            expect(retry).toMatchObject({ resumed: true, messageId: expect.any(String), messageCreatedAt: expect.any(String) })
            expect(duplicate.messageId).toBe(retry.messageId)
            expect(await prisma.agentMessage.count({ where: { id: retry.messageId, runId: retry.runId, role: 'user' } })).toBe(1)
          }
          expect(retry.runId).not.toBe(f.runId)
          await vi.waitFor(async () => {
            expect(await prisma.agentRun.findUnique({ where: { id: retry.runId } })).toMatchObject({ taskRootId: f.rootId, status: 'completed' })
          }, { timeout: 15_000 })
          expect(fetcher).toHaveBeenCalledTimes(2)
          if (typedPrompt) {
            expect(await prisma.agentQueuedRequest.findUnique({ where: { id: input.clientRequestId } })).toMatchObject({ status: 'in_run_consumed' })
            expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[1][1].body)).messages)).toContain(input.prompt)
          }
          const after = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: retry.runId } })
          expect(after).toMatchObject({ status: 'succeeded' })
          expect(after.operationId).not.toBe(before.operationId)
          expect(await prisma.agentProviderAttempt.findUnique({ where: { id: before.id } })).toEqual(before)
          expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + before.operationId } })).toBe(0)
          expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + after.operationId } })).toBe(1)
          expect(await getTaskCreditUsage(f.userId, retry.runId)).toMatchObject({ unresolvedProviderAttempts: 1 })
          expect(await prisma.chapter.findUnique({ where: { id: f.chapterId } })).toMatchObject({ content: '\u539f\u6587' })
          expect(await prisma.agentExecutionOutbox.count({ where: { operationId: before.operationId, type: 'model.author_continued' } })).toBe(1)
          return
        }
        if (unknown === 'aborted') {
          await expect(deliver(lease)).rejects.toThrow('synthetic aborted after dispatch')
          const current = await loadExecutionState(f.userId, f.runId)
          await pauseDurableTaskForAttention(lease, { expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash }, 'model_receipt_pending')
        }
        if (automatic) {
          if (automatic === 'corrected' || automatic === 'stale' || automatic === 'resumed') {
            if (automatic !== 'stale') {
              // These cases assert recovered cursor/late-accounting identity, not elapsed backoff.
              // The separate cooldown/rate-limit cases still use real time.
              let waits = 0
              vi.spyOn(await import('../../api/lib/agent/runtime-wait.js'), 'waitForAgent').mockImplementation(async () => {
                if (++waits > 8) {
                  const attempts = await prisma.agentProviderAttempt.findMany({ where: { operation: { taskRootId: f.rootId } },
                    orderBy: { createdAt: 'asc' }, select: { status: true, result: true, operation: { select: { operationKey: true } } } })
                  throw new Error('fixture repeated recovery: wire calls=' + fetcher.mock.calls.length + ', recovered=' + serviceRecovered
                    + ', attempts=' + JSON.stringify(attempts.map(a => ({ status: a.status, operation: a.operation.operationKey, code: (a.result as { result?: { code?: string } } | null)?.result?.code }))))
                }
                return false
              })
            }
            for (let step = 0; step < 12 && !fetcher.mock.calls.length; step++) {
              const cursor = await readDeviceEffectCursor(lease)
              expect(await advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal)).toBe('progress')
            }
            const original = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId, status: 'failed' } })
            if (automatic === 'resumed') {
              const operations = await import('../../api/lib/agent/runtime-operations.js')
              vi.spyOn(operations, 'markProviderDispatched').mockRejectedValueOnce(new Error('before wire'))
              for (let step = 0; step < 10; step++) {
                const cursor = await readDeviceEffectCursor(lease)
                expect(await advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal)).toBe('progress')
                if (await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'model.transient.retried' } }) === 2) break
              }
              const { frame } = await loadExecutionState(f.userId, f.runId)
              expect(frame.state).toMatchObject({ phase: 'idle', pendingOperationId: null })
              await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, 'connection_lost')
              const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
              // Check the goal continuation admission in isolation. Roll it
              // back before the regular author retry uses the same pause.
              const rollback = new Error('end temporary goal admission')
              await expect(prisma.$transaction(async tx => {
                const goal = await tx.agentGoal.create({ data: { userId: f.userId, sessionId: f.sessionId, novelId: f.novelId,
                  currentRunId: f.runId, epoch: 2n, executionOptions: {} } })
                await tx.agentGoalRevision.create({ data: { goalId: goal.id, revision: 1, objective: 'synthetic',
                  request: {}, authorityHash: 'a'.repeat(64), sourceActionId: randomUUID() } })
                await tx.agentGoalExecution.create({ data: { goalId: goal.id, goalRevision: 1, epoch: 1n, runId: f.runId,
                  taskRootId: f.rootId, continuationIndex: 1, trigger: 'author', sourceEventId: randomUUID() } })
                const resumed = await resumeDurableTaskInTransaction(tx, { userId: f.userId, runId: f.runId,
                  pauseEventId: pause.id, goalContinuation: { goalId: goal.id, epoch: 2n } })
                expect(await tx.agentExecutionOutbox.count({ where: { runId: resumed.run.id, type: 'model.transient.author_resumed' } })).toBe(1)
                throw rollback
              })).rejects.toBe(rollback)
              const retry = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true })
              expect(await prisma.agentExecutionOutbox.count({ where: { runId: retry.run.id, type: 'model.transient.author_resumed' } })).toBe(1)
              await recordProviderUsage({ userId: f.userId, attemptId: original.id, requestHash: original.requestHash,
                revision: 2, usage: { source: 'reported', promptTokens: 1, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 1 } })
              await prisma.agentRun.update({ where: { id: retry.run.id }, data: { status: 'running', startedAt: new Date() } })
              serviceRecovered = true
              await deliver(await getLease(retry.run.id))
              expect(fetcher).toHaveBeenCalledTimes(2)
              expect(await prisma.agentExecutionOutbox.count({ where: { runId: retry.run.id, type: 'run.paused' } })).toBe(0)
              expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: original.id } })).toMatchObject({ promptTokens: 1, settlementStatus: 'pending' })
              expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + original.operationId } })).toBe(0)
              return
            }
            if (automatic === 'stale') {
              const operations = await import('../../api/lib/agent/runtime-operations.js')
              vi.spyOn(operations, 'markProviderDispatched').mockRejectedValueOnce(
                new DataAccessError(409, STALE_PERSONALIZATION_REQUEST, 'stale before dispatch'))
              await deliver(lease)
              expect(fetcher).toHaveBeenCalledOnce()
              const held = await loadExecutionState(f.userId, f.runId)
              expect(held.frame.state.phase).toBe('awaiting_operation')
              expect(await prisma.agentProviderAttempt.findFirst({ where: { operationId: held.frame.state.pendingOperationId! } }))
                .toMatchObject({ status: 'cancelled', dispatchedAt: null })
              expect(await prisma.agentExecutionOutbox.findFirst({ where: { runId: f.runId, type: 'run.paused' } }))
                .toMatchObject({ payload: { reason: 'provider_service_unavailable' } })
              return
            }
            await recordProviderUsage({ userId: f.userId, attemptId: original.id, requestHash: original.requestHash,
              revision: 2, usage: { source: 'reported', promptTokens: 1, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 1 } })
            serviceRecovered = true
            await deliver(lease)
            expect(fetcher).toHaveBeenCalledTimes(2)
            expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'run.paused' } })).toBe(0)
            expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: original.id } })).toMatchObject({ promptTokens: 1, settlementStatus: 'pending' })
            expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + original.operationId } })).toBe(0)
            expect(await prisma.agentRun.findUnique({ where: { id: f.runId } })).toMatchObject({ status: 'completed' })
            return
          }
          if (automatic === 'cooldown') await renewRunLease(lease, 90000)
          const timer = automatic === 'timeout'
            ? vi.spyOn(await import('../../api/lib/agent/runtime-wait.js'), 'waitForAgent').mockResolvedValue(false) : null
          const began = Date.now()
          let owner = lease
          if (automatic === 'lost-worker') {
            const recovery = await import('../../api/lib/agent/runtime-model-recovery.js')
            vi.spyOn(recovery, 'scheduleModelRecovery').mockRejectedValueOnce(new TypeError('worker lost before scheduling'))
            await expect(deliver(lease)).rejects.toThrow('worker lost before scheduling')
            expect(fetcher).toHaveBeenCalledOnce()
            expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'model.wait.scheduled' } })).toBe(0)
            owner = await recoverLease()
          }
          const task = deliver(owner)
          if (automatic === 'abort' || automatic === 'late') {
            const failed = await vi.waitFor(async () => {
              const attempt = await prisma.agentProviderAttempt.findFirst({ where: { runId: f.runId, status: 'failed' } })
              if (!attempt) throw new Error('Waiting for synthetic rejection')
              return attempt
            }, { timeout: 8000 })
            expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'run.paused' } })).toBe(0)
            if (automatic === 'abort') {
              controller.abort(new Error('cancel synthetic task'))
              await expect(task).rejects.toThrow('cancel synthetic task')
              expect(fetcher).toHaveBeenCalledOnce()
              expect((await loadExecutionState(f.userId, f.runId)).frame.state.pendingOperationId).toBe(failed.operationId)
              return
            }
            await recordProviderUsage({ userId: f.userId, attemptId: failed.id, requestHash: failed.requestHash,
              revision: 1, usage: { source: 'reported', promptTokens: 0, completionTokens: 0, cacheHitTokens: null, cacheMissTokens: null } })
          }
          try { await task } finally { timer?.mockRestore() }
          if (rejection === 429) expect(Date.now() - began).toBeGreaterThanOrEqual(automatic === 'lost-worker' ? 7001 : 3000)
          if (automatic === 'cooldown') expect(Date.now() - began).toBeGreaterThanOrEqual(50000)
          const count = automatic === 'timeout' ? 7 : 2
          expect(fetcher).toHaveBeenCalledTimes(count)
          const attempts = await prisma.agentProviderAttempt.findMany({ where: { runId: f.runId }, orderBy: { createdAt: 'asc' } })
          expect(attempts.map(item => item.status)).toEqual(Array.from({ length: count }, (_, i) =>
            i < count - 1 ? 'failed' : 'succeeded'))
          expect(new Set(attempts.map(item => item.operationId)).size).toBe(count)
          expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'model.transient.retried' } })).toBe(count - 1)
          if (automatic === 'missing') {
            expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'model.transient.separated' } })).toBe(1)
            expect(await getTaskCreditUsage(f.userId, f.runId)).toMatchObject({ unresolvedProviderAttempts: 1 })
          }
          expect(await prisma.agentExecutionOutbox.count({ where: { runId: f.runId, type: 'run.paused' } })).toBe(0)
          const fees = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId,
            idempotencyKey: { in: attempts.map(item => 'operation:' + item.operationId) } } })
          expect(fees).toHaveLength(1)
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
          await publishCommittedHistory(f.userId, f.runId)
          const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
          expect(history.messages.flatMap(item => item.parts).filter(part => part.type === 'text' && part.text === '这是章节的名字。')).toHaveLength(1)
          expect(fees[0].idempotencyKey).toBe('operation:' + attempts.at(-1)!.operationId)
          expect((await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)).toMatchObject({ content: '这是章节的名字。' })
          expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).messages).toEqual(JSON.parse(String(fetcher.mock.calls[0][1].body)).messages)
          return
        }
        if (quota || setupRejected) {
          await expect(deliver(lease)).rejects.toMatchObject({ code: guard === 'invalid' ? 'AI_USAGE_INVALID' : quota ? 'AI_PROVIDER_QUOTA_EXCEEDED' : 'AI_PROVIDER_ERROR' })
          const { frame } = await loadExecutionState(f.userId, f.runId)
          await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, 'needs_input')
        } else if (unavailable) await stopDuringWait(1, 'provider_service_unavailable')
        else if (unknown !== 'aborted') await deliver(lease)
        const before = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId } })
        expect(before.status).toBe(rejected ? 'failed' : 'unknown')
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
        expect(pause).toMatchObject({ payload: { reason: unavailable ? 'provider_service_unavailable'
          : quota || setupRejected ? 'needs_input' : rejected ? 'provider_auth_error' : 'model_receipt_pending' } })
        if (guard === 'partial' || guard === 'invalid') {
          await expect(continueLoopRun(f.userId, f.runId)).rejects.toMatchObject({ code: quota ? 'AI_PROVIDER_QUOTA_USAGE_PENDING' : 'MODEL_RETRY_BLOCKED' })
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
          expect(fetcher).toHaveBeenCalledOnce()
          return
        }
        if (quota) {
          const savedUsage = await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: before.id } })
          const recordUsage = (revision: number, promptTokens: number | null, completionTokens: number | null) =>
            recordProviderUsage({ userId: f.userId, attemptId: before.id, requestHash: before.requestHash,
              revision, usage: { source: promptTokens === null ? 'unknown' : 'reported', promptTokens, completionTokens,
                cacheHitTokens: promptTokens, cacheMissTokens: completionTokens } })
          if (!savedUsage) await recordUsage(1, null, null)
          const accounting = await prisma.agentProviderUsageReceipt.findUniqueOrThrow({ where: { attemptId: before.id } })
          expect(accounting).toMatchObject({ source: 'unknown', settlementStatus: 'pending' })
          expect(await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })).toMatchObject({
            resumeRunId: f.runId, interruption: { code: 'AI_PROVIDER_QUOTA_EXCEEDED' },
          })
          if (!pendingUsage) await recordUsage(accounting.revision + 1, 0, 0)
          serviceRecovered = resumeOriginalModel
        }
        if (unavailable && !pendingUsage) {
          expect(fetcher).toHaveBeenCalledOnce()
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
          expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: before.id } })).toBeNull()
          await recordProviderUsage({ userId: f.userId, attemptId: before.id, requestHash: before.requestHash,
            revision: 1, usage: { source: 'reported', promptTokens: 0, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0 } })
          if (placement === 'cloud') {
            const old = await loadExecutionState(f.userId, f.runId)
            const { tokenPrice: _historicPrice, ...model } = old.configuration.model
            const configuration = runtimeJson({ ...old.configuration, model }).value
            await prisma.agentExecutionState.update({ where: { taskRootId: f.rootId }, data: {
              configuration, configurationHash: runtimeJson({ configuration, inputHash: old.root.inputHash }).hash,
            } })
          }
          serviceRecovered = true
        }
        if (sameRevision || pendingUsage) serviceRecovered = true
        const corrected = sameRevision || pendingUsage ? config : await prisma.$transaction(async tx => {
          const revised = await tx.aiModelConfig.update({ where: { id: config.id }, data: { revision: { increment: 1 },
            modelName: backup.model, baseUrl: backup.baseUrl, multiplierBps: 20000, apiKeyCiphertext: encryptSecret('fixture-key-healthy') } })
          await captureAdminModelVersion(tx, revised)
          return revised
        })
        const request = { userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true as const }
        if (pendingUsage && unavailable) {
          // An older client already resumed once without clearing the failed cursor.
          const legacy = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
          await prisma.agentRun.update({ where: { id: legacy.run.id }, data: { status: 'running', startedAt: new Date() } })
          const old = await loadExecutionState(f.userId, legacy.run.id)
          await pauseDurableTaskForAttention(await getLease(legacy.run.id), {
            expectedRevision: old.frame.revision, expectedHash: old.frame.snapshotHash }, 'needs_input')
          request.runId = legacy.run.id
          request.pauseEventId = (await prisma.agentExecutionOutbox.findFirstOrThrow({
            where: { runId: legacy.run.id, type: 'run.paused' } })).id
          expect(fetcher).toHaveBeenCalledOnce()
        }
        if (!rejected) {
          await expect(continueLoopRun(f.userId, f.runId)).rejects.toMatchObject({ code: 'MODEL_RECEIPT_PENDING' })
          expect(fetcher).toHaveBeenCalledOnce()
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
          expect(await prisma.agentProviderAttempt.count({ where: { operationId: before.operationId } })).toBe(1)
          if (unknown) {
            expect(before).toMatchObject({ dispatchedAt: expect.any(Date),
              result: { outcome: 'unknown', result: { reason: unknown, content: '章节标题是' } } })
            await verifyNewPrompt(before.id)
          }
          return
        }
        const retry = placement === 'device' ? await continueLoopRun(f.userId, f.runId) : null
        const [firstRetry, secondRetry] = await Promise.all([resumeDurableTask(request), resumeDurableTask(request)])
        expect(firstRetry.run.id).toBe(secondRetry.run.id)
        if (retry) expect(retry).toMatchObject({ runId: firstRetry.run.id, executionLocation: 'device' })
        await prisma.agentRun.update({ where: { id: firstRetry.run.id }, data: { status: 'running', startedAt: new Date() } })
        if (guard === 'late-cost' || guard === 'repaused') {
          let dispatchRunId = firstRetry.run.id
          if (guard === 'repaused') {
            const held = await loadExecutionState(f.userId, dispatchRunId)
            await pauseDurableTaskForAttention(await getLease(dispatchRunId), {
              expectedRevision: held.frame.revision, expectedHash: held.frame.snapshotHash }, 'needs_input')
            const latest = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: dispatchRunId, type: 'run.paused' } })
            const again = await resumeDurableTask({ userId: f.userId, runId: dispatchRunId, pauseEventId: latest.id, refreshRejectedModel: true })
            dispatchRunId = again.run.id
            await prisma.agentRun.update({ where: { id: dispatchRunId }, data: { status: 'running', startedAt: new Date() } })
          }
          await recordProviderUsage({ userId: f.userId, attemptId: before.id, requestHash: before.requestHash,
            revision: 1, usage: { source: 'reported', promptTokens: 1, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 1 } })
          await deliver(await getLease(dispatchRunId))
          expect(fetcher).toHaveBeenCalledTimes(2)
          expect(await prisma.agentProviderAttempt.count({ where: { runId: dispatchRunId, dispatchedAt: { not: null } } })).toBe(1)
          expect(await prisma.agentExecutionOutbox.count({ where: { runId: dispatchRunId, type: 'run.paused' } })).toBe(0)
          expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: before.id } })).toMatchObject({ promptTokens: 1, settlementStatus: 'pending' })
          expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + before.operationId } })).toBe(0)
          return
        }
        await deliver(await getLease(firstRetry.run.id))
        const requests = fetcher.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String(init.body)),
          authorization: new Headers(init.headers).get('authorization') }))
        expect(requests.map(row => [row.url, row.body.model, row.authorization])).toEqual([
          [first.baseUrl + '/chat/completions', first.model, 'Bearer fixture-key-denied'],
          resumeOriginalModel ? [first.baseUrl + '/chat/completions', first.model, 'Bearer fixture-key-denied']
            : [backup.baseUrl + '/chat/completions', backup.model, 'Bearer fixture-key-healthy'],
        ])
        expect(requests[1].body.messages).toEqual(requests[0].body.messages)
        expect(await prisma.agentProviderAttempt.findUnique({ where: { id: before.id } })).toMatchObject({
          status: 'failed', operationId: before.operationId, resultHash: before.resultHash,
          result: { outcome: 'failed', result: { httpStatus: rejection, ...(quota ? { code: 'AI_PROVIDER_QUOTA_EXCEEDED' } : {}) } },
        })
        await publishCommittedHistory(f.userId, firstRetry.run.id)
        const after = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: firstRetry.run.id } })
        expect(after.status).toBe('succeeded')
        expect(after.operationId).not.toBe(before.operationId)
        const fees = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId,
          idempotencyKey: { in: [before.operationId, after.operationId].map(id => 'operation:' + id) } } })
        expect(fees).toEqual([expect.objectContaining({ idempotencyKey: 'operation:' + after.operationId, deltaMilli: expect.any(Number) })])
        expect(fees[0].deltaMilli).toBeLessThan(0)
        expect(await getTaskCreditUsage(f.userId, firstRetry.run.id)).toMatchObject({ unresolvedProviderAttempts: pendingUsage ? 1 : 0 })
        if (pendingUsage) {
          expect(await prisma.agentProviderAttempt.findUnique({ where: { id: before.id } })).toMatchObject({
            membershipReservedMilli: before.membershipReservedMilli, membershipReservationExpiresAt: before.membershipReservationExpiresAt })
          expect(await prisma.agentExecutionOutbox.count({ where: { operationId: before.operationId, type: 'model.author_retried' } })).toBe(1)
          expect(await prisma.agentExecutionOutbox.count({ where: { operationId: before.operationId, type: 'model.route.rejection_confirmed' } })).toBe(0)
        }
        const state = await loadExecutionState(f.userId, firstRetry.run.id)
        expect(state.configuration.model).toMatchObject({
          modelName: resumeOriginalModel ? first.model : backup.model,
          modelConfigRevision: resumeOriginalModel ? config.revision : corrected.revision, tokenPrice,
        })
        expect(state.frame.state.messages.at(-1)).toMatchObject({ role: 'assistant', content: '这是章节的名字。' })
        if (quota || sameRevision) {
          const usage = await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: before.id } })
          await recordProviderUsage({ userId: f.userId, attemptId: before.id, requestHash: before.requestHash, revision: (usage?.revision ?? 0) + 1,
            usage: { source: 'reported', promptTokens: 1, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 1 } })
          expect(await getTaskCreditUsage(f.userId, firstRetry.run.id)).toMatchObject({ unresolvedProviderAttempts: 1 })
          expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: 'operation:' + before.operationId } })).toBe(0)
        }
      }, undefined, '请简短解释什么是章节标题。', authorStop ? { agentWritingProtocol: 1 } : undefined)
    } finally {
      await prisma.aiModelConfigVersion.deleteMany({ where: { modelConfigId: config.id } })
      await prisma.aiModelConfig.delete({ where: { id: config.id } })
    }
  }, 75_000)
})
