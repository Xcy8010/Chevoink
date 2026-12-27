import { expectToolDenied } from '../support/expect-tool-denied.js'
import { initializeExecutionState, saveExecutionState, createToolFixtureCreditAccount, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { createHash,randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import { z } from 'zod'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { modelRouteRevision } from '../../api/lib/agent/runtime-model-cursor.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import { markProviderDispatched,prepareProviderAttempt,recordProviderResult,recordProviderUsage } from '../../api/lib/agent/runtime-operations.js'
import { reduceExecutionReceipt } from '../../api/lib/agent/runtime-reducer.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { preparePricedProviderOperation } from '../../api/lib/agent/runtime-settlement.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { prepareToolCursorOperation, rejectToolCursorCall } from '../../api/lib/agent/runtime-tool-cursor.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { readObservedBaseline } from '../../api/lib/agent/runtime-observed-baseline.js'
import * as sequentialWriting from '../../api/lib/agent/sequential-writing-rollout.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { chapterCreateTool,chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { planTargetHash } from '../../api/lib/agent/tools/durable-plan.js'
import { novelPlanHash } from '../../api/lib/agent/novel-plan-contract.js'
import { chapterListSummariesTool,chapterReadTool,memorySearchTool,novelGetContextTool,planReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { sceneTaskBuildTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { structureOutlineTool,volumeCreateTool,volumeListTool } from '../../api/lib/agent/tools/structure-tools.js'
import type { AgentTool,ToolContext } from '../../api/lib/agent/tools/types.js'
import { planSaveTool } from '../../api/lib/agent/tools/write-tools.js'
import { getCreditWindow } from '../../api/lib/credits.js'
import { getStructureReportObservation } from '../../api/lib/data-access.js'
import { prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture,novelFixture,reported } from '../support/agent-durable-runtime-fixture.js'

describe.runIf(available)('sequential detail plan writes', () => {


  it.each(['bind-parent', 'parent-changed', 'append-from-tail', 'replace-from-tail', 'recover-invalid-save'] as const)('completes a focused chapter plan (%s)', scenario => fixture(async f => {
    const lease = await claim(f)
    const signal = new AbortController().signal
    const summary = '守灯人必须在潮水淹没渡口前送出账本。'.repeat(450)
    const title = '第二十一章细纲'
    const target = { kind: 'future', targetOrderIndex: 21 }
    const parent = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan',
      title: '合成父大纲', content: summary, metadata: { savedAsPlan: true, planKind: 'outline' } } })
    const saved = scenario === 'append-from-tail' || scenario === 'replace-from-tail' ? await prisma.agentArtifact.create({ data: {
      runId: f.runId, artifactType: 'chapterPlan', title, content: summary, metadata: {
        savedAsPlan: true, planKind: 'detail', target, parentPlanId: parent.id, parentPlanHash: novelPlanHash(parent),
      },
    } }) : null
    const wanted = '第一场写渡口追查，第二场写账本交接，章末以误记的潮时留下下一章线索。'
    const save = { title, content: wanted, planKind: 'detail', parentPlanId: parent.id, target }
    const commands = scenario === 'recover-invalid-save'
      ? [
        ['invalid-save', 'plan_save', { ...save, title: '无效关联', parentPlanId: 'missing-outline', expectedParentPlanHash: novelPlanHash(parent) }],
        ['corrected-save', 'plan_save', { ...save, expectedParentPlanHash: novelPlanHash(parent) }],
      ] as const
      : [
        ['read-tail', 'plan_read', { planId: saved?.id ?? parent.id, offset: summary.length - 220, limit: 220 }],
        ['save-detail', 'plan_save', saved ? { title, planId: saved.id, mode: scenario === 'append-from-tail' ? 'append' : 'replace', content: wanted } : save],
      ] as const
    const tools = [planReadTool, planSaveTool]
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
        routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
      tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
      toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
      protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0,
      phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '写第二十一章细纲' },
        { role: 'assistant', content: null, toolCalls: commands.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) })) }],
      successfulToolSignatures: [] } })
    const first = await executeDurableToolStep(lease, signal)
    if (scenario === 'recover-invalid-save') expect(first).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'PLAN_PARENT_INVALID' } })
    else expect(first).toMatchObject({ kind: 'tool', result: { display: { kind: 'readSources' } } })
    if (scenario === 'parent-changed' || scenario === 'replace-from-tail') {
      if (scenario === 'parent-changed') await prisma.agentArtifact.update({ where: { id: parent.id }, data: { content: '作者改动后的总纲' } })
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
      const existing = await prisma.agentArtifact.findFirst({ where: { runId: f.runId, title } })
      expect(existing).toEqual(saved)
      expect((await loadExecutionState(f.userId, f.runId)).frame.state.phase).toBe('idle')
      return
    }
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({
      kind: 'tool', result: { display: { kind: saved ? 'planDiff' : 'planFile' } },
    })
    expect(await prisma.agentArtifact.count({ where: { runId: f.runId, title: '无效关联' } })).toBe(0)
    const plans = await prisma.agentArtifact.findMany({ where: { runId: f.runId, title } })
    expect(plans).toHaveLength(1)
    expect(plans[0]).toMatchObject({ content: saved ? `${summary}\n\n${wanted}` : wanted,
      metadata: { parentPlanId: parent.id, parentPlanHash: novelPlanHash(parent), target } })
    expect(await prisma.agentArtifact.findUnique({ where: { id: parent.id } })).toEqual(parent)
    const { frame } = await loadExecutionState(f.userId, f.runId)
    expect(frame.state.phase).toBe('idle')
    if (scenario === 'append-from-tail' && saved) {
      await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state,
        messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: [{ id: 'unsafe-replace', name: 'plan_save',
          arguments: JSON.stringify({ title, content: '未经通读的替换', planId: saved.id }) }] }] } })
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
      expect(await prisma.agentArtifact.findUnique({ where: { id: saved.id } })).toMatchObject({ content: `${summary}\n\n${wanted}` })
    }
  }, undefined, '写第二十一章细纲'), 30_000)

  it.each([[false, false], [true, false], [false, true], [true, true]] as const)('resolves the title of an approved outline before comparing its target (concurrent edit: %s, staged: %s)', (changed, staged) => fixture(async f => {
    let lease = await claim(f)
    const signal = new AbortController().signal
    const plan = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan',
      title: '渡口总纲', content: '守桥人提灯过桥。', metadata: { savedAsPlan: true, planKind: 'outline' } } })
    const first = '渡船被困在桥下。'
    const last = '守桥人在退潮后向船工传信。'
    const update = staged ? first + '\n\n' + last : last
    const tools = [planReadTool, planSaveTool]
    await initializeExecutionState(lease, {
      configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
          routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: tool === planSaveTool ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false })),
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
        messages: [{ role: 'user', content: '读取并修订渡口总纲。' }, { role: 'assistant', content: null, toolCalls: [
          { id: 'read-outline', name: 'plan_read', arguments: JSON.stringify({ planId: plan.id }) },
          ...(staged ? [{ id: 'stage-outline', name: 'plan_save', arguments: JSON.stringify({
            planId: plan.id, title: plan.title, planKind: 'outline', content: first, writeBatchId: 'replace:boat:1' }) }] : []),
          { id: 'save-outline', name: 'plan_save', arguments: JSON.stringify({ title: plan.title, planKind: 'outline', content: last,
            ...(staged ? { planId: plan.id, writeBatchId: 'replace:boat:2', writeBatchFinal: true } : {}) }) },
        ] }] },
    })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'readSources' } } })
    if (staged) {
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'context' })
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'plan_save' } })).toBe(0)
      const previous = lease
      await pauseDurableTask(f.userId, f.runId)
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
      const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
      lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'worker-b')
      await expect(executeDurableToolStep(previous, signal)).rejects.toThrow()
      expect((await loadExecutionState(f.userId, lease.runId)).frame.state.replacementDraft?.parts).toEqual([first])
      expect((await prisma.agentArtifact.findUniqueOrThrow({ where: { id: plan.id } })).content).toBe(plan.content)
    }
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'waiting_approval' })
    const request = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'approval.requested' } })
    expect(request.payload).toMatchObject({ args: { planId: plan.id, title: plan.title, content: update } })
    const authorEdit = '作者在等待确认期间修改了大纲。'
    if (changed) await prisma.agentArtifact.update({ where: { id: plan.id }, data: { content: authorEdit } })
    await resolveDurableApproval({ userId: f.userId, runId: lease.runId, requestId: request.id, callId: 'save-outline', approved: true, alwaysAllow: false })
    if (changed) {
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
    } else {
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'planDiff', artifactId: plan.id } } })
    }
    expect((await prisma.agentArtifact.findUniqueOrThrow({ where: { id: plan.id } })).content).toBe(changed ? authorEdit : update)
  }, undefined, '读取并修订渡口总纲。'), 30_000)

  it('recovers the frozen legacy plan save as a version conflict when its title was taken during interruption', () => fixture(async f => {
    const lease = await claim(f)
    const signal = new AbortController().signal
    const args = { title: '渡口恢复总纲', planKind: 'outline', content: '退潮后派信使并核对回信。' }
    const initial = await initializeExecutionState(lease, {
      configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
          routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
        tools: [{ type: 'function', function: { name: 'plan_save', description: planSaveTool.description, parameters: z.toJSONSchema(planSaveTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: 'plan_save', permission: 'allow', alwaysConfirm: false, dangerous: false }],
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
        messages: [{ role: 'user', content: '新建渡口恢复总纲。' },
          { role: 'assistant', content: null, toolCalls: [{ id: 'frozen-outline', name: 'plan_save', arguments: JSON.stringify(args) }] }] },
    })
    vi.spyOn(sequentialWriting, 'sequentialWritingEnabled').mockReturnValue(false)
    const prepared = await prepareToolCursorOperation(lease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash }, {
      key: 'exec:' + initial.frame.state.nextOperationSequence, action: 'plan_save', callId: 'frozen-outline', targetId: f.novelId,
      effectDomain: 'plan', effectiveArgs: args, normalize: raw => planSaveTool.parameters.parse(raw),
      operationInput: runtimeJson({ callId: 'frozen-outline', novelId: f.novelId, args, expected: { id: null, hash: null } }).value,
    })
    const competingContent = '另一会话已保存的大纲。'
    const competing = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: args.title,
      content: competingContent, metadata: { savedAsPlan: true, planKind: 'outline' } } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool',
      result: { outcome: 'failed', output: expect.stringContaining('计划已被修改') } })
    expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: prepared.operation.id } }))
      .toMatchObject({ status: 'failed', inputHash: prepared.operation.inputHash })
    expect((await prisma.agentArtifact.findUniqueOrThrow({ where: { id: competing.id } })).content).toBe(competingContent)
  }, undefined, '新建渡口恢复总纲。'), 30_000)

  it.each(['complete', 'gap', 'changed'] as const)('verifies long plan readback pages with %s coverage', state => fixture(async f => {
    const lease = await claim(f)
    const signal = new AbortController().signal
    const content = '合成大纲：角色拎着灯过桥。'.repeat(700)
    const plan = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan',
      title: '合成总纲', content, metadata: { savedAsPlan: true, planKind: 'outline' } } })
    const revisionContent = '作者已修改此时的计划。\n' + content
    const replacement = '沿河调整路线，确认后由守桥人传信。'
    const tools = [planReadTool, planSaveTool]
    const call = (id: string, offset: number, limit: number) => ({ id, name: 'plan_read', arguments: JSON.stringify({ planId: plan.id, offset, limit }) })
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
        routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
      tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
      toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
      protectedChapterIds: [], pinnedSkillVersions: [] },
    snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
      messages: [{ role: 'user', content: '查看并保存改后的总纲。' }, { role: 'assistant', content: null, toolCalls: [
        call('first', 0, 8000), call('second', state === 'gap' ? 8001 : 8000, 4000),
        { id: 'save', name: 'plan_save', arguments: JSON.stringify({ title: plan.title, planKind: 'outline', content: replacement }) },
      ] }] } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'readSources' } } })
    if (state === 'changed') await prisma.agentArtifact.update({ where: { id: plan.id }, data: { content: revisionContent } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'readSources' } } })
    const frame = (await loadExecutionState(f.userId, f.runId)).frame
    const baseline = await prisma.$transaction(tx => readObservedBaseline(tx, f.rootId, frame.revision, { kind: 'plan', id: plan.id }))
    if (state === 'complete') {
      expect(baseline).toMatchObject({ id: plan.id, hash: planTargetHash(plan) })
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'planDiff', artifactId: plan.id } } })
    } else {
      expect(baseline).toBeNull()
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
    }
    const saved = await prisma.agentArtifact.findUniqueOrThrow({ where: { id: plan.id } })
    expect(saved.content).toBe(state === 'complete' ? replacement : state === 'gap' ? content : revisionContent)
  }, undefined, '查看并保存改后的总纲。'), 30_000)
  it('reuses an exact chapter read and refreshes the observation after the author changes it', () => fixture(async f => {
    const lease = await claim(f)
    const read = (id: string) => ({ id, name: 'chapter_read', arguments: JSON.stringify({ chapterId: '', offset: 0, limit: 6000 }) })
    await initializeExecutionState(lease, {
      configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
          routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
        tools: [{ type: 'function', function: { name: chapterReadTool.name, description: chapterReadTool.description,
          parameters: z.toJSONSchema(chapterReadTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: 'chapter_read', permission: 'allow', alwaysConfirm: false, dangerous: false }],
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        successfulToolSignatures: [], messages: [{ role: 'user', content: '核对当前章节。' },
          { role: 'assistant', content: null, toolCalls: [read('a'), read('b'), read('c')] }] },
    })
    const signal = new AbortController().signal
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { output: expect.stringContaining('原文') } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { output: expect.stringContaining('原文') } })
    await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者修改了原文', revision: { increment: 1 } } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { output: expect.stringContaining('作者修改了原文') } })
    const reads = await prisma.agentOperation.findMany({ where: { taskRootId: f.rootId, action: 'chapter_read' },
      orderBy: { createdAt: 'asc' }, include: { effectReceipt: true } })
    expect(reads).toHaveLength(3)
    expect(reads[1].effectReceipt?.resultHash).toBe(reads[0].effectReceipt?.resultHash)
    expect(reads[2].effectReceipt?.resultHash).not.toBe(reads[0].effectReceipt?.resultHash)
  }, undefined, '核对当前章节。'), 30_000)

  it('shows the corrected destination when the author must approve an append', () => fixture(async f => {
    const lease = await claim(f)
    const signal = new AbortController().signal
    const [previous, target] = await Promise.all([16, 17].map(order => prisma.agentArtifact.create({ data: {
      runId: f.runId, artifactType: 'chapterPlan', title: `第${order}章细纲`, content: '沿河调查。', metadata: {
        savedAsPlan: true, planKind: 'detail', target: { kind: 'future', targetOrderIndex: order },
      },
    } })))
    const tools = [planReadTool, planSaveTool]
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
        routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
      tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
      toolAuthority: tools.map(tool => ({ name: tool.name, permission: tool === planSaveTool ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false })),
      protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0,
      phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '补写十七章细纲。' },
        { role: 'assistant', content: null, toolCalls: [
          { id: 'read', name: 'plan_read', arguments: JSON.stringify({ planId: target.id }) },
          { id: 'append', name: 'plan_save', arguments: JSON.stringify({ planId: previous.id, title: target.title, mode: 'append', content: '在下游找到记号。' }) },
        ] }], successfulToolSignatures: [] } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'readSources' } } })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'waiting_approval' })
    const request = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'approval.requested' } })
    expect(request.payload).toMatchObject({ args: { planId: target.id, title: target.title, content: '在下游找到记号。' } })
    await resolveDurableApproval({ userId: f.userId, runId: f.runId, requestId: request.id, callId: 'append', approved: true, alwaysAllow: false })
    await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'planDiff', artifactId: target.id } } })
    expect(await prisma.agentArtifact.findUnique({ where: { id: previous.id } })).toEqual(previous)
    expect(await prisma.agentArtifact.findUnique({ where: { id: target.id } })).toMatchObject({ content: '沿河调查。\n\n在下游找到记号。' })
  }), 30_000)

  it('saves the explicit next detail target through the legacy loop tool', () => fixture(async f => {
    const ctx: ToolContext = {
      ...f, callId: 'legacy-detail', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium',
      emit: () => {}, signal: new AbortController().signal, planContentHashes: new Map(), planSemanticHashes: new Map(),
    }
    const parent = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: '合成父大纲',
      content: '过桥后传信。', metadata: { savedAsPlan: true, planKind: 'outline' } } })
    const create = (order: number, content: string, planId?: string) => planSaveTool.execute(ctx, {
      title: `第${order}章细纲`, content, planId, planKind: 'detail', parentPlanId: parent.id, expectedParentPlanHash: novelPlanHash(parent),
      target: { kind: 'future', targetOrderIndex: order },
    })
    await create(16, '木匣已经过桥。')
    const sixteen = await prisma.agentArtifact.findFirstOrThrow({ where: { runId: f.runId, title: '第16章细纲' } })
    await expect(create(17, '信使打开木匣核验来信。', sixteen.id)).resolves.toMatchObject({ display: { kind: 'planFile' } })
    await planReadTool.execute(ctx, { planId: sixteen.id })
    await expect(planSaveTool.execute(ctx, { title: '第17章细纲', mode: 'append', content: '她按约定回信。', target: null, parentPlanId: null }))
      .resolves.toMatchObject({ display: { kind: 'planDiff' } })
    await expect(planSaveTool.execute(ctx, { title: '第17章细纲', mode: 'append', planId: parent.id, content: '信留在驿站。' }))
      .resolves.toMatchObject({ display: { kind: 'planDiff' } })
    await expect(create(18, '驿卒取到了回信。', parent.id)).resolves.toMatchObject({ display: { kind: 'planFile' } })
    await expect(planSaveTool.execute(ctx, { title: '第17章细纲', planId: sixteen.id, content: '这一段不可悄悄替换另一份细纲。' }))
      .resolves.toMatchObject({ outcome: 'failed', failureCode: 'PLAN_TARGET_CONFLICT' })
    expect(await prisma.agentArtifact.findUnique({ where: { id: sixteen.id } })).toEqual(sixteen)
    expect(await prisma.agentArtifact.findUnique({ where: { id: parent.id } })).toEqual(parent)
    const plans = await prisma.agentArtifact.findMany({ where: { runId: f.runId, title: { in: ['第17章细纲', '第18章细纲'] } }, orderBy: { title: 'asc' } })
    expect(plans).toMatchObject([
      { title: '第17章细纲', content: '信使打开木匣核验来信。\n\n她按约定回信。\n\n信留在驿站。', metadata: { parentPlanId: parent.id, target: { targetOrderIndex: 17 } } },
      { title: '第18章细纲', content: '驿卒取到了回信。', metadata: { target: { targetOrderIndex: 18 } } },
    ])
  }), 30_000)

  it.each(['exact IDs', 'missing and previous IDs'] as const)('keeps chapters 16–18 separate with %s', scenario => fixture(async f => {
    const lease = await claim(f)
    const syntheticFetch = vi.fn()
    vi.stubGlobal('fetch', syntheticFetch)
    try {
      const parent = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: '合成父大纲',
        content: '三章依次过桥、传信、抵达驿站。', metadata: { savedAsPlan: true, planKind: 'outline' } } })
      const tools = [planReadTool, planSaveTool]
      const signal = new AbortController().signal
      const model = { tier: 'speed' as const, provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high' as const,
        routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) }
      const get = (order: number) => prisma.agentArtifact.findFirstOrThrow({ where: { runId: f.runId, title: `第${order}章细纲` } })
      const save = (id: string, order: number, content: string, args: object = {}) => ({ id, name: 'plan_save',
        arguments: JSON.stringify({ title: `第${order}章细纲`, content, ...args }) })
      const create = (order: number) => ({ planKind: 'detail', parentPlanId: parent.id, expectedParentPlanHash: novelPlanHash(parent),
        target: { kind: 'future', targetOrderIndex: order } })
      const initialContent = '守桥人打开侧门，他带着木匣过桥。'
      const omitted = scenario === 'missing and previous IDs'
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model, tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description,
          parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '连写十六、十七、十八章细纲' }, { role: 'assistant', content: null,
          toolCalls: [save('first', 16, initialContent, create(16))] }], successfulToolSignatures: [] } })
      await expect(executeDurableToolStep(lease, signal)).resolves.toMatchObject({ kind: 'tool', result: { display: { kind: 'planFile' } } })
      const sixteen = await get(16)
      const dispatch = async (calls: ReturnType<typeof save>[], expected: Array<'failed' | 'saved'>) => {
        const { frame } = await loadExecutionState(f.userId, f.runId)
        await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: calls }] } })
        for (const outcome of expected) {
          const step = await executeDurableToolStep(lease, signal)
          expect(step.kind).toBe('tool')
          if (step.kind === 'tool') expect(step.result.outcome === 'failed').toBe(outcome === 'failed')
        }
      }
      const secondContent = '他在桥北找到信使，将封口的短笺交给她。'
      await dispatch([save('second', 17, secondContent, { ...create(17), ...(omitted ? { planId: sixteen.id } : {}) }),
        { id: 'reference', name: 'plan_read', arguments: JSON.stringify({ planId: sixteen.id }) }], ['saved', 'saved'])
      const seventeen = await get(17)
      expect(await get(16)).toEqual(sixteen)
      const secondSection = '信使核对火漆后约定次日回报。'
      await dispatch([
        save('missing-id', 17, secondSection, { mode: 'append', ...(omitted ? {} : { planId: seventeen.id }) }),
        save('stale-hash', 17, '旧版本内容不会写入。', { mode: 'append', planId: omitted ? sixteen.id : seventeen.id,
          expectedContentHash: createHash('sha256').update(sixteen.content).digest('hex') }),
        save('stale-id', 17, '两人分别从南北小路离开。', { mode: 'append', planId: omitted ? sixteen.id : seventeen.id,
          expectedContentHash: createHash('sha256').update(`${secondContent}\n\n${secondSection}`).digest('hex') }),
        save('third', 18, '信使沿着堤岸抵达驿站。', { ...create(18), ...(omitted ? { planId: parent.id } : {}) }),
      ], ['saved', 'failed', 'saved', 'saved'])
      const eighteen = await get(18)
      await dispatch([save('complete-third', 18, '她在驿站收到下一封信。', { mode: 'append', planId: eighteen.id }),
        save('back-edit', 16, '守桥人核对木匣封条后打开侧门，他带匣过桥。', { planId: sixteen.id })], ['saved', 'saved'])
      expect(await get(16)).toMatchObject({ id: sixteen.id, content: '守桥人核对木匣封条后打开侧门，他带匣过桥。', metadata: { target: create(16).target } })
      expect(await get(17)).toMatchObject({ id: seventeen.id, content: `${secondContent}\n\n${secondSection}\n\n两人分别从南北小路离开。`,
        metadata: { target: create(17).target } })
      expect(await get(18)).toMatchObject({ id: eighteen.id, content: '信使沿着堤岸抵达驿站。\n\n她在驿站收到下一封信。', metadata: { target: create(18).target } })
      expect(await prisma.agentArtifact.findUnique({ where: { id: parent.id } })).toEqual(parent)
      expect(await prisma.agentArtifact.count({ where: { runId: f.runId, artifactType: 'chapterPlan' } })).toBe(4)
      expect((await loadExecutionState(f.userId, f.runId)).frame.state.phase).toBe('idle')
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(4)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
      expect(syntheticFetch).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  }), 45_000)
})

describe.runIf(available)('saved-cursor tool dispatch', () => {
  it.each(['settled', 'unknown-usage', 'unknown-result', 'stop-resume'] as const)('recovers pending provider %s without HTTP or a second charge', async scenario => {
    await fixture(async f => {
      let lease = await claim(f)
      const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, dailyUsedMilli: 0, bonusBalanceMilli: 0, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const initialized = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0,
        phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
      const operation = await preparePricedProviderOperation(lease, { key: 'exec:0', action: 'chat', request: {}, price: {
        version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000, rateCardId: 'recovery-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } } })
      await saveExecutionState(lease, { expectedRevision: 0, expectedHash: initialized.frame.snapshotHash,
        snapshot: { ...initialized.frame.state, phase: 'awaiting_operation', pendingOperationId: operation.id, turn: 1, nextOperationSequence: 1 } })
      const attempt = await prepareProviderAttempt(lease, { operationId: operation.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request: {} })
      await markProviderDispatched(lease, attempt.id)
      const identity = { userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash }
      if (scenario !== 'unknown-usage') await recordProviderUsage({ ...identity, revision: 1, usage: reported })
      if (scenario === 'unknown-result') {
        await recordProviderResult({ ...identity, outcome: 'unknown', result: { reason: 'transport_error' } })
        await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
        expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(1)
      } else {
        await recordProviderResult({ ...identity, outcome: 'succeeded', result: { content: '已保存的模型回答', reasoning: '', finishReason: 'stop', toolCalls: [],
          usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, promptCacheHitTokens: null, promptCacheMissTokens: null } } })
        if (scenario === 'stop-resume') {
          const oldLease = lease
          await pauseDurableTask(f.userId, f.runId)
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
          const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
          lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'worker-b')
          await expect(executeDurableToolStep(oldLease, new AbortController().signal)).rejects.toThrow()
        }
        expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'recovered', billing: { status: scenario === 'unknown-usage' ? 'pending' : 'settled' } })
        expect(await executeDurableToolStep(lease, new AbortController().signal)).toEqual({ kind: 'idle' })
        expect((await loadExecutionState(f.userId, lease.runId)).frame.state.messages.at(-1)).toMatchObject({ role: 'assistant', content: '已保存的模型回答' })
      }
      expect(fetch).not.toHaveBeenCalled()
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(scenario === 'settled' || scenario === 'stop-resume' ? 1 : 0)
    })
  })
  it.each(['chapter', 'chapter-conflict', 'plan', 'plan-conflict', 'approved', 'denied', 'chapter-no-baseline', 'plan-no-baseline', 'plan-implicit', 'stage-protected', 'stage-denied', 'stage-conflict'] as const)('%s selects read then write without caller-supplied baseline', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await fixture(async f => {
      const lease = await claim(f)
      const plan = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: '计划', content: '原始计划正文', metadata: { savedAsPlan: true } } })
      const isPlan = scenario.startsWith('plan')
      const staged = scenario.startsWith('stage-')
      const premature = scenario.endsWith('no-baseline') || scenario === 'plan-implicit'
      const reader = isPlan ? planReadTool : chapterReadTool
      const writer = isPlan ? planSaveTool : chapterWriteTool
      const tools = [reader, writer]
      const readArgs = isPlan ? { planId: plan.id } : { chapterId: f.chapterId }
      const writeArgs = isPlan ? { planId: plan.id, title: '计划', content: '已核验的新计划正文' } : { chapterId: f.chapterId, content: '已核验的新正文' }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: ['approved', 'denied', 'stage-denied'].includes(scenario) && tool.name === writer.name ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: scenario === 'stage-protected' ? [f.chapterId] : [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '核对并修改' }, { role: 'assistant', content: null, toolCalls: [
            ...(premature ? [{ id: 'premature-write', name: writer.name, arguments: JSON.stringify(scenario === 'plan-implicit' ? { title: '计划', content: '试图凭标题覆盖' } : writeArgs) }] : []),
            { id: 'read', name: reader.name, arguments: JSON.stringify(readArgs) },
            ...(staged ? [{ id: 'start', name: writer.name, arguments: JSON.stringify({ ...writeArgs, content: '第一段', writeBatchId: 'replace:test:1' }) }] : []),
            { id: 'write', name: writer.name, arguments: JSON.stringify(staged ? { ...writeArgs, writeBatchId: 'replace:test:2', writeBatchFinal: true } : writeArgs) },
          ] }], successfulToolSignatures: [] } })
      const signal = new AbortController().signal
      if (premature) {
        expect(await executeDurableToolStep(lease, signal)).toMatchObject({ kind: 'tool', result: { outcome: 'failed', ...(scenario === 'plan-implicit' ? {} : { summary: '需要先读取目标，未执行写入' }) } })
        const failed = await loadExecutionState(f.userId, f.runId)
        expect(failed.frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'premature-write', content: expect.stringContaining(reader.name) })
        expect((isPlan ? await prisma.agentArtifact.findUniqueOrThrow({ where: { id: plan.id } }) : await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe(isPlan ? '原始计划正文' : '原文')
      }
      expect(await executeDurableToolStep(lease, signal)).toMatchObject({ kind: 'tool', result: { observedState: { kind: isPlan ? 'plan' : 'chapter' } } })
      if (staged) {
        expect((await executeDurableToolStep(lease, signal)).kind).toBe('context')
        const state = (await loadExecutionState(f.userId, f.runId)).frame.state
        if (scenario === 'stage-protected') {
          expect(state.replacementDraft).toBeUndefined()
          expect((await executeDurableToolStep(lease, signal)).kind).toBe('context')
          expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: writer.name } })).toBe(0)
          expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
          return
        }
        expect(state.replacementDraft?.parts).toEqual(['第一段'])
      }
      if (scenario.endsWith('conflict')) {
        if (isPlan) await prisma.agentArtifact.update({ where: { id: plan.id }, data: { content: '作者并发修改' } })
        else await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者并发修改', revision: { increment: 1 } } })
      }
      if (scenario === 'approved' || scenario.endsWith('denied')) {
        const waiting = await executeDurableToolStep(lease, signal)
        expect(waiting.kind).toBe('waiting_approval')
        expect(await executeDurableToolStep(lease, signal)).toEqual(waiting)
        if (waiting.kind !== 'waiting_approval') throw new Error('Missing approval')
        await expect(resolveDurableApproval({ userId: f.userId, runId: f.runId, requestId: undefined as unknown as string, callId: 'write', approved: true, alwaysAllow: false })).rejects.toMatchObject({ code: 'RUNTIME_INPUT_INVALID' })
        await resolveDurableApproval({ userId: f.userId, runId: f.runId, requestId: waiting.approvalId, callId: 'write', approved: scenario === 'approved', alwaysAllow: false })
      }
      const written = await executeDurableToolStep(lease, signal)
      expect(written.kind).toBe('tool')
      if (written.kind === 'tool') expect(written.result.outcome === 'failed').toBe(scenario.endsWith('conflict') || scenario.endsWith('denied'))
      expect(await executeDurableToolStep(lease, signal)).toEqual({ kind: 'idle' })
      const final = (await loadExecutionState(f.userId, f.runId)).frame
      expect(final.revision).toBe(staged ? 7 : premature ? 8 : 6)
      if (scenario === 'stage-denied') expect(final.state.replacementDraft).toBeUndefined()
      if (scenario === 'stage-conflict') expect(final.state.replacementDraft?.parts).toEqual(['第一段'])
      const saved = isPlan ? await prisma.agentArtifact.findUniqueOrThrow({ where: { id: plan.id } }) : await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      expect(saved.content).toBe(scenario.endsWith('conflict') ? '作者并发修改' : scenario.endsWith('denied') ? '原文' : writeArgs.content)
    })
  }, 30_000)
})

describe.runIf(available)('durable actual reads', () => {
  it.each(['novel', 'summaries', 'memory', 'structure'] as const)('%s dispatches and replays its original DB observation', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const tool = scenario === 'structure' ? structureOutlineTool : scenario === 'novel' ? novelGetContextTool : scenario === 'memory' ? memorySearchTool : chapterListSummariesTool
      const args = scenario === 'novel' || scenario === 'structure' ? {} : scenario === 'memory' ? { query: '原章' } : { count: 2 }
      const memory = scenario === 'memory' ? await prisma.projectMemoryEntry.create({ data: { novelId: f.novelId, memoryType: 'chapterSummary', title: '原章', content: '原章的已保存记忆' } }) : null
      const initial = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'review', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '读取原作品' }, { role: 'assistant', content: null, toolCalls: [{ id: 'read', name: tool.name, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
      const first = await executeDurableToolStep(lease, new AbortController().signal)
      if (first.kind !== 'tool') throw new Error('Expected tool result')
      expect(first.result.output).toContain(scenario === 'structure' ? '结构校验通过' : '原章')
      await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: '后来修改的章节', summary: '后来修改的摘要', ...(scenario === 'structure' ? { orderIndex: 3 } : {}) } })
      await prisma.novel.update({ where: { id: f.novelId }, data: { title: '后来修改的作品' } })
      if (memory) await prisma.projectMemoryEntry.update({ where: { id: memory.id }, data: { content: '后来修改的记忆' } })
      const ctx: ToolContext = { ...f, callId: 'read', mode: 'review', creativeFreedom: 'balanced', qualityMode: 'premium', signal: new AbortController().signal, emit: () => {},
        toolAuthority: new Map([[tool.name, { permission: 'allow', alwaysConfirm: false, dangerous: false }]]),
        durableRead: { lease, operationKey: `exec:${initial.frame.state.nextOperationSequence}`, cursor: { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash } } }
      const replay = scenario === 'structure' ? await structureOutlineTool.execute(ctx, {}) : scenario === 'novel' ? await novelGetContextTool.execute(ctx, {}) : scenario === 'memory' ? await memorySearchTool.execute(ctx, { query: '原章' }) : await chapterListSummariesTool.execute(ctx, { count: 2 })
      expect(replay.output).toBe(first.result.output)
      if (scenario === 'structure') {
        expect(replay.validationEvidence).toEqual(first.result.validationEvidence)
        const fresh = await getStructureReportObservation(f.userId, f.novelId)
        expect(fresh.report.valid).toBe(false)
        expect(fresh.stateHash).not.toBe(replay.validationEvidence?.stateHash)
      }
      expect(await prisma.agentOperation.count({ where: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } })).toBe(1)
      expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(4)
    })
  })
  it.each(['chapter', 'plan', 'chapter-missing', 'plan-missing'] as const)('%s preserves the original observation on replay', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const plan = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: '读取计划', content: '原计划正文', metadata: { savedAsPlan: true } } })
      const tool = scenario.startsWith('chapter') ? chapterReadTool : planReadTool
      const args = scenario.startsWith('chapter') ? { chapterId: scenario.endsWith('missing') ? 'missing' : f.chapterId } : { planId: scenario.endsWith('missing') ? 'missing' : plan.id }
      const state = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'review', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [f.chapterId], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '读取' }, { role: 'assistant', content: null, toolCalls: [{ id: 'read-call', name: tool.name, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
      const ctx: ToolContext = { ...f, callId: 'read-call', mode: 'review', creativeFreedom: 'balanced', qualityMode: 'premium', emit: () => {}, signal: new AbortController().signal,
        toolAuthority: new Map([[tool.name, { permission: 'allow', alwaysConfirm: false, dangerous: false }]]),
        durableRead: { lease, operationKey: `exec:${state.frame.state.nextOperationSequence}`, cursor: { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash } } }
      const result = await tool.execute(ctx, args)
      expect(result.outcome === 'failed').toBe(scenario.endsWith('missing'))
      if (scenario === 'chapter') expect(result.observedState).toMatchObject({ kind: 'chapter', id: f.chapterId })
      if (scenario === 'plan') expect(result.observedState).toEqual({ kind: 'plan', id: plan.id, hash: planTargetHash(plan) })
      await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者新正文', revision: { increment: 1 } } })
      await prisma.agentArtifact.update({ where: { id: plan.id }, data: { content: '作者新计划' } })
      expect(await tool.execute(ctx, args)).toEqual(result)
      expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(4)
      expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(1)
    })
  }, 30_000)
})

describe.runIf(available)('durable chapter creation', () => {
  it.each(['empty', 'edited', 'unobserved'] as const)('uses only the empty edition shown at admission (%s)', scenario =>
    novelFixture(async f => {
      vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
      const lease = await claim(f)
      const where = { id: f.chapterId }
      const { revision } = await prisma.chapter.update({ where, data: { content: '', wordCount: 0, revision: { increment: 1 } } })
      const tool = chapterWriteTool
      await initializeExecutionState(lease, { configuration: {
        version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }],
        protectedChapterIds: [], pinnedSkillVersions: [],
      }, snapshot: {
        version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        ...(scenario === 'unobserved' ? {} : { initialEmptyChapter: { id: f.chapterId, revision } }),
        messages: [{ role: 'user', content: '写当前章' }, { role: 'assistant', content: null, toolCalls: [
          { id: 'write', name: tool.name, arguments: JSON.stringify({ chapterId: f.chapterId, content: '今晚开张。' }) },
        ] }], successfulToolSignatures: [],
      } })
      if (scenario === 'edited') await prisma.chapter.update({ where, data: { content: '作者新稿', revision: { increment: 1 } } })
      await executeDurableToolStep(lease, new AbortController().signal)
      expect((await prisma.chapter.findUniqueOrThrow({ where })).content).toBe(
        scenario === 'edited' ? '作者新稿' : scenario === 'empty' ? '今晚开张。' : '')
      if (scenario === 'unobserved') {
        const result = (await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)
        expect(result).toMatchObject({ role: 'tool', argumentRejected: true })
      }
    }))

  it.each(['volume-chain', 'volume-protected'] as const)('%s creates once through the original structural path', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await novelFixture(async f => {
      const lease = await claim(f)
      const tools = [volumeCreateTool, volumeListTool, chapterCreateTool, chapterWriteTool]
      const args = { title: '新卷', ...(scenario === 'volume-protected' ? { position: 1 } : {}) }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: scenario === 'volume-protected' ? [f.chapterId] : [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '新卷写作' },
          { role: 'assistant', content: null, toolCalls: [{ id: 'create-volume', name: 'volume_create', arguments: JSON.stringify(args) }, { id: 'duplicate-volume', name: 'volume_create', arguments: JSON.stringify(args) }, { id: 'list', name: 'volume_list', arguments: '{}' }] }], successfulToolSignatures: [] } })
      const created = await executeDurableToolStep(lease, new AbortController().signal)
      if (created.kind !== 'tool') throw new Error('Expected volume result')
      if (scenario === 'volume-protected') {
        expect(created.result.outcome).toBe('failed')
        expect(await prisma.volume.count({ where: { novelId: f.novelId } })).toBe(1)
        return
      }
      const observed = created.result.observedState
      if (observed?.kind !== 'volume') throw new Error('Missing volume observation')
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { observedState: observed } })
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { output: expect.stringContaining('新卷') } })
      expect(await prisma.volume.count({ where: { novelId: f.novelId } })).toBe(2)
      let frame = (await loadExecutionState(f.userId, f.runId)).frame
      await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state, messages: [...frame.state.messages,
        { role: 'assistant', content: null, toolCalls: [{ id: 'chapter', name: 'chapter_create', arguments: JSON.stringify({ title: '新卷首章', volumeId: observed.id }) }] }] } })
      const chapterResult = await executeDurableToolStep(lease, new AbortController().signal)
      if (chapterResult.kind !== 'tool' || chapterResult.result.observedState?.kind !== 'chapter') throw new Error('Missing chapter')
      const chapterId = chapterResult.result.observedState.id
      frame = (await loadExecutionState(f.userId, f.runId)).frame
      await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state, messages: [...frame.state.messages,
        { role: 'assistant', content: null, toolCalls: [{ id: 'write', name: 'chapter_write', arguments: JSON.stringify({ chapterId, content: '新卷正文已写入' }) }] }] } })
      await executeDurableToolStep(lease, new AbortController().signal)
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toMatchObject({ volumeId: observed.id, content: '新卷正文已写入', orderInVolume: 1 })
    })
  })
  it.each(['create', 'with-content', 'duplicate', 'protected', 'missing-volume', 'effect-gap'] as const)('%s uses atomic creation and original baseline', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await novelFixture(async f => {
      const lease = await claim(f)
      const args = { title: '新增章', ...(scenario === 'with-content' ? { content: '创建时已有正文' } : {}), ...(scenario === 'protected' ? { position: 1 } : {}), ...(scenario === 'missing-volume' ? { volumeOrder: 99 } : {}) }
      const tools = [chapterCreateTool, chapterWriteTool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: scenario === 'protected' ? [f.chapterId] : [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '新增章节' }, { role: 'assistant', content: null, toolCalls: [{ id: 'create', name: 'chapter_create', arguments: JSON.stringify(args) },
            ...(scenario === 'duplicate' ? [{ id: 'duplicate', name: 'chapter_create', arguments: JSON.stringify(args) }] : [])] }], successfulToolSignatures: [] } })
      if (scenario === 'effect-gap') {
        const original = runtimeOperations.commitOperationEffect
        vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, hash, work) => original(token, id, hash, async tx => { await work(tx); throw new Error('fixture after creation') }))
        await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow('fixture after creation')
        expect(await prisma.chapter.count({ where: { novelId: f.novelId } })).toBe(1)
        expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(0)
      }
      const created = await executeDurableToolStep(lease, new AbortController().signal)
      if (created.kind !== 'tool') throw new Error('Expected creation observation')
      if (scenario === 'protected' || scenario === 'missing-volume') {
        expect(created.result.outcome).toBe('failed')
        expect(await prisma.chapter.count({ where: { novelId: f.novelId } })).toBe(1)
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).orderIndex).toBe(1)
        return
      }
      const observation = created.result.observedState
      if (observation?.kind !== 'chapter') throw new Error('Expected created chapter baseline')
      if (scenario === 'with-content') expect((await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId, action: 'chapter_create' } } })).result).toMatchObject({ progress: { kind: 'content_revision', targetId: observation.id } })
      if (scenario === 'duplicate') {
        const duplicate = await executeDurableToolStep(lease, new AbortController().signal)
        expect(duplicate).toMatchObject({ kind: 'tool', result: { observedState: observation } })
      }
      expect(await prisma.chapter.count({ where: { novelId: f.novelId } })).toBe(2)
      const frame = (await loadExecutionState(f.userId, f.runId)).frame
      await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state, messages: [...frame.state.messages,
        { role: 'assistant', content: null, toolCalls: [{ id: 'write', name: 'chapter_write', arguments: JSON.stringify({ chapterId: observation.id, content: '新章实际正文' }) }] }] } })
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { display: { kind: 'chapterDiff', chapterId: observation.id, after: '新章实际正文' } } })
      expect((await prisma.chapter.findUniqueOrThrow({ where: { id: observation.id } })).content).toBe('新章实际正文')
    })
  })
})

describe.runIf(available)('durable actual plan writes', () => {
  it.each(['create', 'missing-kind', 'legacy-prepared-create', 'update', 'conflict', 'missing', 'placeholder', 'review', 'append', 'append-stale'] as const)('%s', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const existing = ['update', 'conflict', 'append', 'append-stale'].includes(scenario) ? await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: '原计划', content: '原始完整计划', metadata: { savedAsPlan: true } } }) : null
      const args = { ...(existing || scenario === 'missing-kind' || scenario === 'legacy-prepared-create' ? {} : { planKind: 'outline' as const }), title: '章节规划', content: scenario === 'placeholder' ? 'placeholder' : '第一场景审俘，第二场景核对口供，第三场景整理证据。',
        ...(existing ? { planId: existing.id } : scenario === 'missing' ? { planId: 'missing-plan' } : {}),
        ...(scenario.startsWith('append') ? { mode: 'append' as const, expectedContentHash: createHash('sha256').update(scenario === 'append-stale' ? '过期正文' : existing!.content).digest('hex') } : {}) }
      const mode = scenario === 'review' ? 'review' as const : 'plan' as const
      const state = await initializeExecutionState(lease, { configuration: { version: 1, mode, agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1', reasoningEffort: 'high' }) },
        tools: [{ type: 'function', function: { name: 'plan_save', description: planSaveTool.description, parameters: z.toJSONSchema(planSaveTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: 'plan_save', permission: mode === 'review' ? 'deny' : 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '规划' }, { role: 'assistant', content: null, toolCalls: [{ id: 'plan-call', name: 'plan_save', arguments: JSON.stringify({ arguments: args }) }] }], successfulToolSignatures: [] } })
      const ctx: ToolContext = { ...f, callId: 'plan-call', mode, creativeFreedom: 'balanced', qualityMode: 'premium', emit: () => {}, signal: new AbortController().signal,
        toolAuthority: new Map([['plan_save', { permission: mode === 'review' ? 'deny' : 'allow', alwaysConfirm: false, dangerous: false }]]),
        durablePlan: { lease, operationKey: `exec:${state.frame.state.nextOperationSequence}`, cursor: { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash }, expected: { id: existing?.id ?? null, hash: existing ? planTargetHash(existing) : null } } }
      if (scenario === 'conflict') await prisma.agentArtifact.update({ where: { id: existing!.id }, data: { content: '作者修改后的计划' } })
      if (scenario === 'review') {
        await expectToolDenied(planSaveTool.execute(ctx, args), { code: 'RUNTIME_EFFECT_NOT_AUTHORIZED' })
        expect(await prisma.agentOperation.count({ where: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } })).toBe(0)
        return
      }
      if (scenario === 'legacy-prepared-create') await prepareToolCursorOperation(lease, ctx.durablePlan!.cursor, {
        key: `exec:${state.frame.state.nextOperationSequence}`, action: 'plan_save', callId: 'plan-call', targetId: f.novelId, effectDomain: 'plan', effectiveArgs: args,
        normalize: raw => Object.fromEntries(Object.entries(planSaveTool.parameters.parse(planSaveTool.coerceArgs!(raw))).filter(([, value]) => value !== undefined)),
        operationInput: runtimeJson({ callId: 'plan-call', novelId: f.novelId, args, expected: { id: null, hash: null } }).value,
      })
      const result = await planSaveTool.execute(ctx, args)
      expect(await planSaveTool.execute(ctx, args)).toEqual(result)
      const failed = ['missing-kind', 'conflict', 'missing', 'placeholder', 'append-stale'].includes(scenario)
      expect(result.outcome === 'failed').toBe(failed)
      expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(4)
      const artifacts = await prisma.agentArtifact.findMany({ where: { runId: f.runId } })
      expect(artifacts).toHaveLength(existing || !failed ? 1 : 0)
      if (!failed) {
        if (scenario === 'legacy-prepared-create') expect(artifacts[0].metadata).toEqual({ savedAsPlan: true })
        expect(artifacts[0].content).toBe(scenario === 'append' ? `${existing!.content}\n\n${args.content}` : args.content)
        const receipt = await prisma.agentEffectReceipt.findFirst({ where: { operation: { taskRootId: f.rootId } } })
        expect(receipt?.result).toMatchObject({ progress: { kind: 'content_revision', targetId: artifacts[0].id } })
      } else if (existing) expect(artifacts[0].content).toBe(scenario === 'conflict' ? '作者修改后的计划' : existing.content)
    })
  }, 30_000)
})

describe.runIf(available)('durable pre-execution rejection', () => {
  it.each(['incomplete', 'invalid', 'denied', 'unpublished', 'valid', 'approval', 'wrong-call', 'atomic-gap', 'schema-invalid', 'current-schema-invalid', 'schema-coerced', 'coercion-fault', 'scene-five-valid', 'scene-invalid'] as const)('%s', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const scene = scenario.startsWith('scene-')
      const name = scene ? 'scene_task_build' : 'chapter_read'
      const syntheticScene = (goal: string) => ({ purpose: '让守军从城门撤往水渠', goal, obstacle: '城门被封锁',
        choice: '改走水渠', cost: '放弃补给车，人员无新增伤亡', turn: '撤离队抵达水渠入口' })
      const raw = scene ? JSON.stringify({ arguments: { tasks: scenario === 'scene-five-valid'
        ? Array.from({ length: 5 }, (_, index) => syntheticScene(`场景${index + 1}`)) : [syntheticScene('守城'), null] } }) : scenario === 'invalid' ? '{' : '{}'
      const parameters = scene ? sceneTaskBuildTool.parameters : z.object({ chapterId: z.string().min(1) })
      const candidate: AgentTool = { name, title: '读取', description: '', parameters, readOnly: !scene,
        permission: { build: 'allow', plan: 'allow', review: 'allow' }, execute: vi.fn(async () => ({ output: '不能执行' })),
        ...(scene ? { coerceArgs: sceneTaskBuildTool.coerceArgs } : {}),
        ...(scenario === 'schema-coerced' ? { coerceArgs: () => ({ chapterId: f.chapterId }) } : {}),
        ...(scenario === 'coercion-fault' ? { coerceArgs: () => { throw new Error('fixture normalizer failed') } } : {}) }
      const hasValidator = scene || scenario.startsWith('schema-') || scenario === 'current-schema-invalid' || scenario === 'coercion-fault'
      const initial = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }) },
        tools: scenario === 'unpublished' ? [] : [{ type: 'function', function: { name, description: '', parameters: hasValidator && scenario !== 'current-schema-invalid' ? z.toJSONSchema(parameters, { io: 'input' }) : { type: 'object' } } }],
        toolAuthority: [{ name, permission: scenario === 'denied' || scenario === 'atomic-gap' ? 'deny' : scenario === 'approval' ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '读取' }, { role: 'assistant', content: null, toolCalls: [{ id: 'call', name, arguments: raw, ...(scenario === 'incomplete' ? { incomplete: true } : {}) }] }], successfulToolSignatures: [] } })
      const cursor = { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash }
      if (scenario === 'atomic-gap') await prisma.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: f.rootId, runId: f.runId, eventKey: `state:${f.rootId}:${cursor.expectedRevision + 1}`, type: 'fixture-conflict', payload: {} } })
      const invoke = () => rejectToolCursorCall(lease, cursor, scenario === 'wrong-call' ? 'other' : 'call', hasValidator ? candidate : undefined)
      if (['valid', 'approval', 'wrong-call', 'atomic-gap', 'schema-coerced', 'coercion-fault', 'scene-five-valid'].includes(scenario)) {
        await expect(invoke()).rejects.toThrow()
        expect(await prisma.agentOperation.count({ where: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } })).toBe(0)
        expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(initial.frame.revision)
        return
      }
      const rejected = await invoke()
      expect(candidate.execute).not.toHaveBeenCalled()
      expect(rejected.receipt.result).toMatchObject({ outcome: 'failed', effectApplied: false })
      const reduced = await reduceExecutionReceipt(lease, { expectedRevision: rejected.pending.revision, expectedHash: rejected.pending.snapshotHash, operationId: rejected.operation.id })
      expect(reduced.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'call' })
      const rejectedArgs = ['incomplete', 'invalid', 'schema-invalid', 'current-schema-invalid', 'scene-invalid'].includes(scenario)
      expect('argumentRejected' in reduced.state.messages.at(-1)!).toBe(rejectedArgs)
      if (scenario === 'schema-invalid' || scenario === 'current-schema-invalid') {
        expect(reduced.state.messages.at(-1)?.content).toContain('chapterId:')
        expect(reduced.state.messages.at(-1)?.content).toContain('参数字段校验失败')
      }
      if (scene) {
        expect(reduced.state.messages.at(-1)?.content).toContain('tasks.1:')
        expect(reduced.state.messages.at(-1)?.content).toContain('参数字段校验失败')
      }
      expect(reduced.state).toMatchObject({ phase: 'idle', turn: initial.frame.state.turn, nextOperationSequence: initial.frame.state.nextOperationSequence + 1 })
      const replay = await invoke()
      await reduceExecutionReceipt(lease, { expectedRevision: replay.pending.revision, expectedHash: replay.pending.snapshotHash, operationId: replay.operation.id })
      expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(initial.frame.revision + 2)
      expect(await prisma.agentOperation.count({ where: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } })).toBe(1)
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'effect.committed' } })).toBe(0)
      expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
    })
  }, 30_000)
})

