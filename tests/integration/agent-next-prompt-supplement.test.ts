import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { supplementRunNextPrompt } from '../../api/lib/agent/next-prompt-supplement.js'
import { nextPromptOffer } from '../../api/lib/agent/next-prompt-offer.js'
import { withHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import { listLoopSessionMessages } from '../../api/lib/agent/session-messages.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
import { verifyTestDatabase } from '../support/database-preflight.js'

const mockModel = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/ai-service.js', async original => ({ ...await original<object>(), chatWithTools: mockModel }))
vi.mock('../../api/lib/credits.js', async original => ({ ...await original<object>(), getModelTierRuntime: async () => ({
  tier: 'speed', provider: 'fixture', modelName: 'offline-agent', multiplierBps: 10000, reasoningEfforts: ['low'], reasoningEffort: 'low',
}) }))
const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(() => prisma.$disconnect())
describe.skipIf(!available)('completed author prediction in PostgreSQL', () => {
  it('persists one model line, rejects unrelated users, treats blank plans as empty and recovers it via session history', async () => {
    const userId = randomUUID(), novelId = randomUUID(), sessionId = randomUUID(), runId = randomUUID()
    const next = '帮我整理一版全书大纲。'
    const answer = '作品信息已经保存，接下来要写大纲吗？'
    const source = withHumanAdmission({ sessionId, novelId, mode: 'build', prompt: '新建作品', predictNextPrompt: true, supplementNextPrompt: true })
    try {
      await prisma.user.create({data: {id: userId, nickname: 'next-prompt-fixture', passwordHash: 'fixture'}})
      await prisma.novel.create({data: {id: novelId, authorId: userId, title: '合成作品', slug: randomUUID(), summary: '合成简介'}})
      await prisma.agentSession.create({data: {id: sessionId, userId, novelId, title: '合成会话'}})
      await prisma.agentRun.create({data: {id: runId, sessionId, userId, novelId, mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator',
        engine: 'loop', status: 'completed', startRequest: source, nextPromptSupplement: nextPromptOffer({
          tier: 'speed', provider: 'fixture', modelName: 'offline-agent', multiplierBps: 10000,
        }), events: {create: [{seq: 1, type: 'text.final', payload: {text: answer, asReasoning: false}},
          {seq: 2, type: 'run.finished', payload: {status: 'succeeded', outputSummary: answer.slice(0, 3)}}]} }})
      await prisma.agentArtifact.createMany({data: [
        {runId, artifactType: 'chapterPlan', title: '空文件', content: ' \n\t', metadata: {savedAsPlan: true}},
        {runId, artifactType: 'chapterPlan', title: '选中的计划', content: '具体安排', metadata: {savedAsPlan: true}},
        {runId, artifactType: 'chapterPlan', title: '清单', content: '两项任务', metadata: {savedAsPlan: true, todoList: true}},
      ]})
      mockModel.mockImplementation(async params => {
        await params.beforeProviderDispatch()
        expect(JSON.parse(params.messages[1].content)).toMatchObject({ answer, work: {savedPlanTitles: ['选中的计划'], chapterCount: 0, cover: 'missing'} })
        return {finishReason: 'stop', content: next, toolCalls: []}
      })
      await expect(supplementRunNextPrompt(randomUUID(), sessionId, runId)).rejects.toMatchObject({code: 'NOT_FOUND'})
      expect((await listLoopSessionMessages(userId, sessionId, {runLimit: 2})).nextPrompt).toBeUndefined()
      expect(await Promise.all([supplementRunNextPrompt(userId, sessionId, runId), supplementRunNextPrompt(userId, sessionId, runId)])).toEqual([next, next])
      expect(await supplementRunNextPrompt(userId, sessionId, runId)).toBe(next)
      expect((await listLoopSessionMessages(userId, sessionId, {runLimit: 2})).nextPrompt).toEqual({runId, text: next})
      expect(mockModel).toHaveBeenCalledTimes(1)
    } finally {
      await prisma.agentArtifact.deleteMany({where: {runId}})
      await prisma.agentRun.deleteMany({where: {id: runId, userId}})
      await prisma.agentSession.deleteMany({where: {id: sessionId, userId}})
      await prisma.novel.deleteMany({where: {id: novelId, authorId: userId}})
      await prisma.user.deleteMany({where: {id: userId}})
    }
  })
})
