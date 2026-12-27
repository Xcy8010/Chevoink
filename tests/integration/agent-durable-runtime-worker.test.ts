import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { describe,expect,it,onTestFinished,vi } from 'vitest'
import { rm } from 'node:fs/promises'
import { resolveManagedAttachmentPath, storeAgentAttachment } from '../../api/lib/agent-attachment-storage.js'
import { readFileTool } from '../../api/lib/agent/tools/attachment-tools.js'
import { z } from 'zod'
import { env } from '../../api/config/env.js'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { runDurableExecution, runReviewedDurableExecution } from '../../api/lib/agent/runtime-executor.js'
import { finalizeDurableTask, pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { enqueueRequest } from '../../api/lib/agent/request-queue.js'
import * as writingScope from '../../api/lib/agent/writing-scope.js'
import { LIVE_INPUT_REPLY_GUIDANCE, LIVE_INPUT_RESUME_GUIDANCE } from '../../api/lib/agent/goal-steering-message.js'
import { modelRouteRevision } from '../../api/lib/agent/runtime-model-cursor.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { initializeExecutionState,loadExecutionState,saveExecutionState } from '../../api/lib/agent/runtime-state.js'
import { prepareStoryCompilation } from '../../api/lib/agent/story-compiler.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { todoWriteTool } from '../../api/lib/agent/tools/todo-tools.js'
import * as tokenPrices from '../../api/lib/billing/resolve-token-price.js'
import * as credits from '../../api/lib/credits.js'
import { getCreditWindow } from '../../api/lib/credits.js'
import { prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture } from '../support/agent-durable-runtime-fixture.js'

describe.runIf(available)('durable worker orchestration', () => {
  it.each(['native-unoffered', 'serialized-pseudo'] as const)('keeps a delivered chapter open for the authorized adjustment and handles %s during its reply', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await fixture(async f => {
      const lease = await claim(f), window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      const tools = [chapterReadTool, chapterWriteTool], prompt = '修改本章。', revised = '新的结尾是雨停了。'
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision(route) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }], successfulToolSignatures: [] } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1', apiKey: 'fixture-not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'worker-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      const before = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      // A previous valid chapter delivery is available until the chapter changes.
      vi.spyOn(writingScope, 'readCompletedWritingDelivery').mockImplementation(async tx =>
        (await tx.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision === before.revision
          ? { chapters: [], text: '旧稿已交付。', titleAndBodyOnly: false, presentation: null, presentationKind: 'auto' } : null)
      await enqueueRequest(f.userId, randomUUID(), { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '请把本章结尾改成雨停。' }, 'http', f.runId)
      let turns = 0
      const replyTurns = scenario === 'serialized-pseudo' ? 1 : 2
      const fake = '会按你的补充改结尾。\n\n```tool_call\n'+ JSON.stringify({name: 'chapter_write', arguments: {chapterId: f.chapterId, content: '无效的伪调用'}}) + '\n```'
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        if (++turns > replyTurns + 2) throw new Error('unexpected model dispatch')
        const write = (id: string, content: string, index = 0) => ({ index, id, type: 'function', function: { name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content }) } })
        if (turns <= replyTurns) expect(body.tools ?? []).toEqual([])
        if (turns === replyTurns + 1) {
          if (scenario === 'serialized-pseudo') expect(JSON.stringify(body.messages)).not.toContain('无效的伪调用')
          expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe(before.content)
          expect(body.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'chapter_write' }) }))
        }
        const calls = turns === 1 && scenario === 'native-unoffered' ? [write('unoffered-side-write', '不得执行的插话副作用')] : turns === replyTurns + 1 ? [
          { index: 0, id: 'apply-read', type: 'function', function: { name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) } }, write('apply-write', revised, 1)] : []
        const delta = calls.length ? { tool_calls: calls } : { content: turns === replyTurns ? scenario === 'serialized-pseudo' ? fake : '会按你的补充改结尾。' : '结尾已修改并保存。' }
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: calls.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`)
      }))
      const step = await runDurableExecution(lease, new AbortController().signal)
      expect(step.kind).toBe('completion_review')
      expect(turns).toBe(replyTurns + 2)
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: revised, revision: before.revision + 1 })
      await publishDurableEvents(f.userId, f.runId)
      const reply = await prisma.agentMessage.findFirstOrThrow({ where: { runId: f.runId, role: 'assistant', id: { startsWith: 'live-reply-' }, parts: { array_contains: [{ type: 'text', text: '会按你的补充改结尾。' }] } } })
      expect(reply.runId).toBe(f.runId)
      expect(JSON.stringify(reply.parts)).not.toContain('无效的伪调用')
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_write', status: 'succeeded' } })).toBe(1)
    }, undefined, '修改本章。')
  }, 30000)
  it.each(['tool-in-flight', 'plain continue', 'apply-cutoff', 'finalize-race', 'file-read', 'file-ignored', 'missing-image'] as const)('answers an in-run message once and returns to its original task: %s', async timing => {
    const plainContinue = timing === 'plain continue'
    const duringTool = timing === 'tool-in-flight' || plainContinue
    const prompt = '请概括本章。', interruption = plainContinue ? '请继续' : '你读到哪里了？'
    await fixture(async f => {
      const lease = await claim(f), window = getCreditWindow(), inputId = randomUUID()
      const attach = timing.startsWith('file-') || timing === 'missing-image'
      const sourceText = '合成附件暗号：海盐灯塔'
      const attachment = !attach ? null : timing === 'missing-image' ? await storeAgentAttachment({ userId: f.userId, name: 'example.png', kind: 'image',
        dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQxkAAAAASUVORK5CYII=' })
        : await storeAgentAttachment({ userId: f.userId, name: 'example.txt', kind: 'file', dataUrl: 'data:text/plain;base64,' + Buffer.from(sourceText).toString('base64') })
      const diskPath = attachment && resolveManagedAttachmentPath(attachment.url)
      if (diskPath) onTestFinished(() => rm(diskPath, { force: true }))
      const enqueue = () => enqueueRequest(f.userId, inputId, { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: interruption,
        ...(attachment ? { attachments: [attachment] } : {}) }, 'http', f.runId)
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      const allowed = attach ? [chapterReadTool, readFileTool] : [chapterReadTool]
      const configuration = { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision(route) },
        tools: allowed.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: allowed.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] }
      await initializeExecutionState(lease, { configuration, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle',
        pendingOperationId: null, messages: [{ role: 'user', content: prompt }], successfulToolSignatures: [] } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1', apiKey: 'fixture-not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'worker-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      if (timing === 'missing-image') vi.mocked(credits.getModelTierRuntime).mockResolvedValue({ ...(await credits.getModelTierRuntime('speed', f.userId)), visionEnabled: true })
      const requests: { role: string; content?: string; tool_call_id?: string }[][] = []
      const turnCount = plainContinue ? 2 : timing === 'file-read' || timing === 'apply-cutoff' ? 4 : 3
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
        const { messages } = JSON.parse(String(init.body))
        requests.push(messages)
        if (requests.length > turnCount) throw new Error('unexpected model dispatch')
        const tool = requests.length === 1 && duringTool
        if (tool) await enqueue()
        const readFile = requests.length === 2 && timing === 'file-read'
        if (readFile) expect(JSON.parse(String(init.body)).tools.map((item: { function: { name: string } }) => item.function.name)).toEqual(['read_file'])
        if (timing === 'file-read' && requests.length === 3) expect(messages).toContainEqual(expect.objectContaining({ role: 'tool', content: expect.stringContaining(sourceText) }))
        const cutoff = timing === 'apply-cutoff' && requests.length === 3
        const delta = cutoff ? { content: '本章的概括只写到一半' } : readFile ? { tool_calls: [{ index: 0, id: 'read-attachment', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ url: attachment?.url }) } }] }
          : tool ? { tool_calls: [{ index: 0, id: 'original-read', type: 'function', function: { name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) } }] }
          : timing === 'file-read' && requests.length === 3 ? { content: sourceText } : attach && requests.length === 2 ? { content: '未经读取的附件猜测' }
          : { content: requests.length === 2 && !plainContinue ? '已经读到本章末段。' : '本章概括已经整理好了。' }
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: cutoff ? 'length' : tool || readFile ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`)
      }))
      const signal = new AbortController().signal
      if (!duringTool) {
        const reviewed = await runDurableExecution(lease, signal)
        expect(reviewed.kind).toBe('completion_review')
        if (reviewed.kind !== 'completion_review') throw new Error('expected completion candidate')
        await enqueue()
        if (timing === 'missing-image' && diskPath) await rm(diskPath)
        expect(await finalizeDurableTask(lease, { expectedRevision: reviewed.frame.revision, expectedHash: reviewed.frame.snapshotHash })).toMatchObject({ kind: 'live_input_pending' })
      }
      expect(await runReviewedDurableExecution(lease, signal)).toMatchObject({ kind: 'completed' })
      expect(requests).toHaveLength(turnCount)
      expect(requests[1]).toContainEqual(expect.objectContaining({ role: 'system', content: plainContinue
        ? expect.stringContaining('直接从原任务的已保存进度接着做') : LIVE_INPUT_REPLY_GUIDANCE }))
      if (duringTool) {
        const receipt = requests[1].findIndex(message => message.role === 'tool' && message.tool_call_id === 'original-read')
        expect(receipt).toBeGreaterThan(-1)
        expect(receipt).toBeLessThan(requests[1].findIndex(message => message.content === interruption))
      }
      const last = requests.at(-1)!
      expect(last.filter(message => message.role === 'user' && message.content?.includes(interruption))).toHaveLength(1)
      if (!plainContinue) {
        expect(last).toContainEqual(expect.objectContaining({ role: 'assistant', content: timing === 'file-read' ? sourceText : attach ? expect.stringContaining('没能读到') : '已经读到本章末段。' }))
        expect(last).toContainEqual(expect.objectContaining({ role: 'system', content: LIVE_INPUT_RESUME_GUIDANCE }))
      }
      expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: inputId } })).toMatchObject({ status: 'in_run_consumed' })
      expect(await prisma.agentRun.count({ where: { userId: f.userId } })).toBe(1)
      const saved = await loadExecutionState(f.userId, f.runId)
      expect(saved.configuration).toEqual(configuration)
      expect(saved.frame.state.liveInputPhase).toBeUndefined()
      expect(saved.frame.state.turn).toBe(turnCount)
    }, undefined, prompt)
  }, 30000)
  it.each(['todo-finish', 'todo-noop-stall', 'todo-never-changed', 'todo-repeated-only'] as const)('%s checks the actual task list and continues past repeated no-op observations', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision(route) },
        tools: [{ type: 'function', function: { name: 'todo_write', description: todoWriteTool.description, parameters: z.toJSONSchema(todoWriteTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: 'todo_write', permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '完成两个步骤' }], successfulToolSignatures: [] } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1', apiKey: 'fixture-not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'worker-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      let requests = 0
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
        requests++
        if (requests > 14) throw new Error('Unbounded todo loop')
        const body = JSON.parse(String(init.body))
        expect(body.messages.filter((item: { role: string }) => item.role === 'user')).toHaveLength(1)
        const toolCall = requests % 2 === 1 || scenario === 'todo-repeated-only'
        if (requests === 3 && scenario !== 'todo-repeated-only') expect(body.messages.at(-1).content).toContain('本任务已建立的待办仍有未完成项')
        const items = ['步骤一', '步骤二'].map(content => ({ content, status: requests >= (scenario === 'todo-finish' ? 3 : scenario === 'todo-noop-stall' ? 9 : Infinity) ? 'completed' : 'pending' }))
        const delta = toolCall ? { tool_calls: [{ index: 0, id: `todo-${requests}`, type: 'function', function: { name: 'todo_write', arguments: JSON.stringify({ items }) } }] } : { content: '处理结果已生成。' }
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: toolCall ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
      }))
      const result = await runDurableExecution(lease, new AbortController().signal)
      if (scenario === 'todo-never-changed' || scenario === 'todo-repeated-only') {
        expect(result.kind).toBe('needs_attention')
        expect(requests).toBe(scenario === 'todo-never-changed' ? 14 : 8)
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(requests)
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: lease.runId } })).toMatchObject({ status: 'paused' })
        await expect(runDurableExecution(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
        expect(requests).toBe(scenario === 'todo-never-changed' ? 14 : 8)
        return
      }
      expect(result.kind).toBe('completion_review')
      expect(requests).toBe(scenario === 'todo-finish' ? 4 : 10)
      expect(await prisma.agentRuntimeCheckpoint.count({ where: { taskRootId: f.rootId } })).toBe(0)
      const reminders = await prisma.agentExecutionOutbox.findMany({ where: { taskRootId: f.rootId, type: 'execution.continuation' }, orderBy: { sequence: 'asc' } })
      expect(reminders).toHaveLength(scenario === 'todo-finish' ? 1 : 4)
      reminders.forEach((event, index) => expect(event.payload).toMatchObject({ reason: 'unfinished_todos', reminderIndex: index + 1, progressSequence: '0' }))
      // A completed model-maintained list is only a review candidate, not a completion receipt.
      expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe('active')
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.paused' } })).toBe(0)
    })
  }, 30_000) // Ten real-PG model/tool transactions, like the adjacent orchestration matrix.

  it.each(['complete', 'approval', 'unknown', 'route-change', 'v1-price', 'prepare-gap', 'attempt-gap', 'prepare-retry', 'attempt-retry', 'checkpoint', 'checkpoint-gap', 'checkpoint-no-progress', 'checkpoint-noop',
    'continuation-promise', 'continuation-empty', 'continuation-length', 'continuation-gap', 'continuation-stagnant', 'continuation-promise-cutoff'] as const)('%s drives saved model/tool steps', async scenario => {
    const previousTurns = env.agentMaxTurns
    const checkpointScenario = scenario.startsWith('checkpoint')
    if (checkpointScenario) env.agentMaxTurns = 1
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    try { await fixture(async f => {
      let lease = await claim(f)
      const continues = scenario.startsWith('continuation-')
      // A prepare gap is safe to recreate; once dispatch marking itself has
      // failed, the attempt is closed as unsent and the run remains blocked
      // until an explicit reconciliation, so it cannot be treated as done.
      const completes = ['complete', 'prepare-gap', 'prepare-retry', 'v1-price', 'checkpoint', 'checkpoint-gap', 'checkpoint-noop', 'checkpoint-no-progress'].includes(scenario) || continues && scenario !== 'continuation-stagnant'
      const expectedRequests = scenario === 'attempt-gap' || scenario === 'attempt-retry' ? 0 : continues ? scenario === 'continuation-stagnant' ? 8 : 3 : completes ? 2 : scenario === 'approval' || scenario === 'unknown' ? 1 : 0
      const writes = scenario === 'checkpoint' || scenario === 'checkpoint-gap' || scenario === 'checkpoint-noop'
      const tools = writes ? [chapterReadTool, chapterWriteTool] : [chapterReadTool]
      const window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision(route) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: scenario === 'approval' ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '检查本章' }], successfulToolSignatures: [] } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: scenario === 'route-change' ? 'https://changed.invalid/v1' : 'https://provider.invalid/v1', apiKey: 'fixture-not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue(scenario === 'v1-price'
        ? { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 }
        : { version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000, rateCardId: 'worker-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      let requests = 0
      const retryGuidance = new Set<string>()
      let verifyHistoricalContinuation = false
      let continuationCollisionKey: string | undefined
      const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
        requests++
        if (scenario === 'unknown') throw new Error('fixture disconnected')
        if (scenario === 'continuation-gap' && requests === 2) {
          // Inject the same post-response/pre-reduction fault by its actual
          // model boundary. Advisory context frames do not define this fault.
          const pending = (await loadExecutionState(f.userId, f.runId)).frame
          expect(pending.state.phase).toBe('awaiting_operation')
          continuationCollisionKey = `state:${f.rootId}:${pending.revision + 1}`
          await prisma.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: f.rootId, runId: f.runId,
            eventKey: continuationCollisionKey, type: 'fixture.collision', payload: {} } })
        }
        const body = JSON.parse(String(init.body))
        expect(body.messages).toContainEqual(expect.objectContaining({ role: 'user', content: '检查本章' }))
        expect(body.messages).toContainEqual(expect.objectContaining({ role: 'system', content: expect.stringContaining('[当前工具执行规则]') }))
        if (requests === 2) expect(body.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: scenario === 'checkpoint-noop' ? 'noop' : writes ? 'write' : 'read' })
        if (continues && requests > 2) {
          expect(body.messages.at(-1)).toMatchObject({ role: 'system' })
          if (scenario === 'continuation-stagnant' && !verifyHistoricalContinuation) {
            retryGuidance.add(body.messages.at(-1).content.split('\n').at(-1))
          }
          expect(body.messages.filter((message: { role: string }) => message.role === 'user')).toHaveLength(1)
        }
        const delta = requests === 1 ? { tool_calls: [{ index: 0, id: 'read', type: 'function', function: { name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) } },
          ...(writes ? [{ index: 1, id: 'write', type: 'function', function: { name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '检查点前实际写入正文' }) } }] : []),
          ...(scenario === 'checkpoint-noop' ? [{ index: 2, id: 'noop', type: 'function', function: { name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '检查点前实际写入正文' }) } }] : []),
        ] } : scenario === 'continuation-promise-cutoff' ? { content: requests % 2 ? '接下来读取' : '接下来读取正文。' }
          : { content: continues && (requests === 2 || scenario === 'continuation-stagnant' && (requests < 8 || verifyHistoricalContinuation)) ? scenario === 'continuation-empty' ? '' : '接下来读取正文。' : '检查结果已生成' }
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: requests === 1 ? 'tool_calls' : (scenario === 'continuation-length' && requests === 2 || scenario === 'continuation-promise-cutoff' && requests % 2) ? 'length' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetch)
      // Simulate a stopped worker separately from a transient error in a live worker.
      if (scenario === 'prepare-gap') vi.spyOn(runtimeOperations, 'prepareProviderAttempt').mockRejectedValueOnce(new DOMException('fixture before attempt', 'AbortError'))
      if (scenario === 'prepare-retry') vi.spyOn(runtimeOperations, 'prepareProviderAttempt').mockRejectedValueOnce(new Error('temporary preparation failure'))
      if (scenario === 'attempt-retry') vi.spyOn(runtimeOperations, 'markProviderDispatched').mockRejectedValueOnce(new Error('temporary dispatch failure'))
      if (scenario === 'attempt-gap') vi.spyOn(runtimeOperations, 'markProviderDispatched').mockRejectedValueOnce(new DOMException('fixture before dispatch', 'AbortError'))
      if (scenario === 'checkpoint-gap') await prisma.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: f.rootId, runId: f.runId, eventKey: `state:${f.rootId}:8`, type: 'fixture.collision', payload: {} } })
      let run = runDurableExecution(lease, new AbortController().signal)
      if (scenario === 'continuation-gap') {
        await expect(run).rejects.toMatchObject({ code: 'P2002' })
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.continuation' } })).toBe(0)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(continuationCollisionKey).toBeDefined()
        await prisma.agentExecutionOutbox.delete({ where: { eventKey: continuationCollisionKey! } })
        await pauseDurableTask(f.userId, lease.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: lease.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'continuation-worker')
        run = runDurableExecution(lease, new AbortController().signal)
      }
      if (scenario === 'checkpoint-gap') {
        await expect(run).rejects.toMatchObject({ code: 'P2002' })
        expect((await readTaskBudget(lease)).budget.checkpointCount).toBe(0)
        expect(await prisma.agentRuntimeCheckpoint.count({ where: { taskRootId: f.rootId } })).toBe(0)
        await prisma.agentExecutionOutbox.delete({ where: { eventKey: `state:${f.rootId}:8` } })
        run = runDurableExecution(lease, new AbortController().signal)
      }
      if (scenario === 'prepare-gap' || scenario === 'attempt-gap') {
        await expect(run).rejects.toThrow('fixture before')
        expect(fetch).not.toHaveBeenCalled()
        const pending = await loadExecutionState(f.userId, f.runId)
        expect(pending.frame.state.phase).toBe('awaiting_operation')
        if (scenario === 'attempt-gap') {
          const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operationId: pending.frame.state.pendingOperationId! } })
          expect(attempt).toMatchObject({ status: 'cancelled', dispatchedAt: null, result: { outcome: 'cancelled', result: { dispatched: false } } })
          expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: pending.frame.state.pendingOperationId! } })).toMatchObject({ status: 'cancelled' })
        }
        await pauseDurableTask(f.userId, f.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'worker-b')
        run = runDurableExecution(lease, new AbortController().signal)
      }
      if (scenario === 'continuation-promise-cutoff') {
        expect(await run).toMatchObject({ kind: 'needs_attention' })
        expect(fetch).toHaveBeenCalledTimes(5)
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(5)
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: lease.runId } })).toMatchObject({ status: 'paused' })
        await expect(runDurableExecution(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
        expect(fetch).toHaveBeenCalledTimes(5)
        return
      }
      if (scenario === 'unknown') await expect(run).rejects.toThrow()
            else if (scenario === 'route-change') await expect(run).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
      else if (scenario === 'attempt-gap' || scenario === 'attempt-retry') await expect(run).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
      else expect(await run).toMatchObject({ kind: scenario === 'approval' ? 'waiting_approval' : 'completion_review' })
      expect(fetch).toHaveBeenCalledTimes(expectedRequests)
      expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(scenario === 'unknown' ? 0 : expectedRequests)
      expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe('active')
      if (scenario === 'approval') {
        const waiting = await runDurableExecution(lease, new AbortController().signal)
        if (waiting.kind !== 'waiting_approval') throw new Error('Expected original approval')
        expect(fetch).toHaveBeenCalledTimes(1)
        await resolveDurableApproval({ userId: f.userId, runId: lease.runId, requestId: waiting.approvalId, callId: 'read', approved: true, alwaysAllow: false })
        expect(await runDurableExecution(lease, new AbortController().signal)).toMatchObject({ kind: 'completion_review' })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(2)
      }
      if (completes) {
        const frame = (await loadExecutionState(f.userId, lease.runId)).frame
        expect(frame.state).toMatchObject({ turn: continues ? 3 : 2, nextOperationSequence: continues ? 4 : scenario === 'checkpoint-noop' ? 5 : writes ? 4 : 3, phase: 'idle', checkpointIndex: 0 })
        if (writes) expect((await readTaskBudget(lease)).budget.checkpointCount).toBe(0)
        if (scenario === 'checkpoint-noop') expect(await prisma.agentRuntimeCheckpoint.count({ where: { taskRootId: f.rootId } })).toBe(0)
        const reviewed = await runDurableExecution(lease, new AbortController().signal)
        expect(reviewed).toMatchObject({ kind: 'completion_review', evidence: { snapshot: { taskRootId: f.rootId, verification: 'required', originalRequest: [{ type: 'text', text: '修改本章' }], postconditionChecks: [], obligations: { goals: f.spec.goals, expectedOutputs: f.spec.expectedOutputs } } } })
        if (reviewed.kind !== 'completion_review') throw new Error('Expected evidence review')
        expect(runtimeJson(reviewed.evidence.snapshot).hash).toBe(reviewed.evidence.snapshotHash)
        if (scenario === 'checkpoint') {
          expect(reviewed).toMatchObject({ evidence: { snapshot: { deliverables: [expect.objectContaining({ id: f.chapterId, status: 'current' })] } } })
          expect(reviewed).toMatchObject({ evidence: { snapshot: { memoryJobs: [expect.objectContaining({ chapterId: f.chapterId, verified: true })] } } })
          await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '用户之后改过正文' } })
          const changed = await runDurableExecution(lease, new AbortController().signal)
          expect(changed).toMatchObject({ evidence: { snapshot: { blockers: expect.arrayContaining([{ code: 'deliverable_changed', reference: f.chapterId }]) } } })
          expect(fetch).toHaveBeenCalledTimes(expectedRequests)
        }
        if (scenario === 'complete') {
          const otherRun = await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'queued', engine: 'loop', startRequest: { prompt: '授权自主创作全书，并修改已有章节。' } } })
          await prepareStoryCompilation({ ...f, runId: otherRun.id, chapterId: f.chapterId, mode: 'balanced', intentSummary: '旧任务不属于本次交付' })
          await prisma.agentRun.update({ where: { id: otherRun.id }, data: { status: 'failed' } })
          expect(await runDurableExecution(lease, new AbortController().signal)).toMatchObject({ evidence: { snapshot: { blockers: [], compilations: [] } } })
          const own = await prepareStoryCompilation({ ...f, chapterId: f.chapterId, mode: 'balanced', intentSummary: '当前未提交章节' })
          expect(await runDurableExecution(lease, new AbortController().signal)).toMatchObject({ evidence: { snapshot: { blockers: [] } } })
          expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: own.compilation.id } })).toMatchObject({ status: 'active' })
          const receipt = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId, action: 'chapter_read' } } })
          await prisma.agentEffectReceipt.update({ where: { operationId: receipt.operationId }, data: { resultHash: 'f'.repeat(64) } })
          await expect(runDurableExecution(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
          await prisma.agentEffectReceipt.update({ where: { operationId: receipt.operationId }, data: { resultHash: receipt.resultHash } })
          await prisma.agentExecutionOutbox.delete({ where: { eventKey: `effect:${receipt.operationId}` } })
          await expect(runDurableExecution(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        }
        expect(fetch).toHaveBeenCalledTimes(expectedRequests)
      }
      if (continues) expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.continuation' } })).toBe(scenario === 'continuation-stagnant' ? 6 : 1)
      if (scenario === 'continuation-stagnant') {
        expect(retryGuidance.size).toBe(6)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.paused' } })).toBe(0)
        await pauseDurableTask(f.userId, lease.runId)
        expect(await prisma.agentRunLease.count({ where: { run: { taskRootId: f.rootId }, enabled: true } })).toBe(0)
        const projected = await publishDurableEvents(f.userId, lease.runId)
        expect(projected.at(-1)).toMatchObject({ type: 'run.paused', reason: 'user_stop' })
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: lease.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'stagnation-worker')
        expect(await runDurableExecution(lease, new AbortController().signal)).toMatchObject({ kind: 'completion_review' })
        expect(fetch).toHaveBeenCalledTimes(8)
        await pauseDurableTask(f.userId, lease.runId)
        const secondPause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: lease.runId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
        const third = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: secondPause.id })
        lease = await claim({ userId: f.userId, runId: third.run.id }, 'stagnation-integrity-worker')
        const lastDecision = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'execution.continuation' }, orderBy: { sequence: 'desc' } })
        await prisma.agentExecutionOutbox.update({ where: { id: lastDecision.id }, data: { payload: { ...(lastDecision.payload as Prisma.JsonObject), reminderIndex: 1 } } })
        const beforeTamperRead = await loadExecutionState(f.userId, lease.runId)
        verifyHistoricalContinuation = true
        await saveExecutionState(lease, { expectedRevision: beforeTamperRead.frame.revision, expectedHash: beforeTamperRead.frame.snapshotHash,
          snapshot: { ...beforeTamperRead.frame.state, messages: [...beforeTamperRead.frame.state.messages, { role: 'system', content: '继续核对原任务，交付本章的实际检查结果。' }] } })
        await expect(runDurableExecution(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        expect(fetch).toHaveBeenCalledTimes(9)
      }
    }) } finally { env.agentMaxTurns = previousTurns }
  }, 30_000)
})

