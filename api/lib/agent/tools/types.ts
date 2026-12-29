import type { ZodType } from 'zod'

import type {
  AgentExecutionMode,
  AgentRollbackSnapshot,
  AgentToolDisplayPayload,
  AgentWorkspaceToolPermission,
  CreativeFreedom,
  StoryCompilerMode,
  CreditModelTier,
  ModelReasoningEffort,
} from '../../../../shared/contracts/index.js'
import type { AgentStreamEventBody } from '../../../../shared/contracts/index.js'
import type { getModelTierRuntime } from '../../credits.js'
import type { ToolAuthority } from '../tool-authority.js'
import type { RunLeaseToken } from '../runtime-lease.js'

/** 工具执行上下文：身份与作用域由服务端注入，绝不信任模型给出的 ID */
export type ToolContext = {
  /** Actual server policy attached to this Agent invocation. */
  contentPolicyEnabled?: boolean
  /** Frozen with the original chapter review workflow at task admission. */
  chapterReviewWorkflowEnabled?: boolean
  agentReviewReadbackEnabled?: boolean
  sequentialWritingEnabled?: boolean
  /** Server-resolved input allowance after reserving the model's output and safety margin. */
  attachmentInputBudgetTokens?: number
  /** Original user files frozen at admission; never trust a model URL or a copied transcript. */
  styleAuthor?: {
    rootId: string; texts: string[]; selection?: import('../style-selection.js').StyleSelection
    answer?: { operationId: string | null; question: string; answer: string } | null
  }
  writingSkillSource?: string
  styleFiles?: { name:string; url:string }[]
  styleStudy?: import('../style-agent.js').PreparedStyleStudy
  /** Owned source for a legacy tool invocation. */
  coverInputIds?: string[]
  coverGenerationSource?: import('../cover-generation-authority.js').CoverGenerationSource
  /** Exact public question supplied separately by the authenticated author. */
  publicWebSearchQuestion?: string
  /** A verified server step must preserve a sent but unobserved Search. */
  platformWebVerification?: true
  /** Main legacy executor only; absent for children, durable and non-native calls. */
  respondTask?: (answer: string) => Promise<import('../task-response.js').TaskResponse>
  /** Successful direct renames before message persistence. Only the main legacy
   * loop injects this for metadata updates, including an empty batch. */
  legacyBatchRenames?: ReadonlyArray<{ args: unknown; snapshot?: AgentRollbackSnapshot }>
  userId: string
  novelId: string
  chapterId: string | null
  /** Destination of this single body proposal, shared by preflight, permission UI and dispatch. */
  resolvedWriteChapterId?: string
  /** Set only after assembling a complete draft from this task's verified parts. */
  assembledReplacement?: { target: string; chapterRevision?: number; planHash?: string }
  sessionId: string
  runId: string
  /** Current legacy run.started receipt, injected by the loop. It cannot be
   * supplied by tool arguments or reused across an owner restart. */
  continuityOwnerSeq?: number
  /** Exact native owner captured by the admitted coordinator. Never accepted
   * from tool arguments or inferred from a taskRootId. */
  continuityNativeLease?: RunLeaseToken
  /** Server-only legacy owner/stop fence, never tool/model arguments. */
  assertCurrentExecution?: (tx: import('@prisma/client').Prisma.TransactionClient) => Promise<void>
  /** Verified original task scope for input guidance only; never model input. */
  writingScope?: import('../../../../shared/contracts/index.js').TaskSpec['scope']
  clientTimeZone?: string
  /** Per-execution server observations; never populated from tool arguments. */
  planContentHashes?: Map<string, string>
  /** Same execution’s observed content+link version; never populated from tool arguments. */
  planSemanticHashes?: Map<string, string>
  planReplacementReads?: Map<string, { hash: string; end: number; total: number }>
  /** Actual answers from this execution’s question mailbox, never model arguments. */
  authorQuestionAnswers?: Map<string, { userId: string; novelId: string; runId: string; question: string; answer: string; answeredAt?: Date; purpose?: 'novel_direction' }>
  /** 作者明确要求“已有/前文保持不变”时，本轮启动前已存在的章节集合。 */
  protectedChapterIds?: ReadonlySet<string>
  /** Current server admission ceiling; inline children must inherit and intersect it. */
  toolAuthority?: ToolAuthority
  /** Internal execution provenance, never populated from model arguments. */
  inlineChild?: boolean
  /** Memory generation observed by this main model request. Never model input. */
  personalizationMemoryEpoch?: number
  /** Exact tool call was approved by the authenticated author. Executor only. */
  personalizationApproved?: true
  /** Account rules are re-read before legacy and inline tool dispatch. */
  personalizationToolRulesEnabled?: boolean
  durableGoalActivation?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  /** Device-composed candidate, checked against the saved operation before any write. */
  deviceChapter?: import('../../../../shared/contracts/agent-device-chapter.js').DeviceChapterResult
  /** Internal, frozen at admission. Never populated from model arguments. */
  durableContent?: { lease: RunLeaseToken; operationKey: string; chapterId: string; expectedRevision: number;
    cursor?: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  /** Only the verified pre-existing durable plan operation may preserve legacy creation. Never model input. */
  legacyPlanCreationReplay?: true
  /** Durable or approved saves execute against their already resolved target. */
  writeBatches?: import('../write-batch-progress.js').WriteBatches
  planSaveTargetResolved?: true
  /** The author saw a new file in the approval request; never reuse a file concurrently created at that identity. */
  planSaveApprovedCreate?: true
  durablePlan?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor;
    expected: { id: string | null; hash: string | null; versionOnly?: true };
    observedParentHash?: string;
    saveRoute?: { id: string | null } | { code: string; message: string; id?: string | null } }
  durableRead?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableWeb?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableAttachment?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableVision?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableCover?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableDossier?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableExport?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  /** Only the original owned dossier service may include its search fee. */
  includedDossierSearch?: { parentOperationId: string; parentInputHash: string; ordinal: number }
  durableCreative?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  /** Server closure for the original web operation. Runs inside the cache or
   * dispatch transaction, never supplied by the model or inherited by a child. */
  webAdmission?: <T>(tx: import('@prisma/client').Prisma.TransactionClient, work: () => Promise<T>) => Promise<T>
  /** DB-only source/window projection; atomically saved with the parent receipt. */
  webProjection?: (work: (ctx: ToolContext) => Promise<ToolResult>) => Promise<ToolResult>
  durableImport?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableTask?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableConfiguration?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableMemory?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  // Already-fenced memory write evidence, supplied only by the durable adapter.
  durableMemoryEvidence?: { observedSourceRevision?: number; recoverSectionTarget: boolean }
  durableMetadata?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableChangeSet?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableCompiler?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor;
    baseline: { id: string; hash: string } | null }
  durableCreate?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor }
  durableStructure?: { lease: RunLeaseToken; operationKey: string; cursor: import('../runtime-tool-cursor.js').ToolExecutionCursor; expectedHash: string }
  /** Executor-owned registered review dispatch; never accepted from model arguments. */
  registeredReview?: (name: 'continuity_validate' | 'quality_analyze', args: { compilationId: string }, options?: { readOnly?: boolean }) => Promise<ToolResult>
  /** Internal DB-only tool adapter; never accepted from tool arguments. */
  transaction?: import('@prisma/client').Prisma.TransactionClient
  /** Publish the verified question only once its author mailbox is ready. */
  publishQuestion?: () => void
  /** 当前工具调用的 callId：供 ask_user 等需要挂起等待前端回应的工具使用 */
  callId: string
  /** 当前轮 assistant 消息 id：子 Agent 等需要发进度事件的工具用它锚定直播位置 */
  messageId?: string
  mode: AgentExecutionMode
  creativeFreedom: CreativeFreedom
  qualityMode: StoryCompilerMode
  /** 执行器解析的会话沙箱（冻结于 run 启动，绝不来自模型输入）；只读沙箱不允许工具内隐式改写正文。 */
  sandboxMode?: 'read_only' | 'workspace' | 'full_access'
  /** 主 run 解析好的模型运行时：子 Agent 跟随主 run 的模型与额度计费（未注入时工具自行回退） */
  modelRuntime?: Awaited<ReturnType<typeof getModelTierRuntime>>
  modelAssignments?: import('../../../../shared/contracts/agent-model-assignments.js').FrozenModelAssignments
  applyModelAssignments?: (value: import('../../../../shared/contracts/agent-model-assignments.js').FrozenModelAssignments) => void
  /** Durable admission's frozen model identity for auxiliary adapters. */
  modelSelection?: { customModelRevision?: number; tokenPrice?: import('../../billing/token-price.js').TokenPrice; modelConfigId?: string; modelConfigRevision?: number; physicalRouteId?: string; weightedRoute?: import('../../../../shared/contracts/model-weighted-routes.js').WeightedRouteSelection; tier: CreditModelTier; customModelId: string | null; reasoningEffort: ModelReasoningEffort;
    provider: string; modelName: string | null; routeRevision: string }
  /** 工具内部可发进度事件（进入统一事件总线） */
  emit: (event: AgentStreamEventBody) => void
  signal: AbortSignal
}

export type ToolResult = {
  styleCandidate?: import('../style-selection.js').StyleCandidate
  /** Trusted return-only terminal reply; never interpreted from output text. */
  terminalResponse?: import('../task-response.js').TaskResponse
  /** True only when the wait for an authenticated author answer expired. */
  questionTimedOut?: true
  /** True only for an explicit cancellation submitted by the author. */
  questionCancelled?: true
  /** Actual normalized metadata saved together, for a durable setup recap. */
  novelSetupRecap?: import('../novel-initialization.js').NovelSetupRecap
  observedAttachment?: { url: string; contentHash: string; offset: number; end: number; totalChars: number }
  /** Original-root DB observation allowance; not model input or manuscript progress. */
  platformBudget?: { version: 1; requestHash: string; charged: boolean }
  /** Return-only server diagnostics; never canonical receipt data or authority. */
  resultSemantics?: import('./contract.js').AgentToolResultSemantics
  reviewDecisionFeedback?: import('../chapter-review-guard.js').ReviewDecisionFeedback
  /** First persisted prerequisite for a frozen writing target. Not a body or completion receipt. */
  workflowMilestone?: import('../semantic-progress.js').WritingWorkflowMilestone
  reviewProgress?: import('../semantic-progress.js').ChapterReviewProgressEvidence
  /** Server-observed body and returned range, never model-provided progress. */
  observedChapterRange?: import('../semantic-progress.js').ChapterReadEvidence
  /** Current chapter metadata associated with a reusable exact read. */
  chapterReadFingerprint?: string
  observedPlanPage?: { id: string; hash: string; start: number; end: number; total: number }
  /** Server-only successful create noop. Hashed/journaled with the observation;
   * it cannot certify authored content or replace an earlier write receipt. */
  chapterCreateReuse?: { version: 1; userId: string; novelId: string; chapterId: string; revision: number }
  savedMemoryId?: string
  observedMemories?: Array<{ kind: 'memory'; id: string; hash: string }>
  /** Server-confirmed current tool names for a device tool-window request. */
  deviceRequestedTools?: string[]
  observedOutputPage?: { operationId: string; resultHash: string; offset: number; end: number; totalChars: number }
  /** Internal affected IDs for transactional revision/memory bookkeeping. */
  affectedChapterIds?: string[]
  observedStructure?: { kind: 'structure'; id: string; hash: string }
  /** Server-produced validation evidence; completion checks must match current stateHash. */
  validationEvidence?: { code: 'STRUCTURE_VALIDATED'; passed: boolean; novelId: string; stateHash: string; issues: string[] }
  /** Internal observed revision used by durable write admission; not model authority. */
  observedState?: { kind: 'chapter'; id: string; revision: number } | { kind: 'plan'; id: string; hash: string; versionOnly?: true } | { kind: 'volume'; id: string; revision: number } | { kind: 'novel'; id: string; hash: string } | { kind: 'charter'; id: string; hash: string } | { kind: 'changeset'; id: string; hash: string }
  /** Explicit observed failure; never infer success just because execute resolved. */
  /** A report was received and persisted even if its subsequent local repair failed. */
  reviewOutcome?: import('../../../../shared/review-lifecycle.js').ReviewOutcome
  reviewCompleted?: boolean
  /** Request ended, but no valid report is certified. */
  reviewRequestFinished?: import('../../../../shared/contracts/index.js').AgentReviewRequestReceipt
  outcome?: 'failed'
  /** Bounded diagnostic code, never a copy of private tool arguments. */
  failureCode?: string
  /** 回填给模型的观察结果：简洁、面向下一步决策 */
  output: string
  /** Server-verified required artifact, never a model/report claim. */
  requiredResult?: { targetId: string; contentHash: string }
  /** Trusted committed artifact/configuration transition; never an audit revision alone. */
  semanticTransition?: { targetId: string; beforeHash: string; afterHash: string }
  /** 给前端渲染的结构化数据（diff、封面图、计划等） */
  display?: AgentToolDisplayPayload
  /** 写操作自动记录的回滚快照 */
  snapshot?: AgentRollbackSnapshot
  /** 人类可读的一行执行摘要（工具卡片展示） */
  summary?: string
  /** 附属分部：子 Agent 内嵌执行产生的内部工具调用卡片，随父消息一并落库与直播 */
  extraParts?: import('../../../../shared/contracts/index.js').AgentMessagePart[]
}

export type AgentTool<Args = unknown> = {
  name: string
  /** Registry-derived read-only contract. Not authorization or a receipt. */
  contract?: import('./contract.js').AgentToolContract
  /** 工具卡片显示的中文名 */
  title: string
  /** 给模型看的自然语言说明（替代穷举规则 prompt） */
  description: string
  /** zod schema：校验模型参数 + 自动转 JSON Schema 给 LLM */
  parameters: ZodType<Args>
  /** Server-only fresh research presentation; legacy tools retain their schema. */
  researchNavigation?: { parameters: ZodType; description: string }
  permission: Record<AgentExecutionMode, AgentWorkspaceToolPermission>
  /** 只读工具跳过审批与快照 */
  readOnly: boolean
  /** 高危操作不提供"总是允许"（发布/删除/下架） */
  dangerous?: boolean
  /** 即使 AGENT_AUTO_APPROVE=true 也必须逐次确认；仅用于新增的跨文档事务等不可静默执行动作。 */
  alwaysConfirm?: boolean
  /** 校验前参数兜底修复：把模型小概率毛病（null 当未传、参数嵌套、别名键、超长标题等）
   * 修成 schema 可接受形态，返回修复后的参数对象；不改变合法参数的语义 */
  coerceArgs?: (raw: unknown, readbackEnabled?: boolean) => unknown
  execute: (ctx: ToolContext, args: Args) => Promise<ToolResult>
}

/** 便捷构造器：保留 Args 推断 */
export function defineTool<Args>(tool: AgentTool<Args>): AgentTool<Args> {
  return tool
}
