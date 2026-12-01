import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ai from '../../api/lib/ai-service.js'
import * as credits from '../../api/lib/credits.js'
import { storeAgentAttachment, resolveManagedAttachmentPath } from '../../api/lib/agent-attachment-storage.js'
import { executeAgentRun } from '../../api/lib/agent/loop.js'
import { enqueueRequest } from '../../api/lib/agent/request-queue.js'
import { readLegacyAttachmentResumeNote } from '../../api/lib/agent/legacy-attachment-resume.js'
import { continueLoopRun } from '../../api/lib/agent/run-service.js'
import { withHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import * as titles from '../../api/lib/agent/session-title.js'
import { prisma } from '../../api/lib/prisma.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'

const files: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(files.splice(0).map(file => rm(file, { force: true }))) })

describe.runIf(available)('long attachment through the admitted legacy loop', () => {
  it.each(['continue', 'live question', 'live attachment', 'plain live continue', 'direct answer', 'task response', 'before first read', 'repeat explicit opening', 'exhausted budget'] as const)('finishes consecutive pages in one run and preserves real limits: %s', async scenario => fixture(async f => {
    const novel = await prisma.novel.create({ data: { authorId: f.userId, title: '离线附件测试', slug: randomUUID(), summary: '' } })
    const session = await prisma.agentSession.create({ data: { userId: f.userId, novelId: novel.id, title: '阅读原稿' } })
    const runId = randomUUID()
    const prompt = scenario === 'repeat explicit opening' ? '请通读整份附件，再核对开头船的停泊地。' : '请通读整份附件。'
    const tokenBudget = scenario === 'exhausted budget' ? 100_000 : undefined
    const body = '船在北岸靠泊。'.repeat(3500) + '灯塔熄灭。'
    const attachment = await storeAgentAttachment({ userId: f.userId, kind: 'file', name: '长稿.txt',
      dataUrl: 'data:application/octet-stream;base64,' + Buffer.from(body).toString('base64') })
    files.push(resolveManagedAttachmentPath(attachment.url)!)
    const subject = { runId, novelId: novel.id, sessionId: session.id, userId: f.userId, chapterId: null }
    await prisma.agentRun.create({ data: { id: runId, novelId: novel.id, sessionId: session.id, userId: f.userId,
      status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop',
      runtimeProtocolVersion: 0, manuscriptRevision: novel.manuscriptRevision, modelTier: 'speed',
      // The legacy persisted-start schema owns internal limits. Public HTTP
      // admission strips this field, exactly as it does for real users.
      startRequest: { ...withHumanAdmission({ prompt, mode: 'build', sessionId: session.id, novelId: novel.id, attachments: [attachment] }),
        ...(tokenBudget ? { tokenBudget } : {}) } } })
    vi.spyOn(titles, 'autoNameSession').mockResolvedValue(undefined)
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Live network is forbidden'))
    vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 0, provider: 'fixture',
      modelName: 'fixture-main', baseUrl: 'https://provider.invalid/v1', apiKey: null, reasoningEffort: 'high',
      reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 128000, maxOutputTokens: 4096 })
    const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120, promptCacheHitTokens: null, promptCacheMissTokens: null }
    let turn = 0
    const supplement = scenario === 'live attachment' ? await storeAgentAttachment({ userId: f.userId, kind: 'file', name: '补记.txt',
      dataUrl: 'data:application/octet-stream;base64,' + Buffer.from('合成便笺写着青铜船铃。').toString('base64') }) : null
    if (supplement) files.push(resolveManagedAttachmentPath(supplement.url)!)
    const intervenes = scenario === 'live question' || Boolean(supplement)
    const plainContinue = scenario === 'plain live continue'
    const question = plainContinue ? '请继续' : supplement ? '补记里写了什么？' : '开头船停在哪里？'
    const liveAnswer = supplement ? '补记中写到青铜船铃。' : '开头的船停在北岸。'
    let originalStart: Date | null = null
    const early = '我已经读完了整份附件。'
    const read = (offsets: number[]) => ({ finishReason: 'tool_calls' as const, usage, content: '', reasoning: '',
      toolCalls: offsets.map((offset, index) => ({ id: `page-${turn}-${index}`, name: 'read_file', arguments: JSON.stringify({ url: attachment.url, offset }) })) })
    const answer = (content: string) => ({ finishReason: 'stop' as const, usage, content, reasoning: '', toolCalls: [] })
    const chat = vi.spyOn(ai, 'chatWithTools').mockImplementation(async request => {
      turn++
      if (turn > 4) throw Error('unexpected extra model request')
      if (turn === 1) {
        if (intervenes || plainContinue) {
          originalStart = (await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).startedAt
          expect(await enqueueRequest(f.userId, randomUUID(), { sessionId: session.id, novelId: novel.id, mode: 'build', prompt: question,
            ...(supplement ? { attachments: [supplement] } : {}) }, 'http', runId)).toMatchObject({ targetRunId: runId })
        }
        if (scenario === 'before first read') return answer(early)
        if (scenario === 'direct answer' || scenario === 'task response') return read([0])
        const batch = read([0, 6000, 12000, 18000])
        if (tokenBudget) batch.usage = { ...usage, promptTokens: tokenBudget - 20, totalTokens: tokenBudget }
        return batch
      }
      expect(JSON.stringify(request.messages)).toContain('船在北岸靠泊')
      if (tokenBudget) throw Error('exhausted run issued another provider request')
      if (turn === 2) {
        if (plainContinue) {
          expect(request.briefAuthorReply).toBeUndefined()
          expect(request.messages).toContainEqual({ role: 'user', content: question })
          return read([24000])
        }
        if (intervenes) {
          const readers = request.tools?.map(tool => tool.function.name) ?? []
          if (supplement) {
            expect(readers).toContain('read_file')
            expect(request.toolChoice).not.toBe('required')
            expect(readers.every(name => name === 'read_file' || name === 'view_image')).toBe(true)
          } else {
            expect(readers).toEqual([])
            expect(request.briefAuthorReply).toBe(true)
          }
          if (supplement) expect(JSON.stringify(request.messages)).toContain('合成便笺写着青铜船铃')
          expect(JSON.stringify(request.messages)).toContain(question)
          return answer(liveAnswer)
        }
        if (scenario === 'direct answer') return answer(early)
        if (scenario === 'task response') return { ...read([]), toolCalls: [{ id: 'too-early', name: 'task_respond', arguments: JSON.stringify({ text: early }) }] }
        if (scenario === 'repeat explicit opening') return read([0, 0, 0])
        if (scenario === 'before first read') return read([6000, 12000, 18000, 24000])
        return read([24000])
      }
      if (turn === 3 && intervenes) {
        expect(JSON.stringify(request.messages)).toContain(liveAnswer)
        return read([24000])
      }
      if (turn === 3 && (scenario === 'direct answer' || scenario === 'task response')) {
        expect(JSON.stringify(request.messages)).toContain('[6000,12000)')
        return read([12000, 18000, 24000])
      }
      expect(JSON.stringify(request.messages)).toContain('已到提取文字末尾')
      return answer('船在北岸靠泊，末尾写到灯塔熄灭。')
    })
    await executeAgentRun({ ...subject, prompt, attachments: [attachment], mode: 'build', modelTier: 'speed', tokenBudget })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
    expect(run.status).toBe(tokenBudget ? 'paused' : 'completed')
    expect(run.usage).toMatchObject({ totalTokens: tokenBudget ?? turn * 120 })
    expect(await prisma.agentRunEvent.count({ where: { runId, type: 'run.started' } })).toBe(1)
    const reads = await prisma.agentRunEvent.findMany({ where: { runId, type: 'tool.call', payload: { path: ['toolName'], equals: 'read_file' } }, orderBy: { seq: 'asc' } })
    if (supplement) expect(reads.filter(event => (event.payload as { args: { url: string } }).args.url === supplement.url)).toHaveLength(1)
    expect(reads.filter(event => (event.payload as { args: { url: string } }).args.url === attachment.url).map(event => (event.payload as { args: { offset: number } }).args.offset)).toEqual(
      tokenBudget ? [0, 6000, 12000, 18000] : [0, 6000, 12000, 18000, 24000])
    const resume = await readLegacyAttachmentResumeNote(runId, [attachment], run.errorMessage)
    expect(resume?.coverage).toEqual([{ url: attachment.url, total: body.length, spans: [{ start: 0, end: tokenBudget ? 24000 : body.length }] }])
    const saved = await prisma.agentMessage.findMany({ where: { runId, role: 'assistant' }, orderBy: { createdAt: 'asc' } })
    if (plainContinue) {
      expect(run.startedAt).toEqual(originalStart)
      expect(chat).toHaveBeenCalledTimes(3)
      expect(await prisma.agentRun.count({ where: { sessionId: session.id } })).toBe(1)
      expect(await prisma.agentQueuedRequest.count({ where: { sessionId: session.id, status: 'in_run_consumed' } })).toBe(1)
    }
    if (intervenes) {
      expect(originalStart).not.toBeNull()
      expect(run.startedAt).toEqual(originalStart)
      const transcript = await prisma.agentMessage.findMany({ where: { runId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
      const questionAt = transcript.findIndex(message => message.role === 'user' && message.id.startsWith('live-'))
      expect(transcript.slice(0, questionAt).some(message => message.role === 'assistant' && JSON.stringify(message.parts).includes('read_file'))).toBe(true)
      expect(transcript.slice(questionAt + 1).some(message => message.id.startsWith('live-reply-') && JSON.stringify(message.parts).includes(liveAnswer))).toBe(true)
      expect(await prisma.agentRun.count({ where: { sessionId: session.id } })).toBe(1)
      expect(await prisma.agentQueuedRequest.count({ where: { sessionId: session.id, status: 'in_run_consumed' } })).toBe(1)
      expect(saved.filter(message => JSON.stringify(message.parts).includes(liveAnswer))).toHaveLength(1)
      expect(JSON.stringify(saved.at(-1)?.parts)).not.toContain(liveAnswer)
    }
    expect(JSON.stringify(saved.map(message => message.parts))).not.toContain(early)
    if (tokenBudget) {
      expect(JSON.stringify(saved.at(-1)?.parts)).toContain('额度不足')
      vi.spyOn(credits, 'assertCreditAccess').mockResolvedValue(undefined)
      expect(await continueLoopRun(f.userId, runId)).toMatchObject({ runId, status: 'running' })
      await vi.waitFor(async () => {
        expect(await prisma.agentRunEvent.count({ where: { runId, type: 'run.started' } })).toBe(2)
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('paused')
      }, { timeout: 10000, interval: 25 })
      expect(chat).toHaveBeenCalledOnce()
    } else {
      expect(await prisma.agentRunEvent.count({ where: { runId, type: 'run.paused' } })).toBe(0)
      expect(JSON.stringify(saved.at(-1)?.parts)).toContain('灯塔熄灭')
    }
  }))
})
