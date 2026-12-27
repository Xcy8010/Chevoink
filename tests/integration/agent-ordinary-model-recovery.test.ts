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
import { acquireDeviceRunLease, releaseRunLease } from '../../api/lib/agent/runtime-lease.js'
import { initializeExecutionState, loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { advanceDeviceExecution } from '../../api/lib/agent/runtime-executor.js'
import { pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { nextDeviceEffect } from '../../shared/contracts/agent-device-effect.js'
import { readDeviceChapterWork } from '../../api/lib/agent/runtime-device-chapter.js'
import { composeDeviceChapter } from '../../shared/contracts/agent-device-chapter.js'
import { DataAccessError } from '../../api/lib/prisma.js'
import { chapterAppendTool, chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { cutoffRecoveryTactics } from '../../api/lib/agent/tool-turn-history.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'

const readPrompt = '请先读取本章，再用一句话解释章节标题。'
const supplement = '保留已读取的内容，继续用一句话解释。'
const baseUrl = 'https://provider.invalid/v1'
const sse = (delta: object, finish: string, completionTokens: number) => new Response(
  'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finish }], usage: { prompt_tokens: 43560, completion_tokens: completionTokens } }) + '\n\ndata: [DONE]\n\n',
)

describe.runIf(available)('ordinary custom device model recovery', () => {
  it.each(['protocol-zero', 'protocol-missing', 'repeated-arguments', 'segmented-write', 'stalled-write', 'stalled-promise', 'stalled-args', 'repeated-sections', 'short-report', 'split-report', 'repeated-report', 'empty-report', 'mixed-report', 'shorter-final-report', 'repeated-replacement', 'mixed-replacement', 'empty-stop-replacement', 'duplicate-replacement', 'atomic-replace', 'custom-omit', 'custom-no-switch', 'four-cutoffs', 'native-recovery', 'empty-cycle', 'protocol-cycle', 'mixed-cycle', 'automatic-stream', 'historical-retry', 'historical-input', 'combined-retry', 'combined-input', 'paid-stream', 'paid-new-owner', 'missing-usage', 'paid-missing-usage'] as const)('%s continues on the original task', async scenario => {
    const cycle = scenario.endsWith('-cycle')
    const nativeRecovery = scenario === 'native-recovery' || cycle
    const repeated = scenario === 'repeated-sections'
    const stalled = scenario.startsWith('stalled-')
    const segmented = scenario === 'segmented-write' || scenario === 'stalled-write' || repeated
    const stalledReplacement = scenario.endsWith('-replacement')
    const replacing = scenario === 'atomic-replace' || stalledReplacement
    const split = scenario === 'split-report'
    const stalledReport = ['repeated-report', 'empty-report', 'mixed-report'].includes(scenario)
    const shorterFinal = scenario === 'shorter-final-report'
    const finalText = '本章只写了原文两个字，人物尚未出场，无法判断谁是寄信人。'
    const report = scenario === 'short-report' || split || stalledReport || shorterFinal
    const prompt = report ? '审阅本章，给出分析报告，至少20个汉字。' : replacing ? '读完本章，分段起草后整章替换原文。' : segmented ? '读取本章，把两段新正文依次追加到当前章，保留原文。' : readPrompt
    await fixture(async f => {
      const definitions = segmented || replacing ? [chapterReadTool, chapterAppendTool, chapterWriteTool] : [chapterReadTool]
      const protocol = !cycle && scenario.startsWith('protocol-')
      const repairing = scenario === 'repeated-arguments'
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
        tools: definitions.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: definitions.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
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
        if ((stalled || stalledReport || stalledReplacement) && index > 14) throw new Error('recovery made no progress')
        if (report && index > 1) {
          if (shorterFinal && index === 2) return sse({ content: '正文中没有具体的情节和人物描写。关于人物关系、身份和写信的动机都还缺乏依据。这需要作者补充更多内容，尤其是' }, 'length', 8192)
          if (shorterFinal && index === 3) return sse({ content: finalText }, 'stop', 20)
          if (stalledReport) {
            if (index === 2) return sse({ content: '本章没有对白。' }, 'stop', 8)
            if (scenario === 'empty-report' || scenario === 'mixed-report' && index % 2 === 1)
              return sse({ reasoning_content: '未输出正文' }, 'length', 8192)
            return sse({ content: index % 3 ? '【续写报告】本章没有对白。' : '本章没有对白。' }, 'stop', 8)
          }
          if (split) {
            if (index > 5) throw new Error('unexpected extra report')
            if (index === 2) return sse({ content: '本章缺少人物描写。' }, 'length', 8192)
            if (index === 3 || index === 4) return sse({ content: '【续写报告】场景也尚未展开。' }, 'stop', 10)
            return sse({ content: '【续写报告】场景也尚未展开。\n\n因此难以判断人物动机。' }, 'stop', 10)
          }
          if (index > 3) throw new Error('unexpected extra report')
          return sse({ content: index === 2 ? '信息很少。' : '本章只有原文两个字，缺少人物和场景信息，无法据此推断后续情节。' }, 'stop', 10)
        }
        if (replacing && index > 1) {
          if (scenario === 'empty-stop-replacement' && index > 2)
            return sse({ reasoning_content: '没有正文' }, 'stop', 12)
          if (scenario === 'mixed-replacement' && index > 2 && index % 2)
            return sse({ reasoning_content: '没有正文' }, 'length', 8192)
          if (scenario === 'duplicate-replacement' && index > 2)
            return sse({ tool_calls: [{ index: 0, id: 'duplicate-' + index, type: 'function', function: { name: 'chapter_write',
              arguments: JSON.stringify({ chapterId: f.chapterId, content: '第一段。', writeBatchId: 'replace:boat:1', writeBatchFinal: false }) } }] }, 'tool_calls', 10)
          if ((scenario === 'repeated-replacement' || scenario === 'mixed-replacement') && index > 2) return sse({ content: '已经写好了。' }, 'stop', 10)
          if (index > 11) throw new Error('unexpected replacement retry')
          const current = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
          expect(current.content).toBe(index === 11 ? '第一段。\n\n第二段。\n\n第三段。' : '原文')
          if (index === 11 || index >= 5 && index <= 7) return sse({ content: '已经写好了。' }, 'stop', 10)
          const part = index < 4 ? 1 : index === 9 ? 2 : 3
          const args = { chapterId: f.chapterId, content: ['第一段。', '第二段。', '第三段。'][part - 1],
            ...(index === 8 ? {} : { writeBatchId: 'replace:boat:' + part }), writeBatchFinal: part === 3 }
          return sse({ tool_calls: [{ index: 0, id: 'replacement-' + index, type: 'function', function: {
            name: 'chapter_write', arguments: index === 4 ? '{"content":"残' : JSON.stringify(args) } }] }, index === 4 ? 'length' : 'tool_calls', 10)
        }
        if (segmented && index > 1) {
          const stage = scenario === 'stalled-write' ? 2 : repeated ? index + 7 : index
          if (stage === 6) return sse({ tool_calls: [{ index: 0, id: 'bad-replace', type: 'function', function: {
            name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, writeBatchId: 'batch', content: '不能用首段覆盖原文。' }) } }] }, 'tool_calls', 10)
          if (stage === 7) return sse({ content: '我会接着处理。' }, 'stop', 10)
          if (stage === 8) return sse({ content: '两段都已保存。' }, 'stop', 10)
          if (repeated ? stage === 10 || stage === 14 : stage === 11) return sse({ content: '两段均已保存。' }, 'stop', 10)
          if (stage > (repeated ? 14 : 11)) throw new Error('unexpected extra write')
          const incomplete = stage <= 5
          const args = incomplete ? '{"chapterId":"' + f.chapterId + '","content":"' + '残'.repeat(1200)
            : JSON.stringify({ chapterId: f.chapterId, writeBatchId: 'batch', writeBatchFinal: stage >= (repeated ? 12 : 10), content: stage === 9 || stage === 11 ? '船离了岸。' : '灯光渐远。' })
          return sse({ tool_calls: [{ index: 0, id: 'section-' + index, type: 'function', function: {
            name: 'chapter_append', arguments: args } }] }, incomplete ? 'length' : 'tool_calls', incomplete ? 8192 : 10)
        }
        if (scenario === 'stalled-promise') return sse({ content: '我现在去读取正文。' }, 'stop', 8)
        if (scenario === 'stalled-args' || repairing && index <= 3) {
          const args = index === 1 ? '{' : JSON.stringify({ chapterId: { invalid: index } })
          return sse({ tool_calls: [{ index: 0, id: 'bad-' + index, type: 'function', function: {
            name: 'chapter_read', arguments: args } }] }, 'tool_calls', 10)
        }
        if (cycle && index > 15) throw new Error('redundant request after exhausting recovery strategies')
        if (cycle ? scenario === 'empty-cycle' || scenario === 'mixed-cycle' && index % 2 : nativeRecovery && index <= 6)
          return sse({ reasoning_content: 'synthetic unfinished reasoning' }, 'length', 8192)
        if (cycle || nativeRecovery && index <= 9)
          return sse({ content: '```tool_call\n{"name":"chapter_read","arguments":{}}\n```' }, 'stop', 10)
        if (index === (nativeRecovery ? 10 : repairing ? 4 : 1)) {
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
              if (historical || scenario === 'paid-new-owner') originalSignal.abort(error)
              stream.error(error)
            },
          }, { highWaterMark: 0 }))
        }
        if (index > (nativeRecovery ? 11 : 8)) throw new Error('unexpected provider replay')
        return sse({ content: '章节标题是概括本章内容的简短名称。' }, 'stop', 15)
      })
      vi.stubGlobal('fetch', fetcher)
      const drive = async (current: Awaited<ReturnType<typeof claim>>, signal: AbortSignal) => {
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
        for (let i = 0; i < 45; i++) {
          const cursor = await readDeviceEffectCursor(current)
          const intent = nextDeviceEffect(cursor.turn)
          const chapter = cursor.turn.chapterWork && intent.kind === 'reconcile'
            ? composeDeviceChapter(await readDeviceChapterWork(current, intent.operationId)) : undefined
          const result = await advanceDeviceExecution(current, intent, bounded, chapter).catch(error => {
            if ((segmented || replacing) && intent.kind === 'tool' && error instanceof DataAccessError && error.code === 'RUNTIME_DEVICE_CHAPTER_WORK_REQUIRED') return 'progress'
            throw error
          })
          if (result === 'stopped') return
          expect(result).toBe('progress')
        }
        throw new Error('expected terminal task')
      }
      let finishedRunId = f.runId
      if (scenario === 'paid-new-owner') {
        await expect(drive(lease, originalSignal.signal)).rejects.toThrow('synthetic closed stream')
        const pending = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId, status: 'unknown' } })
        expect(pending.ownerEpoch).toBe(lease.epoch)
        expect(pending.membershipReservedMilli).toBeGreaterThan(0)
        expect(await releaseRunLease(lease)).toBe(true)
        const next = await claim(f.runId)
        expect(next.epoch).toBeGreaterThan(lease.epoch)
        await drive(next, new AbortController().signal)
        expect(fetcher).toHaveBeenCalledTimes(2)
        expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })).toBe(2)
        expect(await prisma.agentRun.findUnique({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
        expect(await prisma.agentProviderAttempt.findUnique({ where: { id: pending.id } })).toMatchObject({
          status: 'unknown', membershipReservedMilli: pending.membershipReservedMilli, ownerEpoch: pending.ownerEpoch,
        })
        expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: pending.id } })).toMatchObject({ settlementStatus: 'pending' })
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'model.stream_retry' } })).toBe(0)
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId, deltaMilli: { not: 0 } } })).toBe(1)
        return
      }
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
        if (stalled || stalledReport || stalledReplacement) {
          const { frame } = await loadExecutionState(f.userId, f.runId)
          expect(fetcher.mock.calls.length).toBeGreaterThan(3)
          expect(fetcher.mock.calls.length).toBeLessThanOrEqual(14)
          expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
          expect(await prisma.agentProviderUsageReceipt.count({ where: { attempt: { runId: f.runId }, settlementStatus: 'settled' } })).toBe(fetcher.mock.calls.length)
          expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文' })
          if (stalledReport) expect(frame.state.reportDraft).toBe('本章没有对白。')
          else if (replacing) expect(frame.state.replacementDraft).toBeDefined()
          return
        }
        if (cycle) {
          expect(fetcher.mock.calls.length).toBeGreaterThan(1)
          expect(fetcher.mock.calls.length).toBeLessThan(16)
          expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.paused' } })).toBe(1)
          expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId }, status: 'succeeded' } })).toBe(fetcher.mock.calls.length)
          expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_read' } })).toBe(0)
          return
        }
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.paused' } })).toBe(0)
        expect(fetcher).toHaveBeenCalledTimes(split ? 5 : repeated ? 7 : segmented || replacing || nativeRecovery ? 11 : repairing ? 5 : scenario === 'four-cutoffs' ? 6 : missingUsage ? 2 : 3)
        if (nativeRecovery) {
          // This reasoning route rejects forced tool choice. Preserve its native
          // tools and guide the model without switching off reasoning.
          for (const [index, hint] of [[6, '使用一个获准原生工具'], [9, '没有发出原生工具调用']] as const) {
            const sent = JSON.parse(String(fetcher.mock.calls[index][1].body))
            expect(sent.tool_choice).toBeUndefined()
            expect(sent.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'chapter_read' }) }))
            expect(JSON.stringify(sent.messages)).toContain(hint)
          }
        }
        if (replacing) {
          expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_write', status: 'succeeded' } })).toBe(1)
          expect(await prisma.agentProviderUsageReceipt.count({ where: { attempt: { runId: f.runId }, settlementStatus: 'settled' } })).toBe(11)
          expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[7][1].body)).messages)).toContain('replace:boat:2')
          expect((await loadExecutionState(f.userId, f.runId)).frame.state).not.toHaveProperty('replacementDraft')
        }
        if (report) {
          expect(f.spec.expectedOutputs[0].minimumChineseCharacters).toBe(20)
          if (shorterFinal) {
            const final = await prisma.agentExecutionFrame.findFirstOrThrow({ where: { taskRootId: f.rootId }, orderBy: { revision: 'desc' } })
            expect(JSON.stringify(final.snapshot)).toContain(JSON.stringify(finalText))
          } else expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[split ? 3 : 2][1].body)).messages)).toContain('report_length_unmet')
          if (split) {
            expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[4][1].body)).messages)).toContain('report_repetition')
            const final = await prisma.agentExecutionFrame.findFirstOrThrow({ where: { taskRootId: f.rootId }, orderBy: { revision: 'desc' } })
            expect(JSON.stringify(final.snapshot)).toContain(JSON.stringify('本章缺少人物描写。\n\n场景也尚未展开。\n\n因此难以判断人物动机。'))
          }
        }
        if (segmented && !repeated) {
          expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[5][1].body)).messages)).toContain('一个完整句子')
          const rejected = await prisma.agentEffectReceipt.findMany({ where: { operation: { taskRootId: f.rootId, action: 'chapter_write' } } })
          expect(rejected).toHaveLength(1)
          expect(rejected[0].result).toMatchObject({ outcome: 'failed', effectApplied: false, argumentRejected: true, code: 'CHAPTER_PARTIAL_REPLACEMENT' })
        }
        if (segmented) {
          const writes = await prisma.agentEffectReceipt.findMany({ where: { operation: { taskRootId: f.rootId, action: 'chapter_append' } },
            select: { result: true, operation: { select: { status: true } } } })
          expect(writes).toHaveLength(repeated ? 2 : 6)
          expect(writes.filter(row => row.operation.status === 'succeeded')).toHaveLength(2)
          for (const row of writes.filter(row => row.operation.status === 'failed'))
            expect(row.result).toMatchObject({ outcome: 'failed', effectApplied: false, code: 'TOOL_ARGUMENTS_INCOMPLETE' })
          const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
          expect(chapter.content.replace(/\s/g, '')).toBe('原文船离了岸。灯光渐远。')
          expect(await prisma.agentProviderUsageReceipt.count({ where: { attempt: { runId: f.runId }, settlementStatus: 'settled' } })).toBe(repeated ? 7 : 11)
        }
        if (repairing) {
          for (const [, init] of fetcher.mock.calls.slice(1, 4)) {
            const request = JSON.parse(String(init.body))
            expect(JSON.stringify(request.messages)).toContain('重新生成完整参数')
            expect(request.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'chapter_read' }) }))
          }
          expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_read', status: 'failed' } })).toBe(3)
        }
        if (scenario === 'four-cutoffs') {
          for (const [index, tactic] of cutoffRecoveryTactics.entries())
            expect(JSON.stringify(JSON.parse(String(fetcher.mock.calls[index + 2][1].body)).messages)).toContain(tactic)
          expect(await prisma.agentProviderUsageReceipt.count({ where: { attempt: { runId: f.runId }, completionTokens: 8192, settlementStatus: 'settled' } })).toBe(4)
        }
      }
      expect(await prisma.agentRun.findUnique({ where: { id: finishedRunId } })).toMatchObject({ status: 'completed', taskRootId: f.rootId, customModelId })
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_read', status: 'succeeded' } })).toBe(1)
      const readReceipts = await prisma.agentEffectReceipt.findMany({ where: { operation: { taskRootId: f.rootId, action: 'chapter_read' } },
        select: { result: true, operation: { select: { status: true } } } })
      expect(readReceipts).toHaveLength(repairing ? 4 : 1)
      expect(readReceipts.filter(row => row.operation.status === 'succeeded')).toHaveLength(1)
      for (const row of readReceipts.filter(row => row.operation.status === 'failed')) {
        expect(row.result).toMatchObject({ outcome: 'failed', effectApplied: false })
      }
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
