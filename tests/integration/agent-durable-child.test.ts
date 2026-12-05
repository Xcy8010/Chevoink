import { prepareApprovedFixtureTool } from '../support/approved-tool-fixture.js'
import { initializeExecutionState, saveExecutionState, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { randomUUID } from 'node:crypto'
import { setTimeout as contentionTimer } from 'node:timers/promises'
import { Prisma } from '@prisma/client'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import * as runtimeCommon from '../../api/lib/agent/runtime-common.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { initializeDurableTask, attachRunToDurableTask } from '../../api/lib/agent/runtime-identity.js'
import { acquireDeviceRunLease, acquireRunLease, withRunLease, releaseRunLease, type RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { prepareToolCursorOperation } from '../../api/lib/agent/runtime-tool-cursor.js'
import { subAgentRunTool } from '../../api/lib/agent/tools/subagent-tools.js'
import { taskSpawnTool } from '../../api/lib/agent/tools/task-orchestration-tools.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { toOpenAIParameters } from '../../api/lib/agent/tool-schema.js'
import { admitChildExecution, MAIN_RUN_FILTER, intersectChildConfiguration, verifyChildGrant } from '../../api/lib/agent/runtime-child.js'
import { childContext } from '../../api/lib/agent/runtime-child-tools.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { devicePlacement } from '../../api/lib/agent/execution-placement.js'
import { pauseDurableTask, finalizeDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { prepareModelCursorOperation, modelRouteRevision } from '../../api/lib/agent/runtime-model-cursor.js'
import { prepareProviderAttempt, markProviderDispatched, recordProviderUsage, recordProviderResult, recordToolFailure } from '../../api/lib/agent/runtime-operations.js'
import { settleProviderOperation } from '../../api/lib/agent/runtime-settlement.js'
import { registerActiveRun, deregisterActiveRun, getActiveRunIdBySession, hasActiveRunInSession, stopActiveRunsInSession } from '../../api/lib/agent/active-runs.js'
import { reduceExecutionReceipt } from '../../api/lib/agent/runtime-reducer.js'
import { publishDurableEvents, loadDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { parentContentionGate } from '../../api/lib/agent/runtime-parent-contention.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { chapterWriteTool, chapterEditRangeTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { qualityAnalyzeTool } from '../../api/lib/agent/tools/humanity-quality-tools.js'
import { continuityValidateTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { enableAgentWritingScope, bindAgentWritingScope } from '../../api/lib/agent/agent-writing-scope.js'
import { withHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import { agentWritingScopeInputSchema } from '../../shared/contracts/agent-writing-scope.js'
import { collectDurableCompletionEvidence } from '../../api/lib/agent/runtime-completion-evidence.js'
import { effectiveWritingTaskSpec, readCompletedWritingPresentation } from '../../api/lib/agent/writing-scope.js'
import { requiresManuscriptDelivery } from '../../api/lib/agent/task-spec.js'

vi.mock('node:timers/promises', async importOriginal => {
  const timers = await importOriginal<typeof import('node:timers/promises')>()
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) }
})

const available = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
afterAll(async () => { await prisma.$disconnect() })
afterEach(async () => {
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  const timers = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')
  vi.mocked(contentionTimer).mockReset().mockImplementation(timers.setTimeout)
})
const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
const price = { version: 'credits-v1-exact' as const, modelTier: 'speed' as const, multiplierBps: 10000 }

async function fixture(work: (f: Awaited<ReturnType<typeof prepareFixture>>) => Promise<void>, spawned = false, budget = 5000, target?: 'finite' | 'selection' | 'model', outputLimit = 100, device = false) {
  const user = await prisma.user.create({ data: { nickname: 'durable-child-fixture', passwordHash: 'test-only-unusable' } })
  try { await work(await prepareFixture(user.id, spawned, budget, target, outputLimit, device)) }
  finally {
    await prisma.agentChildExecutionGrant.deleteMany({ where: { childRun: { userId: user.id } } })
    await prisma.agentArtifact.deleteMany({ where: { run: { userId: user.id } } })
    await prisma.agentRun.deleteMany({ where: { userId: user.id } })
    await prisma.agentSession.deleteMany({ where: { userId: user.id } })
    await prisma.chapter.deleteMany({ where: { authorId: user.id } })
    await prisma.volume.deleteMany({ where: { novel: { authorId: user.id } } })
    await prisma.novel.deleteMany({ where: { authorId: user.id } })
    await prisma.user.delete({ where: { id: user.id } })
  }
}

async function prepareFixture(userId: string, spawned: boolean, tokenBudget: number, target?: 'finite' | 'selection' | 'model', outputLimit = 100, device = false) {
  const novel = await prisma.novel.create({ data: { authorId: userId, title: '子任务测试', slug: randomUUID(), summary: '' } })
  const session = await prisma.agentSession.create({ data: { userId, novelId: novel.id, title: '父任务', toolPolicy: { network: 'allow', contentWrite: 'allow' } } })
  const runId = randomUUID()
  const definition = await prisma.agentSubtask.create({ data: { userId, novelId: novel.id, name: '研究', role: 'research', prompt: '只读审阅',
    triggerCondition: '需要报告', enabled: true, tokenBudget: 16000, status: 'ready' } })
  const chapters = target ? await (async () => {
    const volume = await prisma.volume.create({ data: { novelId: novel.id, title: '测试卷', orderIndex: 1 } })
    return Promise.all([1, 2].map(order => prisma.chapter.create({ data: { authorId: userId, novelId: novel.id, volumeId: volume.id,
      title: `第${order}章`, content: '前缀选区后缀', orderIndex: order, orderInVolume: order, wordCount: 6 } })))
  })() : []
  const prompt = target === 'model' ? '去处理第二章的对白并保存。' : target === 'finite' ? '修改本章并汇报' : '只读审阅并汇报'
  let spec = { ...buildTaskSpec({ runId, novelId: novel.id, ...(target ? { chapterId: chapters[0].id } : {}), prompt }), intent: target === 'finite' ? 'revise' as const : 'review' as const, postconditions: [],
    ...(target ? { scope: { novelId: novel.id, chapterIds: [chapters[0].id], ...(target === 'selection' ? { selection: { chapterId: chapters[0].id, text: '选区', start: 2, end: 4 } } : {}) } } : {}),
    expectedOutputs: [{ kind: 'validation_report' as const, required: true, description: '报告' }] }
  if (target === 'model') spec = enableAgentWritingScope(spec) as typeof spec
  await prisma.agentRun.create({ data: { id: runId, userId, novelId: novel.id, sessionId: session.id, mode: 'review', status: 'queued',
    ...(target === 'model' ? { chapterId: chapters[0].id, startRequest: withHumanAdmission({ novelId: novel.id, sessionId: session.id, chapterId: chapters[0].id, prompt, mode: 'build' }) } : {}),
    engine: 'loop', action: 'workspaceAgent', agentType: 'writingOrchestrator', taskSpec: JSON.parse(JSON.stringify(spec)) } })
  const message = await prisma.agentMessage.create({ data: { runId, sessionId: session.id, role: 'user', parts: [{ type: 'text', text: prompt }] } })
  const root = await initializeDurableTask({ userId, runId, sourceMessageId: message.id, tokenBudget })
  const devices = device ? await Promise.all([randomUUID(), randomUUID()].map(async deviceId => {
    const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenVersion: true } })
    await prisma.accountDeviceSession.create({ data: { id: deviceId, userId, tokenVersion, deviceName: 'Synthetic child device', lastActiveAt: new Date(), expiresAt: new Date(Date.now() + 3600_000) } })
    return { userId, deviceId, tokenVersion }
  })) : []
  if (device) await prisma.agentTaskRoot.update({ where: { id: root.id }, data: devicePlacement })
  const lease = devices[0] ? await acquireDeviceRunLease(devices[0], { runId, claimId: randomUUID() })
    : await acquireRunLease({ userId, runId, ownerId: 'parent-worker', claimId: randomUUID() })
  if (target === 'model') await prisma.$transaction(tx => bindAgentWritingScope(tx, { userId, novelId: novel.id, sessionId: session.id, runId, chapterId: chapters[0].id,
    mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', callId: 'bind-parent', emit: () => {}, signal: new AbortController().signal },
  agentWritingScopeInputSchema.parse({ intent: 'revise', targets: [{ chapterId: chapters[1].id }], requiredChecks: [] })))
  const tool = spawned ? taskSpawnTool : subAgentRunTool
  const args = spawned ? { tasks: [{ title: '窗口一', brief: '读取作品的现有设定并给出完整的只读审阅报告。' }, { title: '窗口二', brief: '读取作品的现有设定并给出第二份只读审阅报告。' }], mode: 'review', inherit: 'brief' }
    : { subagentId: definition.id, task: '报告' }
  const tools = target ? [tool, chapterReadTool, chapterWriteTool, chapterEditRangeTool, qualityAnalyzeTool, continuityValidateTool] : [tool, chapterReadTool]
  const configuration = { version: 1 as const, mode: target ? 'build' as const : 'review' as const, agentType: 'orchestrator', creativeFreedom: 'balanced' as const, qualityMode: 'premium' as const,
    model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: route.reasoningEffort,
      routeRevision: modelRouteRevision(route), maxOutputTokens: outputLimit },
    tools: tools.map(item => ({ type: 'function' as const, function: { name: item.name, description: item.description, parameters: toOpenAIParameters(item.parameters) } })),
    toolAuthority: tools.map(item => ({ name: item.name, permission: 'allow' as const, alwaysConfirm: false, dangerous: false })),
    protectedChapterIds: [], pinnedSkillVersions: [] }
  const initial = await initializeExecutionState(lease, { configuration, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0,
    phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '原始已授权上下文，必须保留' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'delegate', name: tool.name, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
  const prepared = await prepareApprovedFixtureTool(lease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash }, {
    key: `exec:${initial.frame.state.nextOperationSequence}`, action: tool.name, callId: 'delegate', targetId: root.id, effectDomain: 'read', effectiveArgs: args,
    normalize: value => tool.parameters.parse(value), operationInput: { callId: 'delegate', args } })
  const input = { parentOperationId: prepared.operation.id, childIndex: 0, kind: spawned ? 'spawned' as const : 'inline' as const, role: 'research' as const,
    ...(spawned ? {} : { definitionId: definition.id }),
    name: '研究', prompt: '报告', spec: { ...spec, id: randomUUID(), runId: undefined }, configuration, price,
    tokenCeiling: 1000, turnCeiling: 3, roleTools: ['chapter_read'], messages: childContext(initial.frame.state.messages, '报告', '只做已授权的只读研究') }
  return { userId, runId, rootId: root.id, sessionId: session.id, novelId: novel.id, lease, input, initial, prepared, chapters, devices }
}

async function provider(f: Awaited<ReturnType<typeof prepareFixture>>, lease: RunLeaseToken) {
  const state = await loadExecutionState(f.userId, lease.runId)
  const request = { body: { model: 'fixture', messages: [{ role: 'user', content: '报告' }], max_tokens: 100 } }
  const prepared = await prepareModelCursorOperation(lease, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash }, { key: `exec:${state.frame.state.nextOperationSequence}`, action: 'workspaceAgent', request, price })
  const attempt = await prepareProviderAttempt(lease, { operationId: prepared.operation.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request })
  await markProviderDispatched(lease, attempt.id)
  return { ...prepared, attempt, identity: { userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash } }
}

async function knownProvider(f: Awaited<ReturnType<typeof prepareFixture>>, lease: RunLeaseToken) {
  const call = await provider(f, lease)
  await recordProviderUsage({ ...call.identity, revision: 1, usage: { source: 'reported', promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 } })
  await recordProviderResult({ ...call.identity, outcome: 'succeeded', result: { content: '原始已确认交付', reasoning: '', toolCalls: [], finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, promptCacheHitTokens: 0, promptCacheMissTokens: 10 } } })
  expect((await settleProviderOperation({ ...call.identity, lease })).status).toBe('settled')
  return call
}

describe.runIf(available)('canonical durable child grants', () => {
  it('inherits cloud placement from the admitted parent root', () => fixture(async f => {
    const placement = { executionLocation: 'cloud', placementProtocolVersion: 1 }
    await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: placement })
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await prisma.agentRun.findUniqueOrThrow({ where: { id: grant.childRunId }, include: { taskRoot: true } })
    expect(child.taskRoot).toMatchObject(placement)
  }))

  it('keeps the device placement for an inline child and fences it immediately when the parent device is revoked', () => fixture(async f => {
    const [parentDevice, childDevice] = f.devices
    const grant = await admitChildExecution(f.lease, f.input)
    const childRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: grant.childRunId }, include: { taskRoot: true } })
    expect(childRun.taskRoot).toMatchObject(devicePlacement)
    await expect(acquireRunLease({ userId: f.userId, runId: childRun.id, ownerId: 'cloud-child', claimId: randomUUID() }))
      .rejects.toMatchObject({ code: 'RUNTIME_EXECUTION_LOCATION_MISMATCH' })
    const child = await acquireDeviceRunLease(childDevice, { runId: childRun.id, claimId: randomUUID() })
    const { activatePersistedDeviceRun } = await import('../../api/lib/agent/run-service.js')
    await activatePersistedDeviceRun(child)
    expect(await prisma.agentChildExecutionGrant.findUnique({ where: { id: grant.id } })).toMatchObject({ status: 'running' })
    await expect(withRunLease(child, async () => 'allowed')).resolves.toBe('allowed')
    await prisma.accountDeviceSession.update({ where: { id: parentDevice.deviceId }, data: { revokedAt: new Date() } })
    await expect(withRunLease(child, async () => 'revoked')).rejects.toMatchObject({ code: 'RUNTIME_PARENT_LEASE_LOST' })
  }, false, 5000, undefined, 100, true))

  it('lets an inline review report finish while the bound parent still owes its manuscript delivery', () => fixture(async f => {
    const grant = await admitChildExecution(f.lease, { ...f.input, spec: { ...f.input.spec, intent: 'review', goals: ['报告'],
      expectedOutputs: [{ kind: 'validation_report', required: true, description: '报告' }], postconditions: [] } })
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'review-child', claimId: randomUUID() })
    const state = await loadExecutionState(f.userId, child.runId)
    const effective = await prisma.$transaction(tx => effectiveWritingTaskSpec(tx, { userId: f.userId, novelId: f.novelId, runId: child.runId },
      verifyChildGrant(grant).taskSpec))
    expect(effective.intent).toBe('review')
    expect(requiresManuscriptDelivery(effective)).toBe(false)
    const frame = await saveExecutionState(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
      snapshot: { ...state.frame.state, messages: [...state.frame.state.messages, { role: 'assistant', content: '已读取原请求，审阅意见作为报告交给主Agent。' }] } })
    const evidence = await collectDurableCompletionEvidence(child, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
    expect(evidence.snapshot).toMatchObject({ blockers: [], obligations: { expectedOutputs: [{ kind: 'validation_report' }] } })
    expect(await prisma.$transaction(tx => readCompletedWritingPresentation(tx, { userId: f.userId, novelId: f.novelId, runId: f.runId }))).toBeNull()
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, runId: child.runId } })).toBe(0)
  }, false, 5000, 'model'))
  it.each([false, true])('uses the main Agent parent binding instead of its editor chapter context, targetAllowed=%s', allowed => fixture(async f => {
    const grant = await admitChildExecution(f.lease, { ...f.input, roleTools: '*' })
    const before = grant.snapshotHash
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'bound-child', claimId: randomUUID() })
    const chapterId = f.chapters[allowed ? 1 : 0].id
    let state = await loadExecutionState(f.userId, child.runId)
    await saveExecutionState(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
      snapshot: { ...state.frame.state, messages: [...state.frame.state.messages, { role: 'assistant', content: null,
        toolCalls: [{ id: 'read-bound', name: 'chapter_read', arguments: JSON.stringify({ chapterId }) }] }] } })
    await executeDurableToolStep(child, new AbortController().signal)
    state = await loadExecutionState(f.userId, child.runId)
    const args = chapterWriteTool.parameters.parse({ chapterId, content: '只核验准入，不执行正文写入' })
    const frame = await saveExecutionState(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
      snapshot: { ...state.frame.state, messages: [...state.frame.state.messages, { role: 'assistant', content: null,
        toolCalls: [{ id: 'write-bound', name: 'chapter_write', arguments: JSON.stringify(args) }] }] } })
    const preparing = prepareToolCursorOperation(child, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, {
      key: `exec:${frame.state.nextOperationSequence}`, action: 'chapter_write', callId: 'write-bound', targetId: chapterId,
      effectDomain: 'chapter', effectiveArgs: args, normalize: raw => chapterWriteTool.parameters.parse(raw), operationInput: { callId: 'write-bound', args } })
    if (allowed) expect((await preparing).operation.status).toBe('prepared')
    else await expect(preparing).rejects.toMatchObject({ code: 'RUNTIME_CHILD_TARGET_NOT_AUTHORIZED' })
    expect((await prisma.agentChildExecutionGrant.findUniqueOrThrow({ where: { id: grant.id } })).snapshotHash).toBe(before)
    expect(await prisma.chapter.findMany({ where: { novelId: f.novelId }, orderBy: { orderIndex: 'asc' } })).toEqual(f.chapters)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, runId: child.runId } })).toBe(0)
  }, false, 5000, 'model'))
  it.each(['current', 'legacy-empty', 'legacy-other'] as const)('atomically reduces and replays %s frames without HTTP or debit', async projection => fixture(async f => {
    const fetcher = vi.fn(() => { throw new Error('receipt reduction cannot dispatch HTTP') })
    vi.stubGlobal('fetch', fetcher)
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'atomic-child', claimId: randomUUID() })
    const call = await knownProvider(f, child)
    const debitCount = await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })
    const cursor = { expectedRevision: call.pending.revision, expectedHash: call.pending.snapshotHash, operationId: call.operation.id }
    if (projection !== 'current') await saveExecutionState(child, { expectedRevision: cursor.expectedRevision, expectedHash: cursor.expectedHash,
      snapshot: { ...call.pending.state, phase: 'idle', pendingOperationId: null, messages: [...call.pending.state.messages,
        { role: 'assistant', content: projection === 'legacy-empty' ? '原始已确认交付' : '不属于该回执的其他内容' }] } })
    if (projection === 'legacy-other') {
      await expect(reduceExecutionReceipt(child, cursor)).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(debitCount)
      expect(fetcher).not.toHaveBeenCalled()
      return
    }
    const transactions = vi.spyOn(runtimeCommon, 'runtimeTransaction')
    const saved = await reduceExecutionReceipt(child, cursor)
    expect(transactions).toHaveBeenCalledTimes(1)
    expect(saved.state.messages.at(-1)).toEqual({ role: 'assistant', content: '原始已确认交付', ...(projection === 'current' ? { reasoning: '' } : {}) })
    expect(saved.state.phase).toBe('idle')
    const replay = await reduceExecutionReceipt(child, cursor)
    expect(transactions).toHaveBeenCalledTimes(2)
    expect(replay).toEqual(saved)
    transactions.mockRestore()
    expect(await prisma.agentExecutionFrame.count({ where: { taskRootId: child.taskRootId } })).toBe(3)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, operationId: call.operation.id } })).toBe(1)
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(debitCount)
    expect(fetcher).not.toHaveBeenCalled()
  }))

  it.each(['receipt', 'outbox', 'revoked parent'] as const)('denies child receipt reduction with %s damage without appending or charging', async kind => fixture(async f => {
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'denied-reducer', claimId: randomUUID() })
    const call = await knownProvider(f, child)
    const debitCount = await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })
    const result = await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: call.attempt.id } })
    if (kind === 'receipt') await prisma.agentProviderAttempt.update({ where: { id: result.id }, data: { resultHash: 'f'.repeat(64) } })
    else if (kind === 'outbox') await prisma.agentExecutionOutbox.deleteMany({ where: { eventKey: `result:${result.id}:${result.resultHash}` } })
    else await pauseDurableTask(f.userId, f.runId)
    await expect(reduceExecutionReceipt(child, { expectedRevision: call.pending.revision, expectedHash: call.pending.snapshotHash, operationId: call.operation.id }))
      .rejects.toMatchObject({ code: kind === 'revoked parent' ? 'RUNTIME_NOT_ACTIVE' : 'RUNTIME_RECEIPT_INVALID' })
    expect((await loadExecutionState(f.userId, child.runId)).frame.snapshotHash).toBe(call.pending.snapshotHash)
    expect(await prisma.agentExecutionFrame.count({ where: { taskRootId: child.taskRootId } })).toBe(2)
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(debitCount)
  }))

  it('retains separate receipt-read and state-write transactions for a main run', async () => fixture(async f => {
    await recordToolFailure(f.lease, { operationId: f.prepared.operation.id, inputHash: f.prepared.operation.inputHash,
      code: 'FIXTURE_NATIVE_REFUSAL', output: '未执行子任务，不代表交付成功。', summary: '已保存拒绝' })
    const transactions = vi.spyOn(runtimeCommon, 'runtimeTransaction')
    const frame = await reduceExecutionReceipt(f.lease, { expectedRevision: f.prepared.pending.revision,
      expectedHash: f.prepared.pending.snapshotHash, operationId: f.prepared.operation.id })
    expect(transactions).toHaveBeenCalledTimes(2)
    expect(frame.state.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining('未执行子任务') })
    transactions.mockRestore()
  }))

  it('queues parent reads and projection with child work while public pause fences effects and retains late evidence', async () => fixture(async f => {
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'queued-child', claimId: randomUUID() })
    const call = await provider(f, child)
    const effect = vi.fn(async () => undefined), parentJoin = vi.fn(async () => undefined)
    const held = await parentContentionGate.acquire({ userId: f.userId, parentRootId: f.rootId }, { deadline: Date.now() + 5000 })
    const deniedEffect = withRunLease(child, effect).catch(error => error)
    const deniedParent = withRunLease(f.lease, parentJoin).catch(error => error)
    const deniedDebit = settleProviderOperation({ ...call.identity, lease: child }).catch(error => error)
    const frameRead = loadExecutionState(f.userId, f.runId)
    const projection = publishDurableEvents(f.userId, f.runId)
    const replayRead = loadDurableEvents(f.userId, f.runId, 0)
    try {
      await vi.waitFor(() => expect(parentContentionGate.size().waiting).toBe(6), { timeout: 2500 })
      // This public control deliberately bypasses the work permit.
      await pauseDurableTask(f.userId, f.runId)
      expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })).epoch).toBeGreaterThan(BigInt(f.lease.epoch))
      expect(effect).not.toHaveBeenCalled()
      expect(parentJoin).not.toHaveBeenCalled()
    } finally { held.release() }
    expect((await deniedEffect).code).toBe('RUNTIME_NOT_ACTIVE')
    expect((await deniedParent).code).toBe('RUNTIME_NOT_ACTIVE')
    expect((await deniedDebit).code).toBe('RUNTIME_NOT_ACTIVE')
    await Promise.all([frameRead, projection, replayRead])
    await recordProviderResult({ ...call.identity, outcome: 'succeeded', result: { content: '暂停后收到的原请求结果' } })
    await recordProviderUsage({ ...call.identity, revision: 1, usage: { source: 'reported', promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 } })
    expect((await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: call.attempt.id } })).resultHash).not.toBeNull()
    expect((await prisma.agentProviderUsageReceipt.findUniqueOrThrow({ where: { attemptId: call.attempt.id } })).settlementStatus).toBe('pending')
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
    expect(effect).not.toHaveBeenCalled()
    expect(parentJoin).not.toHaveBeenCalled()
    expect(parentContentionGate.size()).toEqual({ roots: 0, waiting: 0 })
  }))

  it('rechecks revocation after a child contention wait before invoking another effect callback', async () => fixture(async f => {
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'wait-child', claimId: randomUUID() })
    let entered!: () => void
    let release!: () => void
    const waitReached = new Promise<void>(resolve => { entered = resolve })
    const pauseCommitted = new Promise<void>(resolve => { release = resolve })
    // The runtime invokes this only after the failed transaction rolled back.
    // Hold this one wait until the real cancellation commits; other waits use
    // the actual timer. Elapsed milliseconds cannot prove revocation order.
    vi.mocked(contentionTimer).mockImplementationOnce(async () => {
      entered()
      await pauseCommitted
    })
    let callbacks = 0
    const work = withRunLease(child, async () => {
      callbacks++
      throw new Prisma.PrismaClientKnownRequestError('injected DB-only contention', { code: 'P2034', clientVersion: 'test' })
    })
    // Attach the rejection handler now, while cancellation races the wait.
    const stopped = work.then(() => null, error => error)
    await waitReached
    try { await pauseDurableTask(f.userId, f.runId) }
    finally { release() }
    const error = await stopped
    expect(error).toMatchObject({ status: 409 })
    expect(error.code).not.toBe('P2034')
    expect(callbacks).toBe(1)
    expect(await prisma.agentEffectReceipt.count({ where: { runId: grant.childRunId } })).toBe(0)
  }))

  it('rejects a corrupted child root containing a second run before provider dispatch', async () => fixture(async f => {
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await prisma.agentRun.findUniqueOrThrow({ where: { id: grant.childRunId } })
    await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: child.sessionId, taskRootId: child.taskRootId,
      runtimeProtocolVersion: 1, mode: 'review', status: 'queued', engine: 'loop', action: 'workspaceAgent', agentType: 'writingOrchestrator' } })
    await expect(acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'corrupt-child', claimId: randomUUID() })).rejects.toMatchObject({ code: 'RUNTIME_CHILD_ROOT_CONFLICT' })
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: child.taskRootId! }, dispatchedAt: { not: null } } })).toBe(0)
  }))

  it('revalidates an owned enabled definition at the actual provider dispatch boundary', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'child-worker', claimId: randomUUID() })
      const state = await loadExecutionState(f.userId, child.runId)
      const request = { body: { model: 'fixture', messages: [{ role: 'user', content: '报告' }], max_tokens: 100 } }
      const operation = await prepareModelCursorOperation(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash }, { key: `exec:${state.frame.state.nextOperationSequence}`, action: 'workspaceAgent', request, price })
      const attempt = await prepareProviderAttempt(child, { operationId: operation.operation.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request })
      await prisma.agentSubtask.update({ where: { id: f.input.definitionId! }, data: { enabled: false } })
      await expect(markProviderDispatched(child, attempt.id)).rejects.toMatchObject({ code: 'RUNTIME_CHILD_DEFINITION_REQUIRED' })
      expect(await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({ status: 'prepared', dispatchedAt: null })
    })
  })

  it('reuses duplicate admission and preserves frozen context, config, price and single child FK', async () => {
    await fixture(async f => {
      const grants = await Promise.all([admitChildExecution(f.lease, f.input), admitChildExecution(f.lease, f.input)])
      expect(grants[0].childRunId).toBe(grants[1].childRunId)
      expect(await prisma.agentChildExecutionGrant.count({ where: { parentRootId: f.rootId } })).toBe(1)
      const frozen = verifyChildGrant(grants[0])
      expect(frozen.price).toEqual(price)
      const child = await loadExecutionState(f.userId, grants[0].childRunId)
      expect(child.frame.state.messages[0]).toMatchObject({ content: '原始已授权上下文，必须保留' })
      expect(child.frame.state.messages.at(-1)).toMatchObject({ role: 'user', content: '报告' })
      expect(child.configuration.tools.map(item => item.function.name)).toEqual(['chapter_read'])
      await expect(prisma.agentChildExecutionGrant.update({ where: { id: grants[0].id }, data: { tokenCeiling: 2000 } })).rejects.toThrow(/immutable child execution admission cannot change/)
      expect((await prisma.agentChildExecutionGrant.findUniqueOrThrow({ where: { id: grants[0].id } })).tokenCeiling).toBe(500)
    })
  })

  it('atomically admits distinct children without treating internal storage allowances as a parent cap', async () => {
    await fixture(async f => {
      const results = await Promise.allSettled([admitChildExecution(f.lease, f.input), admitChildExecution(f.lease, { ...f.input, childIndex: 1, spec: { ...f.input.spec, id: randomUUID() } })])
      expect(results.every(result => result.status === 'fulfilled')).toBe(true)
      expect(await prisma.agentChildExecutionGrant.count({ where: { parentRootId: f.rootId } })).toBe(2)
      expect(await readTaskBudget(f.lease)).toMatchObject({ usedTokens: 0n, reservedChildTokens: 1000n, control: { limits: { tokens: null, turns: null, activeTimeMs: null } } })
    }, true, 1500)
  })

  it('rejects forged parent lease, foreign scope and child recursion before creating execution', async () => {
    await fixture(async f => {
      await expect(admitChildExecution({ ...f.lease, epoch: f.lease.epoch + 1n }, f.input)).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
      await expect(admitChildExecution(f.lease, { ...f.input, spec: { ...f.input.spec, scope: { novelId: 'foreign' } } })).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
      expect(await prisma.agentChildExecutionGrant.count({ where: { parentRootId: f.rootId } })).toBe(0)
      const grant = await admitChildExecution(f.lease, f.input)
      const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'child', claimId: randomUUID() })
      await expect(admitChildExecution(child, f.input)).rejects.toMatchObject({ code: 'RUNTIME_CHILD_RECURSION_DENIED' })
      await expect(attachRunToDurableTask({ userId: f.userId, runId: grant.childRunId, taskRootId: child.taskRootId })).rejects.toMatchObject({ code: 'RUNTIME_CHILD_SOURCE_REQUIRED' })
    })
  })

  it('fences writes/dispatch/debit after parent stop while preserving late known usage and result', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'child', claimId: randomUUID() })
      const call = await provider(f, child)
      const paused = await pauseDurableTask(f.userId, f.runId)
      expect(paused.runIds).toContain(grant.childRunId)
      await recordProviderUsage({ ...call.identity, revision: 1, usage: { source: 'reported', promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 } })
      await recordProviderResult({ ...call.identity, outcome: 'succeeded', result: { content: '迟到的真实结果' } })
      await recordProviderUsage({ ...call.identity, revision: 1, usage: { source: 'reported', promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 } })
      await recordProviderResult({ ...call.identity, outcome: 'succeeded', result: { content: '迟到的真实结果' } })
      expect(await prisma.agentExecutionOutbox.count({ where: { operationId: call.operation.id, type: 'provider.result.recorded' } })).toBe(1)
      expect(await prisma.agentExecutionOutbox.count({ where: { operationId: call.operation.id, type: 'provider.usage.recorded' } })).toBe(1)
      const effect = vi.fn(async () => undefined)
      await expect(withRunLease(child, effect)).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
      expect(effect).not.toHaveBeenCalled()
      await expect(settleProviderOperation({ ...call.identity, lease: child })).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
      expect(await settleProviderOperation(call.identity)).toMatchObject({ status: 'pending', reason: 'child_lease_not_confirmed' })
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
      expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: call.attempt.id } })).toMatchObject({ source: 'reported', promptTokens: 10, completionTokens: 5, settlementStatus: 'pending' })
    })
  })

  it('adopts the same grant/run/root after restart and rejects the old child generation', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'old-child', claimId: randomUUID() })
      const call = await provider(f, child)
      await recordProviderResult({ ...call.identity, outcome: 'unknown', result: { reason: 'worker_restart' } })
      await releaseRunLease(f.lease)
      const adoptedParent = await acquireRunLease({ userId: f.userId, runId: f.runId, ownerId: 'new-parent', claimId: randomUUID() })
      const current = await prisma.agentChildExecutionGrant.findUniqueOrThrow({ where: { id: grant.id } })
      expect(current).toMatchObject({ childRunId: grant.childRunId, admissionEpoch: grant.admissionEpoch, generation: adoptedParent.epoch })
      await expect(withRunLease(child, async () => undefined)).rejects.toMatchObject({ code: 'RUNTIME_PARENT_LEASE_LOST' })
      const newChild = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'new-child', claimId: randomUUID() })
      expect(newChild.taskRootId).toBe(child.taskRootId)
      expect(await markProviderDispatched(newChild, call.attempt.id)).toMatchObject({ dispatchGranted: false })
      expect(await readTaskBudget(adoptedParent)).toMatchObject({ reservedChildTokens: 500n, unresolvedAttempts: 1n })
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, operationId: call.operation.id } })).toBe(1)
    })
  })

  it('settles once under both live leases and rolls child tokens into parent without a second debit', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'child', claimId: randomUUID() })
      const call = await provider(f, child)
      await recordProviderUsage({ ...call.identity, revision: 1, usage: { source: 'reported', promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 } })
      await recordProviderResult({ ...call.identity, outcome: 'succeeded', result: { content: '真实报告', reasoning: '', toolCalls: [], finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, promptCacheHitTokens: 0, promptCacheMissTokens: 10 } } })
      const settled = await Promise.all([settleProviderOperation({ ...call.identity, lease: child }), settleProviderOperation({ ...call.identity, lease: child })])
      expect(settled.every(result => result.status === 'settled')).toBe(true)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(1)
      expect(await readTaskBudget(f.lease)).toMatchObject({ usedTokens: 15n, reservedChildTokens: 485n })
      const frame = await reduceExecutionReceipt(child, { expectedRevision: call.pending.revision, expectedHash: call.pending.snapshotHash, operationId: call.operation.id })
      await finalizeDurableTask(child, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
      expect(await readTaskBudget(f.lease)).toMatchObject({ usedTokens: 15n, reservedChildTokens: 0n })
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(1)
    })
  })

  it('reconciles one saved known result only after explicit parent resume and current child adoption', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      const oldChild = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'old-child', claimId: randomUUID() })
      const call = await provider(f, oldChild)
      await pauseDurableTask(f.userId, f.runId)
      await recordProviderUsage({ ...call.identity, revision: 1, usage: { source: 'reported', promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 } })
      await recordProviderResult({ ...call.identity, outcome: 'succeeded', result: { content: '已核实的完整报告', reasoning: '', toolCalls: [], finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, promptCacheHitTokens: 0, promptCacheMissTokens: 10 } } })
      await expect(settleProviderOperation({ ...call.identity, lease: oldChild })).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
      const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
      const parent = await acquireRunLease({ userId: f.userId, runId: resumed.run.id, ownerId: 'reconciler-parent', claimId: randomUUID() })
      const current = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'reconciler-child', claimId: randomUUID() })
      await expect(settleProviderOperation({ ...call.identity, lease: oldChild })).rejects.toMatchObject({ code: 'RUNTIME_PARENT_LEASE_LOST' })
      expect((await Promise.all([settleProviderOperation({ ...call.identity, lease: current }), settleProviderOperation({ ...call.identity, lease: current })])).every(result => result.status === 'settled')).toBe(true)
      const original = await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: call.attempt.id } })
      expect(original.ownerEpoch).toBe(oldChild.epoch)
      expect(current.epoch).not.toBe(oldChild.epoch)
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, operationId: call.operation.id } })).toBe(1)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId, idempotencyKey: `operation:${call.operation.id}` }) })).toBe(1)
      const frame = await reduceExecutionReceipt(current, { expectedRevision: call.pending.revision, expectedHash: call.pending.snapshotHash, operationId: call.operation.id })
      await finalizeDurableTask(current, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
      expect(await readTaskBudget(parent)).toMatchObject({ usedTokens: 15n, reservedChildTokens: 0n })
    })
  })

  it.each(['chat-output', 'responses-output', 'invalid-responses-output'] as const)('%s preserves finite per-request output admission independently of child storage', async kind => fixture(async f => {
    const grant = await admitChildExecution(f.lease, f.input)
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'child', claimId: randomUUID() })
    const state = await loadExecutionState(f.userId, child.runId)
    const messages = [{ role: 'user', content: '完整原请求' }]
    const model = kind === 'chat-output' ? 'fixture' : 'gpt-6.1-terra'
    const request: Prisma.InputJsonObject = kind === 'chat-output' ? { body: { model, messages, max_tokens: 5000 } }
      : { endpoint: kind === 'responses-output' ? 'https://yunshu.chevolink.com/v1/responses' : 'https://another.example/v1/responses',
        body: { model, input: messages, stream: kind === 'responses-output', max_output_tokens: 5000 } }
    const prepared = await prepareModelCursorOperation(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash }, { key: `exec:${state.frame.state.nextOperationSequence}`, action: 'workspaceAgent', request, price })
    const attempt = await prepareProviderAttempt(child, { operationId: prepared.operation.id, attemptKey: '1', provider: 'fixture', model, request })
    if (kind === 'invalid-responses-output') {
      await expect(markProviderDispatched(child, attempt.id)).rejects.toMatchObject({ code: 'RUNTIME_CHILD_REQUEST_BUDGET_REQUIRED' })
      expect((await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).dispatchedAt).toBeNull()
    } else {
      expect(state.configuration.model.maxOutputTokens).toBe(5000)
      expect(await markProviderDispatched(child, attempt.id)).toMatchObject({ dispatchGranted: true })
      expect(await markProviderDispatched(child, attempt.id)).toMatchObject({ dispatchGranted: false })
    }
    expect(await readTaskBudget(f.lease)).toMatchObject({ reservedChildTokens: 500n })
  }, false, 5000, undefined, 5000))

  const targetChecks = [
    { target: 'finite', check: 'write_chapter' },
    { target: 'selection', check: 'write_chapter' },
    { target: 'selection', check: 'edit_prefix' },
    { target: 'selection', check: 'edit_suffix' },
    { target: 'finite', check: 'readonly_critics' },
    { target: 'selection', check: 'readonly_critics' },
  ] as const

  it.each(targetChecks)('enforces child target ceilings after an owned read ($target, $check)', async ({ target, check }) => fixture(async f => {
    const grant = await admitChildExecution(f.lease, { ...f.input, roleTools: '*' })
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'child', claimId: randomUUID() })
    const chapterId = target === 'finite' ? f.chapters[1].id : f.chapters[0].id
    const state = await loadExecutionState(f.userId, child.runId)
    await saveExecutionState(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash, snapshot: { ...state.frame.state,
      messages: [...state.frame.state.messages, { role: 'assistant', content: null, toolCalls: [{ id: 'read-target', name: 'chapter_read', arguments: JSON.stringify({ chapterId }) }] }] } })
    await executeDurableToolStep(child, new AbortController().signal)
    const { frame } = await loadExecutionState(f.userId, child.runId)
    expect(frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'read-target' })

    if (check === 'readonly_critics') {
      // Both target encodings remain read-only, with no paid critic request.
      const indirect = [qualityAnalyzeTool, continuityValidateTool].flatMap(tool => [
        { args: { chapterId }, tool }, { args: { compilationId: 'saved-compilation' }, tool }])
      let current = await saveExecutionState(child, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null,
          toolCalls: indirect.map(({ tool, args }, index) => ({ id: `readonly-${index}`, name: tool.name, arguments: JSON.stringify(args) })) }] } })
      for (const [index, { tool, args }] of indirect.entries()) {
        const effectiveArgs = tool.parameters.parse(args)
        const prepared = await prepareToolCursorOperation(child, { expectedRevision: current.revision, expectedHash: current.snapshotHash }, {
          key: `exec:${current.state.nextOperationSequence}`, action: tool.name, callId: `readonly-${index}`, targetId: child.taskRootId,
          effectDomain: 'read', effectiveArgs, operationInput: { callId: `readonly-${index}`, args: effectiveArgs },
          normalize: raw => tool.parameters.parse(raw) })
        expect(prepared.operation.status).toBe('prepared')
        await recordToolFailure(child, { operationId: prepared.operation.id, inputHash: prepared.operation.inputHash,
          code: 'FIXTURE_READONLY_ADMISSION', output: '只读准入已核对，未运行检查。', summary: '未运行检查' })
        current = await reduceExecutionReceipt(child, { expectedRevision: prepared.pending.revision,
          expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
      }
    } else {
      const id = 'write-target'
      const write = check === 'write_chapter'
        ? { name: 'chapter_write', args: { chapterId, content: target === 'finite' ? '覆盖另一个作者自有章节' : '前缀被改选区后缀被改' } }
        : { name: 'chapter_edit_range', args: check === 'edit_prefix'
          ? { chapterId, start: 0, end: 2, newText: '修改前缀' }
          : { chapterId, start: 4, end: 6, newText: '修改后缀' } }
      const proposal = await saveExecutionState(child, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state,
        messages: [...frame.state.messages, { role: 'assistant', content: null,
          toolCalls: [{ id, name: write.name, arguments: JSON.stringify(write.args) }] }] } })
      const execute = executeDurableToolStep(child, new AbortController().signal)
      await expect(execute).rejects.toMatchObject({ code: target === 'finite' ? 'RUNTIME_CHILD_TARGET_NOT_AUTHORIZED' : 'RUNTIME_CHILD_SELECTION_READ_ONLY' })
      expect((await loadExecutionState(f.userId, child.runId)).frame.snapshotHash).toBe(proposal.snapshotHash)
    }

    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).content).toBe('前缀选区后缀')
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, runId: child.runId } })).toBe(0)
  }, false, 5000, target))

  it('admits an explicit chapter mutation inside the frozen finite target ceiling', async () => fixture(async f => {
    const grant = await admitChildExecution(f.lease, { ...f.input, roleTools: '*' })
    const child = await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'finite-child', claimId: randomUUID() })
    const state = await loadExecutionState(f.userId, child.runId)
    const args = { chapterId: f.chapters[0].id, content: '只修改已授权章节' }
    const frame = await saveExecutionState(child, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash, snapshot: { ...state.frame.state,
      messages: [...state.frame.state.messages, { role: 'assistant', content: null, toolCalls: [{ id: 'allowed-write', name: chapterWriteTool.name, arguments: JSON.stringify(args) }] }] } })
    const prepared = await prepareToolCursorOperation(child, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, {
      key: `exec:${frame.state.nextOperationSequence}`, action: chapterWriteTool.name, callId: 'allowed-write', targetId: f.chapters[0].id,
      effectDomain: 'chapter', effectiveArgs: args, operationInput: { callId: 'allowed-write', args }, normalize: raw => chapterWriteTool.parameters.parse(raw) })
    expect(prepared.operation.status).toBe('prepared')
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapters[0].id } })).content).toBe('前缀选区后缀')
  }, false, 5000, 'finite'))

  it('excludes inline executions from main/latest queries while retaining cancel discovery and spawned windows', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      expect(await prisma.agentRun.findMany({ where: { sessionId: f.sessionId, ...MAIN_RUN_FILTER }, select: { id: true } })).toEqual([{ id: f.runId }])
      const controller = new AbortController()
      registerActiveRun(grant.childRunId, { userId: f.userId, sessionId: f.sessionId, controller, internalChild: true })
      try {
        expect(hasActiveRunInSession(f.sessionId)).toBe(false)
        expect(getActiveRunIdBySession(f.sessionId)).toBeNull()
        expect(stopActiveRunsInSession(f.sessionId)).toBe(1)
        expect(controller.signal.aborted).toBe(true)
      } finally { deregisterActiveRun(grant.childRunId) }
      const events = await publishDurableEvents(f.userId, f.runId)
      expect(events.some(event => event.type === 'subagent.progress')).toBe(true)
      expect(events.some(event => event.type === 'run.finished')).toBe(false)
    })
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      expect(await prisma.agentRun.findMany({ where: { userId: f.userId, ...MAIN_RUN_FILTER }, select: { id: true } })).toHaveLength(2)
      expect((await publishDurableEvents(f.userId, f.runId)).filter(event => event.type === 'task.spawned')).toHaveLength(1)
      expect(grant.kind).toBe('spawned')
    }, true)
  })

  it('intersects ask/deny and protected target ceilings without granting configuration or recursion', async () => {
    await fixture(async f => {
      const configuration = f.input.configuration
      const requested = { ...configuration, toolAuthority: configuration.toolAuthority.map(item => ({ ...item, permission: 'allow' as const })), protectedChapterIds: [] }
      const ceiling = { ...configuration, protectedChapterIds: ['protected'], toolAuthority: configuration.toolAuthority.map(item => ({ ...item, permission: 'ask' as const })) }
      const intersected = intersectChildConfiguration(ceiling, requested, '*')
      expect(intersected.toolAuthority).toEqual([{ name: 'chapter_read', permission: 'ask', alwaysConfirm: false, dangerous: false }])
      expect(intersected.protectedChapterIds).toEqual(['protected'])
      expect(intersected.tools.map(item => item.function.name)).toEqual(['chapter_read'])
    })
  })

  it('resumes a paused parent with the same child identities and immutable admission budget', async () => {
    await fixture(async f => {
      const grant = await admitChildExecution(f.lease, f.input)
      await pauseDurableTask(f.userId, f.runId)
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
      const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
      const nextParent = await acquireRunLease({ userId: f.userId, runId: resumed.run.id, ownerId: 'resumed', claimId: randomUUID() })
      const adopted = await prisma.agentChildExecutionGrant.findUniqueOrThrow({ where: { id: grant.id } })
      expect(adopted).toMatchObject({ childRunId: grant.childRunId, admissionRunId: f.runId, admissionEpoch: grant.admissionEpoch,
        currentParentRunId: resumed.run.id, generation: nextParent.epoch, status: 'admitted', tokenCeiling: grant.tokenCeiling })
      expect(adopted.snapshotHash).toBe(grant.snapshotHash)
      expect(adopted.snapshot).toEqual(grant.snapshot)
      expect(await acquireRunLease({ userId: f.userId, runId: grant.childRunId, ownerId: 'resumed-child', claimId: randomUUID() })).toMatchObject({ parent: { runId: resumed.run.id, epoch: nextParent.epoch } })
    })
  })
})
