import { styleApplyTool, styleCreateTool } from './style-create.js'
import { styleLearnTool } from './style-learn.js'
import { toOpenAIParameters, toOpenAIToolPresentation } from '../tool-schema.js'
import { describeAgentToolContract } from './contract.js'
import { hasAgentToolPresentation } from '../../../../shared/agent-tool-presentation.js'
import { configureAgentTool, modelListTool } from './configuration-tools.js'
import { modelAssignmentTool } from './model-assignment-tools.js'

import type { AgentExecutionMode, TaskSpec } from '../../../../shared/contracts/index.js'
import type { OpenAIToolDefinition } from '../../ai-service.js'
import { coverApplyTool, coverGenerateTool } from './cover-tools.js'
import { accountCreditsTool, accountCreditHistoryTool, accountNovelsTool, sessionRenameTool } from './account-tools.js'
import { accountProfileTool, accountPreferencesGetTool, accountPreferencesUpdateTool, creationSettingsTool,
  accountMemoryListTool, accountMemorySaveTool, accountMemoryUpdateTool, accountMemoryDeleteTool, accountMemoryRestoreTool, accountMemoryClearTool,
  accountRuleOperationsTool, accountRuleSetTool, accountRuleRemoveTool } from './personalization-tools.js'
import { readFileTool, viewImageTool } from './attachment-tools.js'
import {
  chapterAppendTool,
  chapterCreateTool,
  chapterEditRangeTool,
  chapterRenameTool,
  chapterWriteTool,
} from './chapter-tools.js'
import { novelExportTool } from './export-tools.js'
import { novelImportTool } from './import-tools.js'
import { askUserTool } from './interact-tools.js'
import { taskRespondTool } from './task-response-tool.js'
import { nextPromptToolParameters } from '../next-prompt.js'
import { taskScopeBindTool } from './task-scope-tools.js'
import {
  coverPromptSetTool,
  novelArchiveTool,
  novelCreateTool,
  novelDeleteTool,
  novelPublishTool,
  novelRenameTool,
  novelUpdateMetaTool,
} from './novel-tools.js'
import { platformNovelReadTool, platformNovelSearchTool } from './platform-tools.js'
import {
  chapterListSummariesTool,
  chapterReadTool,
  memorySearchTool,
  novelGetContextTool,
  planReadTool,
} from './read-tools.js'
import { webReadTool, webSearchTool, researchReportSaveTool, researchReportReadTool } from './search-tools.js'
import type { AgentTool } from './types.js'
import { todoWriteTool } from './todo-tools.js'
import { subAgentDelegateTool, subAgentRunTool } from './subagent-tools.js'
import {
  chapterMergeTool,
  chapterMoveTool,
  chapterMoveToVolumeTool,
  chapterSplitTool,
  structureOutlineTool,
  volumeCreateTool,
  volumeDeleteTool,
  volumeListTool,
  volumeMoveTool,
  volumeUpdateTool,
} from './structure-tools.js'
import { memorySaveTool, planDeleteTool, planExitTool, planRenameTool, planSaveTool } from './write-tools.js'
import {
  bulkReplacePreviewTool,
  changeSetApplyTool,
  changeSetRollbackTool,
  entityRenamePreviewTool,
  entityResolveTool,
  impactAnalyzeTool,
  projectSearchTool,
  structureValidateTool,
} from './changeset-tools.js'
import { directiveListTool, directiveSaveTool, directiveSupersedeTool } from './directive-tools.js'
import { memoryEventSaveTool, memoryRelationSaveTool, memoryReviewListTool } from './memory-tools.js'
import { chapterReviewBatchTool } from './durable-batch-review.js'
import {
  creativeCritiqueTool,
  creativeRevisionDraftTool,
  skillCatalogTool,
  skillCreateDraftTool,
  skillInstallWritingTool,
  skillEnableTool,
  skillInstallSharedTool,
  skillLoadTool,
  skillPublishTool,
  skillRollbackTool,
  skillRunExplainTool,
  skillSharedInvitesTool,
  skillTestTool,
} from './skill-tools.js'
import { sessionHistorySearchTool, sessionMessageReadTool } from './session-history-tools.js'
import { taskContextListTool, taskContextReadTool } from './task-context-tools.js'
import { taskSendTool, taskSpawnTool, taskWaitTool } from './task-orchestration-tools.js'
import { goalEnableTool, goalReadTool, goalReportTool } from './goal-tools.js'
import {
  chapterBridgeCommitTool,
  chapterBridgeGetTool,
  continuityValidateTool,
  readerPromiseSaveTool,
  readerPromiseUpdateTool,
  sceneTaskBuildTool,
  storyCharterGetTool,
  storyCharterSaveTool,
  storyCompilerPrepareTool,
} from './story-compiler-tools.js'
import {
  characterVoiceGetTool,
  characterVoiceSaveTool,
  experienceAnchorGetTool,
  experienceAnchorSaveTool,
  qualityAnalyzeTool,
  qualityFindingFeedbackTool,
  qualityReportGetTool,
} from './humanity-quality-tools.js'
import {
  craftSearchTool,
  retrievalTraceReadTool,
  styleLeakageCheckTool,
  styleProfileExtractTool,
  styleProfileGetTool,
} from './craft-library-tools.js'
import {
  firstThreePrototypeBuildTool,
  firstThreePrototypeGetTool,
  researchDossierBuildTool,
  researchDossierGetTool,
} from './research-dossier-tools.js'

/* eslint-disable @typescript-eslint/no-explicit-any -- 注册表需要擦除各工具的 Args 泛型 */
export const allTools: AgentTool<any>[] = [
  modelListTool, configureAgentTool, modelAssignmentTool,
  // 读
  novelGetContextTool,
  chapterReadTool,
  chapterListSummariesTool,
  memorySearchTool,
  planReadTool,
  webSearchTool,
  webReadTool,
  researchReportSaveTool,
  researchReportReadTool,
  platformNovelSearchTool,
  platformNovelReadTool,
  viewImageTool,
  readFileTool,
  novelExportTool,
  novelImportTool,
  accountCreditsTool, accountCreditHistoryTool, accountNovelsTool, sessionRenameTool,
  accountProfileTool, creationSettingsTool, accountPreferencesGetTool, accountPreferencesUpdateTool,
  accountMemoryListTool, accountMemorySaveTool, accountMemoryUpdateTool, accountMemoryDeleteTool,
  accountMemoryRestoreTool, accountMemoryClearTool, accountRuleOperationsTool, accountRuleSetTool, accountRuleRemoveTool,
  volumeListTool,
  structureOutlineTool,
  projectSearchTool,
  entityResolveTool,
  impactAnalyzeTool,
  structureValidateTool,
  directiveListTool,
  memoryReviewListTool,
  skillCatalogTool,
  skillLoadTool,
  skillRunExplainTool,
  skillSharedInvitesTool,
  sessionHistorySearchTool,
  sessionMessageReadTool,
  taskContextListTool,
  taskContextReadTool,
  taskSpawnTool,
  taskWaitTool,
  taskSendTool,
  goalEnableTool,
  storyCharterGetTool,
  chapterBridgeGetTool,
  qualityReportGetTool,
  characterVoiceGetTool,
  experienceAnchorGetTool,
  craftSearchTool,
  styleProfileGetTool,
  retrievalTraceReadTool,
  styleLeakageCheckTool,
  researchDossierGetTool,
  firstThreePrototypeGetTool,
  // 目标（仅由目标归属过滤层暴露）
  goalReadTool,
  goalReportTool,
  // 写
  chapterCreateTool,
  chapterWriteTool,
  chapterAppendTool,
  chapterEditRangeTool,
  chapterRenameTool,
  volumeCreateTool,
  volumeUpdateTool,
  volumeMoveTool,
  volumeDeleteTool,
  chapterMoveTool,
  chapterMoveToVolumeTool,
  chapterSplitTool,
  chapterMergeTool,
  bulkReplacePreviewTool,
  entityRenamePreviewTool,
  changeSetApplyTool,
  changeSetRollbackTool,
  novelCreateTool,
  novelRenameTool,
  novelUpdateMetaTool,
  planSaveTool,
  planRenameTool,
  planDeleteTool,
  // 封面
  coverPromptSetTool,
  coverGenerateTool,
  coverApplyTool,
  // 高危
  novelPublishTool,
  novelArchiveTool,
  novelDeleteTool,
  // 记忆与流程
  memorySaveTool,
  planExitTool,
  todoWriteTool,
  directiveSaveTool,
  directiveSupersedeTool,
  memoryRelationSaveTool,
  memoryEventSaveTool,
  chapterReviewBatchTool,
  creativeCritiqueTool,
  creativeRevisionDraftTool,
  skillCreateDraftTool,
  skillInstallWritingTool,
  skillTestTool,
  skillEnableTool,
  skillInstallSharedTool,
  skillRollbackTool,
  skillPublishTool,
  storyCharterSaveTool,
  readerPromiseSaveTool,
  readerPromiseUpdateTool,
  storyCompilerPrepareTool,
  sceneTaskBuildTool,
  continuityValidateTool,
  chapterBridgeCommitTool,
  qualityAnalyzeTool,
  qualityFindingFeedbackTool,
  characterVoiceSaveTool,
  experienceAnchorSaveTool,
  styleProfileExtractTool,
  styleLearnTool, styleCreateTool, styleApplyTool,
  researchDossierBuildTool,
  firstThreePrototypeBuildTool,
  subAgentRunTool,
  subAgentDelegateTool,
  // 交互
  askUserTool, taskRespondTool, taskScopeBindTool,
].map(tool => {
  if (!hasAgentToolPresentation(tool.name)) throw new Error(`Author presentation missing: ${tool.name}`)
  return { ...tool, contract: describeAgentToolContract(tool) }
})
/* eslint-enable @typescript-eslint/no-explicit-any */

const toolsByName = new Map(allTools.map((tool) => [tool.name, tool]))
if (toolsByName.size !== allTools.length) throw new Error('Duplicate registered agent tool')
// Registered built-in parameter schemas are immutable. Cache only their base
// conversion; custom/replaced schemas stay dynamic, as do description and scope.
const builtInParameters = new WeakMap<AgentTool['parameters'], Record<string, unknown>>()

/** Every field comes from the actual registered definition. No independent
 * allowlist, model call, permission widening or execution side effect. */
export function getAgentToolManifest() {
  return allTools.map(tool => ({ name: tool.name, title: tool.title, contract: tool.contract!,
    permission: { ...tool.permission }, readOnly: tool.readOnly,
    dangerous: tool.dangerous === true, alwaysConfirm: tool.alwaysConfirm === true }))
}

/** Goal tools are a server-owned capability, never a consequence of the
 * orchestrator's catch-all registry entry. Callers must prove goal ownership
 * before opting into this set. */
export const GOAL_TOOL_NAMES: ReadonlySet<string> = new Set(['goal_read', 'goal_report'])

export function filterGoalToolsForExecution(tools: AgentTool[], goalOwned: boolean): AgentTool[] {
  // Keep the adapter for replay of already admitted calls. New runs finish
  // through the normal completion receipt, without another model round.
  return tools.filter(tool => tool.name !== 'goal_report' && (goalOwned || !GOAL_TOOL_NAMES.has(tool.name)))
}

export function getToolByName(name: string): AgentTool | undefined {
  return toolsByName.get(name)
}

/** 按模式过滤：deny 的工具不出现在 LLM 工具列表里（对模型不可见） */
export function getToolsForMode(mode: AgentExecutionMode): AgentTool[] {
  return allTools.filter((tool) => tool.permission[mode] !== 'deny'
    && (tool.name !== 'novel_import' || process.env.NOVEL_IMPORT_ENABLED === 'true'))
}

/** zod schema → OpenAI function calling 定义（zod v4 原生转换） */
export function toOpenAITools(tools: AgentTool[], scope?: TaskSpec['scope'], prediction?: { novelSetup: boolean }): OpenAIToolDefinition[] {
  return tools.map((tool) => {
    let parameters: Record<string, unknown> | undefined
    if (toolsByName.get(tool.name)?.parameters === tool.parameters) {
      let base = builtInParameters.get(tool.parameters)
      if (!base) {
        base = toOpenAIParameters(tool.parameters)
        builtInParameters.set(tool.parameters, base)
      }
      // Presentation and callers receive their own entire JSON tree, including
      // nested arrays/properties; neither can mutate the cached base.
      parameters = structuredClone(base)
    }
    const view = toOpenAIToolPresentation(tool, scope, parameters)
    return {
      type: 'function',
      function: {
        name: tool.name,
        ...view,
        parameters: prediction ? nextPromptToolParameters(tool.name, view.parameters, prediction.novelSetup) : view.parameters,
      }
    }
  })
}
