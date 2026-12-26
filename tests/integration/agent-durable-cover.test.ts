import { initializeExecutionState, createToolFixtureCreditAccount, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { z } from 'zod'
import { env } from '../../api/config/env.js'
import { FIXED_NOVEL_COVER_SIZE } from '../../shared/contracts/index.js'
import * as ai from '../../api/lib/ai-service.js'
import * as credits from '../../api/lib/credits.js'
import * as coverData from '../../api/lib/data-access.js'
import * as novelData from '../../api/lib/data/novel.js'
import * as operations from '../../api/lib/agent/runtime-operations.js'
import { storeImageResponse } from '../../api/lib/agent/provider-image-storage.js'
import * as yunshuResult from '../../api/lib/yunshu-image-result.js'
import { reconcileYunshuImageResults } from '../../api/lib/yunshu-image-maintenance.js'
import * as leases from '../../api/lib/agent/runtime-lease.js'
import * as reducer from '../../api/lib/agent/runtime-reducer.js'
import { prisma, DataAccessError } from '../../api/lib/prisma.js'
import { getCreditWindow, getTaskCreditUsage } from '../../api/lib/credits.js'
import { adoptCoverGoalAccounting, readCoverAdmission, readCoverUnit, readRefundedCoverNoResult } from '../../api/lib/agent/runtime-cover-accounting.js'
import { coverAttachments, coverGenerateTool } from '../../api/lib/agent/tools/cover-tools.js'
import { askUserTool } from '../../api/lib/agent/tools/interact-tools.js'
import { resolveDurableQuestion } from '../../api/lib/agent/runtime-question.js'
import { readCoverGenerationSource } from '../../api/lib/agent/cover-generation-authority.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { executeDurableToolStep, getDurableToolAdapterNames } from '../../api/lib/agent/runtime-tool-step.js'
import { readTaskBudget, readTaskBudgetInTransaction } from '../../api/lib/agent/runtime-budget.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { readToolOperationSource } from '../../api/lib/agent/runtime-tool-cursor.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { lockOwnedGoal } from '../../api/lib/agent/goal-store.js'
import { runtimeTransaction } from '../../api/lib/agent/runtime-common.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

const gatewayFetch = vi.hoisted(() => vi.fn())
vi.mock('undici', async original => ({ ...await original<object>(), fetch: (...args: unknown[]) => gatewayFetch(...args) }))
const runtime = { apiKey: 'isolated-cover-fake', route: { provider: 'fixture', modelName: 'cover-fixture', baseUrl: 'https://images.invalid/generate', providerMode: 'mock' } }
const controller = () => new AbortController()
async function resumeOriginalPause(lease: Awaited<ReturnType<typeof claim>>, explicit = false) {
  await pauseDurableTask(lease.userId, lease.runId)
  const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: lease.taskRootId, runId: lease.runId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
  const resumed = await resumeDurableTask({ userId: lease.userId, runId: lease.runId, pauseEventId: pause.id, ...(explicit ? { refreshRejectedModel: true } : {}) })
  return claim({ userId: lease.userId, runId: resumed.run.id }, 'cover-resume-worker')
}

describe.runIf(available)('fixed-price cover generation genuine PG admission and recovery', () => {
  it('enforces a frozen tool denial without resolving a model or preparing a paid attempt', () => fixture(async f => {
    const lease = await claim(f)
    const tool = coverGenerateTool
    const userText = '先不要生成。用一句话推荐一个末日封面方案，最后问我要不要生成。'
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
      toolAuthority: [{ name: tool.name, permission: 'deny', dangerous: false, alwaysConfirm: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
    snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
      messages: [{ role: 'user', content: userText }, { role: 'assistant', content: null, toolCalls: [
        { id: 'declined-cover', name: tool.name, arguments: JSON.stringify({ prompt: '末日车站，清晰书名', count: 2 }) },
      ] }] } })
    const route = vi.spyOn(ai, 'resolveCoverImageRuntime').mockRejectedValue(new Error('Must not resolve a paid model'))
    const transport = vi.spyOn(ai, 'requestCoverImages').mockRejectedValue(new Error('Must not dispatch a paid image'))
    const result = await executeDurableToolStep(lease, controller().signal)
    expect(result).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
    expect(route).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId, action: 'cover_generate_image' } } })).toBe(0)
    expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(0)
  }, undefined, '先不要生成。用一句话推荐一个末日封面方案，最后问我要不要生成。'))

  it.each(['我撤回了。不要生成封面。', '是否不要生成封面？', '帮我生成封面的提示词。'])(
    'lets a newer same-root instruction supersede an older cover request and question answer for %s', message => fixture(async f => {
    const lease = await claim(f), tool = askUserTool
    const question = '要不要生成一张封面？'
    const first = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
      creativeFreedom: 'balanced', qualityMode: 'balanced', model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
      toolAuthority: [{ name: tool.name, permission: 'allow', dangerous: false, alwaysConfirm: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
    snapshot: { version: 1, turn: 0, nextOperationSequence: 0, phase: 'idle', checkpointIndex: 0, pendingOperationId: null, successfulToolSignatures: [],
      messages: [{ role: 'user', content: '先问我要不要生成封面。' }, { role: 'assistant', content: null, toolCalls: [
        { id: 'ask-cover', name: tool.name, arguments: JSON.stringify({ question, options: [{ label: '生成' }, { label: '暂不' }] }) },
      ] }] } })
    const pending = await executeDurableToolStep(lease, controller().signal)
    if (pending.kind !== 'waiting_question' || !pending.requestId) throw new Error('Expected a real cover question')
    await resolveDurableQuestion({ userId: f.userId, runId: f.runId, callId: 'ask-cover', requestId: pending.requestId, answer: '确认生成一轮候选（沿用夜景构图，生成 2 张候选供选择）' })
    const authority = (coverInputIds: string[] = []) => prisma.$transaction(tx => readCoverGenerationSource(tx, { ...f, coverInputIds, durableCover: {
      lease, operationKey: 'exec:0', cursor: { expectedRevision: first.frame.revision, expectedHash: first.frame.snapshotHash },
    } }))
    expect(await authority()).toMatchObject({ sourceMessageId: f.sourceMessageId, answerId: expect.any(String) })
    const later = await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, mode: 'act',
      action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', status: 'completed', taskRootId: f.rootId, runtimeProtocolVersion: 1 } })
    const latest = await prisma.agentMessage.create({ data: { id: 'live-' + randomUUID(), runId: later.id, sessionId: f.sessionId, role: 'user',
      createdAt: new Date(Date.now() + 1000), parts: [{ type: 'text', text: message }] } })
    expect(await authority()).toMatchObject({ sourceMessageId: f.sourceMessageId })
    expect(await authority([latest.id])).toMatchObject({ sourceMessageId: latest.id, originalRootId: f.rootId })
    const add = (name: string) => prisma.agentMessage.create({ data: {
      id: 'live-' + randomUUID(), runId: later.id, sessionId: f.sessionId, role: 'user', createdAt: latest.createdAt,
      parts: [1, 2].map(i => ({ type: 'attachment', kind: 'image', url: '/api/uploads/agent-attachments/' + name + i + '.png' })),
    } })
    const old = await add('old'), replacement = await add('new')
    const source = await authority([old.id, replacement.id, latest.id])
    expect(source).toMatchObject({ sourceMessageId: latest.id, imageMessageId: replacement.id })
    const ctx = { ...f, signal: controller().signal, durableCover: { lease } } as unknown as Parameters<typeof coverAttachments>[0]
    await expect(coverAttachments(ctx, [1, 2], source.imageMessageId)).resolves.toEqual([1, 2].map(i => '/api/uploads/agent-attachments/new' + i + '.png'))
    await expect(coverAttachments({ ...ctx, sessionId: 'another-session' }, [1], source.imageMessageId)).rejects.toThrow('有效图号')
    await expect(coverAttachments({ ...ctx, novelId: 'another-work' }, [1], source.imageMessageId)).rejects.toThrow('有效图号')
  }, undefined, '生成一张封面。'))

  it.each([['我想写一本。 东方玄幻类型的长篇小说。 最好带点悬疑。 小说的设定可以参考一下目前主流的类似小说。 最后帮我设置一下作品名称、简介和标签最后帮我设计一下作品封面并应用。', false, 2], ['好的', false, 2], ['你再重试一下', false, 2], ['只生成一张封面。', false, 1], ['只生成一张封面。', true, 1]] as const)(
    'reuses the same receipt across different IDs and prompts for %s (recover with rollout off: %s)', (userText, recovery, count) => fixture(async f => {
    const tool = coverGenerateTool
    let lease = await claim(f)
    const directory = await mkdtemp(path.join(os.tmpdir(), 'chevoink-cover-pg-'))
    if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('chevoink-cover-pg-')) throw Error('Unexpected fixture cleanup target')
    vi.stubEnv('AGENT_IMAGE_RESPONSE_DIR', directory)
    try {
      const previous = await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, mode: 'act',
        action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', status: 'completed', createdAt: new Date(0) } })
      const offer = '要不要按这个方案生成一张封面？'
      await prisma.agentMessage.create({ data: { runId: previous.id, sessionId: f.sessionId, role: 'assistant',
        createdAt: new Date(0), parts: [{ type: 'text', text: offer }] } })
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 20000,
        periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: 'allow', dangerous: false, alwaysConfirm: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, phase: 'idle', checkpointIndex: 0, pendingOperationId: null, successfulToolSignatures: [],
        messages: [{ role: 'assistant', content: offer }, { role: 'user', content: userText }, { role: 'assistant', content: null, toolCalls: [
          { id: 'cover-first', name: tool.name, arguments: JSON.stringify({ count: 2, prompt: '冷色调的末日车站与书名' }) },
          { id: 'cover-second', name: tool.name, arguments: JSON.stringify({ count: 2, prompt: '重复构图与另一个候选' }) },
        ] }] } })
      vi.spyOn(ai, 'resolveCoverImageRuntime').mockResolvedValue(runtime)
      vi.spyOn(novelData, 'normalizeCoverImageUrl').mockResolvedValue('/api/uploads/novel-covers/single-fixture.png')
      const transport = vi.spyOn(ai, 'requestCoverImages').mockImplementation(async (_selected, input) => {
        expect(input.count).toBe(count)
        return new Response(JSON.stringify({ data: Array.from({ length: count }, (_, i) => ({ url: 'https://images.invalid/' + i + '.png' })) })) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>
      })
      const step = () => executeDurableToolStep(lease, controller().signal)
      if (recovery) {
        vi.spyOn(operations, 'commitOperationEffect').mockRejectedValueOnce(Error('projection interrupted'))
        await expect(step()).rejects.toThrow('projection interrupted')
        lease = await resumeOriginalPause(lease)
        expect(f.spec.scope.agentReviewReadback).toBeUndefined()
      }
      const previousEnv = env.appEnv
      if (recovery) env.appEnv = 'production'
      try {
        await expect(step()).resolves.toMatchObject({ kind: 'tool',
          result: { display: { kind: 'coverImages', images: Array.from({ length: count }, () => expect.any(Object)) } } })
      } finally { env.appEnv = previousEnv }
      await prisma.agentMessage.create({ data: { id: 'live-' + randomUUID(), sessionId: f.sessionId, runId: lease.runId,
        role: 'user', parts: [{ type: 'text', text: '尚未送达的补充' }] } })
      await expect(executeDurableToolStep(lease, controller().signal)).resolves.toMatchObject({ kind: 'tool',
        result: { display: { kind: 'coverImages', images: Array.from({ length: count }, () => expect.any(Object)) } } })
      expect(transport).toHaveBeenCalledOnce()
      expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(count)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'usage' }) })).toBe(1)
    } finally {
      vi.unstubAllEnvs()
      await rm(directory, { recursive: true, force: true })
    }
  }, undefined, userText))

  it.each(['primary-success', 'content-refused', 'content-refusal-recovery', 'rejected-fallback', 'empty-fallback', 'all-failed', 'unknown', 'partial-body', 'cancelled', 'refund-pending', 'fallback-result-recovery', 'nonretryable'] as const)(
    '%s preserves physical route receipts and only advances after confirmed failure and refund', scenario => fixture(async f => {
      const parentDirectory = path.resolve(os.tmpdir()), directory = await mkdtemp(path.join(parentDirectory, 'chevoink-cover-pg-'))
      if (path.dirname(directory) !== parentDirectory || !path.basename(directory).startsWith('chevoink-cover-pg-')) throw Error('Unexpected fixture cleanup target')
      vi.stubEnv('AGENT_IMAGE_RESPONSE_DIR', directory)
      try {
        let lease = await claim(f)
        const signal = controller(), tool = coverGenerateTool, args = { prompt: '雨夜车站，清晰书名', count: 1 }
        const window = getCreditWindow()
        await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 20000,
          dailyUsedMilli: 0, bonusBalanceMilli: 0, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
        await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
          model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
          tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
          toolAuthority: [{ name: tool.name, permission: 'allow', dangerous: false, alwaysConfirm: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
          messages: [{ role: 'user', content: '生成一张封面候选。' }, { role: 'assistant', content: null, toolCalls: [{ id: 'cover-fallback', name: tool.name, arguments: JSON.stringify(args) }] }] } })
        const backup = { apiKey: 'isolated-backup-key', route: { ...runtime.route, routeId: randomUUID(), provider: 'backup-fixture', modelName: 'backup-cover', baseUrl: 'https://backup.invalid/generate' } }
        vi.spyOn(ai, 'resolveCoverImageRuntime').mockResolvedValue({ ...runtime, fallbackRuntimes: [backup] })
        vi.spyOn(novelData, 'normalizeCoverImageUrl').mockResolvedValue('/api/uploads/novel-covers/fixture.png')
        const refusesContent = scenario === 'content-refused' || scenario === 'content-refusal-recovery'
        const transport = vi.spyOn(ai, 'requestCoverImages').mockImplementation(async (selected, input) => {
          expect(input).toMatchObject({ count: 1, size: FIXED_NOVEL_COVER_SIZE })
          expect(input.prompt).toContain('持久执行测试')
          expect(input.prompt).toContain('durable-runtime-fixture 著')
          if (scenario === 'unknown') throw Error('original response lost')
          if (scenario === 'partial-body') return new Response(new ReadableStream({ start(stream) {
            stream.enqueue(new TextEncoder().encode('{"data":[')); stream.error(Error('body disconnected'))
          } })) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>
          const primary = selected.route.modelName === runtime.route.modelName
          if (primary && refusesContent) return new Response(JSON.stringify({ error: { code: 'content_policy_violation' } }), { status: 400 }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>
          if (primary && scenario === 'cancelled') signal.abort(Error('author cancelled'))
          const status = primary && scenario === 'nonretryable' ? 401
            : scenario === 'all-failed' || primary && scenario !== 'primary-success' && scenario !== 'empty-fallback' ? 503 : 200
          const data = primary && scenario === 'empty-fallback' ? [] : [{ url: 'https://images.invalid/result.png' }]
          return new Response(JSON.stringify({ data }), { status }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>
        })
        if (scenario === 'refund-pending') vi.spyOn(credits, 'reconcileCreditRefunds').mockRejectedValueOnce(Error('wallet reconciliation deferred'))
        if (scenario === 'fallback-result-recovery') {
          const original = operations.recordProviderResult
          vi.spyOn(operations, 'recordProviderResult').mockImplementation(async input => {
            if (transport.mock.calls.length === 2) { vi.mocked(operations.recordProviderResult).mockImplementation(original); throw Error('backup response DB reply lost') }
            return original(input)
          })
        }
        const step = () => executeDurableToolStep(lease, signal.signal)
        if (scenario === 'content-refusal-recovery') {
          const original = operations.recordProviderResult
          vi.spyOn(operations, 'recordProviderResult').mockImplementationOnce(async () => { throw Error('refusal response DB reply lost') })
          await expect(step()).rejects.toThrow('refusal response DB reply lost')
          vi.mocked(operations.recordProviderResult).mockImplementation(original)
          lease = await resumeOriginalPause(lease)
        }
        if (scenario === 'fallback-result-recovery') {
          await expect(step()).rejects.toThrow('backup response DB reply lost')
          expect(transport).toHaveBeenCalledTimes(2)
          lease = await resumeOriginalPause(lease)
        }
        if (['unknown', 'partial-body', 'cancelled', 'refund-pending'].includes(scenario)) {
          if (scenario === 'unknown' || scenario === 'partial-body') {
            await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
            const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operation: { action: 'cover_generate_image', taskRootId: f.rootId } } })
            expect(await prisma.$transaction(tx => readRefundedCoverNoResult(tx, attempt.id))).not.toBeNull()
            expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(1n)
            expect(await prisma.agentProviderUsageReceipt.count({ where: { attemptId: attempt.id } })).toBe(0)
            expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'refund', deltaMilli: 6000 }) })).toBe(1)
          } else await expect(step()).rejects.toThrow()
          expect(transport).toHaveBeenCalledOnce()
          expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(1)
          expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(0)
          if (scenario === 'refund-pending') {
            expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(1)
            expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'refund' }) })).toBe(0)
          }
          return
        }
        const failed = scenario === 'all-failed' || scenario === 'nonretryable' || refusesContent
        const result = await step()
        expect(result).toMatchObject({ kind: 'tool', result: failed ? { outcome: 'failed' } : { display: { kind: 'coverImages' } } })
        if (refusesContent) expect(result).toMatchObject({ result: {
          failureCode: 'COVER_CONTENT_REFUSED', output: expect.stringContaining('《用户服务协议》'),
        } })
        const attempts = await prisma.agentProviderAttempt.findMany({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } }, include: { operation: true, usageReceipt: true } })
        const calls = scenario === 'primary-success' || scenario === 'nonretryable' || refusesContent ? 1 : 2
        expect(transport).toHaveBeenCalledTimes(calls)
        expect(attempts).toHaveLength(calls)
        for (const attempt of attempts) {
          expect(attempt.usageReceipt).toMatchObject({ source: 'fixed_unit', settlementStatus: 'fixed_unit' })
          expect(await prisma.$transaction(tx => readCoverUnit(tx, attempt.id))).not.toBeNull()
        }
        const parent = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'cover_generate' } })
        expect(new Set(attempts.map(attempt => attempt.operation.operationKey))).toEqual(new Set(Array.from({ length: calls }, (_, index) => `cover:${parent.id}:${index}`)))
        const debits = await prisma.creditLedgerEntry.findMany({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'usage' }) })
        expect(new Set(debits.map(debit => debit.idempotencyKey))).toEqual(new Set(calls === 1 ? [`image:${parent.id}`] : [`image:${parent.id}`, `image:${parent.id}:route:1`]))
        const bill = await getTaskCreditUsage(f.userId, lease.runId)
        expect(bill.charged).toBe(calls * 6)
        expect(bill.refunded).toBe(failed ? calls * 6 : (calls - 1) * 6)
        expect(bill.unresolvedProviderAttempts).toBe(0)
        expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(0n)
        const assets = await prisma.coverAsset.findMany({ where: { ownerUserId: f.userId } })
        expect(assets).toHaveLength(failed ? 0 : 1)
        if (!failed) expect(assets[0].modelName).toBe(scenario === 'primary-success' ? runtime.route.modelName : backup.route.modelName)
        expect((await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).coverAssetId).toBeNull()
      } finally {
        vi.unstubAllEnvs()
        await rm(directory, { recursive: true, force: true })
      }
    }, undefined, '生成一张封面候选。'))
  it.each(['success', 'legacy-stable-cover', 'raw-recovery', 'blob-recovery', 'asset-recovery', 'receipt-recovery', 'unknown', 'unknown-refund-recovery', 'late-during-refund', 'late-after-refund', 'dispatch-crash', 'author-cover-retry', 'no-auto-cover-retry', 'free-author-cover-retry', 'free-no-auto-cover-retry', 'amended-before-debit', 'debit-rollback',
    'exhausted', 'changed-route', 'cancel-after-response', 'deleted-asset', 'storage-pending', 'source-missing', 'partial-source-missing', 'storage-recovery', 'embedded-new', 'embedded-legacy', 'yunshu-header-loss', 'yunshu-pending', 'yunshu-old-api', 'yunshu-key-rotation', 'yunshu-legacy-binding', 'yunshu-paused-resume', 'yunshu-background-sealed', 'yunshu-background-missing', 'empty', 'rejected', 'partial', 'ask-resume', 'denied', 'current-deny', 'adopt-cover', 'adopt-empty-late-refund', 'adopt-refund-race'] as const)('%s retains the original paid request and owned candidates', scenario => fixture(async f => {
    const parentDirectory = path.resolve(os.tmpdir()), directory = await mkdtemp(path.join(parentDirectory, 'chevoink-cover-pg-'))
    if (path.dirname(directory) !== parentDirectory || !path.basename(directory).startsWith('chevoink-cover-pg-')) throw Error('Unexpected fixture cleanup target')
    vi.stubEnv('AGENT_IMAGE_RESPONSE_DIR', directory)
    try {
      expect(getDurableToolAdapterNames()).toContain('cover_generate')
      let lease = await claim(f)
      let signal = controller()
      const tool = coverGenerateTool, args = { prompt: '冷色调，主角站在车站门口', count: 2 }
      const authorRetryScenario = scenario === 'author-cover-retry' || scenario === 'free-author-cover-retry'
      const retryScenario = authorRetryScenario || scenario === 'no-auto-cover-retry' || scenario === 'free-no-auto-cover-retry'
      const freeScenario = scenario === 'free-author-cover-retry' || scenario === 'free-no-auto-cover-retry'
      const yunshuScenario = scenario.startsWith('yunshu-')
      const yunshuPaused = ['yunshu-paused-resume', 'yunshu-background-sealed', 'yunshu-background-missing'].includes(scenario)
      const selectedRuntime = yunshuScenario ? { ...runtime, route: { ...runtime.route, baseUrl: 'https://yunshu.chevolink.com/v1/images/generations' } } : runtime
      gatewayFetch.mockReset()
      const gatewayBody = JSON.stringify({ data: [{ url: 'https://images.invalid/one.png' }, { url: 'https://images.invalid/two.png' }] })
      gatewayFetch.mockImplementation(async () => new Response(gatewayBody, { status: 200, headers: { 'content-type': 'application/json', 'X-Chevoink-Image-Result': 'ready' } }))
      if (scenario === 'yunshu-pending' || scenario === 'yunshu-key-rotation') gatewayFetch.mockImplementationOnce(async () => new Response(null, { status: 202 }))
      if (scenario === 'yunshu-old-api' || scenario === 'yunshu-background-missing') gatewayFetch.mockImplementation(async () => new Response(null, { status: 404 }))
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: scenario === 'exhausted' ? 5000 : 20000,
        dailyUsedMilli: 0, bonusBalanceMilli: 0, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: ['ask-resume', 'denied'].includes(scenario) ? 'ask' : 'allow', dangerous: false, alwaysConfirm: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
        messages: [{ role: 'user', content: '生成封面候选供我选择，不应用。' }, { role: 'assistant', content: null, toolCalls: [{ id: 'original-cover', name: tool.name, arguments: JSON.stringify(args) },
          ...(retryScenario ? [
            { id: 'second-cover', name: tool.name, arguments: JSON.stringify({ ...args, prompt: '新生成的尝试' }) },
            { id: 'third-cover', name: tool.name, arguments: JSON.stringify({ ...args, prompt: '再次生成的尝试' }) },
          ] : [])] }] } })
      const admittedAt = new Date().toISOString()
      const route = vi.spyOn(ai, 'resolveCoverImageRuntime').mockResolvedValue(freeScenario ? { ...selectedRuntime, price: {
        tariff: 'image_call_scheduled_v2', baseAmountMilli: 6000, amountMilli: 0, baseMultiplierBps: 10000, effectiveMultiplierBps: 0, admittedAt,
        activity: { baseMultiplierBps: 10000, effectiveMultiplierBps: 0, admittedAt, revision: 1, timezone: 'Asia/Shanghai', activityId: 'fixture-free', activityName: 'Free fixture' },
      } } : selectedRuntime)
      if (scenario === 'changed-route') route.mockResolvedValueOnce(runtime).mockResolvedValue({ ...runtime, route: { ...runtime.route, modelName: 'other' } })
      vi.spyOn(novelData, 'normalizeCoverImageUrl').mockResolvedValue('/api/uploads/novel-covers/fixture.png')
      if (scenario === 'storage-pending') vi.spyOn(novelData, 'normalizeCoverImageUrl').mockImplementation(async input => String(input))
      if (scenario === 'source-missing' || scenario === 'partial-source-missing') vi.spyOn(novelData, 'normalizeCoverImageUrl').mockImplementation(async input => {
        if (scenario === 'source-missing' || String(input).endsWith('/two.png')) throw new DataAccessError(404, 'COVER_STORAGE_SOURCE_MISSING', 'fixture source gone')
        return '/api/uploads/novel-covers/fixture.png'
      })
      if (scenario === 'storage-recovery') vi.spyOn(novelData, 'normalizeCoverImageUrl')
        .mockRejectedValueOnce(new DataAccessError(503, 'COVER_STORAGE_PENDING', 'fixture storage unavailable'))
        .mockRejectedValueOnce(new DataAccessError(503, 'COVER_STORAGE_PENDING', 'fixture storage unavailable'))
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      let legacyParse = scenario === 'embedded-legacy'
      if (scenario === 'embedded-new' || scenario === 'embedded-legacy') {
        const parse = ai.parseCoverImageResponse
        vi.spyOn(ai, 'parseCoverImageResponse').mockImplementation((status, body, policy, prefer) => parse(status, body, policy, legacyParse ? false : prefer))
        vi.spyOn(novelData, 'normalizeCoverImageUrl').mockImplementation(async source => {
          if (legacyParse) throw new DataAccessError(503, 'COVER_STORAGE_PENDING', 'legacy fixture before bytes recovery')
          expect(source).toBe('data:image/png;base64,' + png)
          return '/api/uploads/novel-covers/fixture.png'
        })
      }

      const transport = vi.spyOn(ai, 'requestCoverImages').mockImplementation(async (_runtime, input) => {
        expect(input).toMatchObject({ count: 2, size: FIXED_NOVEL_COVER_SIZE })
        expect(input.prompt).toContain('持久执行测试')
        expect(input.prompt).toContain('durable-runtime-fixture 著')
        if (yunshuPaused && !signal.signal.aborted) signal.abort(Error('author paused original generation'))
        if (['unknown', 'unknown-refund-recovery', 'late-during-refund', 'late-after-refund'].includes(scenario) || yunshuScenario) throw Error('lost image response')
        if (scenario === 'cancel-after-response') signal.abort(Error('author cancelled'))
        const data = ['empty', 'adopt-empty-late-refund', 'adopt-refund-race'].includes(scenario) ? [] : scenario === 'storage-pending' ? [{ b64_json: 'a'.repeat(3 * 1024 * 1024) }]
          : [{ url: 'https://images.invalid/one.png', ...(['embedded-new', 'embedded-legacy'].includes(scenario) ? { b64_json: png } : {}) },
            ...(scenario === 'partial' ? [] : [{ url: 'https://images.invalid/two.png', ...(['embedded-new', 'embedded-legacy'].includes(scenario) ? { b64_json: png } : {}) }])]
        return new Response(JSON.stringify({ data }), { status: scenario === 'rejected' ? 429 : 200 }) as unknown as Awaited<ReturnType<typeof ai.requestCoverImages>>
      })
      const step = () => executeDurableToolStep(lease, signal.signal)
      if (scenario === 'ask-resume' || scenario === 'denied') {
        const waiting = await step()
        if (waiting.kind !== 'waiting_approval') throw Error('Expected exact original approval')
        expect(transport).not.toHaveBeenCalled()
        await resolveDurableApproval({ userId: f.userId, runId: lease.runId, requestId: waiting.approvalId, callId: 'original-cover', approved: scenario !== 'denied', alwaysAllow: false })
        if (scenario === 'denied') {
          expect(await step()).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
          expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
          expect(transport).not.toHaveBeenCalled(); return
        }
      }
      const commit = vi.spyOn(operations, 'commitOperationEffect')
      if (['raw-recovery', 'ask-resume', 'deleted-asset', 'current-deny'].includes(scenario)) commit.mockRejectedValueOnce(Error('projection interrupted'))
      if (scenario === 'blob-recovery') vi.spyOn(operations, 'recordProviderResult').mockRejectedValueOnce(Error('result DB reply lost'))
      if (scenario === 'asset-recovery') vi.spyOn(coverData, 'createCoverAssetsInTransaction').mockRejectedValueOnce(Error('assets not committed'))
      if (scenario === 'receipt-recovery') vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(Error('receipt committed'))
      if (scenario === 'debit-rollback' || scenario === 'amended-before-debit') vi.spyOn(operations, 'markProviderDispatchedInTransaction').mockRejectedValueOnce(Error('dispatch TX rolled back'))
      if (scenario === 'dispatch-crash' || retryScenario || scenario === 'yunshu-legacy-binding') {
        const originalLease = leases.withManuscriptRunLease
        vi.spyOn(leases, 'withManuscriptRunLease').mockImplementationOnce(async (token, work) => {
          await originalLease(token, work) // Real committed debit+marker, no HTTP.
          throw Error('process died after dispatch commit')
        })
      }
      const lateResponse = async () => {
        const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operation: { action: 'cover_generate_image', taskRootId: f.rootId } } })
        const identity = { userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash }
        const saved = await storeImageResponse(identity, 200, (async function* () {
          yield new TextEncoder().encode(JSON.stringify({ data: [{ url: 'https://images.invalid/late.png' }] }))
        })())
        await operations.recordProviderResult({ ...identity, outcome: 'succeeded', result: saved.pointer })
      }
      if (scenario === 'late-during-refund') {
        const reconcile = credits.reconcileCreditRefunds
        vi.spyOn(credits, 'reconcileCreditRefunds').mockImplementationOnce(async input => {
          await lateResponse()
          return reconcile(input)
        })
      }
      if (scenario === 'unknown-refund-recovery') vi.spyOn(credits, 'recordImageRefundIntentInTransaction').mockRejectedValueOnce(Error('refund intent write interrupted'))
      if (scenario === 'adopt-empty-late-refund' || scenario === 'adopt-refund-race') vi.spyOn(credits, 'reconcileCreditRefunds').mockRejectedValueOnce(Error('wallet reconciliation deferred'))
      const interrupted = ['raw-recovery', 'blob-recovery', 'asset-recovery', 'receipt-recovery', 'ask-resume', 'deleted-asset', 'current-deny'].includes(scenario)
      if (interrupted) {
        await expect(step()).rejects.toThrow()
        if (scenario === 'deleted-asset') await prisma.coverAsset.deleteMany({ where: { ownerUserId: f.userId } })
        if (scenario === 'current-deny') await prisma.agentSession.update({ where: { id: f.sessionId }, data: { toolPolicy: { network: 'allow', contentWrite: 'deny', bulkWrite: 'deny' } } })
        lease = await resumeOriginalPause(lease)
        if (scenario === 'deleted-asset' || scenario === 'current-deny') {
          await expect(step()).rejects.toMatchObject({ code: scenario === 'deleted-asset' ? 'RUNTIME_RECONCILIATION_REQUIRED' : 'RUNTIME_EFFECT_NOT_AUTHORIZED' })
          expect(transport).toHaveBeenCalledOnce(); return
        }
      }
      if (scenario === 'amended-before-debit') {
        await expect(step()).rejects.toThrow('dispatch TX rolled back')
        await pauseDurableTask(f.userId, lease.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: lease.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id, refreshRejectedModel: true,
          authorInput: { clientRequestId: randomUUID(), sessionId: f.sessionId, novelId: f.novelId, mode: 'build',
            resumeRunId: lease.runId, prompt: '先只看设计方案' } })
        lease = await claim({ userId: f.userId, runId: resumed.run.id })
        expect(await step()).toMatchObject({ result: { failureCode: 'AUTHOR_INPUT_SUPERSEDED' } })
        expect(transport).not.toHaveBeenCalled()
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: 'cover_generate_image', taskRootId: f.rootId },
          status: 'cancelled', dispatchedAt: null } })).toBe(1)
        return
      }
      if (scenario === 'debit-rollback' || scenario === 'exhausted' || scenario === 'changed-route') {
        await expect(step()).rejects.toThrow()
        expect(transport).not.toHaveBeenCalled()
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId }, dispatchedAt: { not: null } } })).toBe(0)
        return
      }
      if (yunshuPaused) {
        await expect(step()).rejects.toThrow()
        expect(transport).toHaveBeenCalledOnce(); expect(gatewayFetch).not.toHaveBeenCalled()
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(0)
        await pauseDurableTask(lease.userId, lease.runId)
        if (scenario !== 'yunshu-paused-resume') {
          const log = await prisma.aiUsageLog.findFirstOrThrow({ where: { userId: f.userId, action: 'generateCoverImage' } })
          expect(log.billingRetryAt).not.toBeNull()
          const future = new Date(log.billingRetryAt!.getTime() + 1000)
          expect(await reconcileYunshuImageResults(future)).toEqual([scenario === 'yunshu-background-sealed' ? 'sealed' : 'closed'])
          expect(await reconcileYunshuImageResults(future)).toEqual([])
          expect(gatewayFetch).toHaveBeenCalledOnce()
          const current = await prisma.aiUsageLog.findUniqueOrThrow({ where: { id: log.id } })
          expect(current.billingSnapshot).toEqual(log.billingSnapshot)
          expect(current.billingRetryAt).toBeNull()
          expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(0)
          expect(await prisma.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(1)
          if (scenario === 'yunshu-background-missing') await credits.reconcileCreditRefunds({ userId: f.userId, limit: 10 })
          expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(scenario === 'yunshu-background-missing' ? 1 : 0)
        }
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, runId: lease.runId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'cover-resume-worker')
        signal = controller()
        if (scenario === 'yunshu-background-missing') {
          await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
          expect(transport).toHaveBeenCalledOnce(); expect(gatewayFetch).toHaveBeenCalledOnce()
          expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId }, settledAt: { not: null } } })).toBe(1)
          return
        }
      }
      if (scenario === 'yunshu-pending' || scenario === 'yunshu-key-rotation') {
        await expect(step()).rejects.toMatchObject({ code: 'IMAGE_RESULT_UNKNOWN' })
        expect(transport).toHaveBeenCalledOnce(); expect(gatewayFetch).toHaveBeenCalledOnce()
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(0)
        lease = await resumeOriginalPause(lease)
        if (scenario === 'yunshu-key-rotation') route.mockResolvedValue({ ...selectedRuntime, apiKey: 'rotated-fixture-key' })
      }
      if (scenario === 'yunshu-legacy-binding') {
        // Simulate a real old-version admission, not an illegal mutation of
        // its immutable billing snapshot.
        vi.spyOn(yunshuResult, 'yunshuImageRecoveryBinding').mockReturnValueOnce(undefined)
        await expect(step()).rejects.toThrow('process died after dispatch commit')
        await pauseDurableTask(lease.userId, lease.runId)
        expect(await reconcileYunshuImageResults(new Date(Date.now() + 24 * 60 * 60 * 1000))).toEqual([])
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, runId: lease.runId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'cover-resume-worker')
      }
      if (scenario === 'yunshu-old-api' || scenario === 'yunshu-key-rotation' || scenario === 'yunshu-legacy-binding') {
        await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        expect(transport).toHaveBeenCalledTimes(scenario === 'yunshu-legacy-binding' ? 0 : 1)
        expect(gatewayFetch).toHaveBeenCalledTimes(scenario === 'yunshu-legacy-binding' ? 0 : 1)
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId }, settledAt: { not: null } } })).toBe(1)
        expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(0)
        return
      }
      if (retryScenario) {
        await expect(step()).rejects.toThrow('process died after dispatch commit')
        lease = await resumeOriginalPause(lease, authorRetryScenario)
        await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        // The original physical dispatch remains unknown and is refunded;
        // only the explicit author retry can authorize one new physical call.
        expect(transport).not.toHaveBeenCalled()
        const original = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operation: { action: 'cover_generate_image', taskRootId: f.rootId } } })
        expect(await prisma.$transaction(tx => readRefundedCoverNoResult(tx, original.id))).not.toBeNull()
        await expect(step()).resolves.toMatchObject({ kind: 'tool', result: authorRetryScenario
          ? { display: { kind: 'coverImages' } } : { outcome: 'failed', failureCode: 'COVER_GENERATION_NOT_AUTHORIZED' } })
        await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'COVER_GENERATION_NOT_AUTHORIZED' } })
        expect(transport).toHaveBeenCalledTimes(authorRetryScenario ? 1 : 0)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'refund' }) })).toBe(freeScenario ? 0 : 1)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'usage', deltaMilli: freeScenario ? 0 : -6000 }) })).toBe(authorRetryScenario ? 2 : 1)
        expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(authorRetryScenario ? 2 : 0)
        return
      }
      if (['unknown', 'dispatch-crash', 'unknown-refund-recovery', 'late-during-refund', 'late-after-refund'].includes(scenario)) {
        if (scenario === 'dispatch-crash' || scenario === 'unknown-refund-recovery') {
          await expect(step()).rejects.toThrow()
          expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(0)
          lease = await resumeOriginalPause(lease)
        }
        await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        if (scenario === 'late-after-refund') await lateResponse()
        const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operation: { action: 'cover_generate_image', taskRootId: f.rootId } } })
        expect(await prisma.$transaction(tx => readRefundedCoverNoResult(tx, attempt.id))).not.toBeNull()
        if (scenario === 'late-during-refund' || scenario === 'late-after-refund') expect(attempt).toMatchObject({ status: 'succeeded', resultHash: expect.any(String) })
        expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(1n)
        expect(await prisma.agentProviderUsageReceipt.count({ where: { attemptId: attempt.id } })).toBe(0)
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId }, settledAt: { not: null } } })).toBe(1)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'refund', deltaMilli: 6000 }) })).toBe(1)
        expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(0)
        expect((await loadExecutionState(f.userId, lease.runId)).frame.state.phase).toBe('idle')
        expect(transport).toHaveBeenCalledTimes(scenario === 'dispatch-crash' ? 0 : 1); return
      }
      if (scenario === 'cancel-after-response') {
        await expect(step()).rejects.toThrow()
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId }, status: 'succeeded' } })).toBe(1)
        expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(0)
        expect(transport).toHaveBeenCalledOnce(); return
      }
      if (scenario === 'embedded-legacy') {
        await expect(step()).rejects.toMatchObject({ code: 'COVER_STORAGE_PENDING' })
        const binding = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'cover.assets.persisted' } })
        expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId, imageUrl: { startsWith: 'https://' } } })).toBe(2)
        legacyParse = false
        lease = await resumeOriginalPause(lease)
        await expect(step()).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'coverImages' } } })
        expect(await prisma.agentExecutionOutbox.findUnique({ where: { id: binding.id } })).toMatchObject({ payload: binding.payload })
        expect(transport).toHaveBeenCalledOnce()
        expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId, imageUrl: { startsWith: '/api/uploads/novel-covers/' } } })).toBe(2)
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(0)
        return
      }
      if (scenario === 'storage-recovery') {
        await expect(step()).rejects.toMatchObject({ code: 'COVER_STORAGE_PENDING' })
        expect(transport).toHaveBeenCalledOnce()
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(0)
        lease = await resumeOriginalPause(lease)
      }
      const previousEnv = env.appEnv
      if (scenario === 'legacy-stable-cover') {
        expect(f.spec.scope.agentReviewReadback).toBeUndefined()
        env.appEnv = 'production'
      }
      const result = await step().finally(() => { env.appEnv = previousEnv })
      if (scenario === 'legacy-stable-cover') {
        const parent = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'cover_generate' } })
        expect(parent.inputSnapshot).toMatchObject({ input: { work: { count: 2 } } })
        expect(parent.inputSnapshot).not.toHaveProperty('input.coverConsentSource')
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'cover.consent.consumed' } })).toBe(0)
      }
      if (scenario === 'receipt-recovery') expect(result).toMatchObject({ kind: 'recovered' })
      else expect(result).toMatchObject({ kind: 'tool', result: ['empty', 'rejected', 'storage-pending', 'source-missing', 'adopt-empty-late-refund', 'adopt-refund-race'].includes(scenario) ? { outcome: 'failed' } : { display: { kind: 'coverImages' } } })
      expect(transport).toHaveBeenCalledOnce()
      if (scenario === 'yunshu-header-loss' || scenario === 'yunshu-pending' || scenario === 'yunshu-paused-resume' || scenario === 'yunshu-background-sealed') {
        const attemptId = transport.mock.calls[0][3]
        expect(gatewayFetch).toHaveBeenCalledTimes(scenario === 'yunshu-pending' ? 2 : 1)
        for (const call of gatewayFetch.mock.calls) expect(call).toEqual(['https://yunshu.chevolink.com/v1/images/results/' + attemptId,
          expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer isolated-cover-fake', Accept: 'application/json' } })])
        expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(0)
      }
      expect((await loadExecutionState(f.userId, lease.runId)).frame.state.phase).toBe('idle')
      expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(0n)
      const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } }, include: { usageReceipt: true } })
      expect(attempt.usageReceipt).toMatchObject({ source: 'fixed_unit', promptTokens: null, completionTokens: null, settlementStatus: 'fixed_unit' })
      expect(await prisma.$transaction(tx => readCoverUnit(tx, attempt.id))).not.toBeNull()
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, kind: 'usage', deltaMilli: -6000 }) })).toBe(1)
      const bill = await getTaskCreditUsage(f.userId, lease.runId)
      expect(bill.charged).toBe(6)
      expect(bill.unresolvedProviderAttempts).toBe(0)
      const noImages = ['empty', 'rejected', 'adopt-empty-late-refund', 'adopt-refund-race'].includes(scenario)
      expect(await prisma.coverAsset.count({ where: { ownerUserId: f.userId } })).toBe(noImages ? 0 : scenario === 'partial' || scenario === 'storage-pending' ? 1 : 2)
      expect(await prisma.creditRefundIntent.count({ where: { originalEntry: { userId: f.userId } } })).toBe(noImages || scenario === 'source-missing' ? 1 : 0)
      if (scenario === 'source-missing') {
        const refund = await prisma.creditRefundIntent.findFirstOrThrow({ where: { originalEntry: { userId: f.userId } } })
        expect(refund.evidence).toEqual({ outcome: 'source_missing', deliveredImages: 0 })
        expect(refund.settledAt).not.toBeNull()
      }
      if (scenario === 'partial-source-missing') expect(result).toMatchObject({ result: { display: { kind: 'coverImages', images: [expect.any(Object)] } } })
      expect((await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).coverAssetId).toBeNull()
      if (scenario === 'success') {
        const parent = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'cover_generate' } })
        const envelope = JSON.parse(JSON.stringify(parent.inputSnapshot))
        envelope.input.normalization.sourceSnapshotHash = 'b'.repeat(64)
        const forged = runtimeJson(envelope)
        await expect(prisma.$transaction(tx => readToolOperationSource(tx, { ...parent, inputSnapshot: forged.value, inputHash: forged.hash }))).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        const rollback = Error('synthetic corruption rolled back')
        await expect(prisma.$transaction(async tx => {
          const counts = { source: 'fixed_unit', promptTokens: 0, completionTokens: 0, cacheHitTokens: null, cacheMissTokens: null }
          await tx.agentProviderUsageReceipt.update({ where: { attemptId: attempt.id }, data: { ...counts, observationHash: runtimeJson(counts).hash } })
          expect(await readCoverUnit(tx, attempt.id)).toBeNull()
          expect((await readTaskBudgetInTransaction(tx, f.rootId)).unresolvedAttempts).toBe(1n)
          throw rollback
        })).rejects.toBe(rollback)
        expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(0n)
        for (const corruption of ['log-key', 'log-action'] as const) {
          await expect(prisma.$transaction(async tx => {
            const child = await tx.agentOperation.findUniqueOrThrow({ where: { id: attempt.operationId } })
            const snapshot = JSON.parse(JSON.stringify(child.inputSnapshot))
            if (corruption === 'log-key') {
              snapshot.input.usageLogId = 'other-owner-or-operation-log'
              const changed = runtimeJson(snapshot)
              await tx.agentOperation.update({ where: { id: child.id }, data: { inputSnapshot: changed.value, inputHash: changed.hash } })
            } else await tx.aiUsageLog.update({ where: { id: snapshot.input.usageLogId }, data: { action: 'unrelated-image-operation' } })
            expect(await readCoverAdmission(tx, attempt.id)).toBeNull()
            expect((await readTaskBudgetInTransaction(tx, f.rootId)).unresolvedAttempts).toBe(1n)
            throw rollback
          })).rejects.toBe(rollback)
        }
      }
      if (scenario === 'adopt-cover' || scenario === 'adopt-empty-late-refund' || scenario === 'rejected' || scenario === 'adopt-refund-race') {
        // Internal accounting contract under an isolated goal. Public human
        // activation/consent remains covered by agent-goal-activation tests.
        const goal = await prisma.agentGoal.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, executionOptions: {},
          revisions: { create: { revision: 1, objective: '采用原封面任务', request: {}, authorityHash: 'a'.repeat(64), sourceActionId: 'fixture-author-adoption' } },
          budget: { create: { tokenLimit: 1000000n, platformTokenCap: 1000000n, activeTimeLimitMs: 1000000n, platformTimeCapMs: 1000000n } } } })
        const log = await prisma.aiUsageLog.findFirstOrThrow({ where: { userId: f.userId, action: 'generateCoverImage' } })
        const adopt = () => runtimeTransaction(async tx => {
          await lockOwnedGoal(tx, f.userId, f.sessionId, goal.id)
          return adoptCoverGoalAccounting(tx, goal.id, log)
        })
        if (scenario === 'adopt-refund-race') {
          const [adopted] = await Promise.all([adopt(), credits.reconcileCreditRefunds({ userId: f.userId, limit: 10 })])
          expect(adopted).toEqual({ mirror: true, seeded: true })
        } else expect(await adopt()).toEqual({ mirror: true, seeded: true })
        expect(await adopt()).toEqual({ mirror: true, seeded: false })
        expect((await prisma.agentGoalBudget.findUniqueOrThrow({ where: { goalId: goal.id } })).creditsUsedMicros).toBe(scenario === 'rejected' || scenario === 'adopt-refund-race' ? 0n : 6000000n)
        expect(await prisma.agentGoalUsage.count({ where: { goalId: goal.id } })).toBe(1)
        expect(await prisma.agentGoalUsage.count({ where: { goalId: goal.id, sourceKey: { startsWith: 'legacy:' } } })).toBe(0)
        if (scenario === 'adopt-empty-late-refund') {
          await credits.reconcileCreditRefunds({ userId: f.userId, limit: 10 })
          expect((await prisma.agentGoalBudget.findUniqueOrThrow({ where: { goalId: goal.id } })).creditsUsedMicros).toBe(0n)
          expect((await getTaskCreditUsage(f.userId, lease.runId)).refunded).toBe(6)
        }
        expect(transport).toHaveBeenCalledOnce()
      }
    } finally {
      vi.unstubAllEnvs()
      await rm(directory, { recursive: true, force: true })
    }
  }, undefined, scenario === 'legacy-stable-cover' ? '不用生成封面，先给我提示词。' : '生成封面候选供我选择，不应用。'))
})
