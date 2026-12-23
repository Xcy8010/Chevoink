import { initializeExecutionState, saveExecutionState } from '../support/native-tool-test-state.js'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { prisma, DataAccessError } from '../../api/lib/prisma.js'
import * as attachments from '../../api/lib/agent-attachment-storage.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { projectApprovalEvent, resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { applyChangeSetData } from '../../api/lib/data/changeset.js'
import * as novelLock from '../../api/lib/data/novel-write-lock.js'
import * as reducer from '../../api/lib/agent/runtime-reducer.js'
import * as operations from '../../api/lib/agent/runtime-operations.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { bulkReplacePreviewTool, entityRenamePreviewTool, changeSetApplyTool, changeSetRollbackTool } from '../../api/lib/agent/tools/changeset-tools.js'
import { novelCreateTool, novelPublishTool, novelArchiveTool } from '../../api/lib/agent/tools/novel-tools.js'
import { readFileTool } from '../../api/lib/agent/tools/attachment-tools.js'
import type { AgentTool } from '../../api/lib/agent/tools/types.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

type Fixture = Parameters<Parameters<typeof fixture>[0]>[0]
const signal = () => new AbortController().signal
const tools = [bulkReplacePreviewTool, entityRenamePreviewTool, changeSetApplyTool, changeSetRollbackTool, novelCreateTool, novelPublishTool, novelArchiveTool, readFileTool]
async function start(f: Fixture, name: string, args: unknown, mode: 'build' | 'plan' = 'build') {
  const lease = await claim(f)
  await initializeExecutionState(lease, { configuration: { version: 1, mode, agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
    model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
    tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
    toolAuthority: tools.map(tool => ({ name: tool.name, permission: tool.permission[mode], alwaysConfirm: Boolean((tool as AgentTool).alwaysConfirm), dangerous: Boolean((tool as AgentTool).dangerous) })),
    protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      messages: [{ role: 'user', content: 'Original synthetic authorization' }, { role: 'assistant', content: null, toolCalls: [{ id: 'first', name, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
  await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'running' } })
  return lease
}
async function next(lease: Awaited<ReturnType<typeof start>>, name: string, args: unknown) {
  const { frame } = await loadExecutionState(lease.userId, lease.runId)
  await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state,
    messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] }] } })
}
async function approve(lease: Awaited<ReturnType<typeof start>>, name: string) {
  const waiting = await executeDurableToolStep(lease, signal())
  expect(waiting.kind).toBe('waiting_approval')
  if (waiting.kind !== 'waiting_approval') throw Error('Missing approval')
  await resolveDurableApproval({ userId: lease.userId, runId: lease.runId, requestId: waiting.approvalId, callId: name, approved: true, alwaysAllow: false })
}

describe.runIf(available)('durable workspace changes', () => {
  it.each(['before-request', 'after-request', 'partial', 'mismatch', 'metadata-edited'] as const)('recognizes only author-confirmed direct changesets: %s', scenario => fixture(async f => {
    if (scenario === 'partial' || scenario === 'mismatch') {
      await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: '原文标题' } })
    }
    const lease = await start(f, 'bulk_replace_preview', { query: '原文', replacement: '新文',
      fields: scenario === 'partial' || scenario === 'mismatch' ? ['title', 'content'] : ['content'] })
    await executeDurableToolStep(lease, signal())
    const set = await prisma.changeSet.findFirstOrThrow({ where: { userId: f.userId }, include: { patches: true } })
    const selected = scenario === 'partial' || scenario === 'mismatch' ? [set.patches.find(patch => patch.field === 'content')!.id] : set.patches.map(patch => patch.id)
    await next(lease, 'changeset_apply', { changeSetId: set.id, ...(scenario === 'mismatch' ? { selectedPatchIds: [set.patches.find(patch => patch.field === 'title')!.id] } : {}) })
    if (scenario === 'after-request') expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'waiting_approval' })
    if (scenario === 'metadata-edited') await prisma.chapter.update({ where: { id: f.chapterId }, data: { summary: '作者另存简介', revision: { increment: 1 } } })
    await applyChangeSetData(f.userId, set.id, { selectedPatchIds: selected }, undefined, undefined, true)
    const committed = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const step = await executeDurableToolStep(lease, signal())
    if (scenario === 'mismatch' || scenario === 'metadata-edited') {
      expect(step.kind).toBe('waiting_approval')
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'approval.resolved' } })).toBe(0)
    } else {
      expect(step).toMatchObject({ kind: 'tool', result: { summary: expect.stringContaining(scenario === 'partial' ? '作者所选' : '已应用') } })
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'approval.requested' } })).toBe(1)
      const request = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'approval.requested' } })
      const decision = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'approval.resolved' } })
      expect(decision.payload).toMatchObject({ approved: true, userId: f.userId, authorChangeSetReceipt: expect.stringMatching(/^[a-f0-9]{64}$/) })
      expect(await projectApprovalEvent(prisma, request, f.userId)).toMatchObject({ type: 'permission.ask', authorApplied: true })
      if (scenario === 'partial') expect(committed.title).toBe('原文标题')
      expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId, action: 'changeset_apply' } } })).toBe(1)
    }
    const final = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(final).toMatchObject({ content: '新文', revision: committed.revision, title: committed.title })
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
  }))

  it('serializes a competing direct apply and explicit Agent selection under the novel lock', () => fixture(async f => {
    await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: '原文标题' } })
    const lease = await start(f, 'bulk_replace_preview', { query: '原文', replacement: '替换', fields: ['title', 'content'] })
    await executeDurableToolStep(lease, signal())
    const set = await prisma.changeSet.findFirstOrThrow({ where:{ userId:f.userId }, include:{ patches:true } })
    const title = set.patches.find(patch => patch.field === 'title')!
    const content = set.patches.find(patch => patch.field === 'content')!
    await next(lease, 'changeset_apply', { changeSetId:set.id, selectedPatchIds:[title.id] })
    await approve(lease, 'changeset_apply')
    let unblockAuthor!: () => void, authorReady!: () => void, durableWaiting!: () => void
    const authorGate = new Promise<void>(resolve => { unblockAuthor = resolve })
    const directApplied = new Promise<void>(resolve => { authorReady = resolve })
    const agentLockCalled = new Promise<void>(resolve => { durableWaiting = resolve })
    const direct = prisma.$transaction(async tx => {
      await applyChangeSetData(f.userId, set.id, { selectedPatchIds:[content.id] }, undefined, tx, true)
      authorReady()
      await authorGate
    })
    await directApplied
    const acquire = novelLock.lockNovelActiveScope
    const observing = vi.spyOn(novelLock, 'lockNovelActiveScope').mockImplementation(async (tx, novelId) => {
      durableWaiting()
      return acquire(tx, novelId)
    })
    const running = executeDurableToolStep(lease, signal())
    try {
      await agentLockCalled
    } finally {
      unblockAuthor()
      await direct
      observing.mockRestore()
    }
    expect(await running).toMatchObject({ kind:'tool', result:{ outcome:'failed', failureCode:'CHANGESET_PREVIEW_STALE' } })
    const applied = await prisma.changeSet.findUniqueOrThrow({ where:{ id:set.id }, include:{ patches:true } })
    expect(applied.patches.filter(patch => patch.selected).map(patch => patch.id)).toEqual([content.id])
    expect(await prisma.chapter.findUniqueOrThrow({ where:{ id:f.chapterId } })).toMatchObject({ title:'原文标题', content:'替换' })
  }))
  it.each(['approved', 'narrowed'] as const)('recovers alwaysConfirm prepared work before its first effect: %s', scenario => fixture(async f => {
    const firstLease = await start(f, 'bulk_replace_preview', { query: '原文', replacement: '新文' })
    await executeDurableToolStep(firstLease, signal())
    const set = await prisma.changeSet.findFirstOrThrow({ where: { userId: f.userId } })
    await next(firstLease, 'changeset_apply', { changeSetId: set.id })
    await approve(firstLease, 'changeset_apply')
    vi.spyOn(operations, 'commitOperationEffect').mockRejectedValueOnce(Error('approved apply interrupted before effect'))
    await expect(executeDurableToolStep(firstLease, signal())).rejects.toThrow('approved apply interrupted before effect')
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
    await pauseDurableTask(f.userId, f.runId)
    const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
    const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
    const lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'approved-changeset-resume')
    if (scenario === 'narrowed') {
      await prisma.agentSession.update({ where: { id: f.sessionId }, data: { toolPolicy: { bulkWrite: 'deny' } } })
      await expect(executeDurableToolStep(lease, signal())).rejects.toMatchObject({ code: 'RUNTIME_EFFECT_NOT_AUTHORIZED' })
    } else expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'tool', result: { summary: expect.stringContaining('已应用') } })
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe(scenario === 'approved' ? '新文' : '原文')
    expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'approval.requested' } })).toBe(1)
    expect(await prisma.changeSet.count({ where: { userId: f.userId } })).toBe(1)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
  }))

  it.each(['bulk_replace_preview', 'entity_rename_preview'] as const)('recovers one %s receipt without creating another preview', name => fixture(async f => {
    const lease = await start(f, name, { query: '原文', replacement: '新文' }, 'plan')
    vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(Error('interrupted after preview'))
    await expect(executeDurableToolStep(lease, signal())).rejects.toThrow('interrupted after preview')
    expect(await prisma.changeSet.count({ where: { userId: f.userId } })).toBe(1)
    expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'recovered' })
    expect(await prisma.changeSet.count({ where: { userId: f.userId } })).toBe(1)
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
  }))

  it.each(['unchanged', 'body-edited', 'preview-edited'] as const)('applies only the observed preview: %s, then preserves rollback identity', scenario => fixture(async f => {
    const lease = await start(f, 'bulk_replace_preview', { query: '原文', replacement: '新文' })
    expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'tool' })
    const set = await prisma.changeSet.findFirstOrThrow({ where: { userId: f.userId }, include: { patches: true } })
    await next(lease, 'changeset_apply', { changeSetId: set.id })
    await approve(lease, 'changeset_apply')
    if (scenario === 'body-edited') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者新增原文', revision: { increment: 1 } } })
    if (scenario === 'preview-edited') await prisma.changeSetPatch.update({ where: { id: set.patches[0].id }, data: { after: '未经确认的新替换' } })
    const result = await executeDurableToolStep(lease, signal())
    expect(result).toMatchObject({ kind: 'tool', result: scenario === 'unchanged' ? { summary: expect.stringContaining('已应用') } : { outcome: 'failed', failureCode: 'CHANGESET_PREVIEW_STALE' } })
    const body = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(body.content).toBe(scenario === 'unchanged' ? '新文' : scenario === 'body-edited' ? '作者新增原文' : '原文')
    if (scenario === 'unchanged') {
      await next(lease, 'changeset_rollback', { changeSetId: set.id })
      await approve(lease, 'changeset_rollback')
      expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'tool', result: { summary: '已整体回滚变更集' } })
      expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
    }
  }))

  it.each(['real-placeholder', 'formal-work', 'stale-counts'] as const)('initializes only the actual empty placeholder: %s', scenario => fixture(async f => {
    if (scenario === 'real-placeholder') await prisma.chapter.delete({ where: { id: f.chapterId } })
    if (scenario !== 'formal-work') await prisma.novel.update({ where: { id: f.novelId }, data: {
      title: '未命名作品', displayTitle: null, summary: '先创建一部作品，再继续完善简介、章节和封面。', chapterCount: 0, wordCount: 0 } })
    const lease = await start(f, 'novel_create', { title: '新作品', summary: '新简介', tags: ['科幻'] })
    if (scenario === 'real-placeholder') {
      vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(Error('interrupted after initialization'))
      await expect(executeDurableToolStep(lease, signal())).rejects.toThrow('interrupted after initialization')
      expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'recovered' })
    } else expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
    const novel = await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })
    expect(novel.title).toBe(scenario === 'real-placeholder' ? '新作品' : scenario === 'formal-work' ? '持久执行测试' : '未命名作品')
    expect(await prisma.novel.count({ where: { authorId: f.userId } })).toBe(1)
  }))

  it.each((['novel_publish', 'novel_archive'] as const).flatMap(action => (['approved', 'denied', 'renamed', 'receipt-recovery'] as const).map(scenario => [action, scenario] as const)))('%s %s preserves the original confirmation and one final receipt', (action, scenario) => fixture(async f => {
    if (action === 'novel_publish') {
      const cover = await prisma.coverAsset.create({ data: { ownerUserId: f.userId, novelId: f.novelId, sourceType: 'upload', imageUrl: '/fixture-cover.png' } })
      await prisma.novel.update({ where: { id: f.novelId }, data: { coverAssetId: cover.id, summary: '合成作品简介', tagNames: ['科幻'] } })
    }
    const lease = await start(f, action, { confirmTitle: '持久执行测试' })
    const waiting = await executeDurableToolStep(lease, signal())
    expect(waiting.kind).toBe('waiting_approval')
    if (waiting.kind !== 'waiting_approval') throw Error('Missing confirmation')
    await resolveDurableApproval({ userId: f.userId, runId: f.runId, requestId: waiting.approvalId, callId: 'first', approved: scenario !== 'denied', alwaysAllow: false })
    if (scenario === 'renamed') await prisma.novel.update({ where: { id: f.novelId }, data: { title: '作者的新书名' } })
    if (scenario === 'receipt-recovery') {
      vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(Error('interrupted after lifecycle receipt'))
      await expect(executeDurableToolStep(lease, signal())).rejects.toThrow('interrupted after lifecycle receipt')
      expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'recovered' })
    } else expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'tool', result: scenario === 'approved' ? { summary: expect.stringContaining(action === 'novel_publish' ? '发布' : '下架') } : { outcome: 'failed' } })
    const saved = await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })
    expect(saved.status).toBe(scenario === 'approved' || scenario === 'receipt-recovery' ? action === 'novel_publish' ? 'published' : 'archived' : 'draft')
    expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(1)
  }))

  it('leaves an incomplete work in draft even after explicit Agent publication approval', () => fixture(async f => {
    const lease = await start(f, 'novel_publish', { confirmTitle: '持久执行测试' })
    await approve(lease, 'first')
    expect(await executeDurableToolStep(lease, signal())).toMatchObject({
      kind: 'tool', result: { outcome: 'failed', output: expect.stringContaining('封面、简介、标签') },
    })
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).toMatchObject({ status: 'draft', publishedAt: null })
  }))

  it('recovers the original attachment bytes observation after the file becomes unavailable', () => fixture(async f => {
    vi.spyOn(attachments, 'resolveManagedAttachmentPath').mockReturnValue('C:/isolated-fixture.txt')
    const bytes = vi.spyOn(attachments, 'readAuthorizedAgentAttachment').mockResolvedValueOnce(Buffer.from('Only the uploaded original text.'))
    const lease = await start(f, 'read_file', { url: '/api/agent/attachments/original.txt' }, 'plan')
    vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(Error('interrupted after file receipt'))
    await expect(executeDurableToolStep(lease, signal())).rejects.toThrow('interrupted after file receipt')
    bytes.mockRejectedValue(Error('The file is no longer available'))
    expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'recovered' })
    expect(bytes).toHaveBeenCalledTimes(1)
    const { frame } = await loadExecutionState(f.userId, f.runId)
    expect(frame.state.messages.at(-1)?.content).toContain('Only the uploaded original text.')
    const receipt = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId } } })
    expect(receipt.result).toMatchObject({ toolResult: { observedAttachment: { contentHash: expect.stringMatching(/^[a-f0-9]{64}$/), offset: 0, totalChars: 32 } } })
  }))

  it.each(['FORBIDDEN', 'ATTACHMENT_SIZE_INVALID', 'ATTACHMENT_CHANGED'])('keeps an attachment %s as a failed observation without selecting another file', code => fixture(async f => {
    vi.spyOn(attachments, 'resolveManagedAttachmentPath').mockReturnValue('C:/isolated-fixture.txt')
    const bytes = vi.spyOn(attachments, 'readAuthorizedAgentAttachment').mockRejectedValue(new DataAccessError(403, code, 'fixture access denied'))
    const lease = await start(f, 'read_file', { url: '/api/agent/attachments/other.txt' }, 'plan')
    expect(await executeDurableToolStep(lease, signal())).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: code } })
    expect(bytes).toHaveBeenCalledTimes(1)
    expect(await prisma.chapter.count({ where: { novelId: f.novelId, content: '原文' } })).toBe(1)
  }))
})
