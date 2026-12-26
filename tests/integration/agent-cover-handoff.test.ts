import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import app from '../../api/app.js'
import { registerActiveRun, deregisterActiveRun } from '../../api/lib/agent/active-runs.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import { compactSessionContext } from '../../api/lib/agent/context-engine.js'
import * as assignments from '../../api/lib/agent/model-assignments.js'
import { DataAccessError, prisma } from '../../api/lib/prisma.js'
import * as credits from '../../api/lib/credits.js'
import * as ai from '../../api/lib/ai-service.js'
import * as rollout from '../../api/lib/agent/fresh-durable-rollout.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import * as reducer from '../../api/lib/agent/runtime-reducer.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { executePersistedLoopRun, readSessionPendingQuestion, resolveLoopRunQuestion } from '../../api/lib/agent/run-service.js'
import { readNovelCoverBuffer } from '../../api/lib/novel-cover-storage.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'

vi.mock('../../api/lib/agent/runtime-bootstrap.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/runtime-bootstrap.js')>(), dispatchFreshDurableRun: vi.fn(),
}))
const bootstrap = await vi.importActual<typeof import('../../api/lib/agent/runtime-bootstrap.js')>('../../api/lib/agent/runtime-bootstrap.js')

afterEach(() => {
  vi.unstubAllEnvs()
})

describe.runIf(available)('cover delivery over authenticated HTTP and PostgreSQL', () => {
  it.each(['fresh', 'automatic', 'manual', 'withdrawal', 'legacy400', 'saved-effect', 'saved-frame'])('continues a completed denied request in a new root under %s context', scenario => fixture(async f => {
    const { userId, novelId, sessionId } = f
    const directory = await mkdtemp(join(tmpdir(), 'chevoink-handoff-'))
    vi.stubEnv('AGENT_IMAGE_RESPONSE_DIR', directory)
    try {
      const withdrawal = scenario === 'withdrawal'
      const prompt = withdrawal ? '先不要生成。只讨论封面提示词的写法和价格。' : '你再重试一下'
      const design = '夜色里，一艘纸船穿过灯下的小桥'
      const owner = await prisma.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } })
      await prisma.novel.update({ where: { id: novelId }, data: { coverPrompt: design } })
      await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'completed' } })
      await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { status: 'completed' } })
      const question = '按上次保存的方案重新生成一轮候选吗？'
      const answer = '确认生成一轮候选（沿用已保存的构图，生成 2 张候选供选择）'
      for (const [i, action] of ['cover_generate', 'ask_user', 'cover_generate'].entries()) {
        const asking = action === 'ask_user'
        const input = runtimeJson({ kind: 'tool', action, input: { novelId, callId: 'old-' + i,
          ...(asking ? { args: { question } } : { coverDenied: true, args: { prompt: design, count: 2 } }) } })
        const result = runtimeJson(asking ? { toolResult: { output: answer, display: { kind: 'question', question, answer } } }
          : { outcome: 'failed', effectApplied: false, code: 'COVER_GENERATION_NOT_AUTHORIZED', toolResult: { output: '未派发', summary: '未生成' } })
        await prisma.agentOperation.create({ data: { id: randomUUID(), taskRootId: f.rootId, originRunId: f.runId,
          kind: 'tool', action, operationKey: 'exec:' + i, status: asking ? 'succeeded' : 'failed',
          inputHash: input.hash, inputSnapshot: input.value, effectReceipt: { create: { runId: f.runId, ownerEpoch: 1n, result: result.value, resultHash: result.hash } } } })
      }
      await prisma.agentMessage.create({ data: { sessionId, runId: f.runId, role: 'assistant', parts: [{ type: 'text', text: '封面已完成。' }] } })
      const cookie = 'chevoink_session=' + buildSessionTokens(userId, owner.tokenVersion).accessToken
      const window = credits.getCreditWindow()
      await prisma.creditAccount.create({ data: { userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      if (scenario === 'manual' || scenario === 'automatic' || withdrawal) {
        const start = Date.now() - 50000
        await prisma.agentMessage.createMany({ data: Array.from({ length: 40 }, (_, index) => ({
          sessionId, runId: f.runId, role: index % 2 ? 'assistant' : 'user', createdAt: new Date(start + index),
          parts: [{ type: 'text', text: index % 2 ? '之前的助手声称已经生成。' : '旧封面方案' + index + '，使用灯塔。' }],
        })) })
        if (scenario === 'manual') {
          const admission = vi.spyOn(assignments, 'admitAssignedModel').mockRejectedValueOnce(new DataAccessError(402, 'CREDITS_EXHAUSTED', 'fixture'))
          const result = await request(app).post('/api/agent/sessions/' + sessionId + '/compact').set('Cookie', cookie)
          admission.mockRestore()
          expect(result.status).toBe(200)
        } else {
          expect((await compactSessionContext(userId, sessionId, 0))?.validation.valid).toBe(true)
        }
        expect(await prisma.contextCheckpoint.count({ where: { sessionId } })).toBe(1)
      }
      vi.spyOn(rollout, 'isFreshDurableAdmissionEnabled').mockReturnValue(true)
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'deepseek_YunShu', modelName: 'deepseek-flash',
        baseUrl: 'https://provider.invalid/v1', apiKey: 'synthetic-only', reasoningEffort: 'high', reasoningEfforts: ['none', 'high'],
        reasoningParameterMode: 'native', thinkingEnabled: true, visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(ai, 'resolveCoverImageRuntime').mockResolvedValue({ apiKey: 'synthetic-only', route: {
        provider: 'fixture', modelName: 'cover-fixture', baseUrl: 'https://images.invalid/generate', providerMode: 'mock' } })
      const data = await Promise.all(['#43516a', '#d97758'].map(async background => ({
        b64_json: (await sharp({ create: { width: 300, height: 400, channels: 3, background } }).png().toBuffer()).toString('base64'),
      })))
      const transport = vi.spyOn(ai, 'requestCoverImages').mockImplementation(async () =>
        Response.json({ data }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>)
      let selected = ''
      const model = vi.fn(async (_url: string, init: RequestInit) => {
        const sent = model.mock.calls.length
        if (scenario === 'legacy400' && sent === 2) return Response.json({ error: { message: 'Bad request' } }, { status: 400 })
        const index = scenario === 'legacy400' && sent > 2 ? sent - 1 : sent
        const action = withdrawal ? null : index === 1 ? 'cover_generate' : index === 2 && selected ? 'cover_apply' : null
        const args = index === 1 ? { prompt: '不得替换原提示词', savedPromptHash: runtimeJson(design).hash } : { coverAssetId: selected }
        const delta = action ? { reasoning_content: 'fixture-reasoning-' + index, tool_calls: [{ index: 0, id: 'new-' + index, type: 'function', function: { name: action, arguments: JSON.stringify(args) } }] }
          : { content: withdrawal ? '本次只讨论设计和价格。' : '已应用所选封面。' }
        expect(init.body).toBeTruthy()
        const wire = JSON.parse(String(init.body))
        if (wire.thinking?.type === 'enabled' && wire.messages.some((m: { tool_calls?: unknown; reasoning_content?: string }) =>
          m.tool_calls && !m.reasoning_content)) return Response.json({ error: { message: 'missing reasoning_content' } }, { status: 400 })
        return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: action ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 20 } }) + '\n\ndata: [DONE]\n\n')
      })
      vi.stubGlobal('fetch', model)
      const clientRequestId = randomUUID()
      const submit = () => request(app).post('/api/agent/runs').set('Cookie', cookie).send({ novelId, sessionId, mode: 'build', prompt, clientRequestId, agentQuestionProtocol: 2 })
      const response = await submit()
      expect(response.body.error).toBeUndefined()
      const runId = response.body.data.runId
      expect(runId).not.toBe(f.runId)
      registerActiveRun(runId, { userId, sessionId, controller: new AbortController() })
      try { expect((await submit()).body.data?.runId).toBe(runId) }
      finally { deregisterActiveRun(runId) }
      expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(2)
      await bootstrap.dispatchFreshDurableRun(userId, runId)
      const body = JSON.parse(String(model.mock.calls[0]?.[1].body))
      expect(body.messages.at(-1).content).toContain(prompt)
      expect(JSON.stringify(body.messages)).toContain('notDispatched')
      expect(JSON.stringify(body.messages)).toContain(runtimeJson(design).hash)
      expect(body.tools.some((tool: { function: { name: string } }) => tool.function.name === 'cover_generate')).toBe(true)
      if (withdrawal) {
        expect(transport).not.toHaveBeenCalled()
        expect(await prisma.coverAsset.count({ where: { novelId } })).toBe(0)
        expect(await prisma.creditLedgerEntry.count({ where: { userId, sourceType: 'image_generation' } })).toBe(0)
        return
      }
      expect(transport).toHaveBeenCalledOnce()
      expect(transport.mock.calls[0][1].prompt).toContain(design)
      const pending = (await readSessionPendingQuestion(userId, sessionId)).question
      if (!pending) throw new Error('missing candidate question')
      selected = pending.options[1].coverAssetId!
      for (const option of pending.options.slice(0, 2)) {
        const asset = await prisma.coverAsset.findFirstOrThrow({ where: { id: option.coverAssetId, ownerUserId: userId, novelId } })
        expect((await readNovelCoverBuffer(asset.imageUrl))?.buffer.length).toBeGreaterThan(0)
      }
      const asset = await prisma.coverAsset.findUniqueOrThrow({ where: { id: selected } })
      const original = await ai.readCoverReference(asset.imageUrl, userId, novelId)
      expect(original.buffer).toEqual((await readNovelCoverBuffer(asset.imageUrl))?.buffer)
      await expect(ai.readCoverReference(asset.imageUrl, userId, 'other-book')).rejects.toMatchObject({ code: 'COVER_REFERENCE_INVALID' })
      await expect(ai.readCoverReference(asset.imageUrl, 'other-owner', novelId)).rejects.toMatchObject({ code: 'COVER_REFERENCE_INVALID' })
      const inject = scenario === 'saved-effect' || scenario === 'saved-frame'
      let lostAcks = 0
      const failures = scenario === 'saved-effect' ? 2 : 1
      if (inject) {
        const reduce = reducer.reduceExecutionReceipt
        vi.spyOn(reducer, 'reduceExecutionReceipt').mockImplementation(async (lease, cursor) => {
          if (lostAcks < failures && await prisma.agentOperation.findFirst({ where: { id: cursor.operationId, status: 'succeeded', action: 'cover_apply' } })) {
            lostAcks++
            if (scenario === 'saved-frame') await reduce(lease, cursor)
            throw Object.assign(new Error('lost commit acknowledgement'), { code: 'P2028' })
          }
          return reduce(lease, cursor)
        })
      }
      await resolveLoopRunQuestion(userId, runId, pending.callId, { answer: pending.options[1].label }, pending.requestId)
      await vi.waitFor(async () => {
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe(scenario === 'legacy400' ? 'paused' : 'completed')
      }, { timeout: 15000 })
      expect(lostAcks).toBe(inject ? failures : 0)
      let finalId = runId
      if (scenario === 'legacy400') {
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
        const originalRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
        const resume = await resumeDurableTask({ userId, runId, pauseEventId: pause.id, refreshRejectedModel: true })
        expect(resume.taskRootId).toBe(originalRun.taskRootId)
        finalId = resume.run.id
        await executePersistedLoopRun(userId, finalId)
      }
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: finalId } })).status).toBe('completed')
      expect(await prisma.agentOperation.count({ where: { originRunId: finalId, action: 'cover_apply' } })).toBe(1)
      const continuation = JSON.parse(String(model.mock.calls[scenario === 'legacy400' ? 2 : 1][1].body))
      expect(continuation.thinking).toEqual({ type: 'enabled' })
      expect(continuation.messages).toContainEqual(expect.objectContaining({ role: 'assistant', reasoning_content: 'fixture-reasoning-1' }))
      expect(continuation.messages).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'new-1' }))
      expect(continuation.messages).not.toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: pending.callId }))
      expect(continuation.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining(pending.options[1].label) })
      expect(JSON.stringify(continuation.messages.at(-1))).toContain(selected)
      expect((await prisma.novel.findUniqueOrThrow({ where: { id: novelId } })).coverAssetId).toBe(selected)
      expect((await submit()).body.data?.runId).toBe(runId)
      expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(scenario === 'legacy400' ? 3 : 2)
      const changed = await request(app).post('/api/agent/runs').set('Cookie', cookie)
        .send({ novelId, sessionId, mode: 'build', prompt: '改为另一张', clientRequestId, agentQuestionProtocol: 2 })
      expect(changed.status).toBe(409)
      expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })).toBe(0)
      expect(await prisma.coverAsset.count({ where: { novelId } })).toBe(2)
      expect(await prisma.creditLedgerEntry.findMany({ where: { userId, sourceType: 'image_generation' }, select: { deltaMilli: true } })).toEqual([{ deltaMilli: -6000 }])
      expect(transport).toHaveBeenCalledOnce()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, undefined, '你再重试一下'), 60000)

  it('queries an existing workshop operation without dispatch and releases a rejected attempt only after its refund', async () => fixture(async ({ userId, novelId }) => {
    const directory = await mkdtemp(join(tmpdir(), 'chevoink-workshop-'))
    vi.stubEnv('AGENT_IMAGE_RESPONSE_DIR', directory)
    try {
      const owner = await prisma.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } })
      const cookie = 'chevoink_session=' + buildSessionTokens(userId, owner.tokenVersion).accessToken
      const window = credits.getCreditWindow()
      await prisma.creditAccount.create({ data: { userId, dailyAllowanceMilli: 100000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const runtime = { apiKey: 'synthetic-only', route: {
        provider: 'fixture', modelName: 'cover-fixture', baseUrl: 'https://images.invalid/generate', providerMode: 'mock' } }
      const resolve = vi.spyOn(ai, 'resolveCoverImageRuntime').mockResolvedValue(runtime)
      const png = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#552299' } }).png().toBuffer()
      const transport = vi.spyOn(ai, 'requestCoverImages').mockImplementation(async () =>
        Response.json({ data: [{ b64_json: png.toString('base64') }] }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>)
      const call = (operationId: string, prompt = '海上的小船') => request(app).post('/api/ai/cover-image').set('Cookie', cookie).send({ novelId, operationId, count: 1, prompt })
      const check = (operationId: string, id = novelId) => request(app).post('/api/ai/cover-image/status').set('Cookie', cookie).send({ novelId: id, operationId })
      const recover = (operationId: string, id = novelId) => request(app).post('/api/ai/cover-image/recover').set('Cookie', cookie).send({ novelId: id, operationId })
      const id = randomUUID()
      expect((await check(id)).body.data).toEqual({ state: 'missing' })
      expect((await recover(id)).status).toBe(404)
      expect(await prisma.imageOperation.count({ where: { userId } })).toBe(0)
      // Interrupt after admission, before the original permit and debit.
      resolve.mockResolvedValueOnce(runtime).mockRejectedValueOnce(new DataAccessError(503, 'MODEL_UNAVAILABLE', 'fixture'))
      expect((await call(id)).status).toBeGreaterThanOrEqual(400)
      expect((await check(id)).body.data).toEqual({ state: 'prepared', amountMilli: 6000 })
      expect((await recover(id)).status).toBe(409)
      expect(transport).not.toHaveBeenCalled()
      expect(await prisma.creditLedgerEntry.count({ where: { userId, sourceType: 'image_generation' } })).toBe(0)
      const responses = await Promise.all([call(id), call(id)])
      const success = responses.find(value => value.status === 200)
      expect(success?.body.data.images).toHaveLength(1)
      expect((await check(id)).body.data).toEqual({ state: 'succeeded' })
      expect((await check(id, 'another-work')).status).toBe(404)
      expect((await recover(id, 'another-work')).status).toBe(404)
      expect((await recover(id)).body.data.images).toEqual(success?.body.data.images)
      expect((await call(id)).body.data.images).toEqual(success?.body.data.images)
      expect((await call(id, '不同的构图')).status).toBe(409)
      expect(transport).toHaveBeenCalledOnce()
      const rejected = randomUUID()
      transport.mockResolvedValueOnce(Response.json({ error: { message: 'quota' } }, { status: 429 }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>)
      expect((await call(rejected)).status).toBeGreaterThanOrEqual(400)
      expect((await check(rejected)).body.data).toEqual({ state: 'retryable' })
      expect((await recover(rejected)).status).toBeGreaterThanOrEqual(400)
      expect((await call(rejected)).status).toBeGreaterThanOrEqual(400)
      expect(transport).toHaveBeenCalledTimes(2)
      const lost = randomUUID()
      transport.mockRejectedValueOnce(new Error('lost response'))
      await call(lost)
      expect((await check(lost)).body.data).toEqual({ state: 'pending' })
      expect((await recover(lost)).status).toBeGreaterThanOrEqual(400)
      await call(lost)
      expect(transport).toHaveBeenCalledTimes(3)
      expect(await prisma.coverAsset.count({ where: { novelId } })).toBe(1)
      const entries = await prisma.creditLedgerEntry.findMany({ where: { userId, sourceType: 'image_generation' } })
      expect(entries.filter(item => item.deltaMilli === -6000)).toHaveLength(3)
      expect(entries.filter(item => item.deltaMilli === 6000)).toHaveLength(2)

      // One rejected paid route, then a crash before dispatching its fallback.
      const fallback = randomUUID()
      const second = { ...runtime, route: { ...runtime.route, modelName: 'cover-second' } }
      resolve.mockResolvedValueOnce({ ...runtime, fallbackRuntimes: [second] }).mockResolvedValueOnce(runtime)
        .mockRejectedValueOnce(new DataAccessError(503, 'MODEL_UNAVAILABLE', 'fixture'))
      transport.mockResolvedValueOnce(Response.json({ error: { message: 'quota' } }, { status: 429 }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>)
      expect((await call(fallback)).status).toBeGreaterThanOrEqual(400)
      expect((await check(fallback)).body.data).toEqual({ state: 'fallback' })
      expect((await recover(fallback)).status).toBe(409)
      // Replay the persisted response at the earlier receive boundary. Reading
      // a retryable failure also must not advance to a new provider request.
      await prisma.imageOperation.update({ where: { userId_operationId: { userId, operationId: fallback } }, data: { routeIndex: 0, state: 'received' } })
      expect((await recover(fallback)).status).toBe(409)
      expect((await check(fallback)).body.data).toEqual({ state: 'fallback' })
      expect(transport).toHaveBeenCalledTimes(4)
      resolve.mockResolvedValueOnce(second)
      expect((await call(fallback)).body.data.images).toHaveLength(1)
      expect(transport).toHaveBeenCalledTimes(5)
      expect(await prisma.creditLedgerEntry.count({ where: { userId, sourceType: 'image_generation', deltaMilli: -6000 } })).toBe(4)
    } finally {
      await prisma.imageOperation.deleteMany({ where: { userId } })
      await rm(directory, { recursive: true, force: true })
    }
  }), 60000)
})
