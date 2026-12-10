import { randomUUID } from 'node:crypto'
import { nextDeviceEffect } from '../../shared/contracts/agent-device-effect.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { encryptSecret } from '../../api/lib/secret-box.js'
import { getCreditWindow, getTaskCreditUsage } from '../../api/lib/credits.js'
import { advanceDeviceExecution, runDurableExecution, runReviewedDurableExecution } from '../../api/lib/agent/runtime-executor.js'
import { initializeExecutionState, loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { modelRouteRevision } from '../../api/lib/agent/runtime-model-cursor.js'
import { acquireDeviceRunLease } from '../../api/lib/agent/runtime-lease.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

const first = { provider: 'openrouter', model: 'fixture-denied', baseUrl: 'https://denied.invalid/v1' }
const backup = { provider: 'openrouter', model: 'fixture-healthy', baseUrl: 'https://healthy.invalid/v1' }
const selected = { source: 'candidate' as const, candidateId: 'weighted-fixture' }
const reasoningEffort = 'low' as const

describe.runIf(available)('Light Agent routing with persisted provider receipts', () => {
  it.each([
    { placement: 'cloud', rejection: 403, exhausted: false },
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
          modelTier: 'lite', reasoningEffort, modelConfigId: config.id, modelConfigRevision: config.revision,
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
            status: 'paused', errorMessage: '模型供应商过于繁忙，请稍后重试',
          })
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
          expect(pause).toMatchObject({ payload: { reason: 'provider_routes_exhausted' } })
          if (placement === 'cloud') {
            backupUnavailable = false
            const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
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
