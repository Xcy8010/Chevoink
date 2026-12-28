import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { afterAll, afterEach, expect, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import * as credits from '../../api/lib/credits.js'
import * as prices from '../../api/lib/billing/resolve-token-price.js'
import * as memory from '../../api/lib/agent/story-memory.js'
import { startAgentLoopRunSchema } from '../../shared/contracts/index.js'
import { readHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import { acquireRunLease, renewRunLease } from '../../api/lib/agent/runtime-lease.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import type { ToolResult } from '../../api/lib/agent/tools/types.js'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { initializePersistedLoopRun, startLoopRunLocked } from '../../api/lib/agent/run-service.js'
import { lockNovelActiveScope } from '../../api/lib/data/novel-write-lock.js'
import { admitAuthorDraft, orderBinding } from '../../api/lib/ink-assistant/author-queue.js'
import { outstanding, queuePayload, studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import type { Delivery, RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { isTestDatabaseRequired } from './database-availability.js'
import { verifyTestDatabase } from './database-preflight.js'
import { saveExecutionState } from './native-tool-test-state.js'

// The test owns the worker clock. A real queued request must never dispatch a
// background model call while its tool results are being checked.
vi.mock('../../api/lib/agent/runtime-bootstrap.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/runtime-bootstrap.js')>(),
  dispatchFreshDurableRun: vi.fn(async () => {}),
}))
vi.mock('../../api/lib/agent/loop.js', () => ({ executeAgentRun: vi.fn(async () => {}) }))

export const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(async () => { await prisma.$disconnect() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

// The real execution journal needs transactions on multiple connections.
// Use only a new synthetic owner, and sweep that exact owner in finally, as
// in agent-durable-runtime-fixture. Never run a global queue or job consumer.
export async function withWriter(test: (owner: string) => Promise<void>) {
  const { id: owner } = await prisma.user.create({ data: {
    id: randomUUID(), nickname: '墨水试印', passwordHash: 'synthetic-only', phoneVerifiedAt: new Date(),
  } })
  try {
    const window = credits.getCreditWindow()
    await prisma.creditAccount.create({ data: { userId: owner, dailyAllowanceMilli: 100000,
      periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    // Isolate the platform model directory and its eligibility check. Keep
    // actual task permissions, leases, journal, settlements and tool effects.
    vi.spyOn(credits, 'assertCreditAccess').mockImplementation(async (userId, tier) => {
      expect([userId, tier]).toEqual([owner, 'speed'])
    })
    vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({
      tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
      baseUrl: 'https://provider.invalid/v1', apiKey: 'synthetic-only', reasoningEffort: 'high',
      reasoningEfforts: ['none', 'low', 'high'], reasoningParameterMode: 'native',
      thinkingEnabled: false, visionEnabled: false, contextWindowTokens: null,
    })
    vi.spyOn(prices, 'resolveDurableTokenPrice').mockResolvedValue({
      version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000, rateCardId: 'ink-fixture',
      rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 },
    })
    vi.spyOn(memory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    const network = vi.fn(async () => { throw new Error('Unexpected outbound request in an isolated writing test') })
    vi.stubGlobal('fetch', network)
    await test(owner)
    expect(network).not.toHaveBeenCalled()
  } finally {
    await prisma.$transaction(async tx => {
      const books = await tx.novel.findMany({ where: { authorId: owner }, select: { id: true }, orderBy: { id: 'asc' } })
      for (const book of books) await lockNovelActiveScope(tx, book.id)
      await tx.memoryExtractionJob.deleteMany({ where: { novel: { authorId: owner } } })
      await tx.agentSkillDefinition.deleteMany({ where: { ownerUserId: owner } })
      await tx.agentSkillInstallation.deleteMany({ where: { userId: owner } })
      await tx.agentArtifact.deleteMany({ where: { run: { userId: owner } } })
      await tx.projectMemoryEntry.deleteMany({ where: { novel: { authorId: owner } } })
      await tx.aiUsageLog.deleteMany({ where: { userId: owner } })
      await tx.agentRun.deleteMany({ where: { userId: owner } })
      await tx.agentSession.deleteMany({ where: { userId: owner } })
      await tx.chapter.deleteMany({ where: { authorId: owner } })
      await tx.novel.deleteMany({ where: { authorId: owner } })
      await tx.user.delete({ where: { id: owner } })
    }, { timeout: 20_000 })
  }
}

export async function manuscript(owner: string, content = '收报机嗒了一声。') {
  const novel = await prisma.novel.create({ data: {
    authorId: owner, title: '雾港来信', slug: randomUUID(), summary: '信号员在港口等船。', chapterCount: 2,
    wordCount: content.length + '灯塔没有回音。'.length,
  } })
  const novelId = novel.id
  const volume = await prisma.volume.create({ data: { novelId, title: '入港', orderIndex: 1 } })
  const chapter = (orderIndex: number, title: string, body: string) => prisma.chapter.create({ data: {
    authorId: owner, novelId, title, content: body, wordCount: body.length,
    volumeId: volume.id, orderIndex, orderInVolume: orderIndex,
  } })
  return { novelId, first: await chapter(1, '收报', content), second: await chapter(2, '夜航', '灯塔没有回音。') }
}

// Intercept only the provider transport, never the review tool, parser or
// settlement path. All recorded sources must be synthetic fixture material.
export function reviewProvider(reply: (system: string, content: string) => object) {
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://provider.invalid/v1/chat/completions')
    const body = JSON.parse(String(init.body))
    expect(body.model).toBe('fixture')
    const content = JSON.stringify(reply(body.messages[0].content, body.messages[1].content))
    const usage = { prompt_tokens: 10, completion_tokens: 9 }
    if (!body.stream) return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage })
    const event = { choices: [{ delta: { content }, finish_reason: 'stop' }], usage }
    return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  vi.stubGlobal('fetch', provider)
  return provider
}

export async function nextOrder(owner: string, novelId: string, prompt: string): Promise<Delivery> {
  const target = await studioBridge(prisma).newTarget(owner, novelId, prompt)
  if (!target) throw new Error('The new writing session must target the owned book')
  return { target, prompt, sender: '小墨', queueId: randomUUID(), mode: 'delegate', protocol: 1, newSession: true }
}

// Only the originating chat turn is a synthetic row. The admissions below
// create ordinary private books, sessions and queue rows in PostgreSQL.
export function admit(owner: string, delivery: Delivery, id: string = randomUUID()) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_turns (owner text, id uuid, data jsonb) ON COMMIT DROP`
    const entry: RecordEntry = { turn: { id, message: delivery.prompt, at: new Date().toISOString(), reply: { text: '' } },
      delivery, phase: 'pending', epoch: 1, version: 1, fingerprint: id, scope: delivery.target.novelId }
    entry.approvedOrder = orderBinding(entry, delivery)
    await tx.$executeRaw`INSERT INTO ink_assistant_turns VALUES (${owner}, ${id}::uuid, ${JSON.stringify(entry)}::jsonb)`
    const db = new Proxy(tx, { get(target, key) {
      if (key === '$transaction') return (fn: (client: Prisma.TransactionClient) => unknown) => fn(tx)
      return Reflect.get(target, key)
    } }) as PrismaClient
    return admitAuthorDraft(db, owner, id, delivery)
  }, { timeout: 20_000 })
}

export async function startWriting(owner: string, delivery: Delivery) {
  const queued = await prisma.agentQueuedRequest.findFirstOrThrow({ where: {
    id: delivery.queueId, userId: owner, sessionId: delivery.target.sessionId, status: 'pending',
  } })
  const input = startAgentLoopRunSchema.parse(queued.payload)
  expect(readHumanAdmission(queued.payload)?.request).toEqual(queuePayload(delivery))
  expect(input).toMatchObject({ clientRequestId: queued.id, prompt: delivery.prompt, novelId: delivery.target.novelId,
    sessionId: delivery.target.sessionId, mode: delivery.execution ?? 'build', agentQuestionProtocol: 2 })
  expect(input.agentWritingProtocol).toBe(delivery.execution ? undefined : 1)
  const { runId } = await startLoopRunLocked(owner, input, {
    queuedRequest: { id: queued.id, revision: queued.revision, independent: true }, humanOrigin: 'http',
  })
  expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: queued.id } }))
    .toMatchObject({ runId, status: 'dispatched', revision: queued.revision + 1 })
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
  expect(run).toMatchObject({ userId: owner, sessionId: input.sessionId, novelId: input.novelId, runtimeProtocolVersion: 1,
    mode: delivery.execution ?? 'act' })
  if (delivery.execution) expect(run.taskSpec).not.toHaveProperty('scope.agentWritingProtocol')
  else expect(run.taskSpec).toMatchObject({ scope: { agentWritingProtocol: 1 } })
  const initial = await initializePersistedLoopRun(owner, runId)
  const lease = await acquireRunLease({ userId: owner, runId, ownerId: 'ink-test-worker', claimId: randomUUID() })
  await prisma.agentRun.update({ where: { id: runId, userId: owner }, data: { status: 'running' } })
  const signal = new AbortController().signal

  // Use the existing synthetic, zero-token native model source. The tool
  // arguments go through the saved model turn, schema validation, current
  // policy, approval, execution, effect receipt and reducer, never tool mocks.
  async function propose(name: string, args: Record<string, unknown>) {
    await renewRunLease(lease)
    const { frame } = await loadExecutionState(owner, runId)
    const id = randomUUID()
    await saveExecutionState(lease, {
      expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state,
        messages: [...frame.state.messages, { role: 'assistant', content: null,
          toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }] },
    })
    return id
  }
  const step = (id?: string) => executeDurableToolStep(lease, signal, id)
  async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await step(await propose(name, args))
    expect(result, name).toMatchObject({ kind: 'tool' })
    if (result.kind !== 'tool') throw new Error('A tool result was required for ' + name)
    if (result.result.outcome === 'failed') throw new Error(name + ' ' + result.result.output)
    return result.result
  }
  async function approval(name: string, args: Record<string, unknown>) {
    const callId = await propose(name, args)
    const pending = await step(callId)
    if (pending.kind !== 'waiting_approval') throw new Error(name + ' must wait for the author')
    const requestId = pending.approvalId
    expect(await outstanding(prisma, runId, lease.taskRootId)).toEqual({ kind: 'approval', key: requestId })
    expect(await step(callId)).toEqual(pending)
    return async (approved: boolean) => {
      await resolveDurableApproval({ userId: owner, runId, requestId, callId, approved, alwaysAllow: false })
      const result = await step(callId)
      expect(result, name).toMatchObject({ kind: 'tool' })
      if (result.kind !== 'tool') throw new Error('Missing approval result for ' + name)
      if (approved) expect(result.result.outcome, result.result.output).not.toBe('failed')
      else expect(result.result.outcome).toBe('failed')
      return result.result
    }
  }
  return { owner, novelId: input.novelId, runId, lease, initial, call, approval, propose, step }
}
