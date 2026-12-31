import { agentWork, taskOutputLimit } from './task-output-policy.js'
import { studioCommitted } from './studio-events.js'
import { eligibleStyleFiles, requestsWritingSkill, studyFiles } from '../../../shared/style-study-intent.js'
import { currentImportFiles } from '../../../shared/novel-import-intent.js'
import { historyFrame } from './stream-sync.js'
import { recordCreationFailure } from '../creation-failure.js'
import { omitAgentCreditAmounts } from '../public-credit-privacy.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { selectWeightedModelRuntime } from '../model-weighted-routing.js'
import { freezeWritingScope } from './writing-scope.js'
import { enableAgentWritingScope } from './agent-writing-scope.js'
import { readLegacyAttachmentResumeNote } from './legacy-attachment-resume.js'
import { hasNovelDirectionDelivery, isEmptyNovelMetadata, novelSetupBaseline } from './novel-initialization.js'
import { isInternalAgentArtifact } from './artifact-visibility.js'
import { syncBuiltinSkillCatalog } from './skills/service.js'
import { readAuthorEnded } from './author-ended.js'
import { readRunOutcome } from './run-outcome.js'
import { hasAuthorEnded } from './completion-guard.js'
import { PROVIDER_SERVICE_UNAVAILABLE_MESSAGE } from '../../../shared/agent-interruption.js'
import { isLegacyContinuationRun, readLegacyContinuationResolution, type LegacyContinuationRetirement } from './legacy-continuation-target.js'
import type { Response } from 'express'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { startAgentLoopRunSchema, taskSpecSchema } from '../../../shared/contracts/index.js'
import { DEFAULT_CREATIVE_FREEDOM } from '../../../shared/contracts/agent-window-configuration.js'
import { admissionModelOverride } from './model-assignment-admission.js'
import { MAIN_RUN_FILTER, prepareChildGrantDeletion, verifyChildGrant } from './runtime-child.js'
import { dispatchDurableChild } from './runtime-child-tools.js'

import { Prisma, type AgentRun as AgentRunRecord } from '@prisma/client'
import { projectAgentAuthorText } from '../../../shared/agent-author-view.js'

import type {
  AgentActionHandoff,
  AgentActionPlan,
  AgentActionResponse,
  AgentArtifact,
  AgentArtifactApplyStrategy,
  AgentExecutionAgent,
  AgentExecutionMode,
  AgentQuestionDecision,
  PendingAgentQuestion,
  ResolveAgentQuestionResponse,
  AgentRouteDecision,
  AgentRuleBundle,
  AgentRun,
  AgentRunStatus,
  AgentSession,
  AgentSessionArtifactHistoryItem,
  AgentSessionRunStatusPayload,
  AgentStoryMemoryDigest,
  AgentStreamEvent,
  AgentWorkspaceToolPolicy,
  CreateAgentSessionRequest,
  CreditModelTier,
  ModelReasoningEffort,
  ProjectMemoryEntry,
  StartAgentLoopRunRequest,
  StartAgentLoopRunResponse,
  UpdateAgentSessionRequest,
} from '../../../shared/contracts/index.js'
import { env } from '../../config/env.js'
import { assertManagedAttachmentsAccess } from '../agent-attachment-storage.js'
import { assertTaskAuthorizationRuntimeReady } from './task-authorization.js'
import { assertLegacyRuntimeCompatible } from './runtime-identity.js'
import { fenceLocallyStoppedLegacyRun, pauseDurableTask, pauseDurableTaskForAttention, pauseLegacyOrphanRun, recoverLegacyOrphanRun } from './runtime-lifecycle.js'
import { hasProviderServiceUnavailableReceipt } from './runtime-model-failover.js'
import { resumeDurableTask } from './runtime-resume.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { activeChapterScope } from '../data/internal.js'
import { assertAgentManuscriptCurrent, assertAgentManuscriptRevisionCurrent } from './manuscript-scope.js'
import { recoverRunElapsedMs } from './checkpoint.js'
import { DataAccessError, prisma } from '../prisma.js'
import { assertAdmittedModelVersion, assertQueuedModelVersion, assertRunModelNotArchived, freshSystemModelTier } from '../model-lifecycle.js'
import { readBoundModelPrice, tokenPriceSchema } from '../billing/token-price.js'
import { assertCreditAccess, getDefaultAgentModelTier, getModelTierRuntime } from '../credits.js'
import { getRunEventBus, readPersistedEventBatches, readReplayFallback, replayUsage, prepareRunEventResume, loadServerRunNotices, publicRunEvent } from './events.js'
import {
  countActiveRunsByUser,
  getActiveRun,
  hasActiveRunInSession,
  stopAgentRun,
  stopActiveRunsInSession,
  registerActiveRun,
  deregisterActiveRun,
} from './active-runs.js'
import { ownScheduledConnection, stopOwnedConnection, NetworkStop } from './connection-owner.js'
import { chooseNewExecutionPlacement, hasIndependentObserverLifetime, isCloudExecutionPlacement, isDeviceExecutionPlacement, readRunExecutionPlacement } from './execution-placement.js'
import { acquireRunLease, releaseRunLease, withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { databaseNow, isRuntimeSerializationConflict, runtimeFailureDetail, runtimeJsonHash, runtimeTransaction } from './runtime-common.js'
import { executeAgentRun } from './loop.js'
import { resolveApproval, resolveQuestionAnswer } from './permissions.js'
import { resolveDurableApproval } from './runtime-approval.js'
import { hasCancelledDurableQuestion, readPendingDurableQuestion, recordQuestionWake, resolveDurableQuestion } from './runtime-question.js'
import { readCompletedQuestionDecision, readPendingCompletedQuestion, recordCompletedQuestionDecision } from './runtime-question-followup.js'
import { interactiveRunSlots, QUESTION_CLOSING_ROOT_STATUS } from './run-slots.js'
import { streamDurableRun } from './runtime-stream.js'
import { fallbackSessionTitle, isDefaultSessionTitle } from './session-title.js'
import { withUserRunLock } from './run-lock.js'
import { admitGoalRun, bindGoalRun, type GoalRunAdmission } from './goal-run-admission.js'
import { assertGoalFence, readGoalExecution } from './goal-fence.js'
import { readHumanAdmission, withHumanAdmission, type ClientPlacementProtocol } from './goal-activation-authority.js'
import { authorRequestModel } from './message-client-request.js'
import { addNextPromptInstruction, allowsModelNextPrompt, allowsNextPrompt } from './next-prompt.js'
import { freezeModelAssignments, readRecentComposerModel, resolveAssignedModel, resolveComposerModelChoice } from './model-assignments.js'
import { getWindowConfiguration } from './window-configuration.js'
import { frozenModelAssignmentsSchema, agentModelSelectionSchema } from '../../../shared/contracts/agent-model-assignments.js'
import { buildTaskSpec } from './task-spec.js'
import { freezeTaskCapabilities } from './task-capabilities.js'
import { applyDeviceModelToolWindow, deviceToolWork } from './runtime-device-tool-window.js'
import { chooseDeviceToolWindow } from '../../../shared/contracts/agent-device-tool-window.js'
import { readClaimedSchedule, scheduleTriggerKey, type ScheduleInvocation } from './runtime-schedule-source.js'
import { isFreshDurableAdmissionEnabled } from './fresh-durable-rollout.js'
import { readAdmittedWritingWorkflows } from './sequential-writing-rollout.js'

/**
 * Agent Loop 新链路的路由服务层（plan/13 §4.9）。
 * 阶段 K：legacy 链路（agent-service.ts）已物理删除，本文件是 Agent 服务层唯一入口；
 * sessions CRUD 与历史回放自 legacy 迁入（行为原样保留，供任务窗口体系消费）。
 * 阶段 P3：计划产物拆至 plan-artifacts.ts、会话消息/删除/回滚拆至 session-messages.ts。
 */

export type StartLoopRunOptions = {
  /** Issued only by the authenticated HTTP boundary, never inferred from user-role messages. */
  humanOrigin?: 'http'
  /** Compatibility claim only. Queue dispatch reads its own committed source. */
  clientPlacementProtocol?: ClientPlacementProtocol
  /**
   * 并发额度作用域：interactive=作者手工发起（受 agentUserMaxConcurrent 约束）；
   * orchestration=task_spawn / task_send 拉起的跨任务编排，改用编排专用上限（主控 + 派生窗口）。
   * 分开的理由：不能为了并行编排而放宽普通交互的额度，否则手工连点就能把模型并发打满。
   */
  concurrencyScope?: 'interactive' | 'orchestration'
  queuedRequest?: { id: string; revision: number; independent?: true }
  /** Internal scheduler capability; never part of an HTTP or model-tool schema. */
  goal?: GoalRunAdmission
  schedule?: ScheduleInvocation
  completedQuestion?: Omit<Parameters<typeof readCompletedQuestionDecision>[1], 'userId'>
}

const durableProcessOwner = `api:${randomUUID()}`

// Internal profiles/budgets are not added to the public HTTP schema.
const persistedStartSchema = startAgentLoopRunSchema.extend({
  prompt: z.string().trim().min(1).max(24_000),
  agentProfile: z.enum(['orchestrator', 'research', 'continuity', 'quality', 'lore']).optional(),
  tokenBudget: z.number().int().positive().optional(),
  modelAssignments: frozenModelAssignmentsSchema.optional(),
})

function hasLibrarySelection(input: StartAgentLoopRunRequest) {
  return Boolean(input.contextRefs?.some(ref => ['create_skill', 'create_style', 'style'].includes(ref.kind)))
}

function readAdmittedStart(run: AgentRunRecord): StartAgentLoopRunRequest | undefined {
  if (run.startRequest == null) return undefined
  const parsed = persistedStartSchema.safeParse(run.startRequest)
  if (!parsed.success || parsed.data.sessionId !== run.sessionId || parsed.data.novelId !== run.novelId
    || (parsed.data.chapterId?.trim() || null) !== run.chapterId || parsed.data.mode !== (run.mode === 'act' ? 'build' : run.mode)) {
    throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '已保存的启动请求损坏或与任务范围不一致，不能从摘要猜测恢复。')
  }
  return parsed.data
}

/** Internal bootstrap, kept separate from public activation. It reuses the
 * existing context assembler and session policy; no reduced tool list or new
 * model-selected task objective is manufactured for the durable executor. */
export async function initializePersistedLoopRun(userId: string, runId: string, supplied?: StartAgentLoopRunRequest, deviceLease?: RunLeaseToken) {
  const { runtimeJson, runtimeTransaction, lockOwnedRun } = await import('./runtime-common.js')
  const { initializeDurableTask } = await import('./runtime-identity.js')
  const { initializeExecutionState, loadExecutionState } = await import('./runtime-state.js')
  const { buildTaskSpec } = await import('./task-spec.js')
  const { taskSpecSchema } = await import('../../../shared/contracts/task-spec-contracts.js')
  const { applySessionToolPolicy, getAgentDefinition, getToolsForAgent, governedPolicyKey } = await import('./agents.js')
  const { resolveAgent2FeatureFlags } = await import('../agent2-feature-flags.js')
  const { assembleContext, insertSubagentCatalog } = await import('./context.js')
  const { estimateToolDefinitionTokens, estimateChatMessageTokens } = await import('./context-budget.js')
  const { isTextOnlyModel } = await import('./public-web-verification.js')
  const { allowedSessionMaterialReads, snapshotToolAuthority, intersectToolAuthority, restrictToolsToTask } = await import('./tool-authority.js')
  const { toOpenAITools } = await import('./tools/registry.js')
  const { executionContextReadForTask } = await import('./tools/task-context-tools.js')
  const { ORCHESTRATION_TOOL_NAMES } = await import('./tools/task-orchestration-tools.js')
  const { freezeExecutionModel } = await import('./runtime-admission-model.js')
  const run = await findOwnedLoopRun(userId, runId)
  if (deviceLease && (deviceLease.runId !== runId || deviceLease.userId !== userId || !deviceLease.device)) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '初始化任务与设备租约不一致。')
  const admitted = readAdmittedStart(run)
  if (!admitted && !supplied) throw new DataAccessError(409, 'RUN_INPUT_REQUIRED', '旧任务缺少完整启动选项，不能自动补造。')
  if (admitted && supplied && runtimeJson(JSON.parse(JSON.stringify(persistedStartSchema.parse(supplied)))).hash !== runtimeJson(admitted).hash) {
    throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '不能用新的选区、附件或执行选项替换原请求。')
  }
  const input: StartAgentLoopRunRequest = admitted ?? JSON.parse(JSON.stringify(supplied))
  if (run.sessionId !== input.sessionId || run.novelId !== input.novelId || run.chapterId !== (input.chapterId?.trim() || null)
    || (run.mode === 'act' ? 'build' : run.mode) !== input.mode) throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '初始化范围与原任务不一致。')
  const goalBinding = await prisma.agentGoalExecution.findUnique({ where: { runId } })
  if (run.runtimeProtocolVersion === 1 && run.taskRootId && await prisma.agentExecutionState.findUnique({ where: { taskRootId: run.taskRootId } })) return loadExecutionState(userId, runId)
  const original = await prisma.agentMessage.findFirst({ where: { runId, sessionId: run.sessionId, NOT: { id: { startsWith: 'live-' } },
    role: goalBinding && goalBinding.trigger !== 'author' ? 'system' : 'user' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  const parts = [{ type: 'text', text: input.prompt }, ...(input.attachments ?? []).map(item => ({ type: 'attachment', kind: item.kind, name: item.name, url: item.url, size: item.size }))]
  if (!original || runtimeJson(original.parts).hash !== runtimeJson(JSON.parse(JSON.stringify(parts))).hash) throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '初始化必须使用已保存的完整原始请求。')
  if (run.status !== 'queued') throw new DataAccessError(409, 'RUN_IN_PROGRESS', '不能重新初始化已启动任务。')
  await assertManagedAttachmentsAccess(input.attachments, userId)
  await assertRunModelNotArchived(run)
  await assertQueuedModelVersion(run)
  const storedPrice = run.modelPriceSnapshot ? tokenPriceSchema.parse(run.modelPriceSnapshot) : undefined
  const runtime = selectWeightedModelRuntime(await getModelTierRuntime(run.modelTier as import('../../../shared/contracts/index.js').CreditModelTier, userId, run.customModelId,
    run.reasoningEffort as import('../../../shared/contracts/index.js').ModelReasoningEffort, undefined, false, storedPrice))
  const customAdmission = z.object({ customModelAdmission: z.object({ id: z.string().min(1), revision: z.number().int().positive() }).strict() }).safeParse(run.startRequest)
  const customModelRevision = runtime.tier === 'custom' && customAdmission.success && customAdmission.data.customModelAdmission.id === run.customModelId
    && customAdmission.data.customModelAdmission.revision === runtime.customModelRevision ? runtime.customModelRevision : undefined
  if (runtime.tier !== run.modelTier || run.modelTier === 'custom' && !run.customModelId) throw new DataAccessError(409, 'RUNTIME_MODEL_ADAPTER_REQUIRED', '原模型配置缺少可核验的模型身份。')
  if (run.modelConfigId && (runtime.modelConfigId !== run.modelConfigId || runtime.modelConfigRevision !== run.modelConfigRevision)) {
    throw new DataAccessError(409, 'MODEL_SELECTION_REQUIRED', '排队任务的模型身份已变化，请明确重新选择；未初始化或派发请求。')
  }
  const agent = getAgentDefinition(input.agentProfile ?? 'orchestrator')
  if (input.pinnedSubagentId) {
    await (await import('./subagent-selection.js')).requireSelectedSubagent(userId, run.novelId, input.pinnedSubagentId)
    // Enable only after the child's real database matrix and independent review.
    if (!(await import('./runtime-child-tools.js')).DURABLE_CHILD_EXECUTION_ENABLED) {
      throw new DataAccessError(409, 'RUNTIME_SUBAGENT_ADAPTER_REQUIRED', '当前持久执行协议暂未接入手动子 Agent，请使用普通任务执行。')
    }
  }
  const session = await prisma.agentSession.findFirstOrThrow({ where: { id: run.sessionId, userId } })
  const styleFiles = input.mode === 'build' && (!goalBinding || goalBinding.trigger === 'author') && !session.spawnedFromRunId
    ? eligibleStyleFiles(input.attachments) : []
  const skillAttachment = input.attachments?.find(file => file.kind === 'file')
  const writingSkillSource = skillAttachment?.name
  const scoped = getToolsForAgent(agent, input.mode, resolveAgent2FeatureFlags(userId), { goalOwned: Boolean(goalBinding) })
    .filter(tool => !['skill_install_writing', 'style_create', 'style_apply'].includes(tool.name) || (!goalBinding || goalBinding.trigger === 'author')
      && !session.spawnedFromSessionId)
    .filter(tool => tool.name !== 'style_learn' || styleFiles.length > 0)
    .filter(tool => !session.spawnedFromSessionId || !ORCHESTRATION_TOOL_NAMES.has(tool.name))

  const activationCeiling = goalBinding ? await prisma.$transaction(async tx => {
    const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: goalBinding.goalId } })
    return (await import('./goal-activation.js')).readGoalActivationToolCeiling(tx, goal)
  }) : null
  const spec = await runtimeTransaction(async tx => {
    const current = await lockOwnedRun(tx, userId, runId)
    if (current.status !== 'queued') throw new DataAccessError(409, 'RUN_IN_PROGRESS', '初始化期间任务状态已变化。')
    if (current.taskSpec) return taskSpecSchema.parse(current.taskSpec)
    let task = buildTaskSpec({ runId, clientTimeZone: input.clientTimeZone, novelId: run.novelId, chapterId: run.chapterId, prompt: input.prompt, selection: input.selection,
      creativeFreedom: input.creativeFreedom, qualityMode: input.qualityMode })
    if (task.postconditions.some(item => item.code === 'EARLIER_CONTENT_UNCHANGED')) {
      const chapters = await tx.chapter.findMany({ where: { ...activeChapterScope(run.novelId), authorId: userId }, select: { id: true } })
      task = { ...task, scope: { ...task.scope, chapterIds: chapters.map(chapter => chapter.id) } }
    }
    task = await freezeWritingScope(tx, { userId, novelId: run.novelId, runId }, task, input.prompt)
    await tx.agentRun.update({ where: { id: runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(task))).value } })
    return task
  })
  // Freeze the same task ceiling as the ordinary loop before applying the
  // session/goal ceilings. Existing saved configurations return above intact.
  const contextRead = executionContextReadForTask(spec.scope, Boolean(deviceLease))
  const importFiles = !hasLibrarySelection(input) && input.mode === 'build' && (!goalBinding || goalBinding.trigger === 'author') && !session.spawnedFromRunId
    ? currentImportFiles(input.prompt, input.attachments) : []
  const initialImportUrl = importFiles[0]
  const sessionTools = applySessionToolPolicy(restrictToolsToTask([...scoped, contextRead], spec, input.mode), input.mode, session.toolPolicy,
    session.sandboxMode === 'read_only' || session.sandboxMode === 'full_access' ? session.sandboxMode : 'workspace', initialImportUrl)
  const [{ applyPersonalizationToolRules, hasPersonalizationSessionOverride }, { readPersonalizationRules }] = await Promise.all([
    import('./personalization-tool-policy.js'), import('./personalization.js'),
  ])
  const currentTools = applyPersonalizationToolRules(sessionTools, input.mode, await readPersonalizationRules(userId),
    tool => hasPersonalizationSessionOverride(session.toolPolicy, governedPolicyKey(tool)))
  const tools = activationCeiling ? intersectToolAuthority(currentTools, input.mode, new Map(activationCeiling)) : currentTools
  const nextPromptOnCompletion = !goalBinding && !session.spawnedFromRunId && agent.type === 'orchestrator'
    && readHumanAdmission(run.startRequest)?.request.predictNextPrompt && allowsNextPrompt(input.prompt)
  const predictNextPrompt = nextPromptOnCompletion && !spec.scope.writing?.titleAndBodyOnly && allowsModelNextPrompt(input.prompt)
  const toolDefinitions = toOpenAITools(tools, spec.scope, predictNextPrompt ? { novelSetup: hasNovelDirectionDelivery(spec) } : undefined)
  if (initialImportUrl) {
    const prepare = toolDefinitions.find(tool => tool.function.name === 'novel_import')
    if (prepare) {
      prepare.function.description = importFiles.length > 1
        ? '一次导入本轮全部附件。使用首个附件地址代表已绑定的整批文件，只调用一次 prepare。'
        : '导入当前附件原件。使用 prepare，等系统返回导入结果。'
      prepare.function.parameters = {
        type: 'object', additionalProperties: false, required: ['action', 'attachmentUrl'],
        properties: { action: { type: 'string', enum: ['prepare'] }, attachmentUrl: { type: 'string', enum: [initialImportUrl] } },
      }
    }
  }
  const toolAuthority = [...snapshotToolAuthority(tools, input.mode)].map(([name, grant]) => ({ name, ...grant }))
  const textOnly = isTextOnlyModel(runtime)
  const modelWork = !textOnly && (deviceLease || spec.scope.cloudToolWindowProtocol || spec.scope.serverToolWindowProtocol)
    ? deviceToolWork(toolDefinitions, toolAuthority, spec, undefined, runtime.contextWindowTokens ?? env.agentContextWindowTokens) : null
  const initialToolView = applyDeviceModelToolWindow(toolDefinitions, modelWork ? chooseDeviceToolWindow(modelWork) : undefined, modelWork)
  const toolDefinitionTokens = textOnly ? 0 : estimateToolDefinitionTokens(initialToolView.tools)
    + (initialToolView.note ? estimateChatMessageTokens({ role: 'system', content: initialToolView.note }) : 0)
  const maxOutputTokens = taskOutputLimit(agentWork(spec), runtime)
  const assembled = await assembleContext({ agent, mode: input.mode, userId, sessionId: run.sessionId, runId, novelId: run.novelId, chapterId: run.chapterId,
    prompt: input.prompt, selection: input.selection, attachments: input.attachments, visionEnabled: runtime.visionEnabled, taskSpec: spec,
    modelTier: runtime.tier, modelName: runtime.modelName, modelProvider: runtime.provider, contextWindowTokens: runtime.contextWindowTokens,
    sessionMaterialReads: async () => allowedSessionMaterialReads(tools, input.mode),
    freezeEmptyChapter: tools.some(tool => tool.name === 'chapter_write' && tool.permission[input.mode] !== 'deny'),
    maxOutputTokens, toolDefinitionTokens, contextRefs: input.contextRefs, pinnedSkillIds: input.pinnedSkillIds })
  console.info('[agent-context-timing]', { runId, ...assembled.timings })
  console.info('[agent-context-input]', assembled.inputEstimates ?? {})
  if (agent.type === 'orchestrator') {
    const catalog = await (await import('./productivity.js')).renderSubagentCatalog(userId, run.novelId, input.pinnedSubagentId)
    insertSubagentCatalog(assembled.messages, catalog, 'system')
  }
  const nextPromptMarker = predictNextPrompt ? addNextPromptInstruction(assembled.messages, env.appEnv !== 'production' || spec.scope.agentReviewReadback === 1) : undefined
  if (assembled.styleChoice) {
    if (['ask_user', 'style_apply'].every(name => toolAuthority.some(tool => tool.name === name && tool.permission !== 'deny'))) {
      const { styleSelectionTurn } = await import('./style-selection.js')
      assembled.messages.push(styleSelectionTurn({ sourceId: runId, candidate: assembled.styleChoice }))
    } else {
      assembled.messages.push({ role: 'system', content: '当前模式或会话权限不允许切换文笔。冲突引用未生效，不得使用未选规则。' })
    }
  }
  await initializeDurableTask({ userId, runId, sourceMessageId: original.id, tokenBudget: input.tokenBudget })
  const lease = deviceLease ?? await acquireRunLease({ userId, runId, ownerId: durableProcessOwner, claimId: randomUUID() })
  try {
    return await initializeExecutionState(lease, {
      ...(assembled.skillRoute?.selected.length ? { skillReceipt: (await import('./skills/receipts.js')).initialSkillReceipt(assembled.skillRoute) } : {}),
      ...(run.modelConfigId && run.modelConfigRevision ? { admittedModel: { modelConfigId: run.modelConfigId, modelConfigRevision: run.modelConfigRevision } } : {}), configuration: { version: 1, mode: input.mode, agentType: agent.type,
      creativeFreedom: spec.creativeFreedom, qualityMode: spec.qualityMode,
      ...(writingSkillSource && tools.some(tool => tool.name === 'skill_install_writing') ? { writingSkillSource } : {}),
      ...(styleFiles.length && tools.some(tool => tool.name === 'style_learn') ? { styleFiles } : {}),
      ...(initialImportUrl ? { initialImportUrl } : {}),
      ...(importFiles.length > 1 ? { importFiles } : {}),
      ...(nextPromptOnCompletion ? { nextPromptOnCompletion: true as const } : {}),
      ...(nextPromptMarker ? { nextPromptMarker } : {}),
      ...(input.modelAssignments ? { modelAssignments: input.modelAssignments } : {}),
      ...(input.pinnedSubagentId ? { pinnedSubagentId: input.pinnedSubagentId } : {}),
      model: freezeExecutionModel(runtime, run.customModelId, customModelRevision, storedPrice, maxOutputTokens),
      tools: toolDefinitions, toolAuthority,
      protectedChapterIds: spec.postconditions.some(item => item.code === 'EARLIER_CONTENT_UNCHANGED') ? spec.scope.chapterIds ?? [] : [],
      skillRouterVersion: assembled.skillRoute?.routerVersion ?? (await import('./skills/index.js')).SKILL_ROUTER_VERSION,
      pinnedSkillVersions: assembled.availableSkillVersions, skillInventoryVersion: 1,
      ...(assembled.planFolderVersions ? { planFolderVersions: assembled.planFolderVersions } : {}) },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        ...(assembled.initialEmptyChapter ? { initialEmptyChapter: assembled.initialEmptyChapter } : {}),
        messages: assembled.messages, successfulToolSignatures: [] } })
  } finally { if (!deviceLease) await releaseRunLease(lease) }
}


/** Restore the persisted input under the current device lease. */
export async function activatePersistedDeviceRun(lease: RunLeaseToken) {
  const run = await prisma.agentRun.findFirstOrThrow({ where: { id: lease.runId, userId: lease.userId, taskRootId: lease.taskRootId } })
  await withRunLease(lease, tx => assertAgentManuscriptCurrent(tx, { userId: lease.userId, novelId: run.novelId, runId: run.id }))
  if (run.status === 'queued' && !await prisma.agentExecutionState.findUnique({ where: { taskRootId: lease.taskRootId }, select: { taskRootId: true } })) {
    await runtimeTransaction(tx => import('./runtime-bootstrap.js').then(({ readFreshBootstrapAdmission }) =>
      readFreshBootstrapAdmission(tx, lease.userId, lease.runId)))
    await initializePersistedLoopRun(lease.userId, lease.runId, undefined, lease)
  }
  const activated = await withRunLease(lease, async tx => {
    const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const initial = await readExecutionFrame(tx, lease.taskRootId, 0)
    assertInitialRunPrompt(state.originalRequest, initial.state.messages)
    const current = await tx.agentRun.findUniqueOrThrow({ where: { id: run.id }, include: { incomingChildGrant: true } })
    if (current.incomingChildGrant) {
      const child = verifyChildGrant(current.incomingChildGrant)
      if (child.kind === 'inline' && (!child.definitionId || !await tx.agentSubtask.findFirst({
        where: { id: child.definitionId, userId: lease.userId, novelId: current.novelId, enabled: true }, select: { id: true },
      }))) throw new DataAccessError(409, 'RUNTIME_CHILD_DEFINITION_REQUIRED', '原子 Agent 定义不存在或已停用。')
      if (current.incomingChildGrant.status === 'admitted') {
        await tx.agentChildExecutionGrant.update({ where: { id: current.incomingChildGrant.id }, data: { status: 'running' } })
      }
    }
    if (current.status === 'queued') await tx.agentRun.update({ where: { id: run.id }, data: { status: 'running', startedAt: current.startedAt ?? await databaseNow(tx), errorMessage: null } })
    if (!lease.parent && lease.device) {
      const binding = await readGoalExecution(lease.userId, run.id, tx)
      if (binding) {
        const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: binding.goalId } })
        if (goal.currentRunId === run.id && goal.phase === 'executing' && !goal.activeSince) {
          const { changeGoal } = await import('./goal-store.js')
          await changeGoal(tx, goal, { activeSince: await databaseNow(tx) }, 'phase.changed')
        }
      }
    }
    if (state.frame.state.pendingOperationId) await recordQuestionWake(tx, lease, state.frame.state.pendingOperationId)
    return current.status === 'queued' && !current.incomingChildGrant
  })
  if (activated) studioCommitted(lease.userId, run)
}

function assertInitialRunPrompt(request: unknown, messages: Awaited<ReturnType<typeof readExecutionFrame>>['state']['messages']) {
  const originalPrompt = Array.isArray(request) ? request.flatMap(part =>
    part && typeof part === 'object' && !Array.isArray(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n').trim() : ''
  const authorMessage = messages.filter(message => message.role === 'user').at(-1)
  const initialPrompt = typeof authorMessage?.content === 'string' ? authorMessage.content
    : authorMessage?.content.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
  if (!originalPrompt || !(initialPrompt === originalPrompt || initialPrompt.startsWith(originalPrompt + '\n\n'))) {
    throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '初始上下文缺少本任务完整原始要求，不能用摘要或其他任务代替。')
  }
}

/** Internal B0 dispatcher for an already initialized durable task. Does not
 * create an objective, rebuild messages, change grants, or fall back to loop.ts.
 * New task activation stays gated until bootstrap and all adapters land. */
export async function executePersistedLoopRun(userId: string, runId: string) {
  const run = await findOwnedLoopRun(userId, runId)
  return executeOwnedPersistedLoopRun(run)
}

// Resume already owns this DB record. Reserve synchronously before releasing
// the user admission lock, rather than leaving an extra asynchronous lookup gap.
async function executeOwnedPersistedLoopRun(run: AgentRunRecord) {
  const { userId, id: runId } = run
  if (isDeviceExecutionPlacement(await readRunExecutionPlacement(run))) return { kind: 'device_queued' as const }
  if (run.runtimeProtocolVersion !== 1 || !run.taskRootId) throw new DataAccessError(409, 'RUNTIME_VERSION_MISMATCH', '仅能调度已初始化的持久任务。')
  if (getActiveRun(run.id) || hasActiveRunInSession(run.sessionId)) throw new DataAccessError(409, 'RUN_IN_PROGRESS', '该会话已有本地执行者。')
  const controller = new AbortController()
  // Reserve the session synchronously. The account slot is claimed after the
  // DB check classifies this as ordinary execution or receipt-only cleanup.
  const active = { controller, userId, sessionId: run.sessionId, usesExecutionSlot: false, connectionStopReady: false }
  registerActiveRun(run.id, active)
  let lease: RunLeaseToken | undefined
  let executionFailed = false
  let deletionVerified = false
  let result: Awaited<ReturnType<typeof import('./runtime-executor.js').runReviewedDurableExecution>>
  let cleanupFailure: { error: unknown } | undefined
  try {
    const questionCancellation = await hasCancelledDurableQuestion(prisma, run.taskRootId, run.id)
    if (!questionCancellation && countActiveRunsByUser(userId) >= env.agentUserMaxConcurrent) {
      throw new DataAccessError(409, 'RUN_LIMIT', `同时进行的任务数已达上限（${env.agentUserMaxConcurrent}），请稍后再试。`)
    }
    active.usesExecutionSlot = !questionCancellation
    // Verify model availability before the lease can adopt child work.
    if (!questionCancellation) await assertRunModelNotArchived(run)
    lease = await acquireRunLease({ userId, runId: run.id, ownerId: durableProcessOwner, claimId: randomUUID() })
    controller.signal.throwIfAborted()
    const { startingRevision, activated } = await withRunLease(lease, async tx => {
      await assertAgentManuscriptCurrent(tx, { userId, novelId: run.novelId, runId: run.id })
      const state = await readExecutionStateInTransaction(tx, lease!.taskRootId)
      const initial = await readExecutionFrame(tx, lease!.taskRootId, 0)
      assertInitialRunPrompt(state.originalRequest, initial.state.messages)
      const current = await tx.agentRun.findUniqueOrThrow({ where: { id: run.id } })
      await tx.agentRun.update({ where: { id: run.id }, data: { status: 'running', startedAt: current.startedAt ?? await databaseNow(tx), errorMessage: null } })
      if (state.frame.state.pendingOperationId) await recordQuestionWake(tx, lease!, state.frame.state.pendingOperationId)
      return { startingRevision: state.frame.revision, activated: current.status !== 'running' }
    })
    if (activated) studioCommitted(userId, run)
    active.connectionStopReady = true
    if (startingRevision >= 96 && !questionCancellation) {
      const token = lease
      const { withLeaseHeartbeat } = await import('./runtime-heartbeat.js')
      const { warmToolEvidence } = await import('./runtime-evidence.js')
      await withLeaseHeartbeat(token, controller.signal, owned => warmToolEvidence(token, startingRevision, owned))
    }
    const { runReviewedDurableExecution } = await import('./runtime-executor.js')
    controller.signal.throwIfAborted()
    result = await runReviewedDurableExecution(lease, controller.signal, questionCancellation ? { questionCancellation: true } : undefined)
    if (result.kind === 'novel_deleted') {
      const proof = await runtimeTransaction(tx => import('./runtime-novel-delete-read.js').then(module => module.readVerifiedNovelDeletion(tx, userId, runId)))
      if (!proof || proof.deletion.taskRootId !== lease.taskRootId || proof.deletion.operationId !== result.deletion.operationId) {
        throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '删除终态尚未核实。')
      }
      deletionVerified = true
    }
  } catch (error) {
    // An atomic commit can succeed before its response is lost. Reconcile only
    // saved facts; never reissue a deletion, provider call or fake lease.
    const committed = lease ? await runtimeTransaction(tx => import('./runtime-novel-delete-read.js')
      .then(module => module.readVerifiedNovelDeletion(tx, userId, runId))).catch(() => null) : null
    if (committed && committed.deletion.taskRootId === lease!.taskRootId && committed.deletion.runId === runId) {
      deletionVerified = true
      result = { kind: 'novel_deleted', deletion: committed.deletion }
    } else {
    executionFailed = true
    const detail = runtimeFailureDetail(error)
    const timedOut = ['P2028', 'P2024', 'RUNTIME_CONTENTION_TIMEOUT'].includes(detail.code)
    if (lease && !controller.signal.aborted) console.error('[agent-loop] 原始执行失败', { runId, ...detail })
    await (await import('./goal-service.js')).noteGoalResourceFailure(userId, runId, error)
    // Preserve the failed operation/cursor. Only the still-current owner may
    // close its run; an expired worker must never pause a replacement worker.
    if (lease && (!controller.signal.aborted || controller.signal.reason instanceof NetworkStop)) {
      try {
        const connectionLost = controller.signal.reason instanceof NetworkStop
        const { frame, serviceUnavailable } = await withRunLease(lease, async tx => {
          const { frame } = await readExecutionStateInTransaction(tx, lease!.taskRootId)
          const pending = frame.state.pendingOperationId
          const serviceUnavailable = !connectionLost && frame.state.phase === 'awaiting_operation' && Boolean(pending
            && await hasProviderServiceUnavailableReceipt(tx, lease!.taskRootId, pending))
          return { frame, serviceUnavailable }
        })
        await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash },
          connectionLost ? 'connection_lost' : serviceUnavailable ? 'provider_service_unavailable'
            : detail.code === 'MODEL_CONFIGURATION_CHANGED' ? 'model_configuration_changed'
            : detail.code === 'CUSTOM_MODEL_NOT_FOUND' ? 'custom_model_not_found'
            : isRuntimeSerializationConflict(error) ? 'save_conflict' : timedOut ? 'server_timeout' : 'needs_input')
      } catch (pauseError) {
        // A database outage or lost lease cannot be repaired by an unfenced
        // status update. Retain the original failure for the caller/recovery.
        console.error('[agent-loop] 持久任务异常收尾未提交', { runId, code: pauseError instanceof DataAccessError ? pauseError.code : 'PAUSE_UNAVAILABLE' })
      }
    }
    throw error
    }
  } finally {
    try {
      // The executor's own heartbeat has stopped before releasing ownership.
      // Errors remain errors; unknown provider outcomes are never re-dispatched here.
      if (lease && !deletionVerified) await releaseRunLease(lease)
    } catch (releaseError) {
      // A cleanup outage must not replace the actual provider/tool failure.
      // On an otherwise successful return, however, surface the cleanup failure.
      if (!executionFailed) cleanupFailure = { error: releaseError }
      else console.error('[agent-loop] 持久任务租约释放失败', { runId, code: releaseError instanceof DataAccessError ? releaseError.code : 'RELEASE_UNAVAILABLE' })
    } finally {
      if (getActiveRun(run.id)?.controller === controller) deregisterActiveRun(run.id)
    }
  }
  if (cleanupFailure) throw cleanupFailure.error
  return result
}

export async function startLoopRun(
  userId: string,
  input: StartAgentLoopRunRequest,
  options: StartLoopRunOptions = {},
): Promise<StartAgentLoopRunResponse> {
  return withUserRunLock(userId, () => startLoopRunLocked(userId, input, options))
}

async function readAuthorRequest(db: Pick<Prisma.TransactionClient, 'agentRun'>, userId: string,
  input: StartAgentLoopRunRequest, clientInputHash: string) {
  const prior = await db.agentRun.findFirst({ where: { userId, sessionId: input.sessionId, novelId: input.novelId,
    startRequest: { path: ['clientRequestId'], equals: input.clientRequestId! } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  if (prior && (!readHumanAdmission(prior.startRequest)
    || !z.object({ clientInputHash: z.literal(clientInputHash) }).safeParse(prior.startRequest).success))
    throw new DataAccessError(409, 'AGENT_REQUEST_CONFLICT', '此请求编号已用于其他输入。')
  return prior
}

async function replayAuthorRequest(run: AgentRunRecord): Promise<StartAgentLoopRunResponse> {
  const placement = await readRunExecutionPlacement(run)
  const location = isDeviceExecutionPlacement(placement) ? 'device' : isCloudExecutionPlacement(placement) ? 'cloud' : undefined
  return { runId: run.id, sessionId: run.sessionId, runGoalId: null, status: run.status,
    streamUrl: `/api/agent/runs/${run.id}/stream`, ...(location ? { executionLocation: location, observerIndependent: true as const } : {}) }
}

/** Internal: caller must hold withUserRunLock. */
export async function startLoopRunLocked(
  userId: string,
  input: StartAgentLoopRunRequest,
  options: StartLoopRunOptions = {},
): Promise<StartAgentLoopRunResponse> {
  await assertGovernanceAllowed(userId, 'agent')
  input = persistedStartSchema.parse(JSON.parse(JSON.stringify(input)))
  if (options.humanOrigin === 'http' && !options.goal && !options.queuedRequest && !options.completedQuestion
    && !options.schedule && options.concurrencyScope !== 'orchestration') {
    const { tryRunCreditResetCardCommand } = await import('./credit-reset-card-command.js')
    const command = await tryRunCreditResetCardCommand(userId, input, 'author')
    if (command) return command
  }
  if (input.resumeRunId && options.humanOrigin === 'http' && !options.goal && !options.queuedRequest && !options.schedule && !options.completedQuestion) {
    const source = await findOwnedLoopRun(userId, input.resumeRunId)
    if (!input.clientRequestId || input.sessionId !== source.sessionId || input.novelId !== source.novelId || source.runtimeProtocolVersion !== 1 || !source.taskRootId)
      throw new DataAccessError(409, 'STALE_RESUME_TARGET', '\u8fd9\u6761\u6d88\u606f\u4e0e\u5f53\u524d\u6682\u505c\u4efb\u52a1\u4e0d\u4e00\u81f4\uff0c\u8bf7\u5237\u65b0\u540e\u518d\u8bd5\u3002')
    if (input.contextRefs?.length || input.publicWebQuestion || input.pinnedSkillIds?.length || input.pinnedSubagentId)
      throw new DataAccessError(409, 'RESUME_SCOPE_CONFLICT', '\u72ec\u7acb\u8054\u7f51\u67e5\u8bc1\u6216\u6307\u5b9a\u65b0\u7684\u6280\u80fd\u3001\u5b50\u0020\u0041\u0067\u0065\u006e\u0074\u0020\u9700\u8981\u65b0\u4efb\u52a1\uff0c\u8bf7\u53e6\u884c\u53d1\u9001\uff0c\u539f\u6682\u505c\u4efb\u52a1\u53ca\u8fdb\u5ea6\u4ecd\u5728\u3002')
    await assertManagedAttachmentsAccess(input.attachments, userId)
    // A repeated network submission must return the previously admitted author
    // message, even if its resumed run has subsequently paused or completed.
    const existing = await prisma.$transaction(async tx => {
      const prior = await tx.agentQueuedRequest.findUnique({ where: { id: input.clientRequestId! } })
      if (!prior) return null
      const saved = prior.payload as { targetRunId?: string; resumeRunId?: string }
      if (saved.resumeRunId !== source.id || !saved.targetRunId || prior.userId !== userId || prior.sessionId !== source.sessionId)
        throw new DataAccessError(409, 'STALE_RESUME_TARGET', '\u8fd9\u6761\u6d88\u606f\u4e0e\u5f53\u524d\u6682\u505c\u4efb\u52a1\u4e0d\u4e00\u81f4\uff0c\u8bf7\u5237\u65b0\u540e\u518d\u8bd5\u3002')
      const run = await tx.agentRun.findFirst({ where: { id: saved.targetRunId, userId, taskRootId: source.taskRootId } })
      if (!run) throw new DataAccessError(409, 'STALE_RESUME_TARGET', '\u8fd9\u6761\u6d88\u606f\u4e0e\u5f53\u524d\u6682\u505c\u4efb\u52a1\u4e0d\u4e00\u81f4\uff0c\u8bf7\u5237\u65b0\u540e\u518d\u8bd5\u3002')
      const message = await (await import('./request-queue.js')).admitResumedLiveMessage(tx, userId, run, input)
      return { run, message }
    })
    if (existing) {
      const placement = await readRunExecutionPlacement(existing.run)
      const executionLocation = isDeviceExecutionPlacement(placement) ? 'device' as const : isCloudExecutionPlacement(placement) ? 'cloud' as const : undefined
      return { runId: existing.run.id, sessionId: source.sessionId, runGoalId: null, status: existing.run.status,
        streamUrl: `/api/agent/runs/${existing.run.id}/stream`, resumed: true, ...existing.message,
        ...(executionLocation ? { executionLocation, observerIndependent: true as const } : {}) }
    }
    const result = await continueLoopRunLocked(userId, source.id, input.resumeModel, undefined, input)
    return { ...result, resumed: true }
  }
  // Older clients can send a directory selection when no chapter is open.
  // Discard it for both engines, but retain the original rollout for this envelope.
  const clientInputHash = input.clientRequestId && options.humanOrigin === 'http' && !options.goal && !options.queuedRequest
    && !options.completedQuestion && !options.schedule && options.concurrencyScope !== 'orchestration'
    ? runtimeJsonHash(JSON.parse(JSON.stringify(input))) : undefined
  // Reading an existing acceptance does not require a new model slot or wallet balance.
  if (clientInputHash) {
    const prior = await readAuthorRequest(prisma, userId, input, clientInputHash)
    if (prior) return replayAuthorRequest(prior)
  }
  if (input.contextRefs?.length) {
    const { validateSelection, checkedAgentRefs } = await import('./context-refs.js')
    input = validateSelection(input)
    await checkedAgentRefs(userId, input)
  }
  const orphanedSelection = !input.chapterId?.trim() && !!input.selection
  if (orphanedSelection) input = { ...input, selection: null }
  let steering: StartAgentLoopRunRequest | undefined
  if (!options.goal && !options.completedQuestion && !options.schedule && !options.queuedRequest?.independent) {
    const resolved = await (await import('./goal-author-admission.js')).resolveGoalAuthorAdmission(userId, input,
      options.queuedRequest ? `goal-steer:${options.queuedRequest.id}:${options.queuedRequest.revision}` : `goal-steer:${randomUUID()}`,
      options.concurrencyScope === 'orchestration')
    input = resolved.input
    steering = resolved.steering
    if (resolved.admission) options = { ...options, goal: resolved.admission }
  }
  if (steering?.contextRefs?.length) throw new DataAccessError(409, 'CONTEXT_REFERENCES_REQUIRE_NEW_RUN', '目标任务的补充不能改变原执行范围，请在独立任务里发送引用。')
  const session = await prisma.agentSession.findFirst({
    where: { id: input.sessionId, userId },
  })

  if (!session) {
    throw new DataAccessError(404, 'NOT_FOUND', '会话不存在或无权访问。')
  }

  if (session.novelId !== input.novelId) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '会话与作品不匹配。')
  }

  await assertManagedAttachmentsAccess(input.attachments, userId)

  if (steering) await assertManagedAttachmentsAccess(steering.attachments, userId)

  const originalAdmissionInput = input
  if (options.humanOrigin === 'http' && !options.goal && !session.spawnedFromRunId) {
    const window = await getWindowConfiguration(userId, session.id)
    let model = window.configuration.model
    if (!input.modelSelectionExplicit && !options.queuedRequest && options.concurrencyScope !== 'orchestration') {
      if (!model && window.source === 'default' && (!input.modelTier || input.modelTier === 'speed')) model = await readRecentComposerModel(userId)
      if (model) model = await resolveComposerModelChoice(userId, model) ?? { modelTier: await getDefaultAgentModelTier(userId) }
    }
    input = { ...input,
      ...(!input.modelSelectionExplicit && model ? { ...model, customModelId: model.customModelId, reasoningEffort: model.reasoningEffort, modelSelectionExplicit: true as const } : {}),
      ...(input.creativeFreedom === undefined ? { creativeFreedom: window.configuration.creativeFreedom } : {}),
    }
  }
  const modelAssignments = input.modelAssignments ?? await freezeModelAssignments(userId, input.novelId)
  const networkAdmission = options.humanOrigin === 'http' && !options.goal && !session.spawnedFromRunId
    && options.concurrencyScope !== 'orchestration' ? 1 as const : undefined
  if (steering?.publicWebQuestion || input.publicWebQuestion && (!networkAdmission || input.pinnedSubagentId)) {
    throw new DataAccessError(403, 'WEB_VERIFICATION_SCOPE', '请把公开联网查证作为一条普通主 Agent 请求发送。')
  }
  if (!networkAdmission && (input.predictNextPrompt || input.supplementNextPrompt)) {
    input = { ...input, predictNextPrompt: undefined, supplementNextPrompt: undefined }
  }
  const researchAdmission = !input.selection ? networkAdmission : undefined
  const purposeSpec = buildTaskSpec({ runId: 'model-purpose', novelId: input.novelId, chapterId: input.chapterId, prompt: input.prompt, selection: input.selection, researchAdmission, networkAdmission })
  const writingPurpose = ['write', 'revise'].includes(purposeSpec.intent) && !['proposal_only', 'conversation_only'].includes(purposeSpec.writingPacing ?? '')
  const assigned = admissionModelOverride(input, modelAssignments, writingPurpose)
  if (assigned) {
    const selected = await resolveAssignedModel(userId, agentModelSelectionSchema.parse(assigned))
    input = { ...input, ...selected.selection }
  }
  input = { ...input, ...(modelAssignments ? { modelAssignments } : {}) }
  const creativeFreedom = input.creativeFreedom ?? DEFAULT_CREATIVE_FREEDOM
  if (!input.modelSelectionExplicit && (!input.modelTier || input.modelTier === 'speed') && !options.queuedRequest && !options.goal
    && (!networkAdmission || !assigned)) {
    input = { ...input, modelTier: networkAdmission ? await getDefaultAgentModelTier(userId) : await freshSystemModelTier('speed') as CreditModelTier,
      ...(networkAdmission ? { reasoningEffort: undefined } : {}) }
  }
  const modelTier = input.modelTier ?? 'speed'
  if (input.pinnedSubagentId) {
    if (input.agentProfile && input.agentProfile !== 'orchestrator') throw new DataAccessError(400, 'SUBAGENT_NESTING_DENIED', '只有主 Agent 可以调用子 Agent。')
    if (session.sandboxMode === 'read_only') throw new DataAccessError(409, 'SUBAGENT_UNAVAILABLE', '当前只读模式不允许调用子 Agent，请先调整任务权限。')
    const { requireSelectedSubagent } = await import('./subagent-selection.js')
    await requireSelectedSubagent(userId, session.novelId, input.pinnedSubagentId)
  }
  await assertCreditAccess(userId, modelTier)
  const modelRuntime = await getModelTierRuntime(modelTier, userId, input.customModelId, input.reasoningEffort)

  // 同一 session 仅允许 1 个进行中的 run；单用户全局并发受 env 限制
  if (hasActiveRunInSession(session.id)) {
    throw new DataAccessError(409, 'RUN_IN_PROGRESS', '当前会话已有任务在执行，请先停止或等待完成。')
  }

  const concurrencyLimit = options.concurrencyScope === 'orchestration'
    ? Math.max(env.agentUserMaxConcurrent, env.agentOrchestrationMaxConcurrent)
    : env.agentUserMaxConcurrent

  if (countActiveRunsByUser(userId) >= concurrencyLimit) {
    throw new DataAccessError(409, 'RUN_LIMIT', `同时进行的任务数已达上限（${concurrencyLimit}），请稍后再试。`)
  }

  const chapterId = input.chapterId?.trim() || null
  const steeringMessageId = steering ? randomUUID() : null
  const authorSteering = steering && options.humanOrigin === 'http' && options.goal && options.concurrencyScope !== 'orchestration'
    ? { sourceEventId: options.goal.sourceEventId, sourceMessageId: steeringMessageId!, admission: withHumanAdmission(steering) } : null

  if (chapterId) {
    const chapter = await prisma.chapter.findFirst({
      where: { id: chapterId, ...activeChapterScope(session.novelId), authorId: userId },
      select: { id: true },
    })
    if (!chapter) {
      // 独立错误码：前端据此丢弃失效 chapterId 重试；严禁与会话 404 共用 NOT_FOUND，
      // 否则前端会把「章节被回退删除」误判成「会话被删除」而清空整段对话
      throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', '章节不存在或不属于该作品。')
    }
  }

  const agentType = input.agentProfile === 'research'
    ? 'storyPlanner'
    : input.agentProfile === 'continuity'
      ? 'continuityEditor'
      : input.agentProfile === 'quality'
        ? 'styleEditor'
        : input.agentProfile === 'lore'
          ? 'loreLibrarian'
          : 'writingOrchestrator'
  const runData: Prisma.AgentRunCreateArgs = {
    data: {
      sessionId: session.id,
      userId,
      novelId: session.novelId,
      chapterId,
      // DB 枚举 act ↔ 契约 build
      mode: input.mode === 'build' ? 'act' : input.mode,
      action: 'workspaceAgent',
      agentType,
      status: 'queued',
      engine: 'loop',
      inputSummary: input.prompt.slice(0, 300),
      modelTier,
      modelConfigId: modelRuntime.modelConfigId, modelConfigRevision: modelRuntime.modelConfigRevision,
      modelPriceSnapshot: modelRuntime.tokenPrice ?? tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier, multiplierBps: modelRuntime.multiplierBps }),
      customModelId: modelTier === 'custom' ? input.customModelId : null,
      reasoningEffort: modelRuntime.reasoningEffort,
    },
  }
  // A queue claim and run creation commit together. A crash can never re-send
  // a claimed prompt; orphan recovery leaves that run visible for manual resume.
  const queuedRequest = options.queuedRequest
  const admittedMessageId = randomUUID()
  let initializeGoalDurable = false
  let sessionTitle: string | undefined
  let initializeFreshDurable = false
  let replayedAdmission = false
  let executionLocation: StartAgentLoopRunResponse['executionLocation']
  const admittedParts = [{ type: 'text', text: input.prompt }, ...(input.attachments ?? []).map(attachment => ({
    type: 'attachment', kind: attachment.kind, name: attachment.name, url: attachment.url, size: attachment.size,
  }))]
  const run = await prisma.$transaction(async tx => {
    await assertAdmittedModelVersion(tx, modelRuntime)
    // Queued/recovering runs may not yet have a local controller. Share the
    // durable resume admission lock and count saved work before creating more.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-admission:${userId}`}, 0))::text`
    await lockNovelActiveScope(tx, session.novelId)
    // An HTTP retry after completion must not create another author message
    // (and a new paid work key). Serialize with every fresh admission.
    if (clientInputHash && input.clientRequestId && networkAdmission && !options.goal) {
      const prior = await readAuthorRequest(tx, userId, input, clientInputHash)
      if (prior) {
        replayedAdmission = true
        return prior
      }
    }
    const completedQuestion = options.completedQuestion && await readCompletedQuestionDecision(tx, { userId, ...options.completedQuestion })
    if (completedQuestion?.kind === 'replay' && completedQuestion.result.runId) {
      replayedAdmission = true
      return tx.agentRun.findUniqueOrThrow({ where: { id: completedQuestion.result.runId } })
    }
    if (options.completedQuestion && (completedQuestion?.kind !== 'pending' || completedQuestion.prompt !== input.prompt
      || completedQuestion.sessionId !== session.id || completedQuestion.novelId !== session.novelId)) {
      throw new DataAccessError(409, 'QUESTION_NOT_PENDING', '原提问不属于本次续接。')
    }
    if (queuedRequest?.independent) {
      const { assertStudioAccountAccess } = await import('../account-access.js')
      await assertStudioAccountAccess(userId, undefined, tx)
    }
    if (!options.goal && await tx.agentGoal.count({ where: { sessionId: session.id, status: { notIn: ['completed', 'cancelled'] } } })) {
      if (queuedRequest?.independent) throw new DataAccessError(409, 'QUEUE_TARGET_CHANGED', '这个会话有其他目标。请确认交办的去向。')
      throw new DataAccessError(409, 'GOAL_VERSION_CONFLICT', '窗口已有新目标，请重新发送补充。')
    }
    const scheduled = options.schedule ? await readClaimedSchedule(tx, options.schedule, {
      userId, sessionId: session.id, novelId: session.novelId, prompt: input.prompt,
    }) : null
    if (scheduled && (scheduled.modelConfigId ? modelRuntime.modelConfigId !== scheduled.modelConfigId : modelTier !== 'speed')) {
      throw new DataAccessError(409, 'MODEL_SELECTION_REQUIRED', '定时任务的已选模型与本次运行不一致，请重新选择模型。')
    }
    const goalAdmission = options.goal ? await admitGoalRun(tx, userId, session.id, session.novelId, options.goal, input.prompt) : null
    const manuscript = await tx.novel.findFirst({ where: { id: session.novelId, authorId: userId }, select: { manuscriptRevision: true, chapterCount: true, wordCount: true, title: true, summary: true, tagNames: true, displayTitle: true } })
    if (!manuscript) throw new DataAccessError(404, 'NOVEL_NOT_FOUND', '作品不存在或无权访问。')
    if (chapterId && !await tx.chapter.findFirst({ where: { id: chapterId, authorId: userId, ...activeChapterScope(session.novelId) }, select: { id: true } })) {
      throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', '章节已归档或不属于当前稿件。')
    }
    const live = ['queued', 'running', 'awaiting_approval'] as const
    if (await tx.agentRun.count({ where: { ...MAIN_RUN_FILTER, sessionId: session.id, status: { in: [...live] } } })) {
      throw new DataAccessError(409, 'RUN_IN_PROGRESS', '当前会话已有任务在执行，请先停止或等待完成。')
    }
    if (await tx.agentRun.count({ where: { ...MAIN_RUN_FILTER, userId, ...interactiveRunSlots } }) >= concurrencyLimit) {
      throw new DataAccessError(409, 'RUN_LIMIT', `同时进行的任务数已达上限（${concurrencyLimit}），请稍后再试。`)
    }
    const freshAuthorRequest = options.humanOrigin === 'http' && !options.goal && !options.completedQuestion
      && !options.schedule && !session.spawnedFromRunId && options.concurrencyScope !== 'orchestration'
    if (freshAuthorRequest && !queuedRequest) {
      const latest = await tx.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, sessionId: session.id, userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { status: true } })
      if (latest && ['paused', 'failed', 'cancelled'].includes(latest.status)) {
        // A new task must not release requests the previous stop left waiting.
        await tx.agentQueuedRequest.updateMany({ where: { sessionId: session.id, userId, status: 'pending', priority: { lte: 0 } },
          data: { status: 'held', revision: { increment: 1 }, error: '原任务已停止，这条需求已保留。请在队列中选择发送。' } })
      }
    }
    let clientPlacementProtocol = options.humanOrigin === 'http' && !queuedRequest ? options.clientPlacementProtocol : undefined
    if (queuedRequest) {
      const [claimed] = await tx.agentQueuedRequest.updateManyAndReturn({
        where: { id: queuedRequest.id, userId, sessionId: session.id, status: 'pending', revision: queuedRequest.revision },
        data: { status: 'dispatched', revision: { increment: 1 }, error: null },
        select: { payload: true },
      })
      if (!claimed) throw new DataAccessError(409, 'QUEUE_CHANGED', '待发需求已变更，请刷新。')
      clientPlacementProtocol = readHumanAdmission(claimed.payload)?.grant.clientPlacementProtocol
    }
    const previousRun = goalAdmission?.previous?.run
    const freshGoal = goalAdmission && options.goal?.trigger === 'author' && options.goal.revision === 1
      && options.goal.continuationIndex === 0 && options.goal.sourceEventId === `${goalAdmission.goal.id}:1:1`
      && !await tx.agentGoalExecution.count({ where: { goalId: goalAdmission.goal.id } })
      ? await (await import('./fresh-goal-source.js')).readFreshGoalSource(tx, goalAdmission.goal) : null
    if (freshGoal) {
      const { assertFreshGoalOptions } = await import('./fresh-goal-source.js')
      assertFreshGoalOptions(originalAdmissionInput, (await import('../../../shared/contracts/agent-goal.js')).agentGoalExecutionOptionsSchema.parse(goalAdmission!.goal.executionOptions), true)
      assertFreshGoalOptions(input, freshGoal.options)
    }
    const durablePrevious = previousRun?.runtimeProtocolVersion === 1 && previousRun.taskRootId ? previousRun : null
    initializeGoalDurable = Boolean(durablePrevious && durablePrevious.status === 'completed')
    const previousSpec = initializeGoalDurable ? null : previousRun?.taskSpec
    // A first goal's saved start must still match its authenticated creation
    // options. Its effective default belongs in the frozen task contract.
    const startInput = freshGoal ? input : { ...input, creativeFreedom }
    const startRequest = JSON.parse(JSON.stringify({ ...(options.humanOrigin === 'http' && !options.goal && options.concurrencyScope !== 'orchestration'
      ? { ...withHumanAdmission(startInput, clientPlacementProtocol ? 1 : undefined), ...(clientInputHash && { clientInputHash }), ...(freshAuthorRequest ? { newTask: true } : {}) } : startInput),
      ...(authorSteering ? { authorSteering } : {}),
      customModelAdmission: modelTier === 'custom' && input.customModelId && modelRuntime.customModelRevision
        ? { id: input.customModelId, revision: modelRuntime.customModelRevision } : undefined })) as Prisma.InputJsonValue
    let created = await tx.agentRun.create({ ...runData, data: { ...runData.data, startRequest, manuscriptRevision: manuscript.manuscriptRevision } })
    if (previousSpec && typeof previousSpec === 'object' && !Array.isArray(previousSpec)) {
      const inherited = taskSpecSchema.safeParse(previousSpec)
      created = await tx.agentRun.update({ where: { id: created.id }, data: {
        // Invalid legacy shapes retain the loop's existing conservative fallback;
        // only a validated contract receives a new attempt binding.
        taskSpec: inherited.success ? { ...inherited.data, runId: created.id } as Prisma.InputJsonValue : previousSpec as Prisma.InputJsonValue,
      } })
    }
    await tx.agentMessage.create({ data: { id: admittedMessageId, runId: created.id, sessionId: session.id,
      role: options.goal && options.goal.trigger !== 'author' ? 'system' : 'user', parts: admittedParts } })
    // Name on admission: device and durable runs need not enter the legacy loop.
    if (session.title && isDefaultSessionTitle(session.title) && !session.spawnedFromRunId
      && !previousRun && !durablePrevious && (!options.goal || options.goal.trigger === 'author')) {
      const title = fallbackSessionTitle(input.prompt)
      const named = await tx.agentSession.updateMany({
        where: { id: session.id, userId, novelId: session.novelId, title: session.title,
          runs: { none: { ...MAIN_RUN_FILTER, id: { not: created.id } } } },
        data: { title },
      })
      if (named.count) sessionTitle = title
    }
    let placement: Awaited<ReturnType<typeof chooseNewExecutionPlacement>>
    // Opt in only a genuine fresh author admission. Async bootstrap,
    // old missing contracts, goal continuation and child briefs cannot mint a
    // new interpretation of an already admitted task.
    if (!previousRun && !previousSpec && !durablePrevious
      && !session.spawnedFromRunId && options.concurrencyScope !== 'orchestration'
      && (!options.goal || options.goal.trigger === 'author')) {
      // Persist current built-in resources before this fresh admission can
      // assemble/pin a new configuration. Failure rolls back admission; old
      // contracts and durable continuation never refresh frozen resources.
      await syncBuiltinSkillCatalog(tx)
      const volumeCreateIntent = options.humanOrigin === 'http' && !options.goal
        ? await (await import('./volume-create-intent.js')).readVolumeCreateIntent(tx, { userId, novelId: session.novelId, sessionId: session.id, runId: created.id, prompt: input.prompt }) : undefined
      const baseline = !options.goal && !scheduled ? () => novelSetupBaseline(manuscript) : undefined
      let fresh = buildTaskSpec({ runId: created.id, clientTimeZone: input.clientTimeZone, novelId: session.novelId, chapterId,
        prompt: input.prompt, selection: input.selection, ...(input.selection ? { manuscriptProtocol: 1 } : {}), reviewProtocol: 1, localEditProtocol: 1, continuityEvidenceProtocol: 1,
        // A delayed first goal start retains its creation-time contract. The
        // historical v1 HTTP envelope cannot acquire today's paid phases.
        ...(!options.goal || freshGoal?.continuityReportProtocol === 5 ? { continuityReportProtocol: 5 as const } : {}),
        terminalEvidenceProtocol: 2, terminalQuoteAddressProtocol: 1, terminalCoverageProtocol: 2,
        researchAdmission, researchNavigationAdmission: researchAdmission, networkAdmission, authorWritingProtocol: 2, novelInitializationProtocol: 2,
        novelInitializationTarget: isEmptyNovelMetadata(manuscript) ? 'empty' : 'existing', novelSetupBaseline: baseline,
        volumeCreationProtocol: 1, volumeCreateIntent, creativeFreedom, qualityMode: input.qualityMode })
      if (options.humanOrigin === 'http' && !options.goal && !options.completedQuestion) {
        fresh = { ...fresh, scope: { ...fresh.scope, ...await readAdmittedWritingWorkflows(userId, tx) } }
      } else if (freshGoal?.agentReviewReadback || scheduled && (await readAdmittedWritingWorkflows(userId, tx)).agentReviewReadback) {
        fresh = { ...fresh, scope: { ...fresh.scope, agentReviewReadback: 1 } }
      }
      if (networkAdmission && input.publicWebQuestion) fresh = { ...fresh, publicWebQuestion: input.publicWebQuestion }
      if (networkAdmission && input.agentQuestionProtocol) {
        fresh = { ...fresh, scope: { ...fresh.scope, agentQuestionProtocol: input.agentQuestionProtocol } }
      }
      const authorWritingScope = input.agentWritingProtocol === 1 && options.humanOrigin === 'http' && !options.goal
        && !session.spawnedFromRunId && (input.agentProfile ?? 'orchestrator') === 'orchestrator'
      if (authorWritingScope && input.mode !== 'build') throw new DataAccessError(400, 'INVALID_ARGUMENTS', '正文任务解释只适用于创作模式。')
      if (freshGoal?.placementProtocolVersion === 1
        || (clientPlacementProtocol || scheduled) && !options.goal) {
        placement = await chooseNewExecutionPlacement(tx, userId, clientPlacementProtocol)
      }
      const { issueWritingCoordination, isDeferredWritingRequest, waitsForAuthorWritingConfirmation } = await import('./coordinated-writing-input.js')
      if (placement && !options.goal && !scheduled
        && fresh.scope.authorEffects && waitsForAuthorWritingConfirmation(input.prompt)) {
        fresh = { ...fresh, intent: 'plan', writingPacing: 'proposal_only',
          expectedOutputs: [{ kind: 'text', required: true, description: '仅交付作者已明确要求的方案或等待确认，确认前不执行正文操作。' }],
          postconditions: fresh.postconditions.filter(item => item.code !== 'CHANGESET_VERIFIED'),
          scope: { ...fresh.scope, writingConfirmationPlan: 1, authorEffects: { ...fresh.scope.authorEffects, manuscript: false } } }
      } else if (authorWritingScope) fresh = enableAgentWritingScope(fresh)
      let frozen = fresh
      if (input.selection || fresh.scope.authorEffects?.manuscript && !fresh.scope.agentWritingProtocol) {
        // Preserve the original protected-body snapshot normally captured by
        // async initialization when freezing this fresh contract at admission.
        if (fresh.postconditions.some(item => item.code === 'EARLIER_CONTENT_UNCHANGED')) {
          const chapters = await tx.chapter.findMany({ where: { ...activeChapterScope(session.novelId), authorId: userId }, select: { id: true } })
          fresh.scope.chapterIds = chapters.map(chapter => chapter.id)
        }
        frozen = await freezeWritingScope(tx, { userId, novelId: session.novelId, runId: created.id }, fresh, input.prompt, 2)
      }
      // Every fresh request keeps its original effect interpretation, including
      // chat and plans. Async bootstrap must not classify it as a legacy write.
      // The live import handoff requires a persisted, run-bound tool call.
      const authorLibrary = input.mode === 'build' && !session.spawnedFromRunId && !session.spawnedFromSessionId
        && hasLibrarySelection(input)
      const directImport = !authorLibrary && process.env.NOVEL_IMPORT_ENABLED === 'true' && input.mode === 'build'
        && currentImportFiles(input.prompt, input.attachments).length > 0
      const directStudy = !authorLibrary && input.mode === 'build' && studyFiles(input.prompt, input.attachments).length > 0
      // Studio's author protocol needs the native catalog even for a question.
      // Older envelopes retain the original rollout and attachment handoff.
      if (freshGoal || !options.goal && (authorLibrary || placement || authorWritingScope && !orphanedSelection || options.humanOrigin === 'http' && (directImport || directStudy || input.mode === 'build' && requestsWritingSkill(input.prompt) || isFreshDurableAdmissionEnabled(userId)))) {
        const { getAgentToolManifest } = await import('./tools/registry.js')
        frozen = freezeTaskCapabilities(frozen, input, getAgentToolManifest().map(tool => tool.name))
        const { getAgentDefinition, getToolsForAgent, applySessionToolPolicy } = await import('./agents.js')
        const { resolveAgent2FeatureFlags } = await import('../agent2-feature-flags.js')
        const { restrictToolsToTask } = await import('./tool-authority.js')
        const available = applySessionToolPolicy(restrictToolsToTask(getToolsForAgent(getAgentDefinition(input.agentProfile ?? 'orchestrator'), input.mode,
          resolveAgent2FeatureFlags(userId)), frozen, input.mode), input.mode, session.toolPolicy,
        session.sandboxMode === 'read_only' || session.sandboxMode === 'full_access' ? session.sandboxMode : 'workspace')
        frozen = taskSpecSchema.parse(issueWritingCoordination(frozen, input.mode, new Set(available.map(tool => tool.name)), input.prompt))
        // Scope questions retain their current admission/answer contract until
        // the target is actually bound; never mint a marked whole-chapter task.
        initializeFreshDurable = authorLibrary || frozen.scope.agentWritingProtocol === 1 || frozen.scope.writingConfirmationPlan === 1
          || frozen.scope.writing?.kind !== 'needs_input' && frozen.scope.localEditBoundary?.kind !== 'needs_input'
          && !isDeferredWritingRequest(input.prompt)
        if (initializeFreshDurable && placement?.executionLocation === 'device') {
          frozen = { ...frozen, scope: { ...frozen.scope, deviceToolWindowProtocol: 1 } }
        }
        if (initializeFreshDurable && placement?.executionLocation === 'cloud') {
          frozen = { ...frozen, scope: { ...frozen.scope, cloudToolWindowProtocol: 1 } }
        } else if (initializeFreshDurable && !placement && freshAuthorRequest && frozen.scope.agentWritingProtocol === 1) {
          frozen = { ...frozen, scope: { ...frozen.scope, serverToolWindowProtocol: 1 } }
        }
      }
      if (!initializeFreshDurable && options.humanOrigin === 'http' && !options.goal
        && !session.spawnedFromRunId) {
        frozen = { ...frozen, responseDeliveryProtocol: 1 }
      }
      created = await tx.agentRun.update({ where: { id: created.id }, data: { taskSpec: JSON.parse(JSON.stringify(frozen)) as Prisma.InputJsonValue } })
    }
    if (steering) await tx.agentMessage.create({ data: { id: steeringMessageId!, runId: created.id, sessionId: session.id, role: 'user', parts: [
      { type: 'text', text: steering.prompt }, ...(steering.attachments ?? []).map(item => ({
        type: 'attachment', kind: item.kind, name: item.name, url: item.url, size: item.size,
      })),
    ] } })
    if (goalAdmission && options.goal) await bindGoalRun(tx, goalAdmission, options.goal, created.id,
      { waitForDevice: initializeFreshDurable && placement?.executionLocation === 'device' })
    if (freshGoal?.placementProtocolVersion === 1 && placement && !initializeFreshDurable) {
      throw new DataAccessError(409, 'GOAL_SCOPE_DECISION_REQUIRED', '原目标等待明确任务范围。')
    }
    if (scheduled && (!placement || !initializeFreshDurable)) {
      throw new DataAccessError(409, 'RUNTIME_SCHEDULE_WAITING_SCOPE', '原定时触发仍等待任务范围，已保留原触发时间。')
    }
    if (initializeFreshDurable) {

      const root = await (await import('./runtime-identity.js')).initializeDurableTaskInTransaction(tx,
        { userId, runId: created.id, sourceMessageId: admittedMessageId, tokenBudget: input.tokenBudget, placement })
      if (freshAuthorRequest && input.taskApprovalTools?.length) {
        await (await import('./task-tool-grants.js')).grantTaskTools(tx, { taskRootId: root.id, userId, runId: created.id },
          input.taskApprovalTools, 'composer', admittedMessageId ?? created.id)
      }
      executionLocation = isDeviceExecutionPlacement(root) ? 'device' : isCloudExecutionPlacement(root) ? 'cloud' : undefined
      await tx.agentRunLease.create({ data: { runId: created.id } })
      const startHash = runtimeJsonHash(created.startRequest)
      const scheduleEventId = scheduled ? randomUUID() : undefined
      if (scheduled && scheduleEventId) await tx.agentExecutionOutbox.create({ data: {
        id: scheduleEventId, taskRootId: root.id, runId: created.id,
        eventKey: scheduleTriggerKey(scheduled.id, scheduled.nextRunAt), type: 'execution.schedule.triggered',
        payload: { version: 1, scheduleId: scheduled.id, scheduledAt: scheduled.nextRunAt.toISOString(), startHash },
      } })
      await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: created.id, eventKey: `bootstrap:${root.id}`,
        type: 'execution.bootstrap.admitted', payload: { version: 1, sourceMessageId: admittedMessageId, inputHash: root.inputHash,
          startHash, ...(scheduleEventId ? { scheduleEventId } : {}) } } })
      created = await tx.agentRun.findUniqueOrThrow({ where: { id: created.id } })
    }
    if (durablePrevious && !initializeGoalDurable) {
      // Continue the saved durable cursor and immutable root; no fresh budget/configuration or paid replay.
      await tx.$queryRaw`SELECT id FROM agent_task_roots WHERE id = ${durablePrevious.taskRootId} FOR UPDATE`
      const root = await tx.agentTaskRoot.findFirstOrThrow({ where: { id: durablePrevious.taskRootId!, userId, sessionId: session.id, novelId: session.novelId } })
      if (!['active', 'paused'].includes(root.status) || await tx.agentRunLease.count({ where: { run: { taskRootId: root.id }, enabled: true } })) {
        throw new DataAccessError(409, 'GOAL_RECONCILIATION_REQUIRED', '任务仍在运行，请稍后再试。')
      }
      await readExecutionStateInTransaction(tx, root.id)
      await tx.agentTaskRoot.update({ where: { id: root.id }, data: { status: 'active' } })
      executionLocation = isDeviceExecutionPlacement(root) ? 'device' : isCloudExecutionPlacement(root) ? 'cloud' : undefined
      created = await tx.agentRun.update({ where: { id: created.id }, data: { taskRootId: root.id, runtimeProtocolVersion: 1,
        currentTurn: durablePrevious.currentTurn, executionLease: { create: {} } } })
      await tx.agentGoalExecution.update({ where: { runId: created.id }, data: { taskRootId: root.id } })
    }
    if (scheduled && options.schedule) await tx.agentSchedule.update({
      where: { id: scheduled.id }, data: { lastRunId: created.id, lockedAt: null,
        nextRunAt: new Date(scheduled.nextRunAt.getTime() + scheduled.cadenceMinutes * 60_000) },
    })
    if (queuedRequest) await tx.agentQueuedRequest.update({ where: { id: queuedRequest.id }, data: { runId: created.id } })
    if (completedQuestion?.kind === 'pending') await recordCompletedQuestionDecision(tx, completedQuestion, created.id)
    return created
  })

  if (replayedAdmission) return replayAuthorRequest(run)
  if (options.humanOrigin === 'http' && !session.spawnedFromRunId) studioCommitted(userId, run, 'admitted:' + run.id)
  void import('./writing-experiments.js').then(({ recordSevenDayContinuation }) => recordSevenDayContinuation(userId, session.novelId)).catch(() => {})

  // 异步执行循环，路由立即返回，前端连 stream 拿事件
  if (!executionLocation) ownScheduledConnection(run.id)
  const requestModel = authorRequestModel(run)
  if (executionLocation === 'device') return { runId: run.id, sessionId: session.id, sessionTitle, runGoalId: options.goal?.goalId ?? null, status: 'queued', streamUrl: `/api/agent/runs/${run.id}/stream`, executionLocation, observerIndependent: true, requestModel }
  if (initializeFreshDurable) {
    void import('./runtime-bootstrap.js').then(({ dispatchFreshDurableRun }) => dispatchFreshDurableRun(userId, run.id))
      .catch(() => console.error('[agent-loop] 初始化派发未确认', { runId: run.id }))
  } else if (initializeGoalDurable || run.runtimeProtocolVersion === 1) {
    void (async () => {
      if (initializeGoalDurable) await initializePersistedLoopRun(userId, run.id)
      await executePersistedLoopRun(userId, run.id)
    })().catch(async error => {
      const code = error instanceof DataAccessError ? error.code : 'GOAL_EXECUTION_UNAVAILABLE'
      console.error('[agent-goal] 持久执行等待恢复', { runId: run.id, code })
      // A bootstrap failure must not leave a queued run looking like an active
      // owner forever. Existing durable attempts retain their own recovery path.
      if (initializeGoalDurable) await prisma.$transaction(async tx => {
        await (await import('./goal-fence.js')).assertRunGoalFence(tx, userId, run.id)
        return tx.agentRun.updateMany({ where: { id: run.id, userId, status: 'queued' },
          data: { status: 'failed', finishedAt: new Date(), errorMessage: code } })
      }).then(({count})=>count?recordCreationFailure({source:'agent',operationId:run.id,userId,stage:'启动目标任务',code}):undefined).catch(() => console.error('[agent-goal] 初始化状态等待数据库核对', { runId: run.id }))
    })
  } else void executeAgentRun({
    runId: run.id,
    admittedMessageId,
    clientTimeZone: input.clientTimeZone,
    sessionId: session.id,
    userId,
    novelId: session.novelId,
    chapterId,
    mode: input.mode,
    prompt: input.prompt,
    taskApprovalTools: networkAdmission && !options.completedQuestion && !options.schedule ? input.taskApprovalTools : undefined,
    publicWebQuestion: networkAdmission ? readHumanAdmission(run.startRequest)?.request.publicWebQuestion : undefined,
    predictNextPrompt: Boolean(networkAdmission && input.predictNextPrompt && (!input.agentProfile || input.agentProfile === 'orchestrator')),
    selection: input.selection ?? null,
    attachments: input.attachments ?? [],
    creativeFreedom,
    qualityMode: input.qualityMode ?? 'premium',
    modelTier,
    customModelId: modelTier === 'custom' ? input.customModelId : null,
    reasoningEffort: modelRuntime.reasoningEffort,
    agentType: input.agentProfile ?? 'orchestrator',
    tokenBudget: input.tokenBudget,
    contextRefs: input.contextRefs,
    pinnedSkillIds: input.pinnedSkillIds ?? [],
    pinnedSubagentId: input.pinnedSubagentId,
    modelAssignments: input.modelAssignments,
    internalGoalContinuation: Boolean(options.goal && options.goal.trigger !== 'author'),
    goalSteering: steering,
  })

  return {
    runId: run.id,
    sessionId: session.id,
    sessionTitle,
    requestModel,
    runGoalId: options.goal?.goalId ?? null,
    status: 'running',
    streamUrl: `/api/agent/runs/${run.id}/stream`,
    ...(executionLocation ? { executionLocation, observerIndependent: true as const } : {}),
  }
}

async function findOwnedLoopRun(userId: string, runId: string) {
  const run = await prisma.agentRun.findFirst({
    where: { ...MAIN_RUN_FILTER, id: runId, userId },
  })

  if (!run) {
    throw new DataAccessError(404, 'NOT_FOUND', '任务不存在或无权访问。')
  }

  return run
}

/**
 * SSE 直推：live（订阅事件总线）与 replay（读 AgentRunEvent）统一为同一事件源。
 * 响应带 id: {seq}，客户端重连带 Last-Event-ID，从 seq+1 续传。
 */
export async function streamLoopRun(
  userId: string,
  runId: string,
  sinceSeq: number,
  res: Response,
  syncing = false,
  pulse = false,
): Promise<void> {
  const deleted = await runtimeTransaction(tx => import('./runtime-novel-delete-read.js').then(module => module.readVerifiedNovelDeletion(tx, userId, runId)))
  if (deleted) return streamDurableRun(userId, runId, sinceSeq, res, undefined, syncing, pulse)
  const run = await findOwnedLoopRun(userId, runId)

  if (run.engine !== 'loop') {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '该任务不是循环引擎运行，请走旧版事件回放。')
  }

  if ((run.runtimeProtocolVersion ?? 0) !== 0) return streamDurableRun(userId, runId, sinceSeq, res, run.sessionId, syncing, pulse)

  const serverNotices = await loadServerRunNotices(userId, [runId])
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })

  const writeEvent = (event: AgentStreamEvent, onFlushed?: () => void) => {
    const visible = publicRunEvent(event, serverNotices)
    res.write(`id: ${visible.seq}\n`)
    res.write(`event: ${visible.type}\n`)
    // 保持三段 SSE 帧写入格式：现有响应适配器以 data 段为事件边界；终态只在
    // 最后一段写入确认后关闭，避免与浏览器/代理的关闭竞态。
    res.write(`data: ${JSON.stringify(visible, omitAgentCreditAmounts)}\n\n`, onFlushed)
    ;(res as Response & { flush?: () => void }).flush?.()
  }

  const bus = getRunEventBus(runId)
  const history: AgentStreamEvent[] = []
  const collect = (event: AgentStreamEvent) => {
    history.push(publicRunEvent(event, serverNotices))
    if (history.length === 200) {
      res.write(historyFrame(runId, history, false))
      history.length = 0
    }
  }
  const finishHistory = () => {
    res.write(historyFrame(runId, history, true))
    history.length = 0
    ;(res as Response & { flush?: () => void }).flush?.()
  }

  if (bus) {
    // live：补发历史 + 实时订阅；终态事件后由客户端关闭，服务端兜底监听断开
    // 心跳注释行：等待审批/提问期间长时间无事件，防止 Nginx 空闲超时掰断 SSE
    const heartbeat = setInterval(() => {
      res.write(': ping\n\n')
      ;(res as Response & { flush?: () => void }).flush?.()
    }, 20000)

    // subscribe 会同步补发内存历史。若历史已经包含终态，回调会在
    // unsubscribe 赋值前执行；旧写法会触发 TDZ ReferenceError，导致刚结束时
    // 连接直播偶发 500。用幂等 finish + replay 标记覆盖这条竞态。
    let unsubscribe: () => void = () => undefined
    let subscriptionReady = false
    let terminalDuringReplay = false
    let terminalCloseTimer: ReturnType<typeof setTimeout> | null = null
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      unsubscribe()
      clearInterval(heartbeat)
      if (terminalCloseTimer !== null) clearTimeout(terminalCloseTimer)
      if (!res.writableEnded) res.end()
    }

    unsubscribe = bus.subscribe((event) => {
      const terminal = event.type === 'run.finished' || event.type === 'run.paused' || (event.type === 'error' && !event.recoverable)
      if (syncing && !subscriptionReady) {
        collect(event)
        if (terminal) terminalDuringReplay = true
        return
      }
      if (!terminal) {
        writeEvent(event)
        return
      }
      // 终态包必须先写入响应缓冲再关闭 SSE。此前同一调用栈里 write 后立即 end，
      // 在部分浏览器/代理组合下会让最后一个事件丢失，UI 只能等轮询收敛。
      terminalCloseTimer ??= setTimeout(finish, 1_000)
      writeEvent(event, () => {
        if (subscriptionReady) finish()
        else terminalDuringReplay = true
      })
      // 慢客户端不能让已完成 run 的订阅永久滞留；正常情况下 write 回调会先触发。
    }, sinceSeq)
    subscriptionReady = true
    if (syncing) finishHistory()
    if (terminalDuringReplay) finish()

    res.on('close', () => {
      finish()
    })
    return
  }

  // replay：run 已结束（或进程重启），从 DB 重放真实事件
  const owner = { ...MAIN_RUN_FILTER, id: runId, userId, sessionId: run.sessionId, novelId: run.novelId, engine: 'loop',
    runtimeProtocolVersion: 0, taskRootId: run.taskRootId, session: { userId, novelId: run.novelId }, novel: { authorId: userId } }
  const closed = () => res.destroyed || res.writableEnded
  let lastSeq = 0, hasTerminal = false
  let acknowledged = sinceSeq
  let latest: Pick<typeof run, 'status' | 'outputSummary' | 'usage'> | null = null
  try {
    for await (const batch of readPersistedEventBatches(runId, sinceSeq, owner, closed, seq => { lastSeq = seq })) {
      for (const event of batch) {
        if (closed()) return
        if (event.type === 'run.started') {
          acknowledged = 0
          hasTerminal = false
        }
        if (event.type === 'run.finished' || event.type === 'run.paused' || (event.type === 'error' && !event.recoverable)) hasTerminal = true
        if (syncing) collect(event)
        else writeEvent(event)
      }
      if (!closed() && res.writableNeedDrain) await new Promise<void>(resolve => {
        const ready = () => {
          res.off('drain', ready)
          res.off('close', ready)
          resolve()
        }
        res.once('drain', ready)
        res.once('close', ready)
      })
    }
    if (closed()) return
    // A real terminal committed after the replay boundary belongs to the next
    // reconnect. Do not shadow its cursor with a synthetic status.
    if (!hasTerminal && sinceSeq <= lastSeq) {
      latest = await readReplayFallback(owner, acknowledged, lastSeq)
    }
    if (closed()) return
    if (syncing) finishHistory()
  } catch (error) {
    if (!res.headersSent) throw error
    console.error('[agent-events] 历史回放未完成，保留客户端已接收的游标。')
    if (!closed()) res.destroy()
    return
  }
  if (!hasTerminal) {
    const nextSeq = lastSeq + 1
    const base = { seq: nextSeq, runId, ts: new Date().toISOString() }
    if (latest?.status === 'paused') {
      writeEvent({ ...base, type: 'run.paused', reason: 'user_stop' })
    } else if (latest && ['completed', 'cancelled', 'failed'].includes(latest.status)) {
      const status = latest?.status === 'completed' ? 'succeeded' : latest?.status === 'cancelled' ? 'cancelled' : 'failed'
      // The legacy terminal contract requires measured usage. Leave status to
      // the owned run read path if this receipt is absent or corrupt.
      const savedUsage = replayUsage.safeParse(latest.usage)
      if (!savedUsage.success) { res.end(); return }
      writeEvent({
        ...base,
        type: 'run.finished',
        status,
        usage: savedUsage.data,
        artifacts: [],
        outputSummary: latest?.outputSummary ?? '',
        ...readRunOutcome(latest?.usage),
        ...readAuthorEnded(latest.usage),
      })
    }
    // No local bus is not an execution verdict. For queued/running/approval
    // states leave the durable status intact; reconnect/startup recovery checks
    // its owner. Never synthesize failure just because this process has no bus.
  }
  res.end()
}

export async function resolveLoopRunApproval(
  userId: string,
  runId: string,
  callId: string,
  approved: boolean,
  alwaysAllow: boolean,
  approvalId?: string,
): Promise<{ resolved: boolean }> {
  const run = await findOwnedLoopRun(userId, runId)
  if (approved) await assertGovernanceAllowed(userId, 'agent')
  if ((run.runtimeProtocolVersion ?? 0) !== 0) {
    if (!approvalId) throw new DataAccessError(409, 'APPROVAL_ID_REQUIRED', '请刷新审批卡片后确认原审批请求。')
    return resolveDurableApproval({ userId, runId, requestId: approvalId, callId, approved, alwaysAllow })
  }

  const resolved = await resolveCurrentGoalResponse(userId, runId, () => resolveApproval(runId, callId, approved, alwaysAllow))

  if (!resolved) {
    throw new DataAccessError(409, 'APPROVAL_NOT_PENDING', '该审批已处理或已超时。')
  }

  return { resolved: true }
}

/** 回答 ask_user 工具的挂起提问，唤醒循环继续执行 */
export async function resolveLoopRunQuestion(
  userId: string,
  runId: string,
  callId: string,
  response: AgentQuestionDecision | string,
  requestId?: string,
  clientPlacementProtocol?: ClientPlacementProtocol,
): Promise<ResolveAgentQuestionResponse> {
  const run = await findOwnedLoopRun(userId, runId)
  const decision = typeof response === 'string' ? { answer: response } : response
  if (!('cancelled' in decision)) await assertGovernanceAllowed(userId, 'agent')
  if (run.runtimeProtocolVersion > 0) {
    if (!requestId) throw new DataAccessError(409, 'QUESTION_REQUEST_REQUIRED', '请刷新原提问卡片后回答。')
    return withUserRunLock(userId, async () => {
      const identity = { runId, callId, requestId, decision }
      const completed = run.status === 'completed' ? await runtimeTransaction(async tx => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-admission:${userId}`}, 0))::text`
        const source = await readCompletedQuestionDecision(tx, { userId, ...identity })
        if (source?.kind === 'pending' && 'cancelled' in decision) {
          return { kind: 'replay' as const, result: await recordCompletedQuestionDecision(tx, source) }
        }
        return source
      }) : null
      if (completed?.kind === 'replay') return completed.result
      if (completed?.kind === 'pending' && completed.prompt) {
        const admitted = readAdmittedStart(run)
        const next = await startLoopRunLocked(userId, { sessionId: run.sessionId, novelId: run.novelId, prompt: completed.prompt,
          mode: run.mode === 'act' ? 'build' : run.mode,
          modelTier: run.modelTier as CreditModelTier, customModelId: run.customModelId ?? undefined,
          reasoningEffort: run.reasoningEffort as ModelReasoningEffort, modelSelectionExplicit: true, agentQuestionProtocol: 2, predictNextPrompt: true,
          ...(readHumanAdmission(run.startRequest)?.request.supplementNextPrompt ? { supplementNextPrompt: true as const } : {}),
          clientTimeZone: admitted?.clientTimeZone,
          ...(admitted?.agentProfile ? { agentProfile: admitted.agentProfile } : {}),
          ...(admitted?.qualityMode ? { qualityMode: admitted.qualityMode } : {}),
          ...(admitted?.creativeFreedom !== undefined ? { creativeFreedom: admitted.creativeFreedom } : {}),
        }, { humanOrigin: 'http', completedQuestion: identity, clientPlacementProtocol })
        const admittedMessage = await prisma.agentMessage.findFirst({ where: { runId: next.runId, sessionId: run.sessionId, role: 'user', NOT: { id: { startsWith: 'live-' } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } })
        return { resolved: true, runId: next.runId, ...(admittedMessage ? { messageId: admittedMessage.id } : {}) }
      }
      const result = await resolveDurableQuestion({ userId, runId, callId, requestId, ...decision }, async (tx, source) => {
        const admitted = readAdmittedStart(source)
        await assertRunModelNotArchived(source, tx)
        await assertManagedAttachmentsAccess(admitted?.attachments, userId, tx)
      })
      // Recovery also discovers this queued admission if the process exits before dispatch.
      const target = result.runId ?? run.id
      if (!getActiveRun(target)) {
        const queued = await prisma.agentRun.findFirst({ where: { id: target, userId, status: 'queued', runtimeProtocolVersion: 1 } })
        if (queued) void executeOwnedPersistedLoopRun(queued).catch(error => {
          console.error('[agent-loop] 提问回答等待派发', { runId: target, code: error instanceof DataAccessError ? error.code : 'QUESTION_DISPATCH_FAILED' })
        })
      }
      return result
    })
  }

  const resolved = await resolveCurrentGoalResponse(userId, runId, () => resolveQuestionAnswer(runId, callId, decision))

  if (!resolved) {
    throw new DataAccessError(409, 'QUESTION_NOT_PENDING', '该提问已处理或已超时。')
  }

  return { resolved: true }
}

export async function readSessionPendingQuestion(userId: string, sessionId: string): Promise<{ question: PendingAgentQuestion | null }> {
  await ensureOwnedSession(userId, sessionId)
  return runtimeTransaction(async tx => {
    const latest = await tx.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, userId, sessionId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, status: true, runtimeProtocolVersion: true } })
    if (latest?.runtimeProtocolVersion !== 1) return { question: null }
    const question = latest.status === 'completed' ? await readPendingCompletedQuestion(tx, { userId, sessionId, runId: latest.id })
      : await readPendingDurableQuestion(tx, userId, latest.id)
    return { question }
  })
}

/** Serialize legacy mailbox consumption with goal controls; a stale card cannot wake an old epoch. */
async function resolveCurrentGoalResponse(userId: string, runId: string, resolve: () => boolean): Promise<boolean> {
  const goal = await readGoalExecution(userId, runId)
  if (!goal) return resolve()
  return prisma.$transaction(async tx => {
    await assertGoalFence(tx, goal)
    return resolve()
  })
}

export async function stopDisconnectedRun(userId: string, runId: string, token: string) {
  const run = await findOwnedLoopRun(userId, runId)
  if (!['running', 'queued', 'awaiting_approval'].includes(run.status)) return { status: 'ended' as const }
  if (await hasIndependentObserverLifetime(run)) return { status: 'changed' as const }
  return { status: stopOwnedConnection(userId, runId, token) }
}

export async function stopLoopRun(userId: string, runId: string): Promise<{ stopped: boolean }> {
  const run = await findOwnedLoopRun(userId, runId)
  if (await (await import('./goal-service.js')).pauseGoalForRun(userId, runId)) return { stopped: true }

  if (run.runtimeProtocolVersion !== 0 || run.taskRootId) {
    const paused = await pauseDurableTask(userId, runId)
    for (const id of paused.runIds) stopAgentRun(id)
    return { stopped: paused.stopped }
  }

  const stopped = stopAgentRun(runId)

  if (stopped && !(await fenceLocallyStoppedLegacyRun(userId, runId))) {
    const paused = await pauseDurableTask(userId, runId)
    for (const id of paused.runIds) stopAgentRun(id)
    return { stopped: true }
  }

  if (!stopped) {
    // 内存里没有活跃 run 但 DB 还停在进行中：进程重启（部署 reload/崩溃）遗留的孤儿任务，
    // 就地收尾为 paused 并补一条中断说明消息，避免用户永远无法暂停/看不到终止原因
    if (!(await pauseLegacyOrphanRun(userId, run.id))) {
      const paused = await pauseDurableTask(userId, run.id)
      for (const id of paused.runIds) stopAgentRun(id)
    }
    return { stopped: true }
  }

  return { stopped: true }
}

/**
 * 进程启动兜底：上一个进程被杀（部署 reload/崩溃）时遗留的进行中 run 无人收尾，
 * 前端会永远显示“执行中”、暂停接口报“任务不在运行中”。启动时统一标记为 failed，
 * 并在会话里补一条终止说明消息，让刷新后的对话结尾能看到终止原因。
 */
export async function recoverOrphanLoopRuns(): Promise<void> {
  try {
    const orphans = await prisma.agentRun.findMany({
      where: { engine: 'loop', runtimeProtocolVersion: 0, taskRootId: null, status: { in: ['queued', 'running', 'awaiting_approval'] } },
      select: { id: true, userId: true },
    })

    if (orphans.length === 0) {
      return
    }

    let recovered = 0
    for (const run of orphans) if (await recoverLegacyOrphanRun(run.userId, run.id)) recovered += 1
    console.log(`[agent-loop] 启动清理：${recovered} 个旧协议遗留任务已标记为中断`)
  } catch (error) {
    console.error('[agent-loop] 启动清理遗留任务失败', error)
  }
}

/**
 * 运行期兜底（周期扫描）：进程存活期间产生的僵尸 run 收敛。
 * 启动清理（recoverOrphanLoopRuns）只在进程启动时执行一次；若运行期间终态落库失败
 * （事务超时/网络抖动）或执行器提前退出，run 会永远停在 queued/running，前端侧栏
 * 持续“执行中”转圈。这里周期扫描「数据库仍活跃 + 本地无执行器 + 超过静谧窗口」的
 * 旧协议 run，复用启动清理的收敛函数收尾（事务幂等：run 已终结时不重复补消息）。
 * 静谧窗口只用于排除刚创建/刚退出的竞态，真正的活跃判据是本地执行器登记：
 * 等待作者审批的长挂起任务仍在内存中，不会被误杀。
 */
const STALE_LOOP_RUN_QUIET_MS = 5 * 60_000
let staleSweepRunning = false
let staleSweepCursor: string | undefined

export async function recoverStaleLoopRuns(): Promise<void> {
  if (staleSweepRunning) return
  staleSweepRunning = true
  try {
    const cutoff = new Date(Date.now() - STALE_LOOP_RUN_QUIET_MS)
    let recovered = 0
    // A bounded page cursor prevents older registered executors or a backlog
    // from permanently hiding later orphans behind the first fifty rows.
    for (let page = 0; page < 20; page++) {
    const stale = await prisma.agentRun.findMany({
      where: {
        engine: 'loop', runtimeProtocolVersion: 0, taskRootId: null,
        status: { in: ['queued', 'running', 'awaiting_approval'] },
        updatedAt: { lt: cutoff },
        ...(staleSweepCursor ? { id: { gt: staleSweepCursor } } : {}),
      },
      orderBy: { id: 'asc' }, take: 50,
      select: { id: true, userId: true },
    })
    for (const run of stale) {
      if (getActiveRun(run.id)) continue
      try {
        if (await recoverLegacyOrphanRun(run.userId, run.id)) recovered += 1
      } catch (error) {
        // 单条失败不得阻塞本轮其余候选：下轮扫描会重试（已收敛的行不再入选）
        console.error('[agent-loop] 陈旧任务单条收敛失败，等待下一次扫描', { runId: run.id,
          reason: error instanceof Error ? error.message : String(error) })
      }
    }
    if (stale.length < 50) { staleSweepCursor = undefined; break }
    staleSweepCursor = stale[stale.length - 1].id
    }
    if (recovered > 0) {
      console.log(`[agent-loop] 陈旧任务收敛：${recovered} 个无执行器的进行中任务已标记为中断`)
    }
  } catch (error) {
    // 扫描失败不是业务失败：保留原状态，等待下一次周期扫描重试
    console.error('[agent-loop] 陈旧任务收敛扫描失败，等待下一次扫描', error)
  } finally {
    staleSweepRunning = false
  }
}

/**
 * 续跑时的模型选择：跟随作者当前选择；缺省沿用原任务档位。
 */
export type ContinueLoopRunModelSelection = {
  customModelRevision?: number
  creditRecoveryOnly?: true
  modelTier?: CreditModelTier
  customModelId?: string | null
  reasoningEffort?: ModelReasoningEffort
}

export async function continueLoopRun(
  userId: string,
  runId: string,
  model?: ContinueLoopRunModelSelection,
): Promise<StartAgentLoopRunResponse> {
  return withUserRunLock(userId, () => continueLoopRunLocked(userId, runId, model))
}

/** Called only after the locked activation supervisor has consumed the source
 * settlement barrier. Restores the same task, original model and frozen grants. */
export async function continueActivatedGoalRun(userId: string, runId: string, goalId: string, epoch: bigint) {
  return withUserRunLock(userId, () => continueLoopRunLocked(userId, runId, undefined, { goalId, epoch }))
}

/** Dispatch after the original goal pause and resume receipts commit. The
 * owning device claims its original root itself when one becomes available. */
export async function dispatchPlacedGoalContinuation(userId: string, runId: string) {
  const run = await findOwnedLoopRun(userId, runId)
  const placement = await readRunExecutionPlacement(run)
  if (isDeviceExecutionPlacement(placement)) return
  if (!isCloudExecutionPlacement(placement)) throw new DataAccessError(409, 'RUNTIME_EXECUTION_LOCATION_MISMATCH', '缺少原目标执行位置。')
  await executeOwnedPersistedLoopRun(run)
}

// A busy session or unreconciled device can occupy a page indefinitely.
// Advance independently by stable lease ids. Each tick still admits one
// bounded page per pool, and a new process can safely restart at the head.
let deviceRecoveryAfter: string | undefined
let cloudRecoveryAfter: string | undefined

/** B0 recovery batch for existing durable tasks, separate from legacy cleanup.
 * Discovery is only a hint: the
 * dispatcher must acquire the original lease and revalidate the saved frame.
 * Unknown operations are reconciled/paused by that same executor, never reset. */
export async function recoverDurableLoopRuns() {
  const deviceAfter = deviceRecoveryAfter
  const deviceCandidates = await runtimeTransaction(async tx => {
    const now = await databaseNow(tx)
    return tx.$queryRaw<Array<{ runId: string; userId: string }>>`
      SELECT r.id AS "runId", r.user_id AS "userId"
      FROM agent_run_leases l
      JOIN agent_runs r ON r.id = l.run_id
      JOIN agent_task_roots t ON t.id = r.task_root_id
      JOIN agent_execution_states s ON s.task_root_id = t.id
      JOIN agent_execution_frames f ON f.task_root_id = s.task_root_id AND f.revision = s.revision
      JOIN agent_operations o ON o.task_root_id = t.id AND o.id = f.snapshot->>'pendingOperationId'
      WHERE l.enabled AND l.owner_id LIKE 'device:%' AND l.expires_at <= ${now}
        AND r.engine = 'loop' AND r.runtime_protocol_version = 1 AND r.status = 'running'
        AND t.status = 'active' AND t.execution_location = 'device' AND t.placement_protocol_version = 1
        AND o.kind = 'provider' AND o.status = 'unknown'
        AND NOT EXISTS (SELECT 1 FROM agent_goal_executions g WHERE g.run_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants c WHERE c.child_run_id = r.id)
        AND l.run_id > ${deviceAfter ?? ''}
      ORDER BY l.run_id LIMIT 32
    `
  })
  if (deviceAfter === deviceRecoveryAfter) deviceRecoveryAfter = deviceCandidates.length === 32 ? deviceCandidates.at(-1)?.runId : undefined
  if (deviceCandidates.length) {
    const { pauseExpiredDeviceProviderRun } = await import('./runtime-lifecycle.js')
    for (const { runId, userId } of deviceCandidates) {
      try {
        if (await pauseExpiredDeviceProviderRun(userId, runId)) await (await import('./runtime-event-projection.js')).publishDurableEvents(userId, runId)
      } catch (error) {
        console.error('[agent-loop] 设备中断状态待核对', { runId, code: error instanceof DataAccessError ? error.code : 'RECOVERY_FAILED' })
      }
    }
  }
  const cloudAfter = cloudRecoveryAfter
  const candidates = await runtimeTransaction(async tx => {
    const now = await databaseNow(tx)
    return tx.agentRunLease.findMany({
      where: { ...(cloudAfter ? { runId: { gt: cloudAfter } } : {}), enabled: true, OR: [{ expiresAt: null }, { expiresAt: { lte: now } }],
        run: { engine: 'loop', runtimeProtocolVersion: 1, status: { in: ['queued', 'running'] },
          taskRoot: { is: { status: { in: ['active', QUESTION_CLOSING_ROOT_STATUS] }, authorizationMode: 'legacy', AND: [{ OR: [{ executionLocation: null }, { executionLocation: 'cloud' }] }], OR: [
            { executionState: { isNot: null } }, { events: { some: { type: 'execution.bootstrap.admitted' } } },
          ] } } } },
      orderBy: { runId: 'asc' }, take: 32,
      select: { run: { select: { id: true, userId: true, sessionId: true, taskRoot: { select: { executionState: { select: { taskRootId: true } } } }, incomingChildGrant: { select: { kind: true } } } } },
    })
  })
  if (cloudAfter === cloudRecoveryAfter) cloudRecoveryAfter = candidates.length === 32 ? candidates.at(-1)?.run.id : undefined
  // Parked questions are absent from the scan until their decision is admitted.
  // A concurrent scan cannot steal an active owner or resume a stop.
  return Promise.all(candidates.map(async ({ run }) => {
    if (getActiveRun(run.id) || run.incomingChildGrant?.kind !== 'inline' && hasActiveRunInSession(run.sessionId)) return { runId: run.id, status: 'skipped' as const }
    try {
      if (run.incomingChildGrant) await dispatchDurableChild(run.userId, run.id)
      else if (!run.taskRoot?.executionState) await (await import('./runtime-bootstrap.js')).dispatchFreshDurableRun(run.userId, run.id)
      else await executePersistedLoopRun(run.userId, run.id)
      return { runId: run.id, status: 'dispatched' as const }
    } catch (error) {
      const code = error instanceof DataAccessError ? error.code : 'RECOVERY_FAILED'
      if (!['RUN_IN_PROGRESS', 'RUN_LIMIT', 'RUNTIME_LEASE_BUSY', 'RUNTIME_LEASE_REVOKED', 'RUNTIME_NOT_ACTIVE', 'RUNTIME_PARENT_LEASE_LOST'].includes(code)) {
        console.error('[agent-loop] 持久任务恢复未完成', { runId: run.id, code })
      }
      return { runId: run.id, status: 'not_dispatched' as const, code }
    }
  }))
}

/** The Ink admission and the checkpoint transition share one database transaction. */
export async function checkInkResumeSource(tx: Prisma.TransactionClient, run: AgentRunRecord) {
  if (run.modelPriceSnapshot !== null && !readBoundModelPrice(run.modelTier, run.modelPriceSnapshot)) {
    throw new DataAccessError(409, 'RUNTIME_PRICE_INVALID', '原任务计价记录与模型不一致，请在原会话中核对。')
  }
  assertTaskAuthorizationRuntimeReady(run.taskSpec, { userId: run.userId, sessionId: run.sessionId, novelId: run.novelId })
  await assertRunModelNotArchived(run, tx)
  await assertManagedAttachmentsAccess(readAdmittedStart(run)?.attachments, run.userId, tx)
  await assertAgentManuscriptCurrent(tx, { userId: run.userId, novelId: run.novelId, runId: run.id })
}

export function dispatchResumedLoopRun(run: AgentRunRecord, independent: boolean) {
  if (getActiveRun(run.id) || !['queued', 'running'].includes(run.status)) return
  if (!independent) ownScheduledConnection(run.id)
  void executeOwnedPersistedLoopRun(run).catch(error => {
    const detail = runtimeFailureDetail(error)
    if (!['RUN_IN_PROGRESS', 'RUNTIME_LEASE_BUSY'].includes(detail.code)) {
      console.error('[agent-loop] 原任务续跑未完成', { runId: run.id, ...detail })
    }
  })
}

export function dispatchResumedBootstrap(userId: string, runId: string, location?: 'device' | 'cloud') {
  if (!location) ownScheduledConnection(runId)
  if (location !== 'device') void import('./runtime-bootstrap.js').then(({ dispatchFreshDurableRun }) => dispatchFreshDurableRun(userId, runId))
    .catch(() => console.error('[agent-loop] 初始化继续派发未确认', { runId }))
}

type InkLegacyGuard = { pauseEventId: string; reserve: (source: AgentRunRecord) => Promise<void> }

/** Called under withUserRunLock. Only a real, pinned legacy pause can enter
 * the old executor. Never redirect this request to a different source. */
export function resumeInkLegacyRunLocked(userId: string, runId: string, guard: InkLegacyGuard) {
  return continueLoopRunLocked(userId, runId, undefined, undefined, undefined, guard)
}

async function continueLoopRunLocked(
  userId: string,
  runId: string,
  model?: ContinueLoopRunModelSelection,
  activation?: { goalId: string; epoch: bigint },
  authorInput?: StartAgentLoopRunRequest,
  ink?: InkLegacyGuard,
): Promise<StartAgentLoopRunResponse> {
  let run = await findOwnedLoopRun(userId, runId)
  if (ink && (run.taskRootId || run.runtimeProtocolVersion !== 0 || isLegacyContinuationRun(run) || getActiveRun(runId))) {
    throw new DataAccessError(409, 'STALE_RESUME_TARGET', '原会话的工作进度已有变化，请重新确认。')
  }
  await assertGovernanceAllowed(userId, 'agent')
  let continuationRetirements: LegacyContinuationRetirement[] = []
  if (!activation && !run.taskRootId && run.runtimeProtocolVersion === 0 && isLegacyContinuationRun(run)) {
    const resolution = await prisma.$transaction(tx => readLegacyContinuationResolution(tx, run))
    if (!resolution) throw new DataAccessError(409, 'CONTINUATION_SOURCE_UNCONFIRMED', '这条“继续”的原任务关联尚未核实，未启动新检查或写入。请保留现有任务和正文，核对要接续的原任务。')
    continuationRetirements = resolution.retirements
    run = resolution.source; runId = run.id
  }
  // The author's explicit end is final, before any goal/control lookup or
  // admission transaction can reinterpret this as a resumable execution.
  if (hasAuthorEnded(run.usage)) throw new DataAccessError(409, 'RUN_AUTHOR_ENDED', '原任务已按作者要求结束，请发送明确的新任务；已有成果保留。')
  const goalExecution = await prisma.agentGoalExecution.findUnique({ where: { runId } })
  if (!activation && await prisma.agentGoal.findFirst({ where: { userId, sessionId: run.sessionId, currentRunId: runId,
    status: { notIn: ['completed', 'cancelled'] }, evidence: { some: { criterionId: 'activation-source' } } } })) {
    throw new DataAccessError(409, 'GOAL_RESUME_REQUIRED', '请使用目标条继续原任务，原预算与权限会保留。')
  }
  if (goalExecution && (!activation || goalExecution.goalId !== activation.goalId)) throw new DataAccessError(409, 'GOAL_RESUME_REQUIRED', '请在目标栏点击继续。')
  const active = getActiveRun(runId)
  if (!activation && !goalExecution && run.engine === 'loop' && !run.taskRootId && run.runtimeProtocolVersion !== 1
    && active?.userId === userId && active.sessionId === run.sessionId && !active.controller.signal.aborted) {
    const latest = await prisma.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, sessionId: run.sessionId }, orderBy: { createdAt: 'desc' }, select: { id: true } })
    if (latest?.id !== run.id && (await prisma.$transaction(tx => readLegacyContinuationResolution(tx, run)))?.source.id !== run.id)
      throw new DataAccessError(409, 'STALE_RESUME_TARGET', '当前会话已开始新任务，不能从旧入口续跑。')
    return { runId: run.id, sessionId: run.sessionId, runGoalId: null, status: 'running', streamUrl: `/api/agent/runs/${run.id}/stream`, eventStartSeq: active.eventStartSeq ?? 0 }
  }
  const activationReceipt = activation ? await runtimeTransaction(async tx => {
    const goal = await (await import('./goal-store.js')).lockOwnedGoal(tx, userId, run.sessionId, activation.goalId)
    if (goal.status !== 'active' || goal.currentRevision !== 1 || goal.pendingRevision !== null
      || goal.epoch !== activation.epoch || goal.currentRunId !== runId || goal.reasonCode !== 'GOAL_ACTIVATION_RESUME_READY') throw new DataAccessError(409, 'GOAL_VERSION_CONFLICT', '原任务继续授权已变化。')
    const source = await (await import('./goal-activation.js')).readGoalActivationReceipt(tx, goal)
    if (!source?.receipt.baselineBound) throw new DataAccessError(409, 'GOAL_RECONCILIATION_REQUIRED', '原执行尚未完成结算。')
    const ready = await (await import('./goal-activation-supervisor.js')).reconcileGoalActivation(tx, goal, new Date())
    if (!ready || ready === true || ready.kind !== 'activation_continue' || ready.runId !== runId) throw new DataAccessError(409, 'GOAL_RECONCILIATION_REQUIRED', '原任务尚未具备本次安全继续条件。')
    // Durable admission rechecks the manuscript against its new attempt inside
    // resumeDurableTask. Legacy also rechecks its full fence after the status CAS.
    if (run.runtimeProtocolVersion !== 1 || !run.taskRootId) await assertAgentManuscriptRevisionCurrent(tx, { userId, novelId: run.novelId, runId })
    return source.receipt
  }) : null
  if (!activation) await prisma.$transaction(tx => assertAgentManuscriptCurrent(tx, { userId, novelId: run.novelId, runId }))

  assertTaskAuthorizationRuntimeReady(run.taskSpec, { userId, sessionId: run.sessionId, novelId: run.novelId })
  if (run.runtimeProtocolVersion === 1 && run.taskRootId) {
    await assertRunModelNotArchived(run)
    const placement = await readRunExecutionPlacement(run)
    const executionLocation = isDeviceExecutionPlacement(placement) ? 'device' : isCloudExecutionPlacement(placement) ? 'cloud' : undefined
    const observer: Pick<StartAgentLoopRunResponse, 'executionLocation' | 'observerIndependent'> = executionLocation ? { executionLocation, observerIndependent: true } : {}
    const admitted = readAdmittedStart(run)
    await assertManagedAttachmentsAccess(admitted?.attachments, userId)
    const currentSpec = taskSpecSchema.safeParse(run.taskSpec)
    const bootstrap = currentSpec.success && currentSpec.data.scope.capabilityCatalog
      ? await (await import('./runtime-bootstrap.js')).resumeFreshBootstrap(userId, runId, authorInput) : null
    if (bootstrap) {
      // Project the real old pause before selecting this same unstarted run's
      // reconnect position, otherwise its old terminal event closes Continue.
      await (await import('./runtime-event-projection.js')).publishDurableEvents(userId, runId)
      const last = await prisma.agentRunEvent.findFirst({ where: { runId }, orderBy: { seq: 'desc' }, select: { seq: true } })
      dispatchResumedBootstrap(userId, runId, executionLocation)
      return { runId, sessionId: run.sessionId, runGoalId: null, status: 'queued', streamUrl: `/api/agent/runs/${runId}/stream`, eventStartSeq: last?.seq ?? 0, ...observer,
        ...(bootstrap.messageId ? { messageId: bootstrap.messageId, messageCreatedAt: bootstrap.messageCreatedAt } : {}) }
    }
    // Resume may only need to deliver/settle an already-paid result. The
    // provider adapter checks credits before any genuinely new paid request.
    const pause = await prisma.agentExecutionOutbox.findFirst({ where: { taskRootId: run.taskRootId, type: 'run.paused',
      payload: { path: ['runIds'], array_contains: [runId] } }, orderBy: { sequence: 'desc' }, select: { id: true } })
    if (!pause) throw new DataAccessError(409, 'RESUME_PAUSE_MISSING', '这次暂停的记录不完整，暂时接不上。请在输入框写一下接下来要做什么。')
    const resumed = await resumeDurableTask({ userId, runId, pauseEventId: pause.id,
      ...(activation ? { activation } : { refreshRejectedModel: true, retryModel: model, authorInput }) })
    if (!resumed.replay) studioCommitted(userId, resumed.run, 'resume:' + pause.id)
    // The resume transaction verifies any route change against the original provider receipt.
    dispatchResumedLoopRun(resumed.run, !!executionLocation)
    return { runId: resumed.run.id, sessionId: run.sessionId, runGoalId: activation?.goalId ?? null, status: resumed.run.status, streamUrl: `/api/agent/runs/${resumed.run.id}/stream`, ...observer,
      ...(resumed.messageId ? { messageId: resumed.messageId, messageCreatedAt: resumed.messageCreatedAt } : {}) }
  }
  assertLegacyRuntimeCompatible(run)

  if (run.engine !== 'loop') {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '仅循环引擎任务支持续跑。')
  }

  if (run.errorMessage === PROVIDER_SERVICE_UNAVAILABLE_MESSAGE) {
    const unsettled = await prisma.aiUsageLog.findFirst({ where: { userId, agentRunId: runId, action: 'agentLoopTurn',
      billingStatus: { in: ['prepared', 'authorized_pending', 'pending_usage', 'pending_settlement'] } }, select: { id: true } })
    if (unsettled) throw new DataAccessError(409, 'AI_PROVIDER_SERVICE_UNAVAILABLE', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
  }
  if (run.status !== 'paused' && run.status !== 'failed') {
    throw new DataAccessError(409, 'RUN_NOT_PAUSED', '仅暂停或中断的任务可以继续。')
  }

  if (getActiveRun(runId) || hasActiveRunInSession(run.sessionId)) {
    throw new DataAccessError(409, 'RUN_IN_PROGRESS', '当前会话已有任务在执行。')
  }

  // 续跑与新建任务使用同一交互并发上限。否则作者可以同时继续多个已暂停
  // run，绕过 startLoopRun 的账户级并发保护并瞬间放大模型成本。
  if (countActiveRunsByUser(userId) >= env.agentUserMaxConcurrent) {
    throw new DataAccessError(409, 'RUN_LIMIT', `同时进行的任务数已达上限（${env.agentUserMaxConcurrent}），请稍后再试。`)
  }

  // A stale tab must not revive an old task after the author has started a new one.
  const latest = await prisma.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, sessionId: run.sessionId }, orderBy: { createdAt: 'desc' }, select: { id: true } })
  if (latest?.id !== run.id) {
    const resolution = await prisma.$transaction(tx => readLegacyContinuationResolution(tx, run))
    if (resolution?.source.id !== run.id) throw new DataAccessError(409, 'STALE_RESUME_TARGET', '当前会话已开始新任务，不能从旧入口续跑。请刷新后继续最新任务。')
    continuationRetirements = resolution.retirements
  }
  const originalMessage = await prisma.agentMessage.findFirst({ where: { runId: run.id, sessionId: run.sessionId, role: 'user', NOT: { id: { startsWith: 'live-' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { parts: true } })
  const queued = await prisma.agentQueuedRequest.findFirst({ where: { runId: run.id, userId }, select: { payload: true } })
  const savedInput = readAdmittedStart(run)
  const queuedParsed = !savedInput && queued ? persistedStartSchema.safeParse(queued.payload) : null
  if (queuedParsed && !queuedParsed.success) throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '原始排队请求已损坏，不能从摘要猜测恢复。')
  const queuedInput = savedInput ?? (queuedParsed?.success ? queuedParsed.data : undefined)
  const originalPrompt = Array.isArray(originalMessage?.parts)
    ? originalMessage.parts.flatMap(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n')
    : ''
  let eventStartSeq: number
  if (queuedInput && originalPrompt && originalPrompt !== queuedInput.prompt) {
    throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '原始消息与启动请求不一致，不能选择其一继续。')
  }
  if (queuedInput && (queuedInput.sessionId !== run.sessionId || queuedInput.novelId !== run.novelId
    || (queuedInput.chapterId?.trim() || null) !== run.chapterId || queuedInput.mode !== (run.mode === 'act' ? 'build' : run.mode))) {
    throw new DataAccessError(409, 'RUN_INPUT_MISMATCH', '原始请求不属于当前任务。')
  }
  const resumePrompt = originalPrompt || queuedInput?.prompt
  if (!resumePrompt?.trim()) throw new DataAccessError(409, 'RUN_INPUT_REQUIRED', '该历史任务缺少完整原始需求，无法安全继续。请在输入框重新说明本次任务；已保存内容不会改变。')
  // Continue restores the authentic original request. An unanswered creative
  // question is context for the Agent, not a server-side permission decision.
  await assertManagedAttachmentsAccess(queuedInput?.attachments, userId)
  // A genuinely admitted continuation follows the author's current selection.
  // A preference restored from a different tab is not a new selection.
  if (model?.creditRecoveryOnly) {
    const failure = run.modelTier !== 'custom' && run.status === 'failed'
      ? await prisma.agentRunEvent.findFirst({ where: { runId: run.id, type: { in: ['run.started', 'error'] } },
        orderBy: { seq: 'desc' }, select: { type: true, payload: true } }) : null
    if (failure?.type !== 'error' || !z.object({ code: z.enum(['credits_exhausted', 'credits_reserved']) }).safeParse(failure.payload).success)
      model = undefined
  }
  const nextTier = (model?.modelTier ?? run.modelTier) as CreditModelTier
  const nextCustomModelId = nextTier === 'custom' ? model?.customModelId ?? run.customModelId ?? null : null
  if (nextTier === 'custom' && !nextCustomModelId) throw new DataAccessError(400, 'VALIDATION_ERROR', '请选择要使用的自定义模型。')
  const nextReasoningEffort = (model?.reasoningEffort ?? run.reasoningEffort) as ModelReasoningEffort
  const modelChanged = nextTier !== run.modelTier || nextCustomModelId !== (run.modelTier === 'custom' ? run.customModelId : null)
  const storedPrice = modelChanged ? undefined : readBoundModelPrice(run.modelTier, run.modelPriceSnapshot)
  if (storedPrice) await assertCreditAccess(userId, nextTier, true, storedPrice)
  else await assertCreditAccess(userId, nextTier)
  const nextModelRuntime = storedPrice
    ? await getModelTierRuntime(nextTier, userId, nextCustomModelId, nextReasoningEffort, undefined, false, storedPrice)
    : await getModelTierRuntime(nextTier, userId, nextCustomModelId, nextReasoningEffort)
  if (nextTier === 'custom') {
    const saved = z.object({ customModelAdmission: z.object({ id: z.string(), revision: z.number().int().positive() }) }).safeParse(run.startRequest)
    const admitted = saved.success && saved.data.customModelAdmission.id === nextCustomModelId
      ? saved.data.customModelAdmission.revision : undefined
    const expected = model?.modelTier === 'custom' && model.customModelId === nextCustomModelId
      ? model.customModelRevision ?? admitted : admitted
    if (!expected || expected !== nextModelRuntime.customModelRevision)
      throw new DataAccessError(409, 'MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变更，请重新选择后继续。')
  }
  try {
    // This only flushes the old event journal. A transient read/flush failure
    // can be retried here before registering an executor or calling a model.
    eventStartSeq = await prepareRunEventResume(run.id).catch(() => prepareRunEventResume(run.id))
  } catch {
    throw new DataAccessError(503, 'RUN_EVENTS_PENDING', '任务记录暂时没同步好，请稍后再点继续。')
  }
  const attachmentResumeNote = await readLegacyAttachmentResumeNote(run.id, queuedInput?.attachments, run.errorMessage)
  // A goal's execution budget depends on the journal. Ordinary chat elapsed
  // time is display history and can use its saved checkpoint.
  if (activation && run.startedAt) {
    const boundaries = await prisma.agentRunEvent.findMany({ where: { runId: run.id,
      type: { in: ['run.started', 'run.paused', 'run.finished'] } }, orderBy: { seq: 'asc' }, select: { type: true, createdAt: true } })
    const elapsed = recoverRunElapsedMs(run.startedAt.getTime(), Date.now(),
      boundaries.map(event => ({ type: event.type, at: event.createdAt.getTime() })))
    if (elapsed === null) throw new DataAccessError(409, 'RUN_TIME_UNCONFIRMED', '原任务执行时间记录不一致，未启动续跑。')
  }
  // B0 still serializes service admissions with withUserRunLock. Include saved
  // queued/recovering work in the limit, not just controllers in this process.
  if (await prisma.agentRun.count({ where: { ...MAIN_RUN_FILTER, userId, ...interactiveRunSlots } }) >= env.agentUserMaxConcurrent) {
    throw new DataAccessError(409, 'RUN_LIMIT', '同时进行的任务数已达上限，请稍后再试。')
  }
  // Persist a model change only after the exact target/input/time checks pass.
  if (nextTier !== run.modelTier || nextCustomModelId !== run.customModelId || nextReasoningEffort !== run.reasoningEffort) {
    await prisma.agentRun.update({ where: { id: run.id }, data: { modelTier: nextTier, customModelId: nextCustomModelId, reasoningEffort: nextReasoningEffort,
      ...(modelChanged ? { modelConfigId: nextModelRuntime.modelConfigId ?? null, modelConfigRevision: nextModelRuntime.modelConfigRevision ?? null } : {}) } })
  }
  const continueFrom = !activation ? await prisma.agentRunEvent.findFirst({ where: { runId: run.id,
    type: { in: ['run.paused', 'run.finished'] }, seq: { lte: eventStartSeq } }, orderBy: { seq: 'desc' }, select: { id: true } }) : null
  if (ink) {
    if (continueFrom?.id !== ink.pauseEventId || continuationRetirements.length) {
      throw new DataAccessError(409, 'STALE_RESUME_TARGET', '这次暂停的记录已有变化，未重新执行。')
    }
    await ink.reserve(run)
  }
  // No awaits between this second concurrency check and executeAgentRun's synchronous registration.
  if (getActiveRun(runId) || hasActiveRunInSession(run.sessionId)) {
    throw new DataAccessError(409, 'RUN_IN_PROGRESS', '当前会话已有任务在执行。')
  }
  if (countActiveRunsByUser(userId) >= env.agentUserMaxConcurrent) {
    throw new DataAccessError(409, 'RUN_LIMIT', '同时进行的任务数已达上限，请稍后再试。')
  }

  ownScheduledConnection(run.id)
  void executeAgentRun({
    runId: run.id,
    sessionId: run.sessionId,
    userId,
    novelId: run.novelId,
    chapterId: run.chapterId,
    mode: run.mode === 'act' ? 'build' : run.mode,
    prompt: resumePrompt,
    taskApprovalTools: !activation ? readHumanAdmission(run.startRequest)?.request.taskApprovalTools : undefined,
    publicWebQuestion: !activation ? readHumanAdmission(run.startRequest)?.request.publicWebQuestion : undefined,
    predictNextPrompt: !activation && readHumanAdmission(run.startRequest)?.request.predictNextPrompt,
    attachments: queuedInput?.attachments,
    selection: queuedInput?.selection,
    creativeFreedom: queuedInput?.creativeFreedom,
    qualityMode: queuedInput?.qualityMode,
    contextRefs: queuedInput?.contextRefs,
    pinnedSkillIds: queuedInput?.pinnedSkillIds,
    pinnedSubagentId: queuedInput?.pinnedSubagentId,
    modelAssignments: queuedInput?.modelAssignments,
    agentType: queuedInput?.agentProfile ?? 'orchestrator',
    tokenBudget: queuedInput?.tokenBudget,
    resume: true,
    eventStartSeq,
    ...(attachmentResumeNote ? { attachmentResumeNote } : {}),
    ...(continueFrom ? { authorContinue: { eventId: continueFrom.id, afterSeq: eventStartSeq,
      ...(continuationRetirements.length ? { legacyContinuationRetirements: continuationRetirements } : {}) } } : {}),
    modelTier: nextTier,
    customModelId: nextCustomModelId,
    ...(nextTier === 'custom' ? { continueCustomRevision: nextModelRuntime.customModelRevision } : {}),
    reasoningEffort: nextReasoningEffort,
    ...(activation && activationReceipt ? { activationResume: activation,
      toolAuthorityCeiling: new Map(activationReceipt.toolAuthority) } : {}),
  })

  return {
    runId: run.id,
    sessionId: run.sessionId,
    runGoalId: activation?.goalId ?? null,
    status: 'running',
    streamUrl: `/api/agent/runs/${run.id}/stream`,
    eventStartSeq,
  }
}

// ---------------------------------------------------------------------------
// 阶段 K2：sessions CRUD 与历史回放（自 legacy agent-service.ts 迁入，行为原样保留）
// ---------------------------------------------------------------------------

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) {
    return null
  }

  return typeof value === 'string' ? value : value.toISOString()
}

function asMetadataRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  return value as Record<string, unknown>
}

function asAgentActionPlan(value: unknown): AgentActionPlan | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const plan = value as Record<string, unknown>
  if (
    (plan.mode !== 'plan' && plan.mode !== 'execute' && plan.mode !== 'review') ||
    typeof plan.summary !== 'string' ||
    !Array.isArray(plan.steps)
  ) {
    return null
  }

  return plan as unknown as AgentActionPlan
}

function asAgentWorkspaceToolPolicy(value: unknown): AgentWorkspaceToolPolicy | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const policy = value as Record<string, unknown>
  if (
    (policy.mode !== 'plan' && policy.mode !== 'build' && policy.mode !== 'review') ||
    !Array.isArray(policy.tools)
  ) {
    return null
  }

  return policy as unknown as AgentWorkspaceToolPolicy
}

function asAgentExecutionAgent(value: unknown): AgentExecutionAgent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const candidate = value as Record<string, unknown>
  const validAgentType = [
    'writingOrchestrator',
    'storyPlanner',
    'draftWriter',
    'continuityEditor',
    'styleEditor',
    'loreLibrarian',
    'coverPromptAgent',
  ].includes(String(candidate.agentType))

  if (!validAgentType || (candidate.role !== 'primary' && candidate.role !== 'specialist')) {
    return null
  }

  if (typeof candidate.title !== 'string' || typeof candidate.description !== 'string') {
    return null
  }

  return candidate as unknown as AgentExecutionAgent
}

function buildExecutionAgent(agentType: AgentRun['agentType']): AgentExecutionAgent {
  switch (agentType) {
    case 'writingOrchestrator':
      return {
        agentType,
        role: 'primary',
        title: '主控 Agent',
        description: '负责理解当前指令、组织工作区上下文，并决定交给哪个专职代理处理。',
      }
    case 'storyPlanner':
      return {
        agentType,
        role: 'specialist',
        title: '剧情规划 Agent',
        description: '负责章节规划、结构拆解、书名与章节名提案等前置设计任务。',
      }
    case 'draftWriter':
      return {
        agentType,
        role: 'specialist',
        title: '正文写作 Agent',
        description: '负责起草正文、续写章节，并把可执行写作结果交回工作台。',
      }
    case 'continuityEditor':
      return {
        agentType,
        role: 'specialist',
        title: '连续性审阅 Agent',
        description: '负责检查设定冲突、时间线问题和章节之间的连续性。',
      }
    case 'styleEditor':
      return {
        agentType,
        role: 'specialist',
        title: '文风编辑 Agent',
        description: '负责改写、润色和局部表达优化，不直接承担全章规划。',
      }
    case 'loreLibrarian':
      return {
        agentType,
        role: 'specialist',
        title: '设定检索 Agent',
        description: '负责读取作品上下文、设定摘要和历史记忆，为当前任务补全背景。',
      }
    case 'coverPromptAgent':
      return {
        agentType,
        role: 'specialist',
        title: '封面提示词 Agent',
        description: '负责整理封面画面描述和视觉提示词，不介入正文写作接口。',
      }
  }
}

function asAgentRouteDecision(value: unknown): AgentRouteDecision | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const candidate = value as Record<string, unknown>
  const sourceAgent = asAgentExecutionAgent(candidate.sourceAgent)
  const targetAgent = asAgentExecutionAgent(candidate.targetAgent)

  if (!sourceAgent || !targetAgent) {
    return null
  }

  if (
    typeof candidate.task !== 'string' ||
    typeof candidate.intentLabel !== 'string' ||
    typeof candidate.summary !== 'string'
  ) {
    return null
  }

  return {
    sourceAgent,
    targetAgent,
    task: candidate.task,
    intentLabel: candidate.intentLabel,
    summary: candidate.summary,
    factors: Array.isArray(candidate.factors)
      ? candidate.factors.filter((item): item is string => typeof item === 'string')
      : [],
  }
}

function asAgentRuleBundle(value: unknown): AgentRuleBundle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const candidate = value as Record<string, unknown>
  if (typeof candidate.summary !== 'string' || !Array.isArray(candidate.rules)) {
    return null
  }

  const rules = candidate.rules.filter((rule): rule is string => typeof rule === 'string')
  return {
    summary: candidate.summary,
    rules,
  }
}

function asAgentStoryMemoryDigest(value: unknown): AgentStoryMemoryDigest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const candidate = value as Record<string, unknown>
  if (typeof candidate.summary !== 'string' || !Array.isArray(candidate.items)) {
    return null
  }

  const items = candidate.items.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return []
    }

    const entry = item as Record<string, unknown>
    if (
      typeof entry.title !== 'string' ||
      typeof entry.memoryType !== 'string' ||
      typeof entry.excerpt !== 'string'
    ) {
      return []
    }

    return [
      {
        title: entry.title,
        memoryType: entry.memoryType as ProjectMemoryEntry['memoryType'],
        excerpt: entry.excerpt,
      },
    ]
  })

  return {
    summary: candidate.summary,
    items,
  }
}

function asAgentActionHandoff(value: unknown): AgentActionHandoff | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const candidate = value as Partial<AgentActionHandoff>
  if (
    (candidate.sourceMode !== 'plan' && candidate.sourceMode !== 'build' && candidate.sourceMode !== 'review') ||
    (candidate.targetMode !== 'plan' && candidate.targetMode !== 'build' && candidate.targetMode !== 'review') ||
    typeof candidate.title !== 'string' ||
    typeof candidate.summary !== 'string' ||
    typeof candidate.confirmLabel !== 'string'
  ) {
    return null
  }

  return candidate as AgentActionHandoff
}

function hydrateHandoffSource(
  handoff: AgentActionHandoff | null,
  runId: string,
  artifactId: string,
): AgentActionHandoff | null {
  if (!handoff) {
    return null
  }

  return {
    ...handoff,
    sourceRunId: handoff.sourceRunId ?? runId,
    sourceArtifactId: handoff.sourceArtifactId ?? artifactId,
  }
}

function defaultArtifactApplyStrategies(
  artifactType: AgentArtifact['artifactType'],
): AgentArtifactApplyStrategy[] {
  if (artifactType === 'chapterDraft') {
    return ['replaceChapterContent', 'appendChapterContent']
  }

  if (artifactType === 'chapterContinuation') {
    return ['appendChapterContent', 'replaceChapterContent']
  }

  if (artifactType === 'rewriteSelection' || artifactType === 'polishSelection') {
    return ['replaceChapterContent']
  }

  if (artifactType === 'chapterPlan' || artifactType === 'continuityReview') {
    return ['saveChapterSummary']
  }

  if (artifactType === 'coverPrompt') {
    return ['setNovelCoverPrompt']
  }

  return []
}

function resolveArtifactApplyStrategies(record: {
  artifactType: AgentArtifact['artifactType']
  metadata?: Record<string, unknown> | null
}): AgentArtifactApplyStrategy[] {
  const metadata = record.metadata ?? null

  if (Array.isArray(metadata?.availableApplyStrategies)) {
    return metadata.availableApplyStrategies.filter(
      (strategy): strategy is AgentArtifactApplyStrategy => typeof strategy === 'string',
    )
  }

  const task = typeof metadata?.workspaceTask === 'string' ? metadata.workspaceTask : null
  if (
    task === 'generate-novel-title' ||
    task === 'generate-chapter-titles' ||
    task === 'read-story-context' ||
    task === 'workspace-agent'
  ) {
    return []
  }

  return defaultArtifactApplyStrategies(record.artifactType)
}

export function toAgentSession(record: {
  id: string
  userId: string
  novelId: string
  title: string
  status: AgentSession['status']
  pinnedAt?: Date | string | null
  toolPolicy?: unknown
  sandboxMode?: string
  hasAgentHistory?: boolean
  novel?: { title: string; displayTitle: string | null }
  lastRunAt?: Date | string | null
  forkedFromSessionId?: string | null
  forkedFromMessageId?: string | null
  forkedAt?: Date | string | null
  createdAt?: Date | string | null
  updatedAt?: Date | string | null
}): AgentSession {
  const policy = record.toolPolicy && typeof record.toolPolicy === 'object' && !Array.isArray(record.toolPolicy)
    ? Object.fromEntries(Object.entries(record.toolPolicy).filter(([key]) => ['network', 'contentWrite', 'bulkWrite', 'publish', 'destructive'].includes(key))) : null
  return {
    id: record.id,
    userId: record.userId,
    novelId: record.novelId,
    title: record.title,
    status: record.status,
    pinnedAt: toIso(record.pinnedAt),
    toolPolicy: policy && Object.keys(policy).length ? policy as AgentSession['toolPolicy'] : null,
    sandboxMode: record.sandboxMode === 'read_only' || record.sandboxMode === 'full_access' ? record.sandboxMode : 'workspace',
    ...(typeof record.hasAgentHistory === 'boolean' ? { hasAgentHistory: record.hasAgentHistory } : {}),
    novelTitle: record.novel?.displayTitle?.trim() || record.novel?.title,
    lastRunAt: toIso(record.lastRunAt),
    forkedFromSessionId: record.forkedFromSessionId ?? null,
    forkedFromMessageId: record.forkedFromMessageId ?? null,
    forkedAt: toIso(record.forkedAt),
    createdAt: toIso(record.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(record.updatedAt) ?? new Date().toISOString(),
  }
}


function toAgentRun(record: {
  id: string
  sessionId: string
  userId: string
  novelId: string
  chapterId?: string | null
  mode: AgentRun['mode']
  action: string | null
  agentType: AgentRun['agentType']
  status: AgentRun['status']
  inputSummary?: string | null
  outputSummary?: string | null
  errorMessage?: string | null
  startedAt?: Date | string | null
  finishedAt?: Date | string | null
  createdAt?: Date | string | null
  updatedAt?: Date | string | null
  usage?: unknown
}): AgentRun {
  return {
    id: record.id,
    sessionId: record.sessionId,
    userId: record.userId,
    novelId: record.novelId,
    chapterId: record.chapterId ?? null,
    mode: record.mode,
    // Prisma 枚举比契约宽（含 workspaceAgent），any 时代即原样透传，此处保持透传语义
    action: record.action as unknown as AgentRun['action'],
    agentType: record.agentType,
    status: record.status,
    inputSummary: record.inputSummary ?? null,
    outputSummary: record.outputSummary ?? null,
    ...readAuthorEnded(record.usage),
    ...readRunOutcome(record.usage),
    errorMessage: record.errorMessage ?? null,
    startedAt: toIso(record.startedAt),
    finishedAt: toIso(record.finishedAt),
    createdAt: toIso(record.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(record.updatedAt) ?? new Date().toISOString(),
  }
}

function toAgentArtifact(record: {
  id: string
  runId: string
  artifactType: AgentArtifact['artifactType']
  title: string
  summary?: string | null
  content: string
  metadata?: unknown
  createdAt?: Date | string | null
  updatedAt?: Date | string | null
}): AgentArtifact {
  const metadata = asMetadataRecord(record.metadata)

  return {
    id: record.id,
    runId: record.runId,
    artifactType: record.artifactType,
    title: record.title,
    summary: record.summary ?? null,
    content: record.content,
    metadata,
    availableApplyStrategies: resolveArtifactApplyStrategies({
      artifactType: record.artifactType,
      metadata,
    }),
    createdAt: toIso(record.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(record.updatedAt) ?? new Date().toISOString(),
  }
}

function toProjectMemoryEntry(record: {
  id: string
  runId?: string | null
  novelId: string
  sourceChapterId?: string | null
  memoryType: ProjectMemoryEntry['memoryType']
  title: string
  content: string
  importance?: number | null
  embeddingRef?: string | null
  createdAt?: Date | string | null
  updatedAt?: Date | string | null
}): ProjectMemoryEntry {
  return {
    id: record.id,
    runId: record.runId ?? null,
    novelId: record.novelId,
    sourceChapterId: record.sourceChapterId ?? null,
    memoryType: record.memoryType,
    title: record.title,
    content: record.content,
    importance: record.importance ?? 50,
    embeddingRef: record.embeddingRef ?? null,
    createdAt: toIso(record.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(record.updatedAt) ?? new Date().toISOString(),
  }
}

async function ensureOwnedNovel(userId: string, novelId: string) {
  const novel = await prisma.novel.findUnique({
    where: { id: novelId },
  })

  if (!novel) {
    throw new DataAccessError(404, 'NOVEL_NOT_FOUND', '未找到作品。')
  }

  if (novel.authorId !== userId) {
    throw new DataAccessError(403, 'NOVEL_FORBIDDEN', '当前账号无权访问该作品。')
  }

  return novel
}

async function ensureOwnedSession(userId: string, sessionId: string) {
  const session = await prisma.agentSession.findUnique({
    where: { id: sessionId },
  })

  if (!session) {
    throw new DataAccessError(404, 'AGENT_SESSION_NOT_FOUND', '未找到会话。')
  }

  if (session.userId !== userId) {
    throw new DataAccessError(403, 'AGENT_SESSION_FORBIDDEN', '当前账号无权访问该会话。')
  }

  return session
}

function buildAgentRunResultPayload(
  run: AgentRunRecord,
  artifacts: Awaited<ReturnType<typeof prisma.agentArtifact.findMany>>,
  memoryEntries: Awaited<ReturnType<typeof prisma.projectMemoryEntry.findMany>>,
): AgentActionResponse['data'] {
  const artifactItems = artifacts.filter(item => !isInternalAgentArtifact(item)).map(toAgentArtifact)
  const memoryItems = memoryEntries.map(toProjectMemoryEntry)
  const firstArtifact = artifactItems[0] ?? null
  const executionMode =
    firstArtifact?.metadata && typeof firstArtifact.metadata === 'object'
      ? ((firstArtifact.metadata as Record<string, unknown>).executionMode as AgentExecutionMode | null | undefined) ?? null
      : null
  const activeAgent =
    asAgentExecutionAgent(firstArtifact?.metadata?.activeAgent) ?? buildExecutionAgent(run.agentType)
  const routeDecision = asAgentRouteDecision(firstArtifact?.metadata?.routeDecision)
  const ruleBundle = asAgentRuleBundle(firstArtifact?.metadata?.ruleBundle)
  const storyMemoryDigest = asAgentStoryMemoryDigest(firstArtifact?.metadata?.storyMemoryDigest)
  const actionPlan = asAgentActionPlan(firstArtifact?.metadata?.actionPlan)
  const toolPolicy = asAgentWorkspaceToolPolicy(firstArtifact?.metadata?.toolPolicy)
  const stepResults =
    firstArtifact?.metadata && typeof firstArtifact.metadata === 'object'
      ? ((firstArtifact.metadata as Record<string, unknown>).stepResults as AgentActionResponse['data']['stepResults']) ?? null
      : null
  const handoff = hydrateHandoffSource(
    asAgentActionHandoff(firstArtifact?.metadata?.handoff),
    run.id,
    firstArtifact?.id ?? '',
  )

  return {
    run: toAgentRun(run),
    artifacts: artifactItems,
    memoryEntries: memoryItems,
    artifact: firstArtifact,
    title: firstArtifact?.title ?? 'Agent 结果',
    content: firstArtifact?.content ?? '',
    summary: firstArtifact?.summary ?? null,
    artifactType: firstArtifact?.artifactType ?? null,
    activeAgent,
    routeDecision,
    ruleBundle,
    storyMemoryDigest,
    executionMode,
    actionPlan,
    stepResults,
    handoff,
    toolPolicy,
    stream: {
      liveUrl: `/api/agent/runs/${run.id}/stream`,
      replayUrl: `/api/agent/runs/${run.id}/stream`,
    },
    result: firstArtifact?.content ?? '',
    prompt: run.inputSummary ?? undefined,
    outline: firstArtifact?.artifactType === 'chapterPlan' ? firstArtifact.content : undefined,
  }
}

export async function listAgentSessionsData(userId: string, novelId?: string, options?: { query?: string; includeArchived?: boolean; ids?: string[]; includeEmpty?: boolean }) {
  const query = options?.query?.trim()
  const items = await prisma.agentSession.findMany({
    where: {
      userId,
      ...(novelId ? { novelId } : {}),
      ...(options?.includeArchived ? {} : { status: 'active' }),
      ...(options?.ids ? { id: { in: options.ids }, novel: { authorId: userId } } : {}),
      ...(query ? { OR: [
        { title: { contains: query, mode: 'insensitive' } },
        { novel: { title: { contains: query, mode: 'insensitive' } } },
        { novel: { displayTitle: { contains: query, mode: 'insensitive' } } },
        // 对话正文以 run 摘要保存；把它纳入全局搜索，而不把整段消息 JSON 拉到前端。
        { runs: { some: { ...MAIN_RUN_FILTER, OR: [
          { inputSummary: { contains: query, mode: 'insensitive' } },
          { outputSummary: { contains: query, mode: 'insensitive' } },
        ] } } },
      ] } : {}),
    },
    include: {
      novel: { select: { title: true, displayTitle: true } },
      runs: {
        where: { ...MAIN_RUN_FILTER, userId, ...(novelId ? { novelId } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { novelId: true, status: true, inputSummary: true, outputSummary: true, goalExecution: { select: { trigger: true } } },
      },
    },
    orderBy: [{ pinnedAt: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }],
    // The open work needs a complete list to reconcile its saved windows.
    ...(novelId ? {} : { take: 100 }),
  })

  // Older and durable runs can have history without ever updating lastRunAt.
  const visible = options?.includeEmpty ? items : items.filter(
    (session) => session.runs?.length || session.lastRunAt || !isDefaultSessionTitle(session.title),
  )

  // Old placeholder windows: project the first author request without rewriting history.
  const placeholders = visible.filter(item => item.runs?.length && isDefaultSessionTitle(item.title))
  const firstTitles = new Map<string, string>()
  if (placeholders.length) {
    const windows = await prisma.agentSession.findMany({
      where: { userId, id: { in: placeholders.map(item => item.id) }, ...(novelId ? { novelId } : {}) },
      select: { id: true, novelId: true, runs: {
        where: { ...MAIN_RUN_FILTER, userId, OR: [{ goalExecution: null }, { goalExecution: { trigger: 'author' } }] },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1,
        select: { novelId: true, inputSummary: true },
      } },
    })
    for (const window of windows) {
      const first = window.runs[0]
      if (first?.novelId === window.novelId && first.inputSummary) firstTitles.set(window.id, fallbackSessionTitle(first.inputSummary))
    }
  }
  return {
    items: visible.map(({ runs, ...session }) => {
      const latest = runs?.[0]
      const dto = toAgentSession({ ...session, ...(Array.isArray(runs) ? { hasAgentHistory: runs.length > 0 } : {}) })
      if (isDefaultSessionTitle(dto.title)) dto.title = firstTitles.get(session.id) ?? '新任务'
      if (!latest || latest.novelId !== session.novelId) return dto
      // Non-author goal admissions use a system prompt. Failed or paused output summaries may contain service notices.
      const authorInput = !latest.goalExecution || latest.goalExecution.trigger === 'author' ? latest.inputSummary : null
      const response = latest.status === 'completed' && latest.outputSummary ? projectAgentAuthorText(latest.outputSummary).trim() : ''
      const text = (response || authorInput || '').trim().replace(/\s+/gu, ' ')
      if (text) dto.latestMessagePreview = Array.from(text).slice(0, 160).join('')
      return dto
    }),
  }
}

type SessionTextMatch = {
  sessionId: string
  runId: string
  messageId: string
  role: 'user' | 'assistant'
  text: string
  createdAt: Date
  ordinal: bigint
}

export async function searchAgentSessionsData(userId: string, query: string) {
  const limit = 100
  const scope = Prisma.sql`
    FROM agent_sessions s
    JOIN novels n ON n.id = s.novel_id AND n.author_id = s.user_id
  `
  const owner = Prisma.sql`s.user_id = ${userId} AND s.status = 'active'`
  const titles = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT s.id ${scope}
    WHERE ${owner}
      AND (strpos(lower(s.title), lower(${query})) > 0
        OR strpos(lower(n.title), lower(${query})) > 0
        OR strpos(lower(n.display_title), lower(${query})) > 0)
    ORDER BY s.pinned_at DESC NULLS LAST, s.updated_at DESC, s.id
    LIMIT ${limit}
  `)
  const ids = new Set(titles.map(row => row.id))
  const needle = query.toLocaleLowerCase()
  let cursor: SessionTextMatch | undefined

  // Author text is literal. Project assistant text before matching so both
  // removed protocol text and newly displayed labels follow the transcript.
  while (ids.size < limit) {
    const matches = await prisma.$queryRaw<SessionTextMatch[]>(Prisma.sql`
      SELECT s.id AS "sessionId", r.id AS "runId", m.id AS "messageId", m.role,
        part.value->>'text' AS text, m.created_at AS "createdAt", part.ordinality AS ordinal
      ${scope}
      JOIN agent_runs r ON r.session_id = s.id AND r.user_id = s.user_id AND r.novel_id = s.novel_id
      JOIN agent_messages m ON m.run_id = r.id AND m.session_id = s.id
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(m.parts) = 'array' THEN m.parts ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS part(value, ordinality)
      WHERE ${owner} AND m.role IN ('user', 'assistant')
        AND part.value->>'type' = 'text' AND jsonb_typeof(part.value->'text') = 'string'
        AND (m.role = 'assistant' OR strpos(lower(part.value->>'text'), lower(${query})) > 0)
        AND NOT EXISTS (
          SELECT 1 FROM agent_child_execution_grants g
          WHERE g.child_run_id = r.id AND g.kind = 'inline'
        )
        AND NOT (
          m.role = 'user'
          AND EXISTS (SELECT 1 FROM agent_goal_executions e WHERE e.run_id = r.id AND e.trigger = 'goal_auto')
          AND m.id = (SELECT first.id FROM agent_messages first WHERE first.run_id = r.id ORDER BY first.created_at, first.id LIMIT 1)
        )
        ${ids.size ? Prisma.sql`AND s.id NOT IN (${Prisma.join([...ids])})` : Prisma.empty}
        ${cursor ? Prisma.sql`AND (m.created_at, m.id, part.ordinality) < (${cursor.createdAt}, ${cursor.messageId}, ${cursor.ordinal})` : Prisma.empty}
      ORDER BY m.created_at DESC, m.id DESC, part.ordinality DESC
      LIMIT ${limit}
    `)
    const hits = matches.filter(hit => hit.role === 'user' || projectAgentAuthorText(hit.text).toLocaleLowerCase().includes(needle))
    const notices = await loadServerRunNotices(userId, hits.filter(hit => hit.role === 'assistant').map(hit => hit.runId))
    for (const hit of hits) {
      if (notices.has(hit.messageId)) continue
      ids.add(hit.sessionId)
      if (ids.size === limit) break
    }
    if (matches.length < limit) break
    cursor = matches[matches.length - 1]
  }

  return ids.size ? listAgentSessionsData(userId, undefined, { ids: [...ids] }) : { items: [] }
}

export async function createAgentSessionData(userId: string, input: CreateAgentSessionRequest) {
  await ensureOwnedNovel(userId, input.novelId)

  const session = await prisma.agentSession.create({
    data: {
      userId,
      novelId: input.novelId,
      title: input.title?.trim() || '新任务',
      status: 'active',
    },
  })
  studioCommitted(userId, { novelId: session.novelId, sessionId: session.id })

  return {
    session: toAgentSession(session),
  }
}

export async function updateAgentSessionData(
  userId: string,
  sessionId: string,
  input: UpdateAgentSessionRequest,
) {
  const session = await ensureOwnedSession(userId, sessionId)
  const nextTitle = input.title?.trim()

  const data = {
      title: nextTitle ? nextTitle.slice(0, 160) : undefined,
      status: input.status,
      pinnedAt: input.pinned === undefined ? undefined : input.pinned ? new Date() : null,
      sandboxMode: input.sandboxMode,
  }
  const updatedSession = input.toolPolicy ? await prisma.$transaction(async tx => {
    // Permission edits and window preference CAS share this row. Reread after
    // locking so an in-flight preference save cannot be replaced by old JSON.
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM agent_sessions WHERE id = ${session.id} AND user_id = ${userId} FOR UPDATE`)
    if (!rows.length) throw new DataAccessError(404, 'NOT_FOUND', '窗口不存在或无权访问。')
    const current = await tx.agentSession.findFirstOrThrow({ where: { id: session.id, userId }, select: { toolPolicy: true } })
    return tx.agentSession.update({ where: { id: session.id }, data: { ...data,
      toolPolicy: { ...(current.toolPolicy as Prisma.JsonObject | null), ...input.toolPolicy } as Prisma.InputJsonObject } })
  }) : await prisma.agentSession.update({ where: { id: session.id }, data })
  if (updatedSession.title !== session.title || updatedSession.status !== session.status ||
      input.pinned !== undefined || input.sandboxMode !== undefined || input.toolPolicy) {
    studioCommitted(userId, { novelId: session.novelId, sessionId: session.id })
  }

  return {
    session: toAgentSession(updatedSession),
  }
}

export async function deleteAgentSessionData(userId: string, sessionId: string) {
  return withUserRunLock(userId, () => deleteAgentSessionLocked(userId, sessionId))
}

async function deleteAgentSessionLocked(userId: string, sessionId: string) {
  const session = await ensureOwnedSession(userId, sessionId)

  // Authorization precedes cancellation. Revoke durable ownership before
  // deleting records, including tasks whose owner is not in this process.
  const durableRuns = await prisma.agentRun.findMany({ where: { sessionId: session.id, userId, runtimeProtocolVersion: 1,
    status: { in: ['queued', 'running', 'awaiting_approval'] } }, select: { id: true } })
  for (const run of durableRuns) await pauseDurableTask(userId, run.id)
  stopActiveRunsInSession(session.id)

  await prisma.$transaction(async (tx) => {
    const runs = await tx.agentRun.findMany({
      where: { sessionId: session.id },
      select: { id: true },
    })
    const runIds = runs.map((run) => run.id)

    if (runIds.length > 0) {
      await prepareChildGrantDeletion(tx, userId, runIds)
      await tx.projectMemoryEntry.deleteMany({
        where: {
          runId: { in: runIds },
        },
      })

      await tx.agentArtifact.deleteMany({
        where: {
          runId: { in: runIds },
        },
      })

      await tx.agentRun.deleteMany({
        where: { sessionId: session.id },
      })
    }

    await tx.agentSession.delete({
      where: { id: session.id },
    })
  })
  studioCommitted(userId, { novelId: session.novelId, sessionId: session.id })

  return {
    sessionId: session.id,
    deleted: true as const,
  }
}

/** 分支副本最多携带的对话轮数：超长任务只带最近若干轮，避免一次复制打爆事务 */
const FORK_RUN_LIMIT = 400
/** 同名任务角标上限：够用且避免异常输入导致死循环 */
const FORK_SUFFIX_LIMIT = 99

/** 去掉标题尾部的「 (2)」角标，拿到分支族的基名 */
function stripForkSuffix(title: string): string {
  return title.replace(/\s*\(\d+\)\s*$/, '').trim() || title.trim()
}

/**
 * 生成分支标题：与源任务同名并追加角标，角标取该作品下同族任务的最大值 +1。
 * 例：「评估仓库类型」已有 (2)(3) 时，新分支为「评估仓库类型 (4)」。
 */
function nextForkTitle(baseTitle: string, siblingTitles: string[]): string {
  const base = stripForkSuffix(baseTitle)
  let maxIndex = 1
  for (const title of siblingTitles) {
    const trimmed = title.trim()
    if (stripForkSuffix(trimmed) !== base) continue
    const matched = /\((\d+)\)\s*$/.exec(trimmed)
    const index = matched ? Number(matched[1]) : 1
    if (Number.isFinite(index) && index > maxIndex) maxIndex = index
  }
  const nextIndex = Math.min(maxIndex + 1, FORK_SUFFIX_LIMIT)
  return `${base} (${nextIndex})`.slice(0, 160)
}

/** 运行中/待确认的 run 复制到分支后必须落终态，否则分支一打开就被判定为「有任务在跑」 */
function settledForkStatus(status: AgentRunRecord['status']): AgentRunRecord['status'] {
  return status === 'completed' || status === 'failed' || status === 'cancelled' ? status : 'cancelled'
}

/**
 * 从现有任务切出分支：新建一个同名带角标的任务，并把对话上下文（run + 消息）整份复制过去。
 * 传 fromMessageId 时只复制到该条对话为止，用于「从这条对话继续」的分叉。
 * 工件、记忆与事件流不复制：分支只承接对话上下文，写入产物仍归源任务，避免重复占用。
 */
export async function forkAgentSessionData(
  userId: string,
  sessionId: string,
  input?: { fromMessageId?: string; onCreated?: (tx: Prisma.TransactionClient, sessionId: string) => Promise<void> },
) {
  const session = await ensureOwnedSession(userId, sessionId)
  const fromMessageId = input?.fromMessageId?.trim() || undefined

  // 截断点：分支只带到这条对话（含），之后的对话不进副本
  let cutoff: Date | null = null
  if (fromMessageId) {
    const anchor = await prisma.agentMessage.findFirst({
      where: { id: fromMessageId, sessionId: session.id, run: MAIN_RUN_FILTER },
      select: { createdAt: true },
    })
    if (!anchor) throw new DataAccessError(404, 'AGENT_MESSAGE_NOT_FOUND', '这条对话已不存在，无法从它创建分支。')
    cutoff = anchor.createdAt
  }

  const siblings = await prisma.agentSession.findMany({
    where: { userId, novelId: session.novelId },
    select: { title: true },
    take: 200,
  })
  const title = nextForkTitle(session.title, siblings.map((item) => item.title))
  const forkedAt = new Date()

  const sourceRuns = await prisma.agentRun.findMany({
    where: { ...MAIN_RUN_FILTER, sessionId: session.id, ...(cutoff ? { createdAt: { lte: cutoff } } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: FORK_RUN_LIMIT,
  })
  // 取的是最近 N 轮，写入前按时间正序还原，副本里的对话顺序与源任务一致
  sourceRuns.reverse()
  const sourceRunIds = sourceRuns.map((run) => run.id)
  const sourceMessages = sourceRunIds.length > 0
    ? await prisma.agentMessage.findMany({
        where: { runId: { in: sourceRunIds }, ...(cutoff ? { createdAt: { lte: cutoff } } : {}) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    : []

  const forked = await prisma.$transaction(async (tx) => {
    const created = await tx.agentSession.create({
      data: {
        userId,
        novelId: session.novelId,
        title,
        status: 'active',
        toolPolicy: (session.toolPolicy ?? undefined) as Prisma.InputJsonValue | undefined,
        sandboxMode: session.sandboxMode,
        lastRunAt: session.lastRunAt,
        forkedFromSessionId: session.id,
        forkedFromMessageId: fromMessageId ?? null,
        forkedAt,
      },
    })

    const runIdMap = new Map<string, string>()
    for (const run of sourceRuns) {
      const copied = await tx.agentRun.create({
        data: {
          sessionId: created.id,
          userId,
          novelId: run.novelId,
          manuscriptRevision: run.manuscriptRevision,
          chapterId: run.chapterId,
          mode: run.mode,
          action: run.action,
          agentType: run.agentType,
          status: settledForkStatus(run.status),
          inputSummary: run.inputSummary,
          outputSummary: run.outputSummary,
          engine: run.engine,
          currentTurn: run.currentTurn,
          usage: (run.usage ?? undefined) as Prisma.InputJsonValue | undefined,
          taskSpec: (run.taskSpec ?? undefined) as Prisma.InputJsonValue | undefined,
          modelTier: run.modelTier,
          customModelId: run.customModelId,
          reasoningEffort: run.reasoningEffort,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          createdAt: run.createdAt,
        },
        select: { id: true },
      })
      runIdMap.set(run.id, copied.id)
    }

    // 消息保留原 createdAt：分支内新增对话必然晚于 forkedAt，前端据此收起「从聊天中继续」
    const messageRows = sourceMessages
      .map((message) => {
        const runId = runIdMap.get(message.runId)
        return runId
          ? { runId, sessionId: created.id, role: message.role, parts: message.parts as Prisma.InputJsonValue, createdAt: message.createdAt }
          : null
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
    if (messageRows.length > 0) await tx.agentMessage.createMany({ data: messageRows })

    await input?.onCreated?.(tx, created.id)
    return { created, runCount: runIdMap.size, messageCount: messageRows.length }
  })
  studioCommitted(userId, { novelId: session.novelId, sessionId: forked.created.id })

  return {
    session: toAgentSession(forked.created),
    sourceSessionId: session.id,
    copiedRunCount: forked.runCount,
    copiedMessageCount: forked.messageCount,
  }
}

/** 任务窗口体系的历史回放：按 run 聚合产物与记忆，恢复历史计划/大纲等工件 */
export async function listAgentSessionHistoryData(userId: string, sessionId: string) {
  await ensureOwnedSession(userId, sessionId)

  const runs = await prisma.agentRun.findMany({
    where: {
      ...MAIN_RUN_FILTER,
      sessionId,
    },
    orderBy: [{ createdAt: 'asc' }],
  })

  if (runs.length === 0) {
    return {
      items: [],
    }
  }

  const runIds = runs.map((run) => run.id)
  const [artifacts, memoryEntries] = await prisma.$transaction([
    prisma.agentArtifact.findMany({
      where: {
        runId: {
          in: runIds,
        },
      },
      orderBy: [{ createdAt: 'asc' }],
    }),
    prisma.projectMemoryEntry.findMany({
      where: {
        runId: {
          in: runIds,
        },
      },
      orderBy: [{ createdAt: 'asc' }],
    }),
  ])

  const artifactMap = new Map<string, typeof artifacts>()
  for (const artifact of artifacts) {
    const existing = artifactMap.get(artifact.runId) ?? []
    existing.push(artifact)
    artifactMap.set(artifact.runId, existing)
  }

  const memoryMap = new Map<string, typeof memoryEntries>()
  for (const entry of memoryEntries) {
    if (!entry.runId) {
      continue
    }

    const existing = memoryMap.get(entry.runId) ?? []
    existing.push(entry)
    memoryMap.set(entry.runId, existing)
  }

  return {
    items: runs.map((run) =>
      buildAgentRunResultPayload(run, artifactMap.get(run.id) ?? [], memoryMap.get(run.id) ?? []),
    ),
  }
}

/** Task-workspace history projection: preserve every visible artifact while omitting duplicate run results. */
export async function listAgentSessionWorkspaceHistoryData(userId: string, sessionId: string) {
  await ensureOwnedSession(userId, sessionId)

  const artifactRows = await prisma.agentArtifact.findMany({
    where: { run: { sessionId, ...MAIN_RUN_FILTER } },
    orderBy: [{ createdAt: 'asc' }],
    select: {
      id: true,
      runId: true,
      artifactType: true,
      title: true,
      content: true,
      metadata: true,
      createdAt: true,
      run: { select: { id: true, sessionId: true, action: true, mode: true, status: true, inputSummary: true, agentType: true, createdAt: true } },
    },
  })

  const visibleRows = artifactRows.filter(row => !isInternalAgentArtifact(row))
  const runIds = [...new Set(visibleRows.map(row => row.runId))]
  const memoryEntries = runIds.length === 0 ? [] : await prisma.projectMemoryEntry.findMany({
    where: { runId: { in: runIds } },
    orderBy: [{ createdAt: 'asc' }],
    select: { id: true, runId: true, memoryType: true, title: true, content: true, importance: true, createdAt: true },
  })

  const memoriesByRun = new Map<string, typeof memoryEntries>()
  for (const entry of memoryEntries) {
    if (!entry.runId) continue
    const items = memoriesByRun.get(entry.runId) ?? []
    items.push(entry)
    memoriesByRun.set(entry.runId, items)
  }

  const metadataFields = [
    'actionPlan', 'handoff', 'executionMode', 'toolPolicy', 'routeDecision',
    'ruleBundle', 'storyMemoryDigest', 'savedAsPlan',
  ] as const
  const artifactsByRun = new Map<string, typeof visibleRows>()
  for (const row of visibleRows) {
    const artifacts = artifactsByRun.get(row.runId) ?? []
    artifacts.push(row)
    artifactsByRun.set(row.runId, artifacts)
  }
  const items: AgentSessionArtifactHistoryItem[] = [...artifactsByRun.entries()].map(([runId, artifacts]) => {
    const run = artifacts[0].run
    const firstArtifact = artifacts[0]
    const firstMetadata = asMetadataRecord(firstArtifact.metadata)
    return {
      run: {
        id: run.id,
        sessionId: run.sessionId,
        action: run.action as unknown as AgentRun['action'],
        mode: run.mode,
        status: run.status,
        inputSummary: run.inputSummary,
        createdAt: toIso(run.createdAt) ?? new Date().toISOString(),
      },
      prompt: run.inputSummary ?? undefined,
      actionPlan: asAgentActionPlan(firstMetadata?.actionPlan),
      handoff: hydrateHandoffSource(asAgentActionHandoff(firstMetadata?.handoff), run.id, firstArtifact.id),
      executionMode: firstMetadata?.executionMode === 'plan' || firstMetadata?.executionMode === 'build' || firstMetadata?.executionMode === 'review'
        ? firstMetadata.executionMode
        : null,
      toolPolicy: asAgentWorkspaceToolPolicy(firstMetadata?.toolPolicy),
      activeAgent: asAgentExecutionAgent(firstMetadata?.activeAgent) ?? buildExecutionAgent(run.agentType),
      routeDecision: asAgentRouteDecision(firstMetadata?.routeDecision),
      ruleBundle: asAgentRuleBundle(firstMetadata?.ruleBundle),
      storyMemoryDigest: asAgentStoryMemoryDigest(firstMetadata?.storyMemoryDigest),
      artifacts: artifacts.map(row => {
        const metadata = asMetadataRecord(row.metadata)
        const workspaceMetadata = metadata
          ? Object.fromEntries(metadataFields.filter(key => key in metadata).map(key => [key, metadata[key]]))
          : null
        return {
          id: row.id,
          runId: row.runId,
          artifactType: row.artifactType,
          title: row.title,
          content: row.content,
          metadata: workspaceMetadata,
          availableApplyStrategies: resolveArtifactApplyStrategies({ artifactType: row.artifactType, metadata }),
          createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
        }
      }),
      memoryEntries: (memoriesByRun.get(runId) ?? []).map(entry => ({
        id: entry.id,
        memoryType: entry.memoryType,
        title: entry.title,
        content: entry.content,
        importance: entry.importance,
        createdAt: toIso(entry.createdAt) ?? new Date().toISOString(),
      })),
    }
  })

  return { items }
}

/** 侧栏任务窗口状态轮询：批量查询会话各自最新一条 run 的状态（30 天窗口内）。
 * awaiting_approval 同时覆盖权限审批与 ask_user 挂起；历史终态不在此回传——
 * 未读绿/红点由前端事件层实时记录，避免把几天前的旧完成误报为未读。 */
export async function listSessionRunStatuses(userId: string, sessionIds: string[]): Promise<AgentSessionRunStatusPayload> {
  const ids = [...new Set(sessionIds.filter((id) => typeof id === 'string' && id.length > 0))].slice(0, 50)
  if (ids.length === 0) return { statuses: {} }

  const owned = await prisma.agentSession.findMany({
    where: { id: { in: ids }, userId },
    select: { id: true },
  })
  if (owned.length === 0) return { statuses: {} }
  const ownedIds = owned.map((session) => session.id)

  const runs = await prisma.agentRun.findMany({
    where: {
      ...MAIN_RUN_FILTER,
      sessionId: { in: ownedIds },
      createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
    },
    orderBy: { createdAt: 'desc' },
    take: 500,
    select: { id: true, sessionId: true, status: true, finishedAt: true, updatedAt: true, usage: true, goalExecution: { select: { goalId: true } } },
  })

  const statuses: AgentSessionRunStatusPayload['statuses'] = {}
  for (const id of ownedIds) statuses[id] = null
  for (const run of runs) {
    if (statuses[run.sessionId]) continue
    statuses[run.sessionId] = {
      runId: run.id,
      runGoalId: run.goalExecution?.goalId ?? null,
      status: run.status as AgentRunStatus,
      finishedAt: run.finishedAt?.toISOString() ?? null,
      updatedAt: run.updatedAt?.toISOString(),
      ...readAuthorEnded(run.usage),
      ...readRunOutcome(run.usage),
    }
  }
  return { statuses }
}
