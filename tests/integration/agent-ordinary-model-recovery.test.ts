import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import httpRequest from 'supertest'
import app from '../../api/app.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import { prisma } from '../../api/lib/prisma.js'
import { encryptSecret } from '../../api/lib/secret-box.js'
import * as credits from '../../api/lib/credits.js'
import * as creditPolicy from '../../api/lib/credit-policy.js'
import { freezeExecutionModel } from '../../api/lib/agent/runtime-admission-model.js'
import { acquireDeviceRunLease } from '../../api/lib/agent/runtime-lease.js'
import { initializeExecutionState, loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { advanceDeviceExecution } from '../../api/lib/agent/runtime-executor.js'
import { pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { nextDeviceEffect } from '../../shared/contracts/agent-device-effect.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { cutoffRecoveryTactics } from '../../api/lib/agent/tool-turn-history.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'

const prompt = '请先读取本章，再用一句话解释章节标题。'
const supplement = '保留已读取的内容，继续用一句话解释。'
const baseUrl = 'https://provider.invalid/v1'
const sse = (delta: object, finish: string, completionTokens: number) => new Response(
  'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finish }], usage: { prompt_tokens: 43560, completion_tokens: completionTokens } }) + '\n\ndata: [DONE]\n\n',
)

describe.runIf(available)('ordinary custom device model recovery', () => {
  it.each(['protocol-zero', 'protocol-missing', 'custom-omit', 'custom-no-switch', 'four-cutoffs', 'automatic-stream', 'historical-retry', 'historical-input', 'combined-retry', 'combined-input', 'paid-stream', 'missing-usage', 'paid-missing-usage'] as const)('%s continues on the original task', async scenario => {
    await fixture(async f => {
      const protocol = scenario.startsWith('protocol-')
      const paid = scenario.startsWith('paid-')
      const missingUsage = scenario.endsWith('missing-usage')
      const tier = paid ? 'speed' : 'custom'
      const price = { version: 'credits-v1-exact', modelTier: tier, multiplierBps: paid ? 10000 : 0 } as const
      const owner = await prisma.user.update({ where: { id: f.userId }, data: { phoneVerifiedAt: new Date() } })
      const model = await prisma.aiModelConfig.create({ data: { key: randomUUID(), ownerUserId: f.userId, tier: 'custom', enabled: true,
        selectable: true, provider: protocol ? 'custom' : 'deepseek', modelName: protocol ? 'fixture-alias' : 'deepseek-flash', baseUrl, apiKeyCiphertext: encryptSecret('fixture-only'),
        displayName: '故障注入测试模型', metadata: { reasoningEfforts: ['high'], defaultReasoningEffort: 'high',
          ...(scenario === 'custom-omit' ? { reasoningParameterMode: 'omit', outputTokenParameter: 'max_completion_tokens' }
            : scenario === 'custom-no-switch' ? { reasoningParameterMode: 'native', thinkingEnabled: false, outputTokenParameter: 'max_tokens' } : {}) } } })
      if (paid) {
        const lockPolicy = creditPolicy.lockCreditPolicy
        vi.spyOn(creditPolicy, 'getFormalMembershipAt').mockResolvedValue(new Date(0))
        vi.spyOn(creditPolicy, 'lockCreditPolicy').mockImplementation(async tx => ({
          ...await lockPolicy(tx), formalMembershipAt: new Date(0), publicBetaEnabled: false,
        }))
        const window = credits.getCreditWindow()
        await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 1000000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
        vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'deepseek', modelName: 'deepseek-flash',
          baseUrl, apiKey: 'fixture-only', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 258000, maxOutputTokens: 8192 })
      }
      const customModelId = paid ? null : model.id
      await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { executionLocation: 'device', placementProtocolVersion: 1 } })
      await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'running', startedAt: new Date(), modelTier: tier, customModelId,
        reasoningEffort: 'high', startRequest: { novelId: f.novelId, sessionId: f.sessionId, chapterId: f.chapterId, prompt, mode: 'build', modelTier: tier, customModelId } } })
      const deviceId = randomUUID()
      await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion: owner.tokenVersion,
        deviceName: 'synthetic Android/Windows recovery', expiresAt: new Date(Date.now() + 300_000) } })
      const claim = (runId: string) => acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion: owner.tokenVersion }, { runId, claimId: randomUUID() })
      const lease = await claim(f.runId)
      const runtime = await credits.getModelTierRuntime(tier, f.userId, customModelId, 'high')
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
        creativeFreedom: 'balanced', qualityMode: 'premium', model: freezeExecutionModel(runtime, customModelId, paid ? undefined : model.revision, price, 8192),
        tools: [{ type: 'function', function: { name: chapterReadTool.name, description: chapterReadTool.description, parameters: z.toJSONSchema(chapterReadTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: chapterReadTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }], successfulToolSignatures: [] } })
      const originalSignal = new AbortController()
      const combined = scenario.startsWith('combined-')
      const historical = scenario.startsWith('historical-') || combined
      const typed = scenario.endsWith('-input')
      const fetcher = vi.fn(async (url: string, init: RequestInit) => {
        if (protocol) {
          const sent = JSON.parse(String(init.body))
          expect(sent.model).toBe('fixture-alias')
          if (fetcher.mock.calls.length === 1) {
            expect(url).toBe(baseUrl + '/chat/completions')
            return scenario === 'protocol-zero'
              ? Response.json({ error: { message: 'To use function tools, use /v1/responses.' },
                  usage: { prompt_tokens: 0, completion_tokens: 0 } }, { status: 400 })
              : Response.json({ error: 'Function tools require /v1/responses.' }, { status: 422 })
          }
          expect(url).toBe(baseUrl + '/responses')
          const output = fetcher.mock.calls.length === 2
            ? [{ type: 'function_call', id: 'fc_read', status: 'completed', call_id: 'verified-read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) }]
            : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '章节标题是概括本章内容的简短名称。' }] }]
          return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', output,
            usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 } } }) + '\n\n')
        }
        expect(url).toBe(baseUrl + '/chat/completions')
        const body = JSON.parse(String(init.body))
        expect(body.model).toBe('deepseek-flash')
        if (scenario === 'custom-omit') {
          expect(body.max_completion_tokens).toBeGreaterThan(0)
          expect(body.max_completion_tokens).toBeLessThanOrEqual(8192)
          expect(body).not.toHaveProperty('max_tokens')
          expect(body).not.toHaveProperty('reasoning_effort')
          expect(body).not.toHaveProperty('thinking')
        } else {
          expect(body.max_tokens).toBeLessThanOrEqual(8192)
          if (scenario === 'custom-no-switch') {
            expect(body.reasoning_effort).toBe('high')
            expect(body).not.toHaveProperty('thinking')
          }
        }
        const index = fetcher.mock.calls.length
        if (index === 1) {
          const delta = { tool_calls: [{ index: 0, id: 'verified-read', type: 'function', function: {
            name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) } }] }
          if (missingUsage) return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n')
          return sse(delta, 'tool_calls', 10)
        }
        if ((scenario === 'four-cutoffs' || combined) && index <= 5)
          return sse({ reasoning_content: 'synthetic unfinished reasoning '.repeat(600) }, 'length', 8192)
        if (!missingUsage && scenario !== 'four-cutoffs' && index === (combined ? 6 : 2)) {
          let started = false
          return new Response(new ReadableStream({
            pull(stream) {
              if (!started) { started = true; stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({
                choices: [{ delta: { reasoning_content: 'synthetic partial reasoning' }, finish_reason: null }],
              }) + '\n\n')); return }
              const error = new Error('synthetic closed stream')
              if (historical) originalSignal.abort(error)
              stream.error(error)
            },
          }, { highWaterMark: 0 }))
        }
        if (index > 8) throw new Error('unexpected provider replay')
        return sse({ content: '章节标题是概括本章内容的简短名称。' }, 'stop', 15)
      })
      vi.stubGlobal('fetch', fetcher)
      const drive = async (current: Awaited<ReturnType<typeof claim>>, signal: AbortSignal) => {
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
        for (let i = 0; i < 45; i++) {
          const cursor = await readDeviceEffectCursor(current)
          const result = await advanceDeviceExecution(current, nextDeviceEffect(cursor.turn), bounded)
          if (result === 'stopped') return
          expect(result).toBe('progress')
        }
        throw new Error('expected terminal task')
      }
      let finishedRunId = f.runId
      if (historical) {
        await expect(drive(lease, originalSignal.signal)).rejects.toThrow('synthetic closed stream')
        const pending = await loadExecutionState(f.userId, f.runId)
        // Snapshot of the previously shipped paused run; no real author data.
        await pauseDurableTaskForAttention(lease, { expectedRevision: pending.frame.revision, expectedHash: pending.frame.snapshotHash }, 'model_receipt_pending')
        const oldAttempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId, status: 'unknown' } })
        expect(oldAttempt.result).toMatchObject({ outcome: 'unknown', result: { reason: 'aborted' } })
        const cookie = 'chevoink_session=' + buildSessionTokens(f.userId, owner.tokenVersion).accessToken
        const clientRequestId = randomUUID()
        const submit = () => typed
          ? httpRequest(app).post('/api/agent/runs').set('Cookie', cookie).send({ novelId: f.novelId, sessionId: f.sessionId,
            mode: 'build', prompt: supplement, resumeRunId: f.runId, clientRequestId,
            ...(customModelId && { resumeModel: { modelTier: 'custom', customModelId, customModelRevision: model.revision } }) })
          : httpRequest(app).post('/api/agent/runs/' + f.runId + '/continue').set('Cookie', cookie).send({})
        const [first, duplicate] = await Promise.all([submit(), submit()])
        expect({ status: first.status, code: first.body.error?.code }).toEqual({ status: 200, code: undefined })
        expect(duplicate.body.data.runId).toBe(first.body.data.runId)
        finishedRunId = first.body.data.runId
        expect(finishedRunId).not.toBe(f.runId)
        expect(await prisma.agentTaskRoot.count({ where: { sessionId: f.sessionId } })).toBe(1)
        await drive(await claim(finishedRunId), new AbortController().signal)
        expect(await prisma.agentProviderAttempt.findUnique({ where: { id: oldAttempt.id } })).toEqual(oldAttempt)
        if (typed) {
          expect(await prisma.agentMessage.count({ where: { runId: finishedRunId, role: 'user' } })).toBe(1)
          expect(JSON.stringify(fetcher.mock.calls.slice(combined ? 6 : 2).map(call => JSON.parse(String(call[1].body)).messages))).toContain(supplement)
        }
      } else {
        await drive(lease, originalSignal.signal)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.paused' } })).toBe(0)
        expect(fetcher).toHaveBeenCalledTimes(scenario === 'four-cutoffs' ? 6 : missingUsage ? 2 : 3)
        if (scenario === 'four-cutoffs') {
          for (const [index, tactic] of cutoffRecoveryTactics.entries())
            expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[index + 2][1].body)).messages)).toContain(tactic)
          expect(await prisma.agentProviderUsageReceipt.count({ where: { attempt: { runId: f.runId }, completionTokens: 8192, settlementStatus: 'settled' } })).toBe(4)
        }
      }
      expect(await prisma.agentRun.findUnique({ where: { id: finishedRunId } })).toMatchObject({ status: 'completed', taskRootId: f.rootId, customModelId })
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_read', status: 'succeeded' } })).toBe(1)
      expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId, action: 'chapter_read' } } })).toBe(1)
      const attempts = await prisma.agentProviderAttempt.findMany({ where: { operation: { taskRootId: f.rootId } } })
      expect(new Set(attempts.map(attempt => attempt.operationId)).size).toBe(attempts.length)
      if (protocol) {
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'model.responses.required' } })).toBe(1)
        expect(attempts.filter(a => a.status === 'failed')).toHaveLength(1)
        expect(attempts.filter(a => a.status === 'succeeded')).toHaveLength(2)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'model.transient.separated' } }))
          .toBe(scenario === 'protocol-missing' ? 1 : 0)
      }
      const charged = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId, deltaMilli: { not: 0 } } })
      if (paid) {
        const receipts = await prisma.agentProviderUsageReceipt.findMany({ where: { attempt: { operation: { taskRootId: f.rootId } } } })
        const unknown = attempts.find(attempt => receipts.some(receipt => receipt.attemptId === attempt.id && receipt.settlementStatus === 'pending'))!
        const completed = attempts.filter(attempt => receipts.some(receipt => receipt.attemptId === attempt.id && receipt.settlementStatus === 'settled'))
        expect(completed).toHaveLength(missingUsage ? 1 : 2)
        expect(charged.map(row => row.idempotencyKey).sort()).toEqual(completed.map(attempt => 'operation:' + attempt.operationId).sort())
        expect(unknown.membershipReservedMilli).toBeGreaterThan(0)
        expect(receipts.find(receipt => receipt.attemptId === unknown.id)).toMatchObject({ source: 'unknown', settlementStatus: 'pending' })
        expect(await credits.getTaskCreditUsage(f.userId, finishedRunId)).toMatchObject({ unresolvedProviderAttempts: 1 })
      } else expect(charged).toHaveLength(0)
      expect(await prisma.agentTaskRoot.count({ where: { sessionId: f.sessionId } })).toBe(1)
    }, undefined, prompt)
  }, 60_000)
})
