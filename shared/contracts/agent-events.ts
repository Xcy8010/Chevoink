import type { AgentAttachmentMeta } from './agent-attachments.js'
import type { AgentExecutionMode, EntityId } from './models.js'
import type { PlanLinkFields } from './novel-plans.js'
import type { ProjectSearchMatch } from './search-contracts.js'
import type { StoryMemoryCard } from './memory-contracts.js'
import type { ReviewOutcome } from '../review-lifecycle.js'

/** Server proof that a review request returned, even if its local report write failed.
 * contentHash is SHA-256 of the raw UTF-8 chapter text. Historical continuity
 * receipts may use the exact saved runtimeJson({content}) envelope instead.
 * This is not an assessment, manuscript progress or a chapter completion receipt. */
export type AgentReviewRequestReceipt = { version: 1; chapterId: string; revision: number; contentHash: string; usageIds?: string[] }
export type AgentReviewFailureReconciliation = {
  status: 'terminal_failed_billing_known'
  sourceRunId: string
  sourceResultId: string
  sourceReportId: string | null
  usageIds: string[]
  admissionId: string
  currentRevision: number
  currentContentHash: string
}

/** Retirement releases an interrupted check without creating a report or changing usage. */
export type AgentCancelledReviewRetirement = Omit<AgentReviewFailureReconciliation, 'status'> & {
  sourceStopEventId: string
  sourceCallId: string
} & ({ status: 'cancelled_review' | 'cancelled_review_billing_exempt'; usageOutcome: 'unknown_preserved' }
  | { status: 'cancelled_review_usage_recorded'; usageOutcome: 'known_preserved' })

/** A separately authorized current report satisfies an execution dependency.
 * The original request and its unknown bill remain intact. This is no retry key. */
export type AgentAuthorReviewReplacement = {
  status: 'author_replacement_review_complete'
  sourceRunId: string
  sourceCallId: string
  sourceResultId: string
  sourceReportId: string
  newCallId: string
  authorizationId: string
  authorizationEventId: string
  completionEventId: string
  newUsageIds: string[]
  originalUsageIds: string[]
  originalRequestOutcome: 'unknown_preserved'
  currentRevision: number
  currentContentHash: string
  qualityContextHash: string
}

/** An authenticated Continue permits fresh work, while its earlier request and
 * billing remain unknown. This author action is not a completed assessment. */
export type AgentAuthorContinuedReview = {
  status: 'author_continued_review'
  usageOutcome: 'unknown_preserved'
  sourceRunId: string
  sourceCallId: string
  sourceResultId: string
  sourceReportId: string | null
  usageIds: string[]
  admissionId: string
  admissionEventId: string
  taskId: string
  currentRevision: number
  currentContentHash: string
  currentContextHash: string
  recoveryKey: string
}

/** 当前逻辑任务的权威待办；空清单不回退到会话历史。 */
export interface AgentTodoSnapshot {
  runId: EntityId
  taskId: EntityId
  items: AgentTodoItem[]
}

/** 任务待办项：todo_write 工具全量维护，驱动 Agent 面板待办清单与循环防早停。 */
export interface AgentTodoItem {
  /** Stable within a task; optional only for historical receipts. */
  id?: string
  content: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
  reason?: string
}

/** 一次模型调用/一次 run 的 token 用量 */
export interface AgentTokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

/** 模型仍在生成写工具参数时的只读正文预览；只存在事件流，不提前落库。 */
export interface AgentToolDraft {
  kind: 'chapter' | 'plan'
  toolName: string
  targetId?: EntityId
  title?: string
  content: string
}

export type AgentChapterReview = {
  chapterId: EntityId
  title: string
  orderIndex: number
  revision: number
  status: 'complete' | 'incomplete' | 'stale'
  detail?: string
  findings?: Array<{
    id: EntityId
    label: string
    severity: 'error' | 'warning' | 'advisory'
    evidence: string
    explanation: string
    suggestion: string
    disposition?: 'repaired' | 'retained'
    related?: { chapterId: EntityId; title: string; evidence: string }
  }>
}

/** 工具结果中给前端渲染的结构化数据 */
export type AgentToolDisplayPayload =
  | {
      kind: 'chapterDiff'
      chapterId: EntityId
      chapterTitle: string
      before: string
      after: string
      appliedDirectly: boolean
      /** 工具写入成功后的章节版本；旧持久化事件可能缺省。 */
      revision?: number
    }
  | { kind: 'coverImages'; images: Array<{ id: EntityId; url: string }> }
  | {
      /** view_image 视觉旁路结果：被查看的图片（可展开、点击放大）+ 视觉模型描述 */
      kind: 'viewedImage'
      images: Array<{ id: string; url: string }>
      description: string
    }
  | { kind: 'markdown'; markdown: string }
  | { kind: 'readSources'; items: Array<{
      title: string
      preview?: string
      memoryType?: StoryMemoryCard['memoryType']
      target?: { kind: 'chapter' | 'plan'; id: EntityId }
      /** Null when the durable result can be delivered as an archive reference. Older receipts omit this field. */
      readingRange?: { start: number; end: number; contentHash: string } | null
    }> }
  | { kind: 'chapterRef'; chapterId: EntityId; title: string; wordCount: number; range?: { start: number; end: number }; revision?: number; archiveOnly?: true }
  | { kind: 'memoryCard'; memoryId: EntityId; memoryType: StoryMemoryCard['memoryType']; title: string }
  | { kind: 'sessionRename'; sessionId: EntityId; title: string }
  | { kind: 'plan'; summary: string; steps: Array<{ title: string; detail?: string }> }
  | { kind: 'planFile'; artifactId: EntityId; title: string; content: string; planLink?: Pick<PlanLinkFields, 'planKind' | 'target' | 'parentPlanId'> }
  | {
      kind: 'planDiff'
      planLink?: Pick<PlanLinkFields, 'planKind' | 'target' | 'parentPlanId'>
      artifactId: EntityId
      title: string
      beforeTitle: string
      before: string
      after: string
    }
  | { kind: 'planRename'; artifactId: EntityId; beforeTitle: string; title: string }
  | { kind: 'planDelete'; artifactId: EntityId; title: string }
  | {
      kind: 'question'
      question: string
      options: AgentQuestionOption[]
      /** 作者的回答：挂起期间为空，回答后随工具结果持久化 */
      answer?: string
      /** 超时或任务停止导致未获回答 */
      unanswered?: boolean
      questions?: AgentQuestionPrompt[]
      answers?: string[]
      cancelled?: true
      /** Answer transport and acceptance of a missing writing target are separate. */
      scopeResolution?: 'accepted' | 'needs_input'
    }
  | { kind: 'uiIntent'; intent: 'open_meta' | 'open_cover' }
  | {
      /** 一键导出完成：前端渲染下载卡片，downloadUrl 需带会话 cookie 拉取 zip */
      kind: 'exportReady'
      downloadUrl: string
      fileName: string
      detail: string
    }
  | { kind: 'todoList'; items: AgentTodoItem[] }
  | {
      /** 子 Agent 内嵌执行报告：subagent_run 工具卡片内嵌展示（无独立任务窗口） */
      kind: 'subagentReport'
      subagentRunId: EntityId
      subagentName: string
      role: string
      triggerCondition?: string
      status: 'running' | 'success' | 'failed' | 'denied'
      report: string
      steps: number
      durationMs?: number
      usage?: AgentTokenUsage
    }
  | {
      kind: 'storyCompiler'
      compilationId?: EntityId
      phase: 'charter' | 'prepare' | 'beat' | 'write' | 'check' | 'repair' | 'commit'
      title: string
      detail: string
      items: string[]
      errorCount?: number
      warningCount?: number
      chapterReview?: AgentChapterReview
    }
  | {
      kind: 'reviewBatch'
      reviewType: 'continuity' | 'quality' | 'custom'
      chapters: AgentChapterReview[]
    }
  | {
      kind: 'researchDossier'
      dossierId: EntityId
      title: string
      detail: string
      reused: boolean
      sourceCount: number
      items: string[]
    }
  | {
      kind: 'firstThreePrototype'
      prototypeId: EntityId
      title: string
      detail: string
      items: string[]
    }
  | {
      kind: 'qualityReport'
      /** Exact server-applied prose, for workspace accounting only; never an author review proposal. */
      appliedBodyChange?: { version: 1; chapterId: EntityId; chapterTitle: string; before: string; after: string; sourceRevision: number; targetRevision: number }
      reportId: EntityId
      chapterId: EntityId
      chapterRevision: number
      status: 'analyzing' | 'needs_repair' | 'passed' | 'repaired' | 'stale' | 'failed'
      repairRound: number
      findings: Array<{
        id: EntityId
        signal: string
        label: string
        severity: 'advisory' | 'warning' | 'error'
        evidence: string
        explanation: string
        suggestion: string
        disposition: 'pending' | 'selected' | 'repaired'
        authorFeedback?: 'accepted' | 'rejected' | null
      }>
    }
  | {
      kind: 'changeSet'
      changeSetId: EntityId
      status: 'draft' | 'approved' | 'applying' | 'applied' | 'conflicted' | 'failed' | 'rolled_back'
      patchCount: number
      selectedCount: number
      patches: Array<{
        id: EntityId
        chapterId: EntityId
        field: string
        beforePreview: string
        afterPreview: string
        selected: boolean
      }>
    }
  | {
      kind: 'projectSearch'
      query: string
      total: number
      matches: Array<Pick<ProjectSearchMatch,
        'chapterId' | 'chapterTitle' | 'volumeTitle' | 'field' | 'offset' | 'length' | 'contextBefore' | 'match' | 'contextAfter'>>
    }
  | {
      kind: 'webSearch'
      query: string
      provider: string
      results: Array<{ title: string; url: string; snippet: string; source: string; publishedAt?: string; sourceId?: string; eligible?: false }>
    }
  | {
      /** 站内作品搜索：已上架他作 + 本人未公开作品（isOwn 标记），供 platform_novel_read 深读定位 */
      kind: 'platformNovelSearch'
      query: string
      results: Array<{
        id: string
        title: string
        authorName: string
        isOwn: boolean
        published: boolean
        wordCount: number
      }>
    }
  | {
      /** 站内作品查看：介绍/分类/标签/章节元信息（含本人未公开作品） */
      kind: 'platformNovel'
      title: string
      authorName: string
      isOwn: boolean
      published: boolean
      tags: string[]
      summary: string
      chapterCount: number
      wordCount: number
      chapterTitle?: string
    }
  | {
      /** 跨任务跨作品上下文读取：展示读到的任务卡片与对话片段，作者可核对 Agent 到底看了哪个任务 */
      kind: 'taskContext'
      /** list=任务候选列表；read=某个任务的上下文 */
      mode: 'list' | 'read'
      tasks: Array<{
        sessionId: EntityId
        title: string
        novelTitle: string
        lastActiveAt: string
        messageCount: number
        /** 该任务是否为其他任务的分支副本 */
        isBranch: boolean
      }>
      excerpts: Array<{ role: string; createdAt: string; text: string }>
    }
  | {
      /** 跨任务并行编排：派生/等待/投递任务窗口的结果卡片，作者可点进对应窗口核对产出 */
      kind: 'taskOrchestration'
      /** spawn=派生并行任务窗口；wait=等待窗口产出；send=向窗口投递提示词 */
      mode: 'spawn' | 'wait' | 'send'
      detail: string
      windows: Array<{
        sessionId: EntityId
        title: string
        /** running=执行中；succeeded/failed/cancelled=终态；awaiting=等作者处理；timeout=等待超时但仍在跑 */
        status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'awaiting' | 'timeout'
        /** 该窗口的交付摘要：等待完成后回填 */
        summary?: string
        /** 上下文继承方式：brief=只给简报提示词；transcript=当前任务的分支副本 */
        inherit?: 'brief' | 'transcript'
      }>
    }

/** 工具调用的回滚快照（写操作自动记录） */
export interface AgentRollbackSnapshot {
  target: 'chapter' | 'novel'
  targetId: EntityId
  field: string
  previousValue: string | null
}

/** 回退影响的章节引用：已发布章节优先展示读者可见的发布标题 */
export interface AgentRollbackChapterRef {
  chapterId: EntityId
  title: string
}

/** 回退影响预览：确认弹窗在回退前向作者展示将删除/还原/保留的内容 */
export interface AgentRollbackImpactPreview {
  /** 将被删除的未发布新建章节 */
  removedChapters: AgentRollbackChapterRef[]
  /** 将被还原为历史正文/标题的未发布章节 */
  restoredChapters: AgentRollbackChapterRef[]
  /** 已发布章节：标题与正文不随回退改动，保留现状 */
  protectedChapters: AgentRollbackChapterRef[]
  /** 将被还原的作品信息字段（title/summary/coverPrompt/coverAssetId/status） */
  novelFields: string[]
  /** 将被删除的对话轮数 */
  removedRunCount: number
  /** 随对话一并删除的项目记忆条数 */
  removedMemoryCount: number
  /** 随对话一并删除的产物数量 */
  removedArtifactCount: number
}

/** 回退执行结果：删除的对话轮数 + 受保护的已发布章节清单（前端据此提示「已保留」） */
export interface AgentRollbackResult {
  rolledBack: true
  removedRunCount: number
  protectedChapters: AgentRollbackChapterRef[]
}

export interface AgentRunAgentSummary {
  type: string
  title: string
  model: string
}

export interface AgentArtifactRef {
  id: EntityId
  artifactType: string
  title: string
}

/**
 * 结构化 SSE 事件协议（前后端唯一契约）。
 * live 与 replay 同源：全部事件按 seq 持久化，重连用 Last-Event-ID 续传。
 */
export interface LegacyContinuationRetirement {
  status: 'legacy_continuation_retired'
  usageOutcome: 'preserved'
  sourceRunId: string
  sourceTaskId: string
  wrapperRunId: string
  wrapperTaskId: string
  manuscriptRevision: number
  terminalEventId: string
  calls: { callId: string; toolName: string; resultEventId: string; pendingReview: unknown }[]
  usageIds: string[]
}

export type AgentStreamEventBody =
  | { type: 'goal.snapshot'; snapshot: import('./agent-goal.js').AgentGoalSnapshot }
  | { type: 'run.started'; agent: AgentRunAgentSummary; mode: AgentExecutionMode; title: string;
      authorContinue?: { eventId: string; afterSeq: number; legacyContinuationRetirements?: LegacyContinuationRetirement[] } }
  | {
      type: 'skill.route'
      phase: string
      candidates: Array<{ id: string; name: string; version: string }>
      selected: Array<{ id: string; name: string; version: string }>
      reasonCodes: string[]
      confidence: number
      estimatedTokens: number
      skippedReason?: string
    }
  | { type: 'message.start'; messageId: string; role: 'assistant' }
  | { type: 'run.configuration'; modelTier: import('./credits.js').CreditModelTier; customModelId: string | null;
      reasoningEffort: import('./credits.js').ModelReasoningEffort; creativeFreedom: CreativeFreedom; modelSelectionExplicit: boolean }
  | { type: 'execution.progress'; revision: number; stage: 'model' | 'tool' | 'checkpoint' | 'finalizing' }
  | ({ type: 'context.usage' } & import('./context-compaction-contracts.js').ContextUsage)
  | { type: 'activity.title'; messageId: string; title: string }
  | { type: 'context.compaction'; messageId: string; state: 'running' | 'completed' }
  | { type: 'review.reconciled'; callId: string; chapterId: string; revision: number;
      compilationId: string | null; receipt: AgentReviewFailureReconciliation | AgentCancelledReviewRetirement | AgentAuthorReviewReplacement | AgentAuthorContinuedReview }
  | { type: 'text.delta'; messageId: string; delta: string }
  | { type: 'text.final'; messageId: string; text: string; asReasoning: boolean; afterTools?: true; replyOnly?: true }
  | { type: 'reasoning.delta'; messageId: string; delta: string; activity?: true }
  | {
      type: 'tool.call'
      messageId: string
      callId: string
      toolName: string
      title: string
      args: unknown
      /** 该调用是否未经用户挂起审批即自动批准（AGENT_AUTO_APPROVE 或白名单短路时为 true）；旧事件无此字段 */
      autoApproved?: boolean
      /** Server-issued waiting location; never a tool approval or model argument. */
      importWaiting?: { url: string; expiresAt: string }
      /** 非 undefined 表示这是子 Agent 内嵌执行内部的工具调用，值为所属 subagent_run 调用的 callId */
      subagentCallId?: string
    }
  | {
      /** 子 Agent 内嵌执行进度：实时展示当前步骤（模型正在做什么） */
      type: 'subagent.progress'
      messageId: string
      /** 所属 subagent_run 调用的 callId */
      callId: string
      step: number
      message: string
    }
  | {
      /** 跨任务编排新增了运行中的任务窗口（task_spawn 派生 / task_send 投递）：
       *  前端据此把窗口登记进侧栏并标记运行中，不用等 10s 轮询 */
      type: 'task.spawned'
      messageId: string
      /** 所属编排工具调用的 callId */
      callId: string
      sessions: Array<{
        sessionId: EntityId
        runId: EntityId
        novelId: EntityId
        title: string
        /** 上下文继承方式；task_send 投递到已有窗口时为空 */
        inherit?: 'brief' | 'transcript'
      }>
    }
  | {
      /** 工具参数流式生成中的进度：模型仍在产出参数（如章节正文），argsChars 为已生成的参数字符数 */
      type: 'tool.delta'
      messageId: string
      callId: string
      argsChars: number
      /** 参数准备预告，不代表已通过执行授权；每次增量携带以支持重连。 */
      toolName?: string
      title?: string
      /** chapter/plan 长文本参数的增量预览，前端据此逐字显示并锁定编辑器。 */
      draft?: AgentToolDraft
      /** Cursorless SSE snapshot for the viewer only, never journaled or executed. */
      previewOnly?: 'live' | 'restored'
      /** Public introduction already available before the first draft delta. */
      preface?: string
    }
  | {
      /** 参数生成已结束；撤下本批预告，只有正式 tool.call 才代表实际执行。 */
      type: 'tool.preparation.end'
      messageId: string
      callIds: string[]
    }
  | {
      /** Server proposal arbitration; no handler, provider request or effect occurred. */
      type: 'tool.deferred'
      messageId: string
      callId: string
      toolName: string
      reason: string
      execution: 'not_dispatched'
    }
  | {
      type: 'tool.result'
      messageId: string
      callId: string
      toolName: string
      ok: boolean
      summary: string
      failureCode?: string
      argumentRejected?: true
      reviewOutcome?: ReviewOutcome
      reviewRequestFinished?: AgentReviewRequestReceipt
      /** Actual chapter/version observed by a review, for activity presentation. */
      reviewedChapter?: { chapterId: string; revision: number }
      /** A successful chapter_create produced a new chapter, as opposed to reusing one. */
      chapterCreated?: true
      invalidFields?: string[]
      display?: AgentToolDisplayPayload
      durationMs: number
      /** 非 undefined 表示这是子 Agent 内嵌执行内部的工具调用，值为所属 subagent_run 调用的 callId */
      subagentCallId?: string
    }
  | {
      type: 'permission.ask'
      approvalId?: string
      callId: string
      toolName: string
      title: string
      args: unknown
      /** 高危操作（发布/删除/下架）不允许"总是允许" */
      allowAlways: boolean
      taskApproved?: true
      authorApplied?: true
      expiresAt: string
    }
  | { type: 'permission.resolved'; callId: string; approved: boolean; approvalId?: string }
  | { type: 'step.finish'; turn: number; usage: AgentTokenUsage }
  | { type: 'run.paused'; reason: 'user_stop' | 'approval_timeout' | 'model_stalled' | 'server_timeout' | 'save_conflict' | 'model_configuration_changed' | 'custom_model_not_found' | 'child_incomplete' | 'operation_pending' | 'needs_input' | 'review_receipt_pending' | 'review_retry_decision' | 'connection_lost' | 'provider_routes_exhausted' | 'provider_auth_error' | 'provider_service_unavailable' | 'model_receipt_pending' }
  | { type: 'run.question_wait'; waiting: boolean }
  | {
      type: 'run.finished'
      /** Only an authenticated atomic deletion receipt may set this field. */
      deletedNovelId?: string
      outcome?: import('./models.js').AgentRunOutcome
      authorEnded?: { fulfilled: boolean; todoItems?: AgentTodoItem[] }
      status: 'succeeded' | 'failed' | 'cancelled'
      usage: AgentTokenUsage
      artifacts: AgentArtifactRef[]
      outputSummary: string
      nextPrompt?: string
    }
  | { type: 'error'; code: string; message: string; recoverable: boolean }

export type AgentStreamEvent = {
  seq: number
  runId: EntityId
  ts: string
  /** Read-side timing from the running attempt, independent of replayed event timestamps. */
  durableTiming?: AgentRunTiming | null
} & AgentStreamEventBody

export type AgentNextPrompt = { runId: EntityId; text: string }
export type AgentHistoryNextPrompt = { nextPrompt?: AgentNextPrompt; pendingNextPromptRunId?: EntityId }

/** 消息分部：AgentMessage.parts 的元素结构，前端按 type 分发渲染 */
export type AgentMessagePart =
  | { type: 'text'; text: string; afterTools?: true }
  | { type: 'activity-title'; title: string }
  | { type: 'context-compaction'; state: 'running' | 'completed'; historyDigest?: {
    version: 1; sourceIds: string[]; sourceHash: string; notes: Array<{ source: number; quote: string }>
  } }
  | { type: 'reasoning'; text: string; durationMs?: number; activity?: true }
  | {
      type: 'tool-call'
      callId: string
      toolName: string
      title: string
      args: unknown
      status: 'running' | 'success' | 'failed' | 'denied'
      summary?: string
      /** Server proof of rejection before the tool execute function was entered. */
      preExecutionFailure?: true
      argumentRejected?: true
      reviewOutcome?: ReviewOutcome
      reviewedChapter?: { chapterId: string; revision: number }
      importWaiting?: { url: string; expiresAt: string }
      /** Read-only replay comparison, using a receipt ID in place of redacted arguments. */
      activityRetryId?: string
      display?: AgentToolDisplayPayload
      durationMs?: number
      /** 写入结果已经过作者审查并明确采纳；普通执行成功只表示“已完成”。 */
      accepted?: boolean
      /** 参数流式生成进度（已生成的参数字符数），仅 running 态有意义 */
      progressChars?: number
      /** 仅客户端瞬态：参数尚在生成，未正式执行或保存。 */
      preparing?: boolean
      /** 写操作的回滚快照：仅服务端持久化使用，消息列表接口返回前会剥离 */
      snapshot?: AgentRollbackSnapshot
      /** 非 undefined 表示该工具调用属于某个子 Agent 内嵌执行，值为所属 subagent_run 调用的 callId */
      subagentCallId?: string
      /** 子 Agent 内嵌执行实时进度（仅 subagent_run 容器卡片持有，来自 subagent.progress 事件） */
      subagentProgress?: { step: number; message: string }
    }
  | {
      /** 用户消息附件（图片/文件）：additive union，旧消息不含该成员时所有分发点安全跳过 */
      type: 'attachment'
      kind: 'image' | 'file'
      name: string
      url: string
      size?: number
    }

/** Read-only display projection; not execution control or billing authority. */
export type AgentRunTiming = {
  /** A durable task can retain message identities across several runs. */
  scopeId?: string
  sourceRunId?: string
  /** Read-only placement of a queued attempt that has never started. */
  awaitingExecution?: 'device' | 'server'
  /** Actual successful completion of this execution scope, including resume. */
  completedAt?: string | null
  elapsedMs: number | null
  activeSince: string | null
  status: 'running' | 'waiting' | 'paused' | 'finished' | 'unknown'
  lastSeq: number
}

/** Public model identity captured at admission. Provider routes stay private. */
export type AuthorRequestModel = {
  modelTier: import('./credits.js').CreditModelTier
  customModelId?: string
  picked?: true
}

export interface AgentUIMessage {
  /** Display only. Never accepted as request data or used to repeat an action. */
  contextLabels?: { kind: import('./context-refs.js').ContextRef['kind']; offset: number; name: string }[]
  /** Display name at an authenticated companion handoff. No execution authority. */
  inkSender?: string
  requestModel?: AuthorRequestModel
  /** Comparison across the oldest visible turn of a paginated transcript. */
  previousRequestModel?: AuthorRequestModel
  liveInput?: true
  /** Optional client display correlation; never an operation or authorization identity. */
  clientRequestId?: string
  id: string
  runId: EntityId
  role: 'user' | 'assistant'
  parts: AgentMessagePart[]
  createdAt: string
  /** Actual successful run completion; absent while running or on legacy data. */
  completedAt?: string | null
  runTiming?: AgentRunTiming
  /** Persisted goal execution ownership; null denotes an ordinary run. */
  goalId?: EntityId | null
  /** A system-authored goal continuation prompt, including legacy goal_auto input. */
  goalContinuation?: boolean
}

/** POST /api/agent/runs 新链路入参（模型自主决策，不再需要 task 类型） */
export interface StartAgentLoopRunRequest {
  /** Fresh main-Agent interpretation; historical tasks retain their contract. */
  agentWritingProtocol?: 1
  agentQuestionProtocol?: 1 | 2
  /** Request one optional composer suggestion in the existing model reply. */
  predictNextPrompt?: true
  /** Allow one model request if this successful author turn omits its suggestion. */
  supplementNextPrompt?: true
  /** UUID for matching this author message to local delivery UI, without idempotency semantics for fresh tasks. */
  clientRequestId?: string
  /** Explicit paused-task target for a new author message, not a fresh task. */
  resumeRunId?: EntityId
  resumeModel?: { modelTier?: import('./credits.js').CreditModelTier; customModelId?: string | null; customModelRevision?: number; reasoningEffort?: import('./credits.js').ModelReasoningEffort; creditRecoveryOnly?: true }
  contextRefs?: import('./context-refs.js').ContextRef[]
  publicWebQuestion?: string
  taskApprovalTools?: string[]
  sessionId: EntityId
  novelId: EntityId
  chapterId?: EntityId | null
  mode: AgentExecutionMode
  prompt: string
  selection?: {
    text: string
    start?: number
    end?: number
  } | null
  /** 本轮附带附件元数据（先经 POST /api/agent/attachments 落盘，run 只带元数据） */
  attachments?: AgentAttachmentMeta[]
  creativeFreedom?: CreativeFreedom
  qualityMode?: import('./story-compiler-contracts.js').StoryCompilerMode
  /** 内置模型档位；用户侧永不接触真实供应商 model id。 */
  modelTier?: import('./credits.js').CreditModelTier
  clientTimeZone?: string
  modelSelectionExplicit?: true
  /** Display intent only. Automatic fallback and inherited choices omit it. */
  composerModelPicked?: true
  /** 自定义模型配置 id；仅 modelTier=custom 时生效，后端校验归属。 */
  customModelId?: EntityId
  /** 用户为当前模型选择的推理强度；后端按该模型允许档位校验，不信任客户端。 */
  reasoningEffort?: import('./credits.js').ModelReasoningEffort
  /** 作者在输入框里手动指定本轮要用的技能 id；后端只接受当前作品已启用的技能。 */
  pinnedSkillIds?: EntityId[]
  /** 本轮指定的已启用子 Agent；不绕过权限或审批。 */
  pinnedSubagentId?: EntityId
  /** 服务端子 Agent 调度使用；普通创作请求保持 orchestrator。 */
  agentProfile?: 'orchestrator' | 'research' | 'continuity' | 'quality' | 'lore'
  /** 单次子任务硬预算；服务端还会与全局预算取较小值。 */
  tokenBudget?: number
  /** Server-frozen preferences; never accepted from the public request schema. */
  modelAssignments?: import('./agent-model-assignments.js').FrozenModelAssignments
}

export type CreativeFreedom = 'stable' | 'balanced' | 'bold'

export interface AgentReviewReceiptWait {
  kind: 'waiting_for_original_receipt'
  checks: Array<'quality' | 'continuity'>
  message: string
}

export interface StartAgentLoopRunResponse {
  sessionTitle?: string
  requestModel?: AuthorRequestModel
  executionLocation?: 'device' | 'cloud'
  connectionStopToken?: string
  /** Losing this observer cannot stop the admitted execution. */
  observerIndependent?: true
  runId: EntityId
  sessionId: EntityId
  /** 服务端确认本轮是否由目标执行；普通运行明确返回 null。 */
  runGoalId: EntityId | null
  status: string
  streamUrl: string
  /** Persisted journal cursor immediately before this continuation was admitted. */
  eventStartSeq?: number
  /** This submission resumed an existing task rather than creating a new task. */
  resumed?: true
  messageId?: EntityId
  messageCreatedAt?: string
}

export interface ResolveAgentApprovalRequest {
  /** Durable requests bind an immutable approval card, not just a reused call ID. */
  approvalId?: string
  callId: string
  approved: boolean
  alwaysAllow?: boolean
}

/** POST /api/agent/runs/:runId/questions：回答 ask_user 工具的挂起提问 */
export type AgentQuestionOption = {
  label: string
  detail?: string
  coverAssetId?: string
}

export function formatAgentQuestionOption(option: AgentQuestionOption): string {
  return (option.detail ? `${option.label}（${option.detail}）` : option.label).trim()
}

export type AgentQuestionPrompt = {
  question: string
  options: AgentQuestionOption[]
}

export type AgentQuestionDecision = { answer: string } | { answers: string[] } | { cancelled: true }

export type PendingAgentQuestion = AgentQuestionPrompt & {
  requestId: string
  callId: string
  runId: string
  state: 'waiting' | 'stopped' | 'completed'
  purpose?: 'novel_direction'
  questions?: AgentQuestionPrompt[]
}

export type ResolveAgentQuestionResponse = { resolved: boolean; runId?: string; messageId?: string; observerIndependent?: true }

export type ResolveAgentQuestionRequest = {
  requestId?: string
  callId: string
} & AgentQuestionDecision
