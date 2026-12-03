import { integrationSmsRegistration } from '../support/sms-registration.js'
import { randomInt, randomUUID } from 'node:crypto'

import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as modelAssignments from '../../api/lib/agent/model-assignments.js'
import * as ai from '../../api/lib/ai-service.js'
import { DataAccessError } from '../../api/lib/prisma.js'

import app from '../../api/app.js'
import {
  captureUserDirectives,
  compactSessionContext,
  getContextState,
  listActiveDirectives,
  lateCheckpointToolResults,
  readResumedHistoryWindow,
  renderCheckpointDigest,
  renderDirectiveDigest,
  supersedeDirective,
} from '../../api/lib/agent/context-engine.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { assembleContext } from '../../api/lib/agent/context.js'
import { getAgentDefinition } from '../../api/lib/agent/agents.js'
import { prisma } from '../../api/lib/prisma.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)

afterAll(async () => {
  await prisma.$disconnect().catch(() => {})
})

describe.skipIf(!dbAvailable)('Agent 2.0 P3 上下文引擎（需 DB）', () => {
  let cookie = ''
  let userId = ''
  let novelId = ''
  let sessionId = ''

  beforeAll(async () => {
    const unique = randomInt(0, 10_000_000).toString().padStart(7, '0')
    const phone = `+861393${unique}`
    const register = await request(app)
      .post('/api/auth/register')
      .send({ ...await integrationSmsRegistration(phone), phone, nickname: `上下文评测${unique}`, password: 'Context-Test-123!' })
    expect(register.status).toBe(201)
    const cookies = Array.isArray(register.headers['set-cookie']) ? register.headers['set-cookie'] : [register.headers['set-cookie']]
    cookie = cookies.find((item: string) => item?.startsWith('chevoink_session=')) as string
    userId = (await prisma.user.findUniqueOrThrow({ where: { phone }, select: { id: true } })).id

    const novel = await request(app).post('/api/novels').set('Cookie', cookie)
      .send({ title: '二百轮上下文评测', summary: '验证检查点和指令账本。', tags: [] })
    novelId = novel.body.data.novel.id as string
    const session = await request(app).post('/api/agent/sessions').set('Cookie', cookie)
      .send({ novelId, title: '长会话评测' })
    expect(session.status).toBe(201)
    sessionId = session.body.data.session.id as string
  })

  async function addRounds(start: number, end: number) {
    const base = Date.now() + start * 10_000
    for (let index = start; index <= end; index += 1) {
      const runId = randomUUID()
      await prisma.agentRun.create({
        data: {
          id: runId, sessionId, userId, novelId, mode: 'act', action: 'continueChapter',
          agentType: 'writingOrchestrator', status: 'completed', engine: 'loop',
          inputSummary: `第 ${index} 轮目标`, outputSummary: `第 ${index} 轮已完成`, finishedAt: new Date(base + index * 10),
        },
      })
      await prisma.agentMessage.createMany({ data: [
        { id: randomUUID(), runId, sessionId, role: 'user', parts: [{ type: 'text', text: `第 ${index} 轮：继续创作，但必须服从长期指令。${'情节上下文'.repeat(20)}` }], createdAt: new Date(base + index * 10) },
        { id: randomUUID(), runId, sessionId, role: 'assistant', parts: [{ type: 'text', text: `第 ${index} 轮已完成并核验。${'执行摘要'.repeat(20)}` }], createdAt: new Date(base + index * 10 + 1) },
      ] })
    }
  }

  it.each(['AI_PROVIDER_TIMEOUT', 'CREDITS_EXHAUSTED'])('returns a persisted manual rule checkpoint through HTTP after %s', async code => {
    const created = await request(app).post('/api/agent/sessions').set('Cookie', cookie).send({ novelId, title: code })
    expect(created.status).toBe(201)
    const original = sessionId
    sessionId = created.body.data.session.id
    try { await addRounds(1, 16) } finally { sessionId = original }
    const target = created.body.data.session.id
    const selection = { modelTier: 'speed' as const }
    const admit = vi.spyOn(modelAssignments, 'admitAssignedModel').mockResolvedValue({
      selection: { ...selection, reasoningEffort: 'low' },
      runtime: { tier: 'speed', modelName: 'fixture', provider: 'deepseek', apiKey: 'fixture', baseUrl: 'https://fixture.invalid',
        contextWindowTokens: 258000, visionEnabled: false, multiplierBps: 10000, reasoningEffort: 'low', reasoningEfforts: ['low'] },
    })
    const provider = vi.spyOn(ai, 'chatWithTools').mockImplementation(async options => {
      const receipt = await prisma.aiUsageLog.create({ data: { ...options.usageLog, targetType: 'agentSessionCompaction',
        modelName: 'fixture', providerMode: 'test', providerType: 'text', durationMs: 0, billingStatus: 'prepared', billingEvidence: {} } })
      await options.beforeProviderDispatch?.(receipt.id)
      await prisma.aiUsageLog.update({ where: { id: receipt.id }, data: { billingStatus: 'pending_usage', usageSource: 'unknown' } })
      throw new DataAccessError(504, code, 'simulated failure')
    })
    if (code === 'CREDITS_EXHAUSTED') admit.mockRejectedValueOnce(new DataAccessError(402, code, 'simulated credit denial'))
    try {
      const response = await request(app).post(`/api/agent/sessions/${target}/compact`).set('Cookie', cookie)
      expect(response.status).toBe(200)
      expect(response.body.data.checkpoint).toMatchObject({ version: 1, model: 'deterministic-v2' })
      expect(await prisma.contextCheckpoint.findMany({ where: { sessionId: target } })).toHaveLength(1)
      expect(provider).toHaveBeenCalledTimes(code === 'AI_PROVIDER_TIMEOUT' ? 1 : 0)
      if (code === 'AI_PROVIDER_TIMEOUT') expect(await prisma.aiUsageLog.findFirst({ where: { userId, targetType: 'agentSessionCompaction' } })).toMatchObject({
        billingStatus: 'pending_usage', billingEvidence: expect.objectContaining({ sessionContextDispatch: true }),
      })
    } finally {
      provider.mockRestore()
      admit.mockRestore()
    }
  })

  it('200 轮中完成两次压缩，硬约束保留率 100%，被替代指令不再注入', async () => {
    const taskSpec = buildTaskSpec({
      runId: randomUUID(), novelId, chapterId: null,
      prompt: '以后必须保持第一人称。禁止让主角突然获得读心术。',
    })
    const directives = await captureUserDirectives({
      userId, novelId, sessionId, chapterId: null, sourceMessageId: randomUUID(), taskSpec,
      prompt: '以后必须保持第一人称。禁止让主角突然获得读心术。',
    })
    expect(directives).toHaveLength(2)

    await addRounds(1, 100)
    const first = await compactSessionContext(userId, sessionId, true)
    expect(first?.version).toBe(1)
    expect(first?.validation).toMatchObject({ hardConstraintRetention: 1, missingDirectiveIds: [], valid: true })

    const firstPerson = directives.find((item) => item.text.includes('第一人称'))!
    await supersedeDirective(userId, novelId, firstPerson.id, '以后必须保持第三人称限知视角')
    await addRounds(101, 200)
    const second = await compactSessionContext(userId, sessionId, true)
    expect(second?.version).toBe(2)
    expect(second?.validation.hardConstraintRetention).toBe(1)
    const digest = renderCheckpointDigest(second!)
    expect(digest).toContain('第三人称限知视角')
    expect(digest).not.toContain('第一人称')
    const historical = { ...second!, runId: 'prior-run', summary: { ...second!.summary,
      goals: ['旧任务写13章'], pending: ['旧任务打开三个窗口'], completed: ['之前已保存正文'], constraints: ['旧任务临时约束'] } }
    const nextDigest = renderCheckpointDigest(historical, { runId: 'new-run', directives: [] })
    expect(nextDigest).not.toContain('旧任务写13章')
    expect(nextDigest).not.toContain('旧任务打开三个窗口')
    expect(nextDigest).not.toContain('旧任务临时约束')
    expect(nextDigest).toContain('之前已保存正文')
    const sameDigest = renderCheckpointDigest(historical, { runId: 'prior-run', directives: [] })
    expect(sameDigest).not.toContain('旧任务写13章')
    expect(sameDigest).not.toContain('旧任务打开三个窗口')
    expect(renderCheckpointDigest(historical)).toContain('旧任务写13章')
    expect(historical.summary.constraints).toEqual(['旧任务临时约束'])

    // 没有新的可压缩来源时不得把旧检查点冒充新版本返回。
    expect(await compactSessionContext(userId, sessionId, true)).toBeNull()

    const active = await listActiveDirectives(userId, novelId)
    const directiveDigest = renderDirectiveDigest(active)!
    expect(directiveDigest).toContain('第三人称限知视角')
    expect(directiveDigest).not.toContain('第一人称')
  }, 45_000)

  it('可从最新检查点恢复上下文状态，接口与数据库真相一致', async () => {
    const state = await getContextState(userId, sessionId)
    expect(state.checkpoint?.version).toBe(2)
    expect(state.checkpoint?.validation.valid).toBe(true)
    expect(state.activeDirectiveCount).toBe(2)

    const response = await request(app).get(`/api/agent/sessions/${sessionId}/context-state`).set('Cookie', cookie)
    expect(response.status).toBe(200)
    expect(response.body.data.checkpoint.version).toBe(2)
    expect(response.body.data.activeDirectiveCount).toBe(2)
  })

  it('orders covered receipts around intervening author input and retains the task’s evidence beyond 500 turns', async () => {
    const session = await prisma.agentSession.create({ data: { userId, novelId, title: '合成迟到回执' } })
    const runId = randomUUID()
    const otherRun = randomUUID()
    const at = (millis: number) => new Date(Date.UTC(2026, 0, 1) + millis)
    const messageId = randomUUID()
    const settledId = randomUUID()
    const outstandingId = randomUUID()
    const oldRevisionId = randomUUID()
    const supersededFailureId = randomUUID()
    const latestFailureId = randomUUID()
    const boundary = randomUUID()
    const prompt = '只核对原有章节，不另开新章。'
    await prisma.agentRun.createMany({ data: [runId, otherRun].map(id => ({ id, userId, novelId, sessionId: session.id,
      mode: 'act' as const, action: 'continueChapter' as const, agentType: 'writingOrchestrator' as const, engine: 'loop', status: 'paused' as const })) })
    await prisma.agentMessage.createMany({ data: [
      { id: messageId, role: 'assistant', createdAt: at(0), parts: [
        { type: 'reasoning', text: '合成旧思考不进入模型输入。' },
        { type: 'tool-call', callId: 'call-1', toolName: 'memory_save', title: '保存记忆', args: {}, status: 'running', summary: '尚未收到结果。' },
        { type: 'tool-call', callId: 'before-author', toolName: 'memory_save', status: 'running', summary: '等待早期实际回执。' },
      ] },
      { id: boundary, role: 'assistant', createdAt: at(10), parts: [{ type: 'text', text: '检查点边界。' }] },
      { id: settledId, role: 'assistant', createdAt: at(8), parts: [{ type: 'tool-call', toolName: 'memory_save', callId: 'already-settled', status: 'success', summary: '已收入检查点的回执。' }] },
      { id: outstandingId, role: 'assistant', createdAt: at(12), parts: [{ type: 'tool-call', toolName: 'session_history_search', callId: 'old-open', status: 'running', summary: '原调用仍未结束。' }] },
      { id: oldRevisionId, role: 'assistant', createdAt: at(14), parts: [{ type: 'tool-call', toolName: 'chapter_write', callId: 'chapter-saved', status: 'success',
        display: { kind: 'chapterDiff', chapterId: 'early-target', revision: 19, appliedDirectly: true, before: '', after: '已保存的正文。' } }] },
      { id: supersededFailureId, role: 'assistant', createdAt: at(15), parts: [{ type: 'tool-call', toolName: 'plan_save', callId: 'older-denial', status: 'denied', summary: '更早的旧拒绝。' }] },
      { id: latestFailureId, role: 'assistant', createdAt: at(16), parts: [{ type: 'tool-call', toolName: 'chapter_read', callId: 'latest-failure', status: 'failed', summary: '最近一次读取失败。' }] },
      { id: randomUUID(), role: 'user', createdAt: at(30), parts: [{ type: 'text', text: '作者补充保留旧标题。' }] },
    ].map(row => ({ ...row, runId, sessionId: session.id })) })
    await prisma.contextCheckpoint.create({ data: { sessionId: session.id, runId, sourceMessageCount: 3, sourceMessageIds: [messageId, settledId, boundary],
      sourceStartedAt: at(0), sourceEndedAt: at(10), createdAt: at(100), sourceTokens: 100, summaryTokens: 20, model: 'deterministic-v2', version: 1,
      sourceHash: 'a'.repeat(64), summary: { goals: ['另一任务要求扩写第十二卷。'], constraints: [], decisions: [], completed: [], pending: ['另一任务尚待发布。'], toolReceipts: [], directiveIds: [] },
      validation: { hardConstraintRetention: 1, missingDirectiveIds: [], valid: true } } })
    await prisma.agentRunEvent.createMany({ data: [runId, otherRun].map(id => ({ runId: id, seq: 3, type: 'tool.result', createdAt: at(50),
      payload: { type: 'tool.result', messageId, callId: 'call-1', toolName: 'memory_save', ok: true, durationMs: 8,
        summary: id === runId ? '旧调用的真实成功回执。' : '其他运行的回执不得混用。' } })) })
    await prisma.agentRunEvent.create({ data: { runId, seq: 1, type: 'tool.result', createdAt: at(20), payload: {
      type: 'tool.result', messageId: settledId, callId: 'already-settled', toolName: 'memory_save', ok: true, summary: '已收入检查点的回执。' } } })
    await prisma.agentRunEvent.create({ data: { runId, seq: 2, type: 'tool.result', createdAt: at(85), payload: {
      type: 'tool.result', messageId, callId: 'before-author', toolName: 'memory_save', ok: true, ts: at(25).toISOString(), summary: '作者发言前已经收到回执。' } } })
    const late = await lateCheckpointToolResults(session.id, runId, 1)
    expect.soft(late.map(item => [item.payload.callId, item.createdAt])).toEqual([['before-author', at(25)], ['call-1', at(50)]])
    await prisma.agentMessage.createMany({ data: Array.from({ length: 501 }, (_, i) => ({
      id: randomUUID(), runId, sessionId: session.id, role: 'assistant', createdAt: at(1000 + i),
      parts: [{ type: 'reasoning', text: '旧的展示推理。' }, { type: 'tool-call', toolName: 'chapter_write', callId: 'saved-' + i,
        status: 'success', summary: '已保存。', args: { body: '完整旧写入参数。' },
        display: { kind: 'chapterDiff', chapterId: 'synthetic-chapter', revision: i, appliedDirectly: true, before: '旧稿副本。', after: '新稿副本。' } }],
    })) })
    const window = await readResumedHistoryWindow(session.id, runId, [runId], { createdAt: at(10), messageId: boundary })
    expect(window.hasEarlier).toBe(true)
    for (const id of [outstandingId, oldRevisionId, latestFailureId]) expect(window.rows.some(row => row.id === id)).toBe(true)
    expect(window.rows.some(row => row.id === supersededFailureId)).toBe(false)
    const projected = JSON.stringify(window.rows)
    expect(projected).toContain('作者补充保留旧标题。')
    expect(projected).toContain('"revision":500')
    expect(projected).not.toMatch(/旧的展示推理|完整旧写入参数|旧稿副本|新稿副本/)
    const result = await assembleContext({ userId, novelId, sessionId: session.id, runId, chapterId: null,
      agent: getAgentDefinition('orchestrator'), mode: 'build', prompt, taskSpec: buildTaskSpec({ runId, novelId, chapterId: null, prompt }),
      modelTier: 'speed', includeCurrentRunHistory: true })
    const contents = result.messages.map(message => String(message.content)).join('\n')
    expect(contents).toContain(prompt)
    expect(contents).toContain('作者补充保留旧标题。')
    expect(contents.match(/旧调用的真实成功回执。/g)).toHaveLength(1)
    expect(contents.match(/作者发言前已经收到回执。/g)).toHaveLength(1)
    expect.soft(contents.includes('最近一次读取失败。')).toBe(true)
    expect(contents).not.toContain('更早的旧拒绝。')
    expect.soft(contents.indexOf('作者发言前已经收到回执。')).toBeLessThan(contents.indexOf('作者补充保留旧标题。'))
    expect(contents.indexOf('旧调用的真实成功回执。')).toBeGreaterThan(contents.indexOf('作者补充保留旧标题。'))
    expect(contents).toContain('"status":"success"')
    expect(contents).toContain('"callId":"call-1"')
    expect(contents).toContain('"callId":"old-open"')
    expect(contents).toContain('"chapterId":"early-target","revision":19')
    expect(contents).not.toMatch(/另一任务要求扩写第十二卷|另一任务尚待发布/)
    expect(contents).not.toMatch(/其他运行的回执不得混用|尚未收到结果|合成旧思考/)
    expect((await prisma.agentMessage.findUniqueOrThrow({ where: { id: messageId } })).parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'call-1', status: 'running' }),
    ]))
  })

  it('uses the saved checkpoint result identities when the transcript projection and event journal settle in different orders', async () => {
    const session = await prisma.agentSession.create({ data: { userId, novelId, title: '合成检查点收据' } })
    const runId = randomUUID()
    await prisma.agentRun.create({ data: { id: runId, userId, novelId, sessionId: session.id, mode: 'act', action: 'continueChapter',
      agentType: 'writingOrchestrator', engine: 'loop', status: 'paused' } })
    const messageId = randomUUID()
    const end = { type: 'tool-call', toolName: 'memory_save', callId: 'recorded', status: 'success', summary: '源内已经完成。' }
    const pending = { ...end, callId: 'pending', status: 'running', summary: '源内尚未结束。' }
    await prisma.agentMessage.create({ data: { id: messageId, runId, sessionId: session.id, role: 'assistant',
      createdAt: new Date(0), parts: [end, pending, { type: 'reasoning', text: '大型旧推理。'.repeat(2000) }] } })
    await prisma.agentMessage.createMany({ data: Array.from({ length: 5 }, (_, index) => ({ runId, sessionId: session.id, role: 'assistant',
      createdAt: new Date(index + 1), parts: [{ type: 'text', text: '合成摘要材料。'.repeat(200) }] })) })
    const checkpoint = await compactSessionContext(userId, session.id, 0)
    expect(checkpoint).not.toBeNull()
    expect(checkpoint!.validation).toEqual({ valid: true, missingDirectiveIds: [], hardConstraintRetention: 1 })
    await prisma.agentMessage.update({ where: { id: messageId }, data: { parts: [end, { ...pending, status: 'success', summary: '迟到的终态。' }] } })
    await prisma.agentRunEvent.createMany({ data: [end, pending].map((part, i) => ({ runId, seq: i + 1, type: 'tool.result',
      payload: { type: 'tool.result', messageId, callId: part.callId, toolName: part.toolName, ok: true, summary: i ? '迟到的终态。' : end.summary } })) })
    const recovered = await lateCheckpointToolResults(session.id, runId, checkpoint!.version)
    expect(recovered.map(item => item.payload.callId)).toEqual(['pending'])
  })

  it('服务端拒绝对运行中的会话手动压缩，不能只依赖前端按钮禁用', async () => {
    const runId = randomUUID()
    await prisma.agentRun.create({
      data: {
        id: runId, sessionId, userId, novelId, mode: 'act', action: 'continueChapter',
        agentType: 'writingOrchestrator', status: 'queued', engine: 'loop', inputSummary: '运行中压缩门禁',
      },
    })
    try {
      const response = await request(app).post(`/api/agent/sessions/${sessionId}/compact`).set('Cookie', cookie)
      expect(response.status).toBe(409)
      expect(response.body.error.code).toBe('CONTEXT_COMPACTION_RUN_ACTIVE')
    } finally {
      await prisma.agentRun.update({ where: { id: runId }, data: { status: 'cancelled', finishedAt: new Date() } })
    }
  })
})
