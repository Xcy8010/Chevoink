import { randomUUID } from 'node:crypto'
import { nextDeviceEffect } from '../../shared/contracts/agent-device-effect.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { encryptSecret } from '../../api/lib/secret-box.js'
import { captureAdminModelVersion } from '../../api/lib/model-lifecycle.js'
import { getCreditWindow, getTaskCreditUsage } from '../../api/lib/credits.js'
import { advanceDeviceExecution, runDurableExecution, runReviewedDurableExecution } from '../../api/lib/agent/runtime-executor.js'
import { initializeExecutionState, loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { modelRouteRevision } from '../../api/lib/agent/runtime-model-cursor.js'
import { acquireDeviceRunLease } from '../../api/lib/agent/runtime-lease.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { continueLoopRun } from '../../api/lib/agent/run-service.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { recordProviderUsage } from '../../api/lib/agent/runtime-operations.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

const first = { provider: 'openrouter', model: 'fixture-denied', baseUrl: 'https://denied.invalid/v1' }
const backup = { provider: 'openrouter', model: 'fixture-healthy', baseUrl: 'https://healthy.invalid/v1' }
const selected = { source: 'candidate' as const, candidateId: 'weighted-fixture' }
const reasoningEffort = 'low' as const

describe.runIf(available)('Light Agent routing with persisted provider receipts', () => {
  it.each([
    { placement: 'cloud', rejection: 403, exhausted: false },
    { placement: 'cloud', rejection: 401, exhausted: true },
    { placement: 'device', rejection: 401, exhausted: false },
    { placement: 'device', rejection: 404, exhausted: false },
    { placement: 'cloud', rejection: 429, exhausted: true },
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
        expect(calls.map(call => call.request.model)).toEqual([first.model, backup.model])
        expect(calls.map(call => call.url)).toEqual([first.baseUrl, backup.baseUrl].map(url => url + '/chat/completions'))
        expect(calls[0].request.messages).toEqual(calls[1].request.messages)
        const attempts = await prisma.agentProviderAttempt.findMany({ where: { runId: f.runId }, orderBy: { createdAt: 'asc' } })
        expect(attempts.map(attempt => attempt.status)).toEqual(['failed', exhausted ? 'failed' : 'succeeded'])
        expect(attempts[0].result).toEqual({ outcome: 'failed', result: { httpStatus: rejection } })
        expect(new Set(attempts.map(attempt => attempt.operationId)).size).toBe(2)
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
          const fee = await prisma.creditLedgerEntry.findUnique({ where: { idempotencyKey: 'operation:' + attempts[1].operationId } })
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
    { placement: 'cloud', rejection: null },
    { placement: 'cloud', rejection: 503 },
    { placement: 'device', rejection: 503 },
  ] as const)('$placement handles retry after provider outcome $rejection', async ({ placement, rejection }) => {
    const unavailable = rejection === 503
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
        await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
        const tokenVersion = (await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })).tokenVersion
        const deviceId = randomUUID()
        if (placement === 'device') await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion,
          deviceName: 'synthetic device', expiresAt: new Date(Date.now() + 60_000) } })
        const getLease = (runId: string) => placement === 'cloud' ? claim({ ...f, runId })
          : acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion }, { runId, claimId: randomUUID() })
        const signal = new AbortController().signal
        const deliver = async (lease: Awaited<ReturnType<typeof getLease>>) => {
          if (placement === 'cloud') { await runReviewedDurableExecution(lease, signal); return }
          let progress: Awaited<ReturnType<typeof advanceDeviceExecution>> = 'progress'
          for (let effect = 0; effect < 12 && progress === 'progress'; effect++) {
            const cursor = await readDeviceEffectCursor(lease)
            progress = await advanceDeviceExecution(lease, nextDeviceEffect(cursor.turn), signal)
          }
          expect(progress).toBe('stopped')
        }
        const lease = await getLease(f.runId)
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
        let serviceRecovered = false
        const fetcher = vi.fn(async (_url: string, request: RequestInit) => {
          if (JSON.parse(String(request.body)).model === first.model && !serviceRecovered) {
            if (!rejected) throw new Error('synthetic interrupted provider request')
            return Response.json({ error: { message: 'synthetic provider rejection' } }, { status: rejection })
          }
          const chunk = { choices: [{ delta: { content: '这是章节的名字。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 700, completion_tokens: 500 } }
          return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
        })
        vi.stubGlobal('fetch', fetcher)
        await deliver(lease)
        const before = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId } })
        expect(before.status).toBe(rejected ? 'failed' : 'unknown')
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
        expect(pause).toMatchObject({ payload: { reason: unavailable ? 'provider_service_unavailable'
          : rejected ? 'provider_auth_error' : 'model_receipt_pending' } })
        if (unavailable) {
          await expect(continueLoopRun(f.userId, f.runId)).rejects.toMatchObject({
            code: 'AI_PROVIDER_SERVICE_UNAVAILABLE', message: '模型供应商服务出现故障或临时维护，请稍后重试',
          })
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
        const corrected = await prisma.$transaction(async tx => {
          const revised = await tx.aiModelConfig.update({ where: { id: config.id }, data: { revision: { increment: 1 },
            modelName: backup.model, baseUrl: backup.baseUrl, multiplierBps: 20000, apiKeyCiphertext: encryptSecret('fixture-key-healthy') } })
          await captureAdminModelVersion(tx, revised)
          return revised
        })
        const request = { userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true as const }
        const retry = placement === 'device' ? await continueLoopRun(f.userId, f.runId) : null
        const [firstRetry, secondRetry] = await Promise.all([resumeDurableTask(request), resumeDurableTask(request)])
        expect(firstRetry.run.id).toBe(secondRetry.run.id)
        if (retry) expect(retry).toMatchObject({ runId: firstRetry.run.id, executionLocation: 'device' })
        await prisma.agentRun.update({ where: { id: firstRetry.run.id }, data: { status: 'running', startedAt: new Date() } })
        await deliver(await getLease(firstRetry.run.id))
        if (!rejected) {
          expect(fetcher).toHaveBeenCalledOnce()
          expect(await prisma.agentProviderAttempt.count({ where: { operationId: before.operationId } })).toBe(1)
          expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'model.route.config_retried' } })).toBe(0)
          return
        }

        const requests = fetcher.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String(init.body)),
          authorization: new Headers(init.headers).get('authorization') }))
        expect(requests.map(row => [row.url, row.body.model, row.authorization])).toEqual([
          [first.baseUrl + '/chat/completions', first.model, 'Bearer fixture-key-denied'],
          unavailable ? [first.baseUrl + '/chat/completions', first.model, 'Bearer fixture-key-denied']
            : [backup.baseUrl + '/chat/completions', backup.model, 'Bearer fixture-key-healthy'],
        ])
        expect(requests[1].body.messages).toEqual(requests[0].body.messages)
        expect(await prisma.agentProviderAttempt.findUnique({ where: { id: before.id } })).toMatchObject({
          status: 'failed', operationId: before.operationId, resultHash: before.resultHash,
          result: { outcome: 'failed', result: { httpStatus: rejection } },
        })
        const after = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: firstRetry.run.id } })
        expect(after.status).toBe('succeeded')
        expect(after.operationId).not.toBe(before.operationId)
        const fees = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId,
          idempotencyKey: { in: [before.operationId, after.operationId].map(id => 'operation:' + id) } } })
        expect(fees).toEqual([expect.objectContaining({ idempotencyKey: 'operation:' + after.operationId, deltaMilli: expect.any(Number) })])
        expect(fees[0].deltaMilli).toBeLessThan(0)
        expect(await getTaskCreditUsage(f.userId, firstRetry.run.id)).toMatchObject({ unresolvedProviderAttempts: 0 })
        const state = await loadExecutionState(f.userId, firstRetry.run.id)
        expect(state.configuration.model).toMatchObject({
          modelName: unavailable ? first.model : backup.model,
          modelConfigRevision: unavailable ? config.revision : corrected.revision, tokenPrice,
        })
        expect(state.frame.state.messages.at(-1)).toMatchObject({ role: 'assistant', content: '这是章节的名字。' })
      }, undefined, '请简短解释什么是章节标题。')
    } finally {
      await prisma.aiModelConfigVersion.deleteMany({ where: { modelConfigId: config.id } })
      await prisma.aiModelConfig.delete({ where: { id: config.id } })
    }
  }, 30_000)
})
