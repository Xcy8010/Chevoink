import { localStyleSelection } from './style-selection.js'
import { unfinishedBatch, repeatedWritePart } from './write-batch-progress.js'
import { studioOutboxCommitted } from './studio-events.js'
import { styleApplyTool, styleCreateTool } from './tools/style-create.js'
import { styleLearnTool } from './tools/style-learn.js'
import type { DeviceChapterResult } from '../../../shared/contracts/agent-device-chapter.js'
import { DataAccessError } from '../prisma.js'
import { liveAttachmentCall } from './runtime-live-attachments.js'
import { resolveDurableInputLimit, resolveSessionContextWindow } from './context-budget.js'
import { findOwnedPlan, findPlanByIdentity, novelPlanHash, resolveDetailPlanWrite } from './novel-plan-contract.js'
import { hasRetiredNativeArguments, verifiedAssistantToolViews, toolWithNativeView, needsNativeToolProjection,
  readAssistantModelSnapshot, readPreparedModelRequest } from './runtime-tool-view.js'
import { PERSONALIZATION_READ_ACTIONS, PERSONALIZATION_WRITE_ACTIONS } from './personalization-operations.js'
import { readPersonalizationWriteAdmission } from './personalization-authority.js'
import { accountProfileTool, accountPreferencesGetTool, accountPreferencesUpdateTool, accountMemoryListTool,
  accountMemorySaveTool, accountMemoryUpdateTool, accountMemoryDeleteTool, accountMemoryRestoreTool, accountMemoryClearTool,
  accountRuleOperationsTool, accountRuleSetTool, accountRuleRemoveTool, creationSettingsTool } from './tools/personalization-tools.js'
import { readEffectiveNativeTooling, readNativeToolAdmission, type NativeToolAdmission } from './native-tool-policy.js'
import { z } from 'zod'
import { sameToolParameterContract } from './runtime-tool-contract.js'
import { originalToolParameterSchemas } from './tool-schema.js'
import { legacyMemorySaveParameters, legacyMemorySearchParameters, previousMemorySaveParameters, typedMemorySaveParameters } from './memory-tool-parameters.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { env } from '../../config/env.js'
import { draftTargetIssue } from './writing-scope.js'
import { replacementStep } from './replacement-draft.js'
import { requestToolApproval, pollToolApproval, readCommitReviewApproval, readToolApprovalOutcome } from './runtime-approval.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { runtimeError, runtimeJson } from './runtime-common.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { parseToolArgsTolerant } from './tool-argument-parser.js'
import { normalizeToolInput, validateToolInput } from './tools/input-validation.js'
import { readAdmittedToolOperation, readPreparedLiteraryArguments, rejectToolCursorCall } from './runtime-tool-cursor.js'
import { failedToolResultSchema, readFailedToolResult, reduceExecutionReceipt } from './runtime-reducer.js'
import { readObservedBaseline } from './runtime-observed-baseline.js'
import { isBodyWriteAction, resolveDurableChapterTarget } from './chapter-write-target.js'
import { chapterReadTool, planReadTool, novelGetContextTool, chapterListSummariesTool, memorySearchTool } from './tools/read-tools.js'
import { chapterWriteTool, chapterAppendTool, chapterEditRangeTool, chapterCreateTool, chapterRenameTool, preflightChapterReviewWrite } from './tools/chapter-tools.js'
import { deferReviewProposalInTransaction, deferToolProposalInTransaction } from './runtime-review-deferral.js'
import { executeDurableChapterRename } from './tools/durable-chapter.js'
import { coordinatedWriterParameters } from './coordinated-writing-input.js'
import { executeDurableCoordinatedWriter } from './tools/durable-coordinated-writer.js'
import { planSaveTool, planRenameTool, planDeleteTool, memorySaveTool, planExitTool } from './tools/write-tools.js'
import { researchReportReadTool, researchReportSaveTool, webSearchTool, webReadTool, webReadNavigationTool } from './tools/search-tools.js'
import { executeDurableWeb } from './tools/durable-web.js'
import { readFileTool, viewImageTool } from './tools/attachment-tools.js'
import { executeDurableAttachmentRead } from './tools/durable-attachment.js'
import { executeDurableVision } from './tools/durable-vision.js'
import { executeDurableCover } from './tools/durable-cover.js'
import { executeDurableDossier } from './tools/durable-research-dossier.js'
import { executeDurableExport } from './tools/durable-export.js'
import { novelExportTool } from './tools/export-tools.js'
import { executeDurableCreative } from './tools/durable-creative.js'
import { chapterReviewBatchTool } from './tools/durable-batch-review.js'
import { agentReviewReadbackEnabled, chapterReviewWorkflowEnabled } from './chapter-review-rollout.js'
import { sequentialWritingEnabled } from './sequential-writing-rollout.js'
import { platformNovelReadTool, platformNovelSearchTool } from './tools/platform-tools.js'
import { durablePlanTargetSchema, executeDurablePlanSave, planTargetHash, routedPlanSaveArgs } from './tools/durable-plan.js'
import { executeDurableMemorySave } from './runtime-memory.js'
import { novelCreateTool, novelPublishTool, novelArchiveTool, novelDeleteTool, novelRenameTool, novelUpdateMetaTool, coverPromptSetTool } from './tools/novel-tools.js'
import { prepareNovelDeletion } from './runtime-novel-delete.js'
import { METADATA_ACTIONS, executeDurableMetadata } from './tools/durable-metadata.js'
import { taskScopeBindTool } from './tools/task-scope-tools.js'
import { settleProviderOperation } from './runtime-settlement.js'
import { volumeListTool, volumeCreateTool, structureOutlineTool, volumeUpdateTool, volumeMoveTool, volumeDeleteTool, chapterMoveTool, chapterMoveToVolumeTool, chapterSplitTool, chapterMergeTool } from './tools/structure-tools.js'
import { STRUCTURE_MUTATIONS, structureContentTargets, TASK_ARTIFACT_ACTIONS } from './runtime-common.js'
import { executeDurableStructure } from './tools/durable-structure.js'
import type { AgentTool, ToolContext, ToolResult } from './tools/types.js'
import { taskContextListTool, taskContextReadTool, executionContextReadTool, executionContextReadForTask } from './tools/task-context-tools.js'
import { sessionHistorySearchTool, sessionMessageReadTool } from './tools/session-history-tools.js'
import { executeDurableRead } from './tools/durable-read.js'
import { todoWriteTool } from './tools/todo-tools.js'
import { executeDurableTodo, executeDurableTaskArtifact, readDurableTodoItems } from './tools/durable-todo.js'
import { readWritingTodoSyncDelivery, isCompletedWritingRepeatProposal } from './runtime-writing-todo.js'
import { storyCompilerPrepareTool, sceneTaskBuildTool, chapterBridgeGetTool, continuityValidateTool, chapterBridgeCommitTool } from './tools/story-compiler-tools.js'
import { executeDurableCompiler } from './tools/durable-compiler.js'
import { executeDurableContinuity } from './tools/durable-continuity.js'
import { readCompilerObservation } from './runtime-compiler-observation.js'
import { qualityAnalyzeTool } from './tools/humanity-quality-tools.js'
import { executeDurableQuality } from './tools/durable-quality.js'
import { askUserTool, previousBatchAskUserParameters } from './tools/interact-tools.js'
import { executeDurableQuestion } from './runtime-question.js'
import { projectSearchTool, entityResolveTool, impactAnalyzeTool, structureValidateTool, bulkReplacePreviewTool, entityRenamePreviewTool, changeSetApplyTool, changeSetRollbackTool } from './tools/changeset-tools.js'
import { CHANGESET_ACTIONS, executeDurableChangeSet } from './tools/durable-changeset.js'
import { storyCharterGetTool, storyCharterSaveTool, readerPromiseSaveTool, readerPromiseUpdateTool } from './tools/story-compiler-tools.js'
import { qualityReportGetTool, characterVoiceGetTool, experienceAnchorGetTool, qualityFindingFeedbackTool, characterVoiceSaveTool, experienceAnchorSaveTool } from './tools/humanity-quality-tools.js'
import { memoryReviewListTool, memoryEventSaveTool, memoryRelationSaveTool } from './tools/memory-tools.js'
import { directiveListTool, directiveSaveTool, directiveSupersedeTool } from './tools/directive-tools.js'
import { styleProfileGetTool, retrievalTraceReadTool, craftSearchTool, styleLeakageCheckTool, styleProfileExtractTool } from './tools/craft-library-tools.js'
import { researchDossierBuildTool, researchDossierGetTool, firstThreePrototypeGetTool, firstThreePrototypeBuildTool } from './tools/research-dossier-tools.js'
import { novelImportTool } from './tools/import-tools.js'
import { accountCreditsTool, accountCreditHistoryTool, accountNovelsTool, sessionRenameTool } from './tools/account-tools.js'
import { executeDurableImport } from './runtime-import.js'
import { coverApplyTool, coverGenerateTool } from './tools/cover-tools.js'
import { withGoalExecutionContext, withGoalEffects } from './goal-context.js'
import { readGoalExecution } from './goal-fence.js'
import { goalEnableTool, goalReadTool, goalReportTool } from './tools/goal-tools.js'
import { prepareToolCursorOperation } from './runtime-tool-cursor.js'
import { commitOperationEffect, recordToolFailure } from './runtime-operations.js'
import type { CreditModelTier, ModelReasoningEffort } from '../../../shared/contracts/index.js'
import { configureAgentTool, modelListTool } from './tools/configuration-tools.js'
import { modelAssignmentTool } from './tools/model-assignment-tools.js'
import { subAgentRunTool, subAgentDelegateTool } from './tools/subagent-tools.js'
import { taskSpawnTool, taskWaitTool, taskSendTool } from './tools/task-orchestration-tools.js'
import { CHILD_ACTIONS } from './runtime-child.js'
import { executeDurableChildTool } from './runtime-child-tools.js'
import { skillCatalogTool, skillLoadTool, skillRunExplainTool, skillSharedInvitesTool, skillInstallWritingTool, skillCreateDraftTool, skillTestTool,
  skillEnableTool, skillInstallSharedTool, skillRollbackTool, skillPublishTool, creativeCritiqueTool, creativeRevisionDraftTool } from './tools/skill-tools.js'

const HISTORY_READ_ACTIONS = ['account_credits', 'account_credit_history', 'account_novels', 'task_context_list', 'task_context_read', 'session_history_search', 'session_message_read',
  ...PERSONALIZATION_READ_ACTIONS] as const
const DOMAIN_READ_ACTIONS = ['model_list', 'craft_search', 'style_leakage_check', 'research_dossier_get', 'first_three_prototype_get', 'style_profile_get', 'retrieval_trace_read', 'memory_review_list', 'character_voice_get', 'experience_anchor_get', 'directive_list', 'project_search', 'entity_resolve', 'impact_analyze', 'structure_validate', 'story_charter_get', 'quality_report_get', 'research_report_read', 'plan_exit', 'platform_novel_search', 'platform_novel_read'] as const

function checkedAdapter<T>(tool: AgentTool<T>): AgentTool {
  return { ...tool, execute: (ctx, args) => tool.execute(ctx, tool.parameters.parse(args)) }
}
const adapters: ReadonlyMap<string, AgentTool> = new Map<string, AgentTool>([
  checkedAdapter(taskScopeBindTool),
  checkedAdapter(webSearchTool), checkedAdapter(webReadTool),
  checkedAdapter(readFileTool), checkedAdapter(viewImageTool),
  checkedAdapter(creativeCritiqueTool), checkedAdapter(creativeRevisionDraftTool), checkedAdapter(chapterReviewBatchTool),
  checkedAdapter(bulkReplacePreviewTool), checkedAdapter(entityRenamePreviewTool), checkedAdapter(changeSetApplyTool), checkedAdapter(changeSetRollbackTool),
  checkedAdapter(skillCatalogTool), checkedAdapter(skillLoadTool), checkedAdapter(skillRunExplainTool), checkedAdapter(skillSharedInvitesTool),
  checkedAdapter(skillInstallWritingTool), checkedAdapter(skillCreateDraftTool), checkedAdapter(skillTestTool), checkedAdapter(skillEnableTool), checkedAdapter(skillInstallSharedTool), checkedAdapter(skillRollbackTool), checkedAdapter(skillPublishTool),
  checkedAdapter(subAgentRunTool), checkedAdapter(subAgentDelegateTool), checkedAdapter(taskSpawnTool), checkedAdapter(taskWaitTool), checkedAdapter(taskSendTool),
  checkedAdapter(configureAgentTool), checkedAdapter(modelListTool), checkedAdapter(modelAssignmentTool),
  checkedAdapter(researchReportReadTool), checkedAdapter(researchReportSaveTool), checkedAdapter(planExitTool),
  checkedAdapter(platformNovelSearchTool), checkedAdapter(platformNovelReadTool),
  checkedAdapter(qualityFindingFeedbackTool), checkedAdapter(characterVoiceSaveTool), checkedAdapter(experienceAnchorSaveTool),
  checkedAdapter(styleProfileExtractTool), checkedAdapter(styleLearnTool), checkedAdapter(styleCreateTool), checkedAdapter(styleApplyTool), checkedAdapter(firstThreePrototypeBuildTool),
  checkedAdapter(researchDossierBuildTool),
  checkedAdapter(novelExportTool),
  checkedAdapter(coverApplyTool), checkedAdapter(coverGenerateTool),
  checkedAdapter(goalEnableTool), checkedAdapter(goalReadTool), checkedAdapter(goalReportTool),
  checkedAdapter(novelImportTool),
  checkedAdapter(accountCreditsTool), checkedAdapter(accountCreditHistoryTool), checkedAdapter(accountNovelsTool), checkedAdapter(sessionRenameTool),
  checkedAdapter(accountProfileTool), checkedAdapter(accountPreferencesGetTool), checkedAdapter(accountPreferencesUpdateTool), checkedAdapter(creationSettingsTool),
  checkedAdapter(accountMemoryListTool), checkedAdapter(accountMemorySaveTool), checkedAdapter(accountMemoryUpdateTool), checkedAdapter(accountMemoryDeleteTool),
  checkedAdapter(accountMemoryRestoreTool), checkedAdapter(accountMemoryClearTool), checkedAdapter(accountRuleOperationsTool),
  checkedAdapter(accountRuleSetTool), checkedAdapter(accountRuleRemoveTool),
  checkedAdapter(projectSearchTool), checkedAdapter(entityResolveTool), checkedAdapter(impactAnalyzeTool), checkedAdapter(structureValidateTool),
  checkedAdapter(storyCharterGetTool), checkedAdapter(storyCharterSaveTool), checkedAdapter(readerPromiseSaveTool), checkedAdapter(readerPromiseUpdateTool), checkedAdapter(qualityReportGetTool),
  checkedAdapter(executionContextReadTool),
  checkedAdapter(memorySaveTool),
  checkedAdapter(memoryEventSaveTool), checkedAdapter(memoryRelationSaveTool),
  checkedAdapter(directiveListTool), checkedAdapter(directiveSaveTool), checkedAdapter(directiveSupersedeTool),
  checkedAdapter(styleProfileGetTool), checkedAdapter(retrievalTraceReadTool),
  checkedAdapter(craftSearchTool), checkedAdapter(styleLeakageCheckTool),
  checkedAdapter(researchDossierGetTool), checkedAdapter(firstThreePrototypeGetTool),
  checkedAdapter(memoryReviewListTool), checkedAdapter(characterVoiceGetTool), checkedAdapter(experienceAnchorGetTool),
  checkedAdapter(planRenameTool), checkedAdapter(planDeleteTool),
  checkedAdapter(askUserTool),
  checkedAdapter(chapterRenameTool),
  checkedAdapter(novelRenameTool), checkedAdapter(novelUpdateMetaTool), checkedAdapter(coverPromptSetTool),
  checkedAdapter(novelCreateTool),
  checkedAdapter(novelPublishTool), checkedAdapter(novelArchiveTool),
  checkedAdapter(novelDeleteTool),
  checkedAdapter(qualityAnalyzeTool),
  checkedAdapter(storyCompilerPrepareTool), checkedAdapter(sceneTaskBuildTool), checkedAdapter(chapterBridgeGetTool), checkedAdapter(continuityValidateTool), checkedAdapter(chapterBridgeCommitTool),
  checkedAdapter(todoWriteTool),
  checkedAdapter(taskContextListTool), checkedAdapter(taskContextReadTool), checkedAdapter(sessionHistorySearchTool), checkedAdapter(sessionMessageReadTool),
  checkedAdapter(structureOutlineTool),
  checkedAdapter(volumeUpdateTool), checkedAdapter(volumeMoveTool), checkedAdapter(volumeDeleteTool), checkedAdapter(chapterMoveTool), checkedAdapter(chapterMoveToVolumeTool), checkedAdapter(chapterSplitTool), checkedAdapter(chapterMergeTool),
  checkedAdapter(chapterReadTool), checkedAdapter(planReadTool), checkedAdapter(novelGetContextTool), checkedAdapter(chapterListSummariesTool), checkedAdapter(memorySearchTool), checkedAdapter(volumeListTool), checkedAdapter(volumeCreateTool), checkedAdapter(chapterCreateTool), checkedAdapter(chapterWriteTool), checkedAdapter(chapterAppendTool), checkedAdapter(chapterEditRangeTool), checkedAdapter(planSaveTool),
].map(tool => [tool.name, tool]))

/** Coverage diagnostics only. Availability never grants frozen tool authority. */
export function getDurableToolAdapterNames(): string[] { return [...adapters.keys()] }

/** One real tool step, selected exclusively from saved execution state.
 * Not yet the full scheduler: unadapted tools must not fall back to legacy effects. */
export async function executeDurableToolStep(token: RunLeaseToken, signal: AbortSignal, expectedCallId?: string, deviceChapter?: DeviceChapterResult) {
  const context = await readGoalExecution(token.userId, token.runId)
  return withGoalExecutionContext(context, () => withGoalEffects(() => executeGoalDurableToolStep(token, signal, expectedCallId, deviceChapter)))
}

async function executeGoalDurableToolStep(token: RunLeaseToken, signal: AbortSignal, expectedCallId?: string, deviceChapter?: DeviceChapterResult) {
  const lease = { ...token }
  signal.throwIfAborted()
  const selected = await withRunLease(lease, async tx => {
    const current = await readExecutionStateInTransaction(tx, lease.taskRootId)
    let frame = current.frame
    let historicalWriter = false
    let admittedTool: NativeToolAdmission | null = null
    let preparedPlanSaveId: string | undefined
    if (frame.state.phase === 'awaiting_operation') {
      const pending = await tx.agentOperation.findUniqueOrThrow({ where: { id: frame.state.pendingOperationId! } })
      if (pending.kind === 'tool' && ['succeeded', 'failed'].includes(pending.status)) return { recover: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, operationId: pending.id } }
      if (pending.kind === 'provider' && pending.status === 'succeeded') {
        const attempts = await tx.agentProviderAttempt.findMany({ where: { operationId: pending.id, status: 'succeeded', dispatchedAt: { not: null } }, take: 2 })
        if (attempts.length !== 1) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原模型成功回执不唯一，不能恢复下一步骤。')
        return { recover: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, operationId: pending.id },
          settlement: { userId: lease.userId, attemptId: attempts[0].id, requestHash: attempts[0].requestHash } }
      }
      if (pending.kind !== 'tool' || pending.status !== 'prepared') return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原操作尚待恢复或核对，不能选择下一工具。')
      admittedTool = readNativeToolAdmission(pending)
      if (pending.action === 'plan_save') preparedPlanSaveId = pending.id
      const source = await readExecutionFrame(tx, lease.taskRootId, frame.revision - 1)
      if (source.state.phase !== 'idle' || pending.operationKey !== `exec:${source.state.nextOperationSequence}`
        || frame.state.nextOperationSequence !== source.state.nextOperationSequence + 1 || frame.state.turn !== source.state.turn
        || runtimeJson(frame.state.messages).hash !== runtimeJson(source.state.messages).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '工具准备状态缺少原准入位置。')
      historicalWriter = ['chapter_write', 'chapter_append', 'chapter_edit_range'].includes(pending.action)
        && !!(pending.inputSnapshot && typeof pending.inputSnapshot === 'object' && 'input' in pending.inputSnapshot
          && pending.inputSnapshot.input && typeof pending.inputSnapshot.input === 'object' && 'writingManifest' in pending.inputSnapshot.input)
      frame = source
    }
    if (frame.state.phase !== 'idle') return { idle: true as const }
    let index = frame.state.messages.length - 1
    while (index >= 0 && frame.state.messages[index].role === 'tool') index--
    const assistant = frame.state.messages[index]
    const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(item => !frame.state.messages.slice(index + 1).some(message => message.role === 'tool' && message.toolCallId === item.id)) : undefined
    if (expectedCallId && call?.id !== expectedCallId) return runtimeError('RUNTIME_STATE_CONFLICT', '原工具调用与设备选择的效果不一致。')
    if (!call) return { idle: true as const }
    const cursor = { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }
    if (current.frame.state.phase === 'idle' && frame.state.liveInputPhase === 'reply'
      && !liveAttachmentCall(frame.state.liveInputAttachments, call.name, call.arguments)) return { reject: { cursor, callId: call.id } }
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    const originalSpec = taskSpecSchema.parse(root.specSnapshot)
    const effective = current.frame.state.phase === 'idle' || admittedTool
      ? await readEffectiveNativeTooling(tx, lease, current.configuration, originalSpec) : current.configuration
    let grant = effective.toolAuthority.find(item => item.name === call.name)
    if (admittedTool && grant) grant = { ...grant, alwaysConfirm: grant.alwaysConfirm || admittedTool.grant.alwaysConfirm,
      dangerous: grant.dangerous || admittedTool.grant.dangerous,
      permission: grant.permission === 'deny' || admittedTool.grant.permission === 'deny' ? 'deny'
        : grant.permission === 'ask' || admittedTool.grant.permission === 'ask' ? 'ask' : 'allow' }
    const originalDefinition = current.configuration.tools.find(item => item.function.name === call.name)
    let definition = admittedTool?.definition ?? effective.tools.find(item => item.function.name === call.name)
    const sourceContract = current.frame.state.phase === 'idle' || Boolean(admittedTool) || !originalDefinition
      || runtimeJson(originalDefinition.function.parameters).hash !== runtimeJson(definition?.function.parameters ?? null).hash
    if (current.frame.state.phase === 'idle')
      definition = (await verifiedAssistantToolViews(tx, lease.taskRootId, frame, current.configuration.tools, originalSpec.scope)).find(item => item.function.name === call.name)
    let tool = call.name === executionContextReadTool.name
      ? executionContextReadForTask(originalSpec.scope, root.executionLocation === 'device' && root.placementProtocolVersion === 1)
      : adapters.get(call.name)
    const goalTool = call.name === 'goal_read' || call.name === 'goal_report'
    if (goalTool && !await readGoalExecution(lease.userId, lease.runId, tx)) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '目标工具仅允许目标归属执行使用。')
    if (deviceChapter && (!grant || grant.permission === 'deny')) {
      return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '当前工具权限已撤销，保留原章节操作。')
    }
    if (!grant || grant.permission === 'deny' || !definition || call.incomplete) return { reject: { cursor, callId: call.id } }
    if (!tool) return runtimeError('RUNTIME_TOOL_ADAPTER_REQUIRED', '此工具的持久适配尚未接入，不能执行旧效果路径。')
    // Unprepared proposals may be observed as not dispatched. Keep every
    // prepared request on its original receipt path, even after delivery.
    // The original plan still exists after its last update clears unfinished
    // items; later calls in that same batch must not redo the delivered work.
    if (current.frame.state.phase === 'idle' && !frame.state.replacementDraft && !unfinishedBatch(frame.state.writeBatches) && current.frame.state.liveInputPhase !== 'apply' && isCompletedWritingRepeatProposal(call.name)
      && (await readDurableTodoItems(tx, root.id, frame.revision)).length > 0
      && await readWritingTodoSyncDelivery(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId }, originalSpec)) {
      return { deferred: await deferToolProposalInTransaction(tx, lease, frame, call,
        '授权章节已实际完成；先沿用原 id 同步既有待办，不能重做正文、检查或提交。') }
    }
    const originalScope = originalSpec.scope
    const readback = agentReviewReadbackEnabled(originalScope)
    if (historicalWriter) tool = { ...tool, parameters: coordinatedWriterParameters(tool, originalScope) }
    if (call.name === 'web_read' && originalSpec.researchNavigation?.version === 1 && originalSpec.intent === 'research_analysis') {
      tool = checkedAdapter(webReadNavigationTool)
    }
    let published = definition
    if (!historicalWriter && (call.name === 'novel_import' && current.configuration.initialImportUrl || await needsNativeToolProjection(current.configuration.tools, originalScope, call.name))) {
      const source = (await verifiedAssistantToolViews(tx, lease.taskRootId, frame, current.configuration.tools, originalScope)).find(item => item.function.name === call.name)
      if (!source) return { reject: { cursor, callId: call.id } }
      published = source
    } else if (!sourceContract && !originalToolParameterSchemas(tool, originalScope).some(schema => sameToolParameterContract(schema, definition.function.parameters))) {
      runtimeError('RUNTIME_IDENTITY_CONFLICT', '工具 schema 与原任务不一致。')
    }
    if (call.name === 'cover_generate' && !('originalCoverAssetId' in (published.function.parameters.properties as Record<string, unknown>))) {
      tool = toolWithNativeView(tool, published)
    }
    if (call.name === 'ask_user') {
      const fields = published.function.parameters.properties as { options?: { items?: { properties?: Record<string, unknown> } } } | undefined
      if (!fields?.options?.items?.properties?.coverAssetId) tool = { ...tool, parameters: previousBatchAskUserParameters }
    }
    let raw: unknown
    try { raw = call.arguments ? parseToolArgsTolerant(call.arguments, false) : {} }
    catch { return { reject: { cursor, callId: call.id } } }
    if (!historicalWriter && current.frame.state.phase !== 'awaiting_operation' && hasRetiredNativeArguments(call.name, raw)) return { reject: { cursor, callId: call.id, tool } }
    const frozenArgs = await readPreparedLiteraryArguments(tx, lease, { action: call.name, callId: call.id, rawArguments: call.arguments, cursor })
    const normalized = normalizeToolInput(tool, frozenArgs ?? raw, readback)
    if (call.name === 'memory_save' || call.name === 'memory_search') {
      const fields = published.function.parameters.properties as Record<string, unknown>
      const isSave = call.name === 'memory_save'
      if (!((isSave ? 'section' : 'atChapterId') in fields)) {
        // Old parsers stripped unknown fields. Reuse that behavior for both initial admission and prepared receipts.
        tool = { ...tool, parameters: isSave ? legacyMemorySaveParameters : legacyMemorySearchParameters }
      } else if (isSave && !('renameTo' in fields) && !('restoreTitle' in fields)) {
        tool = { ...tool, parameters: previousMemorySaveParameters }
      } else if (isSave && (published.function.parameters.required as string[] | undefined)?.includes('memoryType')) {
        tool = { ...tool, parameters: typedMemorySaveParameters }
      }
    }
    if (!historicalWriter && (sourceContract || published !== definition || call.name === 'agent_configure') && !validateToolInput(toolWithNativeView(tool, published), normalized).success) {
      return { reject: { cursor, callId: call.id, tool } }
    }
    const validated = validateToolInput(tool, normalized)
    if (!validated.success) {
      if (frozenArgs) return runtimeError('RUNTIME_RECEIPT_INVALID', '原冻结文学参数不符合原工具合同，不能重新补造。')
      return { reject: { cursor, callId: call.id, tool } }
    }
    const args = Object.fromEntries(Object.entries(validated.data as Record<string, unknown>).filter(([, value]) => value !== undefined))
    if (call.name === 'novel_import' && current.configuration.initialImportUrl
      && (args.action !== 'prepare' || args.attachmentUrl !== current.configuration.initialImportUrl)) {
      return { reject: { cursor, callId: call.id, tool } }
    }
    if (frozenArgs && runtimeJson(args).hash !== runtimeJson(frozenArgs).hash) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原冻结文学参数不能被新归一化改写。')
    const originalChapterId = originalScope.selection?.chapterId ?? (originalScope.chapterIds?.length === 1 ? originalScope.chapterIds[0] : null)
    const ctx: ToolContext = { userId: lease.userId, runId: lease.runId, novelId: root.novelId, sessionId: root.sessionId,
        attachmentInputBudgetTokens: resolveDurableInputLimit(resolveSessionContextWindow(env.agentContextWindowTokens,
          current.configuration.model.contextWindowTokens), current.configuration.model.maxOutputTokens ?? env.aiTextMaxOutputTokens),
      chapterId: originalChapterId, callId: call.id, mode: current.configuration.mode, creativeFreedom: current.configuration.creativeFreedom,
      ...(!lease.parent && call.name === 'web_search' && originalSpec.networkAccess !== 'denied'
        ? { publicWebSearchQuestion: originalSpec.publicWebQuestion } : {}),
      qualityMode: current.configuration.qualityMode, protectedChapterIds: new Set(current.configuration.protectedChapterIds),
      chapterReviewWorkflowEnabled: chapterReviewWorkflowEnabled(originalSpec),
      agentReviewReadbackEnabled: readback,
      sequentialWritingEnabled: sequentialWritingEnabled(originalSpec),
      clientTimeZone: originalSpec.scope.clientTimeZone,
      toolAuthority: new Map(effective.toolAuthority.map(item => [item.name, item])), signal, emit: () => {},
      modelSelection: { ...(call.name === 'style_learn' && current.configuration.model.customModelRevision != null
        ? { customModelRevision: current.configuration.model.customModelRevision } : {}),
        ...(current.configuration.model.tokenPrice ? { tokenPrice: current.configuration.model.tokenPrice } : {}), ...(current.configuration.model.modelConfigId ? { modelConfigId: current.configuration.model.modelConfigId, modelConfigRevision: current.configuration.model.modelConfigRevision } : {}), ...(current.configuration.model.physicalRouteId ? { physicalRouteId: current.configuration.model.physicalRouteId } : {}), ...(current.configuration.model.weightedRoute ? { weightedRoute: current.configuration.model.weightedRoute } : {}), tier: current.configuration.model.tier as CreditModelTier,
        customModelId: current.configuration.model.customModelId, reasoningEffort: current.configuration.model.reasoningEffort as ModelReasoningEffort,
        provider: current.configuration.model.provider, modelName: current.configuration.model.modelName, routeRevision: current.configuration.model.routeRevision } }
    if (!lease.parent && call.name === 'skill_install_writing') ctx.writingSkillSource = current.configuration.writingSkillSource
    if (!lease.parent && call.name === 'style_learn') ctx.styleFiles = current.configuration.styleFiles
    if (deviceChapter) ctx.deviceChapter = deviceChapter
    ctx.modelAssignments = current.configuration.modelAssignments
    if (historicalWriter || originalScope.volumeCreateIntent || ['ask_user', 'quality_analyze', 'continuity_validate', 'memory_search'].includes(call.name)) ctx.writingScope = originalScope
    ctx.inlineChild = Boolean(lease.parent)
    let chapterApproval: Awaited<ReturnType<typeof readToolApprovalOutcome>> | undefined
    const capability = { lease, cursor, operationKey: `exec:${frame.state.nextOperationSequence}` }
    if (call.name === 'agent_configure' || call.name === 'model_assign') ctx.durableConfiguration = capability
    else if (PERSONALIZATION_WRITE_ACTIONS.includes(call.name)) {
      ctx.durableConfiguration = capability
    }
    else if (CHILD_ACTIONS.some(action => action === call.name) || call.name === 'task_wait') { /* Trusted child adapter below; no legacy ToolContext capability. */ }
    else if (call.name === 'goal_enable') ctx.durableGoalActivation = capability
    else if (call.name === 'web_search' || call.name === 'web_read') ctx.durableWeb = capability
    else if (call.name === 'read_file') ctx.durableAttachment = capability
    else if (call.name === 'view_image') ctx.durableVision = capability
    else if (call.name === 'cover_generate') {
      ctx.durableCover = capability
      ctx.coverInputIds = frame.state.messages.flatMap(message =>
        message.role === 'user' && message.historySourceId?.startsWith('live-') ? [message.historySourceId] : [])
    }
    else if (call.name === 'research_dossier_build') ctx.durableDossier = capability
    else if (call.name === 'novel_export') ctx.durableExport = capability
    else if (call.name === 'creative_critique' || call.name === 'creative_revision_draft' || call.name === 'chapter_review_batch') ctx.durableCreative = capability
    else if ((CHANGESET_ACTIONS as readonly string[]).includes(call.name)) ctx.durableChangeSet = capability
    else if (goalTool) ctx.durableRead = capability
    else if (['execution_context_read', 'chapter_read', 'plan_read', 'novel_get_context', 'chapter_list_summaries', 'memory_search', 'volume_list', 'structure_outline', ...HISTORY_READ_ACTIONS, ...DOMAIN_READ_ACTIONS].includes(call.name)) ctx.durableRead = capability
    else if (call.name === 'ask_user') {
      if (assistant?.role === 'assistant' && (assistant.coverSelectionSource || localStyleSelection(assistant))) ctx.writingScope = { ...originalScope, novelDirectionRequired: undefined }
    } else if (call.name === 'novel_import') ctx.durableImport = capability
    else if (call.name === 'novel_delete') { /* Prepared here, committed after the heartbeat exits. No legacy execute capability. */ }
    else if ((METADATA_ACTIONS as readonly string[]).includes(call.name)) ctx.durableMetadata = capability
    else if (['memory_save', 'memory_event_save', 'memory_relation_save'].includes(call.name)) ctx.durableMemory = capability
    else if (['todo_write', ...TASK_ARTIFACT_ACTIONS].includes(call.name)) ctx.durableTask = capability
    else if (['story_compiler_prepare', 'scene_task_build', 'chapter_bridge_get', 'continuity_validate', 'chapter_bridge_commit', 'quality_analyze'].includes(call.name)) ctx.durableCompiler = { ...capability,
      baseline: ['scene_task_build', 'continuity_validate', 'chapter_bridge_commit', 'quality_analyze'].includes(call.name) ? await readCompilerObservation(tx, root.id, frame.revision, typeof args.compilationId === 'string' ? args.compilationId : undefined) : null }
    else if (call.name === 'chapter_create' || call.name === 'volume_create') ctx.durableCreate = capability
    else if (STRUCTURE_MUTATIONS.some(name => name === call.name)) {
      const baseline = await readObservedBaseline(tx, root.id, frame.revision, { kind: 'structure', id: root.novelId })
      if (baseline?.kind !== 'structure') return { reject: { cursor, callId: call.id, tool } }
      for (const id of structureContentTargets(call.name, args)) {
        if (!await readObservedBaseline(tx, root.id, frame.revision, { kind: 'chapter', id })) return { reject: { cursor, callId: call.id, tool } }
      }
      ctx.durableStructure = { ...capability, expectedHash: baseline.hash }
    }
    else if (['plan_save', 'plan_rename', 'plan_delete'].includes(call.name)) {
      if (preparedPlanSaveId) {
        const saved = await readAdmittedToolOperation(lease, { operationId: preparedPlanSaveId, action: call.name, novelId: root.novelId, callId: call.id }, tx)
        ctx.durablePlan = { ...capability, ...durablePlanTargetSchema.parse(saved.input) }
      } else {
        let target = typeof args.planId === 'string' ? args.planId : null
        let saveRoute: NonNullable<ToolContext['durablePlan']>['saveRoute']
        if (call.name === 'plan_save' && ctx.sequentialWritingEnabled) {
          const explicit = target ? await findOwnedPlan(tx, lease.userId, root.novelId, target) : null
          try {
            const route = await resolveDetailPlanWrite(tx, lease.userId, root.novelId, args as z.output<typeof planSaveTool.parameters>, explicit)
            if (route) {
              target = route.id
              saveRoute = { id: target }
            }
          } catch (error) {
            if (!(error instanceof DataAccessError) || !error.code.startsWith('PLAN_TARGET_')) throw error
            saveRoute = { code: error.code, message: error.message }
          }
        }
        // A unique existing plan resolved by its author-scoped identity can
        // reuse the same observation as a named planId.
        if (!target && !saveRoute && call.name === 'plan_save') {
          try {
            target = (await findPlanByIdentity(tx, lease.userId, root.novelId, args, true))?.id ?? null
            if (target) saveRoute = { id: target }
          } catch (error) {
            if (error instanceof DataAccessError && error.code === 'PLAN_TARGET_AMBIGUOUS') return { reject: { cursor, callId: call.id, tool } }
            throw error
          }
        }
        if (call.name === 'plan_save' && (grant.permission === 'ask' || grant.alwaysConfirm)) {
          const previous = await readToolApprovalOutcome(tx, lease, frame.snapshotHash, call.id, call.name, call.arguments)
          if (previous) {
            const { planId } = z.object({ planId: z.string().optional() }).parse(previous.requestData.args)
            if ((planId ?? null) !== target || saveRoute && 'code' in saveRoute) saveRoute = {
              id: planId ?? null, code: 'PLAN_REVISION_CONFLICT', message: '等待确认期间，计划目标已变化。请核对后再提交原来的内容。'
            }
          }
        }
        const baseline = target && (!saveRoute || !('code' in saveRoute))
          ? await readObservedBaseline(tx, root.id, frame.revision, { kind: 'plan', id: target,
            ...(call.name === 'plan_save' && args.mode === 'append' ? { versionOnly: true } : {}) }) : null
        if (target && baseline?.kind !== 'plan') {
          if (!saveRoute) return { reject: { cursor, callId: call.id, tool } }
          if (!('code' in saveRoute)) saveRoute = { id: target, code: 'PLAN_REVISION_CONFLICT',
            message: `先用 plan_read 核对目标细纲 planId=${target} 的已保存版本，再提交原来的内容。已保存内容保持原样。` }
        }
        let observedParentHash: string | undefined
        if (call.name === 'plan_save' && typeof args.parentPlanId === 'string' && !args.expectedParentPlanHash && !(saveRoute && 'code' in saveRoute)) {
          const observed = await readObservedBaseline(tx, root.id, frame.revision, { kind: 'plan', id: args.parentPlanId, versionOnly: true })
          const parent = observed?.kind === 'plan' ? await findOwnedPlan(tx, lease.userId, root.novelId, observed.id) : null
          if (parent && observed?.kind === 'plan' && planTargetHash(parent) === observed.hash) observedParentHash = novelPlanHash(parent)
          // For linking a detail, the directory already gives the model the
          // parent edition. Keep full-content proof independent for replacements.
          if (!observed) observedParentHash = current.configuration.planFolderVersions?.find(plan => plan.id === args.parentPlanId)?.hash
        }
        ctx.durablePlan = { ...capability, expected: baseline?.kind === 'plan'
          ? { id: baseline.id, hash: baseline.hash, ...(baseline.versionOnly ? { versionOnly: true } : {}) }
          : { id: null, hash: null },
          ...(saveRoute ? { saveRoute } : {}), ...(observedParentHash ? { observedParentHash } : {}) }
      }
    } else {
      let target: string | null
      const pendingId = current.frame.state.pendingOperationId
      if (!ctx.sequentialWritingEnabled || !isBodyWriteAction(call.name)) {
        target = typeof args.chapterId === 'string' && args.chapterId.trim() ? args.chapterId.trim() : originalChapterId
      } else if (pendingId) {
        const saved = await readAdmittedToolOperation(lease, { operationId: pendingId, action: call.name, novelId: root.novelId, callId: call.id }, tx)
        if (typeof saved.input.args.chapterId !== 'string') return runtimeError('RUNTIME_RECEIPT_INVALID', '原正文操作缺少已绑定章节。')
        target = saved.input.args.chapterId
      } else {
        chapterApproval = await readToolApprovalOutcome(tx, lease, frame.snapshotHash, call.id, call.name, call.arguments)
        target = chapterApproval ? z.object({ chapterId: z.string() }).parse(chapterApproval.requestData.args).chapterId
          : await resolveDurableChapterTarget(tx, ctx, call.name, args, { rootId: root.id, revision: frame.revision }, published.function.parameters)
      }
      if (!target) return { reject: { cursor, callId: call.id, tool } }
      const baseline = await readObservedBaseline(tx, root.id, frame.revision, { kind: 'chapter', id: target, writeAction: call.name })
      if (baseline?.kind !== 'chapter') return { reject: { cursor, callId: call.id, tool } }
      ctx.durableContent = { ...capability, chapterId: target, expectedRevision: baseline.revision }
    }
    const repeat = current.frame.state.phase === 'idle' && repeatedWritePart(frame.state.writeBatches, call.name, args,
      ctx.durableContent?.chapterId ?? ctx.durablePlan?.expected.id)
    if (repeat) return { deferred: await deferToolProposalInTransaction(tx, lease, frame, call, repeat, 'author', undefined, true) }
    const replacement = replacementStep(frame.state.replacementDraft, call.name, args,
      ctx.durableContent?.chapterId ?? ctx.durablePlan?.expected.id, ctx.durableContent?.expectedRevision ?? ctx.durablePlan?.expected.hash)
    if (replacement?.kind === 'defer' && current.frame.state.phase === 'idle') {
      const issue = replacement.draft?.action === 'chapter_write' && replacement.draft.parts.length === 1
        ? await draftTargetIssue(tx, ctx, replacement.draft.target) : undefined
      return { deferred: await deferToolProposalInTransaction(tx, lease, frame, call, issue ?? replacement.reason,
        'author', issue ? undefined : replacement.draft, !!issue || !replacement.draft) }
    }
    if (replacement?.kind === 'commit') {
      args.content = replacement.content
      ctx.assembledReplacement = { target: frame.state.replacementDraft!.target }
    }
    // A prepared operation has an immutable input and must recover through its
    // original receipt path. Only a genuinely unreserved proposal can defer.
    if (current.frame.state.phase === 'idle' && ['chapter_write', 'chapter_append', 'chapter_edit_range'].includes(call.name)) {
      const admission = await preflightChapterReviewWrite({ ...ctx, transaction: tx }, call.name, args)
      if (admission?.kind === 'decision_required') return { deferred: await deferReviewProposalInTransaction(tx, lease, frame, call, admission.guidance) }
    }
    let serviceConfirmation = false
    if (call.name === 'chapter_bridge_commit' && current.frame.state.phase === 'idle') {
      try {
        const review = await readCommitReviewApproval(tx, lease, ctx, typeof args.compilationId === 'string' ? args.compilationId : undefined)
        serviceConfirmation = review.confirmations.length > 0
      } catch (error) {
        // An original device lease can recover this unreserved proposal without enabling the new review protocol.
        if (!(error instanceof DataAccessError) || error.code !== 'COMPILATION_NOT_FOUND'
          || (!lease.device && !ctx.agentReviewReadbackEnabled)) throw error
        return { deferred: await deferReviewProposalInTransaction(tx, lease, frame, call,
          '本任务没有与本次提议匹配的章节桥，未提交。若已普通保存或修改，以对应成功回执为准。用 chapter_read 核对相关改动，按原任务处理仍需交付的事项。只有原任务确需提交接续状态时，才核实本任务的实际章节桥。') }
      }
    }
    // Every validated prepared tool already owns its original idle source.
    // The adapter/effect rechecks that exact approval and current policy; a
    // pending recovery cannot re-enter the idle-only approval polling path.
    const resumeTool = current.frame.state.phase === 'awaiting_operation'
    const personalization = await readPersonalizationWriteAdmission(tx, ctx, call.name, args)
    if (personalization === 'reject' && !resumeTool) return { reject: { cursor, callId: call.id, tool } }
    if (call.name === 'account_memory_save') {
      const source = readPreparedModelRequest(await readAssistantModelSnapshot(tx, lease.taskRootId, frame))
      ctx.personalizationMemoryEpoch = source.personalizationMemoryEpoch
    }
    const needsApproval = !resumeTool && (grant.permission === 'ask' || grant.alwaysConfirm || serviceConfirmation || personalization === 'confirm'
      || Boolean(chapterApproval === undefined ? await readToolApprovalOutcome(tx, lease, frame.snapshotHash, call.id, call.name, call.arguments) : chapterApproval))
    return { tool, args, ctx, cursor, historicalWriter, needsApproval, replacement }
  })
  if ('deferred' in selected) return { kind: 'context' as const, frame: selected.deferred! }
  if ('recover' in selected) {
    // Results can arrive after the worker dies between recording and reduction.
    // Recover the original bill/result without reconstructing or redispatching HTTP.
    const billing = 'settlement' in selected && selected.settlement ? await settleProviderOperation({ ...selected.settlement, lease }) : undefined
    signal.throwIfAborted()
    return { kind: 'recovered' as const, frame: await reduceExecutionReceipt(lease, selected.recover!), ...(billing ? { billing } : {}) }
  }
  if ('reject' in selected) {
    const refusal = selected.reject!
    const rejected = await rejectToolCursorCall(lease, refusal.cursor, refusal.callId, refusal.tool)
    await reduceExecutionReceipt(lease, { expectedRevision: rejected.pending.revision, expectedHash: rejected.pending.snapshotHash, operationId: rejected.operation.id })
    return { kind: 'tool' as const, result: readFailedToolResult(rejected.receipt.result) }
  }
  if ('idle' in selected) return { kind: 'idle' as const }
  signal.throwIfAborted()
  if (selected.needsApproval) {
    const normalize = (raw: unknown) => {
      const parsed = selected.tool.parameters.parse(normalizeToolInput(selected.tool, raw, selected.ctx.agentReviewReadbackEnabled)) as Record<string, unknown>
      return Object.fromEntries(Object.entries({ ...routedPlanSaveArgs(parsed, selected.ctx.durablePlan?.saveRoute),
        ...(selected.replacement?.kind === 'commit' ? { content: selected.replacement.content } : {}),
        ...(selected.ctx.durableContent ? { chapterId: selected.ctx.durableContent.chapterId } : {}),
        ...(selected.ctx.durableCreate ? { title: String(parsed.title).trim() } : {}),
      }).filter(([, value]) => value !== undefined))
    }
    await requestToolApproval(lease, { ...selected.cursor, callId: selected.ctx.callId, timeoutMs: env.agentApprovalTimeoutMs, normalize })
    const approval = await pollToolApproval(lease, { ...selected.cursor, callId: selected.ctx.callId })
    if (approval.status === 'pending') {
      if (!lease.parent) studioOutboxCommitted(selected.ctx, approval.sourceEventId)
      return { kind: 'waiting_approval' as const, approvalId: approval.sourceEventId }
    }
    if (approval.status === 'denied' || approval.status === 'expired') {
      // Record the decision before resolving model credentials/rates or reading
      // mutable business input inside a paid auxiliary-tool adapter.
      const rejected = await rejectToolCursorCall(lease, selected.cursor, selected.ctx.callId)
      await reduceExecutionReceipt(lease, { expectedRevision: rejected.pending.revision, expectedHash: rejected.pending.snapshotHash, operationId: rejected.operation.id })
      return { kind: 'tool' as const, result: readFailedToolResult(rejected.receipt.result) }
    }
    // Actual adapter checks the saved decision again at effect admission.
  }
  const historyAction = [...HISTORY_READ_ACTIONS, ...DOMAIN_READ_ACTIONS].find(name => name === selected.tool.name)
  if (selected.tool.name === 'novel_delete') return prepareNovelDeletion(lease, selected.cursor, selected.ctx, selected.tool, selected.args)
  if (selected.ctx.durableVision) return { kind: 'tool' as const, result: await executeDurableVision(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableCover) return { kind: 'tool' as const, result: await executeDurableCover(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableDossier) return { kind: 'tool' as const, result: await executeDurableDossier(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableExport) return { kind: 'tool' as const, result: await executeDurableExport(selected.ctx, selected.tool, selected.args) }
  if (selected.historicalWriter) {
    return { kind: 'tool' as const, result: await executeDurableCoordinatedWriter(selected.ctx, selected.tool, selected.args) }
  }
  if (selected.ctx.durableWeb) return { kind: 'tool' as const, result: await executeDurableWeb(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableAttachment) return { kind: 'tool' as const, result: await executeDurableAttachmentRead(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableCreative) return { kind: 'tool' as const, result: selected.tool.name === 'chapter_review_batch'
    ? await selected.tool.execute(selected.ctx, selected.args) : await executeDurableCreative(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableChangeSet) return { kind: 'tool' as const, result: await executeDurableChangeSet(selected.ctx, selected.tool, selected.args) }
  if (CHILD_ACTIONS.some(action => action === selected.tool.name) || selected.tool.name === 'task_wait') return executeDurableChildTool(lease, selected.cursor, selected.ctx, selected.tool, selected.args)
  if (selected.tool.name === 'ask_user') {
    const step = await executeDurableQuestion(lease, selected.cursor, selected.ctx, selected.tool, selected.args)
    if (step.kind === 'waiting_question' && step.requestId && !lease.parent) studioOutboxCommitted(selected.ctx, step.requestId)
    return step
  }
  if (selected.tool.name === 'agent_configure' || selected.tool.name === 'model_assign') return { kind: 'tool' as const, result: await selected.tool.execute(selected.ctx, selected.args) }
  if (PERSONALIZATION_WRITE_ACTIONS.includes(selected.tool.name)) {
    return { kind: 'tool' as const, result: await executeDurablePersonalization(selected.ctx, selected.tool, selected.args) }
  }
  if (selected.tool.name === 'novel_import') {
    const step = await executeDurableImport(selected.ctx, selected.tool, selected.args)
    if (step.kind === 'waiting_import' && !lease.parent) studioOutboxCommitted(selected.ctx, step.requestId)
    return step
  }
  if (selected.tool.name === 'goal_enable') return { kind: 'tool' as const, result: await selected.tool.execute(selected.ctx, selected.args) }
  if (selected.tool.name === 'goal_read' || selected.tool.name === 'goal_report') return executeDurableGoalTool(selected.ctx, selected.tool, selected.args)
  const storedReadAction = historyAction ?? (selected.tool.name === 'memory_search' ? 'memory_search' : undefined)
  if (storedReadAction) {
    const normalize = (raw: unknown) => Object.fromEntries(Object.entries(selected.tool.parameters.parse(normalizeToolInput(selected.tool, raw)) as Record<string, unknown>).filter(([, value]) => value !== undefined))
    return { kind: 'tool' as const, result: await executeDurableRead(selected.ctx, storedReadAction, selected.args, normalize,
      tx => selected.tool.execute({ ...selected.ctx, durableRead: undefined, transaction: tx }, selected.args)) }
  }
  if (selected.ctx.durableTask) return { kind: 'tool' as const, result: selected.tool.name === 'todo_write'
    ? await executeDurableTodo(selected.ctx, selected.args) : await executeDurableTaskArtifact(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durablePlan && (selected.tool.name === 'plan_rename' || selected.tool.name === 'plan_delete')) {
    const normalize = (raw: unknown) => selected.tool.parameters.parse(normalizeToolInput(selected.tool, raw))
    return { kind: 'tool' as const, result: await executeDurablePlanSave(selected.ctx, selected.args, normalize,
      tx => selected.tool.execute({ ...selected.ctx, durablePlan: undefined, transaction: tx }, selected.args), selected.tool.name) }
  }
  if (selected.ctx.durableMemory) return { kind: 'tool' as const, result: await executeDurableMemorySave(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableMetadata) return { kind: 'tool' as const, result: await executeDurableMetadata(selected.ctx, selected.tool, selected.args) }
  if (selected.tool.name === 'chapter_rename') return { kind: 'tool' as const, result: await executeDurableChapterRename(selected.ctx, selected.tool, selected.args) }
  if (selected.tool.name === 'continuity_validate') return { kind: 'tool' as const, result: await executeDurableContinuity(selected.ctx, selected.tool, selected.args) }
  if (selected.tool.name === 'quality_analyze') return { kind: 'tool' as const, result: await executeDurableQuality(selected.ctx, selected.tool, selected.args) }
  if (selected.ctx.durableCompiler) return { kind: 'tool' as const, result: await executeDurableCompiler(selected.ctx, selected.tool, selected.args) }
  return { kind: 'tool' as const, result: selected.ctx.durableStructure
    ? await executeDurableStructure(selected.ctx, selected.tool, selected.args)
    : await selected.tool.execute(selected.ctx, selected.args) }
}

async function executeDurablePersonalization(ctx: ToolContext, tool: AgentTool, args: Record<string, unknown>): Promise<ToolResult> {
  const capability = ctx.durableConfiguration
  if (!capability) return runtimeError('RUNTIME_SCOPE_MISMATCH', '个性化设置缺少当前任务的执行权限。')
  const { lease, cursor, operationKey } = capability
  const normalize = (raw: unknown) => tool.parameters.parse(normalizeToolInput(tool, raw))
  const prepared = await prepareToolCursorOperation(lease, cursor, { key: operationKey, action: tool.name, callId: ctx.callId,
    targetId: lease.taskRootId, effectDomain: 'configuration', effectiveArgs: args, normalize,
    operationInput: runtimeJson({ callId: ctx.callId, args }).value })
  const receipt = await commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash, async tx => {
    const input = z.object({ input: z.object({ normalization: z.object({ rawArguments: z.string(), normalizedArgsHash: z.string() }) }) })
      .parse(prepared.operation.inputSnapshot).input.normalization
    const approval = await readToolApprovalOutcome(tx, lease, cursor.expectedHash, ctx.callId, tool.name, input.rawArguments)
    const approved = approval?.status === 'approved' && approval.requestData.argsHash === input.normalizedArgsHash
    if (approval && !approved) return runtimeError('RUNTIME_APPROVAL_REQUIRED', '原确认未批准这项个性化变更。')
    return runtimeJson({ toolResult: await tool.execute({ ...ctx, transaction: tx, personalizationApproved: approved ? true : undefined }, args) }).value
  }, ctx.signal).catch(error => {
    if (!(error instanceof DataAccessError) || !(error.code.startsWith('PERSONALIZATION_') ||
      ['NOT_FOUND', 'RUNTIME_EFFECT_NOT_AUTHORIZED', 'RUNTIME_APPROVAL_REQUIRED'].includes(error.code))) throw error
    return recordToolFailure(lease, { operationId: prepared.operation.id, inputHash: prepared.operation.inputHash,
      code: error.code, output: error.message, summary: '个性化设置未修改' })
  })
  await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
  return failedToolResultSchema.safeParse(receipt.result).success ? readFailedToolResult(receipt.result)
    : z.object({ toolResult: z.object({ output: z.string(), summary: z.string() }) }).parse(receipt.result).toolResult
}

/** Goal observations/reports are model tools, but they still need the same
 * cursor, frozen-policy and receipt boundary as every durable tool. The read
 * domain is used only for cursor admission; goal_report observes progress without changing the goal. */
async function executeDurableGoalTool(ctx: ToolContext, tool: AgentTool, args: Record<string, unknown>) {
  const capability = ctx.durableRead
  if (!capability || capability.lease.userId !== ctx.userId || capability.lease.runId !== ctx.runId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '目标工具缺少原任务能力。')
  const lease = { ...capability.lease }, cursor = { ...capability.cursor }
  const normalize = (raw: unknown) => Object.fromEntries(Object.entries(tool.parameters.parse(normalizeToolInput(tool, raw)) as Record<string, unknown>).filter(([, value]) => value !== undefined))
  const effective = normalize(args)
  const prepared = await prepareToolCursorOperation(lease, cursor, { key: capability.operationKey, action: tool.name, callId: ctx.callId,
    targetId: lease.taskRootId, effectDomain: 'read', effectiveArgs: effective, normalize,
    operationInput: runtimeJson({ callId: ctx.callId, args: effective }).value })
  const receipt = await commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash, async tx => {
    ctx.signal.throwIfAborted()
    const result = await tool.execute({ ...ctx, durableRead: undefined, transaction: tx }, effective)
    ctx.signal.throwIfAborted()
    return runtimeJson({ toolResult: result }).value
  }, ctx.signal)
  await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
  if (failedToolResultSchema.safeParse(receipt.result).success) return { kind: 'tool' as const, result: readFailedToolResult(receipt.result) }
  return { kind: 'tool' as const, result: z.object({ toolResult: z.object({ output: z.string() }).passthrough() }).parse(receipt.result).toolResult as ToolResult }
}
