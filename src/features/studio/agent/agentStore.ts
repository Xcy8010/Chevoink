import { pauseExplanation, type AgentInterruption } from '../../../../shared/agent-interruption'
import { publicAgentProgressEvent } from '../../../../shared/agent-progress.js'
import { create } from 'zustand'
import { appendAgentFinalTextAfterTools, createAgentAuthorTextStream, projectAgentAuthorParts, projectAgentAuthorText, projectAgentToolSummary } from '../../../../shared/agent-author-view.js'
import { normalizeAgentFinalText, prependAgentActivityTitle } from '../../../../shared/agent-activity-title.js'
import { getAgentToolPresentation } from '../../../../shared/agent-tool-presentation.js'
import { advanceRunTiming, settleRunTiming, timestamp } from '../../../../shared/agent-timing.js'
import { qualityAppliedBodyChange } from '../../../../shared/agent-applied-body-change.js'
import { agentQuestionPromptsSchema } from '../../../../shared/contracts/schemas.js'
import { useOutgoingMessages } from './outgoing-messages'
import type { QuoteSourceSpan } from '../types'
import { normalizeComposerReference, normalizeComposerReferences } from './composer-content'

import type {
  AgentAttachmentMeta,
  AgentRunOutcome,
  AgentGoalSnapshot,
  AgentMessagePart,
  AgentNextPrompt,
  AgentQuestionPrompt,
  AgentSessionRunStatus,
  AgentStreamEvent,
  AgentTodoItem,
  AgentTodoSnapshot,
  AgentTokenUsage,
  AgentToolDisplayPayload,
  AgentToolDraft,
  AgentUIMessage,
} from '../../../../shared/contracts/index.js'

/**
 * Agent Loop 前端状态（plan/13 §5）：
 * - messages 由 SSE 事件流实时构建（parts 结构），历史用 /sessions/:id/messages 恢复
 * - lastSeq 用于断线重连（Last-Event-ID）
 */

// Private, run-scoped pending prose never enters author messages or caches.
// A hydrated message remains visible while its stream replays. Only a real
// replayed start switches subsequent deltas from append to cumulative replacement.
type MessageReplay = { journalThrough?: number; started: boolean; text: string; reasoning: string; afterCallId: string | null; reasoningSlot: number; lastPart: 'text' | 'reasoning' | 'tool' | null; seenCalls: Set<string> }
const restoredMessageReplay = new Map<string, MessageReplay>()
const authorTextStreams = new Map<string, ReturnType<typeof createAgentAuthorTextStream>>()

export type AgentRunPhase =
  | 'idle'
  | 'starting'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_input'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type PendingApproval = {
  approvalId?: string
  callId: string
  toolName: string
  title: string
  args: unknown
  allowAlways: boolean
  expiresAt: string
}

/** 任务窗口侧栏状态信号：done=任务完成（绿）、attention=待作者确认（黄）、failed=异常中止（红）。
 * 仅记录本页面会话内实时收到的事件；切走窗口后的运行/挂起状态由服务端 run-status 轮询兑底。 */
export type SessionSignalKind = 'done' | 'attention' | 'failed'
export type SessionSignal = { runId: string; kind: SessionSignalKind; at: number }
export type AgentAuthorEnded = { fulfilled: boolean; todoItems?: AgentTodoItem[] }

/** ask_user 工具挂起中的提问，驱动专门的提问卡片 UI */
export type PendingQuestion = AgentQuestionPrompt & {
  requestId?: string
  callId: string
  questions?: AgentQuestionPrompt[]
  longWait?: true
}

/** 从 ask_user 的 tool.call args 中防御性解析提问内容 */
function parseQuestionArgs(callId: string, args: unknown): PendingQuestion | null {
  if (!args || typeof args !== 'object') {
    return null
  }
  const payload = args as { question?: unknown; options?: unknown; requestId?: unknown; questions?: unknown; longWait?: unknown }
  const request = { callId, ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {}),
    ...(payload.longWait === true ? { longWait: true as const } : {}) }
  if (payload.questions !== undefined) {
    const parsed = agentQuestionPromptsSchema.safeParse(payload.questions)
    if (!parsed.success) return null
    return { ...request, ...parsed.data[0], questions: parsed.data }
  }
  if (typeof payload.question !== 'string' || !payload.question.trim()) {
    return null
  }
  const options = Array.isArray(payload.options)
    ? payload.options
        .filter((option): option is { label: string; detail?: unknown; coverAssetId?: unknown } =>
          Boolean(option && typeof option === 'object' && typeof (option as { label?: unknown }).label === 'string'),
        )
        .map((option) => ({
          label: option.label,
          detail: typeof option.detail === 'string' ? option.detail : undefined,
          ...(typeof option.coverAssetId === 'string' ? { coverAssetId: option.coverAssetId } : {}),
        }))
    : []
  return { ...request, question: payload.question, options }
}

/** 本次 run 对工作区（章节/作品）的写入活动，驱动变更条 UI 与动效 */
export type WorkspaceActivity = {
  callId: string
  /** The owning assistant message identifies a call across resumed runs. */
  messageId?: string
  toolName: string
  label: string
  chapterId: string | null
  deltaChars: number | null
  display?: AgentToolDisplayPayload
  before?: string
  after?: string
  summary?: string
  status: 'running' | 'done' | 'failed'
  accepted?: boolean
}

/** 记忆工具卡点击请求：记忆中心打开对应卡片集并定位闪一下该卡片 */
export type MemorySpotlightRequest = {
  nonce: number
  memoryType: string
  title: string
  memoryId?: string
  scope?: { owner: string; novelId: string; sessionId: string | null }
}

export function memorySpotlightMatches(request: MemorySpotlightRequest, owner: string | undefined, novelId: string, sessionId?: string | null) {
  const scope = request.scope
  return !scope || scope.owner === owner && scope.novelId === novelId && scope.sessionId === (sessionId ?? null)
}

export type ToolNavigationRequest = {
  nonce: number
  toolName: string
  args: unknown
  display?: AgentToolDisplayPayload
}

/** 从章节/计划查看器或记忆卡片选入输入框的结构化引用；正文独立保存，避免删除引用时污染草稿换行。 */
export type ComposerReference = {
  id: string
  context?: import('../../../../shared/contracts/context-refs').ContextRefOption
  /** 查看器选文在附件栏显示，不参与可编辑文字的光标定位。 */
  excerpt?: boolean
  /** Persisted legacy drafts only: hydrate as a quote, not a new execution grant. */
  editRange?: { chapterId: string; start: number; end: number }
  source?: { id: string; spans?: QuoteSourceSpan[] }
  /** Editing the chip changes the cited copy, not the original source position. */
  excerptEdited?: boolean
  kind: 'chapter' | 'catalog' | 'plan' | 'memory' | 'agent'
  name: string
  startLine: number
  endLine: number
  text: string
  /** 在纯文本草稿中的插入位置；用于 Work/IDE 切换后恢复行内引用位置。 */
  offset: number
}

/** 本轮服务端技能路由结果的可视化投影：作者需要看见 Agent 到底用了哪些技能。 */
export type AgentSkillRouteState = {
  runId: string
  phase: string
  selected: Array<{ id: string; name: string }>
  /** 本轮含 MANUAL_PIN 时说明是作者手动指定而不是自动召回。 */
  reasonCodes: string[]
}

/** 会对工作区（章节树/正文/作品信息）产生写入的工具集合 */
export const WORKSPACE_WRITE_TOOLS = new Set([
  'chapter_create',
  'chapter_write',
  'chapter_append',
  'chapter_edit_range',
  'chapter_rename',
  'chapter_move',
  'chapter_move_to_volume',
  'chapter_split',
  'chapter_merge',
  'volume_create',
  'volume_update',
  'volume_move',
  'volume_delete',
  'changeset_apply',
  'changeset_rollback',
  'plan_save',
  'plan_rename',
  'plan_delete',
  'directive_save',
  'directive_supersede',
  'memory_save',
  'memory_relation_save',
  'memory_event_save',
  'novel_create',
  'novel_rename',
  'novel_update_meta',
  'cover_prompt_set',
  'cover_apply',
  'novel_publish',
  'novel_archive',
  'novel_delete',
])

export function isPlanFolderWriteTool(toolName: string) {
  return toolName === 'plan_save' || toolName === 'plan_rename' || toolName === 'plan_delete'
}

const WRITE_TOOL_LABELS: Record<string, string> = {
  chapter_create: '新建章节',
  chapter_write: '写入正文',
  chapter_append: '追加正文',
  chapter_edit_range: '改写片段',
  chapter_rename: '重命名章节',
  chapter_move: '移动章节',
  chapter_move_to_volume: '章节移入卷',
  chapter_split: '拆分章节',
  chapter_merge: '合并章节',
  volume_create: '新建卷',
  volume_update: '更新卷',
  volume_move: '移动卷',
  volume_delete: '删除卷',
  changeset_apply: '应用全书变更',
  changeset_rollback: '回滚全书变更',
  plan_save: '保存计划',
  plan_rename: '重命名计划',
  plan_delete: '删除计划',
  directive_save: '保存创作要求',
  directive_supersede: '更新创作要求',
  memory_save: '更新作品记忆',
  memory_relation_save: '更新人物关系',
  memory_event_save: '记录故事事件',
  novel_create: '创建作品',
  novel_rename: '重命名作品',
  novel_update_meta: '更新作品设置',
  cover_prompt_set: '设置封面描述',
  cover_apply: '应用封面',
  novel_publish: '发布作品',
  novel_archive: '下架作品',
  novel_delete: '删除作品',
}

type AgentStoreState = {
  runId: string | null
  /** 服务端确认当前 run 的目标归属；普通 run 明确为 null。 */
  runGoalId: string | null
  /** 刷新后从 DB 派生的可续跑 run（无活跃 run 但上一轮 failed/paused）：
      支撑「继续执行」按钮在刷新后仍显示，不依赖活体 store 状态 */
  resumeableRunId: string | null
  buttonOnlyResumeId?: string | null
  phase: AgentRunPhase
  /** 可信作者结束信号；用于区分作者主动结束与真实执行失败，禁止误显示继续/红灯。 */
  authorEnded: AgentAuthorEnded | null
  outcome: AgentRunOutcome | null
  nextPrompt: AgentNextPrompt | null
  pendingNextPromptRunId: string | null
  agentTitle: string
  messages: AgentUIMessage[]
  pendingApproval: PendingApproval | null
  pendingQuestion: PendingQuestion | null
  /** 本页面内发起过且尚未收到终态的会话：切走窗口后 SSE 已断，侧栏先按运行中展示，轮询纠正 */
  runningSessionIds: Set<string>
  /** 各会话状态信号（绿/黄/红点）；进入会话时消除未读完成提示 */
  sessionSignals: Record<string, SessionSignal>
  viewedSessionId: string | null
  sessionTerminals: Record<string, { runId: string; at: number }>
  usage: AgentTokenUsage
  requestContext: (Extract<AgentStreamEvent, { type: 'context.usage' }> & { sessionId: string | null }) | null
  currentTurn: number
  lastSeq: number
  lastVisibleOutput: { runId: string; at: number; replyOnly?: true } | null
  outputSummary: string
  errorMessage: string | null
  interruptionAt: string | null
  errorCode: string | null
  /** 当前 run 所属会话：面板重挂载（沉浸切换/路由往返）时用于判断能否续接直播而非重置 */
  activeSessionId: string | null
  /** 当前 messages 已完成恢复的会话；用于 Work/IDE 切换时复用同一份会话而不闪烁重载。 */
  loadedSessionId: string | null
  /** 正在拉取历史的会话 id：加载态的全局唯一真相。
      旧实现靠各面板实例各自的布尔标记，一旦标记与全局 messages 失配就会误渲染空态欢迎页 */
  hydratingSessionId: string | null
  /** 当前会话的目标快照；通过 stateVersion/事件序列拒绝旧的跨窗口更新。 */
  goal: AgentGoalSnapshot | null
  goalSessionId: string | null
  goalEventSequence: number
  /** 输入框草稿：提升到全局 store，避免面板重挂载时丢失未发送内容 */
  composerDraft: string
  /** 目标输入模式属于任务窗口草稿，不能与普通发送模式混用。 */
  goalMode: boolean
  /** 输入框附件（已上传成功的元数据）：同草稿提升全局，沉浸/普通视图重挂载不丢 */
  composerAttachments: AgentAttachmentMeta[]
  /** 查看器选区引用：以附件标签展示，发送时才序列化进提示词。 */
  composerReferences: ComposerReference[]
  /** 正在上传中的附件数量：上传完成前禁止发送 */
  composerUploading: number
  /** 输入框里手动指定的技能 id；同草稿提升全局，面板重挂载不丢 */
  composerSkillIds: string[]
  composerSubagent: { id: string; name: string; novelId: string } | null
  /** 本轮技能路由：仅 live 事件写入，给作者一个“何时调用了哪些技能”的可见答案 */
  skillRoute: AgentSkillRouteState | null
  /** 正文已定稿（text.final 已到达）的消息 id：定稿后正文尾部不再画流式光标，
      避免等作者答题/审批或工具执行期间光标在已完成正文后常闪 */
  openReportIds: string[]
  finalizedTextIds: string[]
  /** Cosmetic live reveal only; received text/run status remain authoritative. */
  textRevealTargets: Record<string, string>
  motionAfterSeq: number | null
  trackLocalRequestTiming: boolean
  /** Only a start or explicit continuation admitted from this view may request a missing suggestion. */
  localAdmission: boolean
  resumeAwaitingOutput: boolean
  inPlaceResumeRunId?: string
  liveToolCallIds: ReadonlySet<string>
  liveToolReceiptIds: ReadonlySet<string>
  finishTextReveal: (messageId: string, text: string) => void
  /** 自动追踪：Agent 写入章节时编辑器自动跳转到对应正文（默认开启） */
  autoFollow: boolean
  /** 当前任务窗口（会话）累计的工作区写入活动（变更区） */
  workspaceActivities: WorkspaceActivity[]
  /** Successful receipts from canonical assistant parts, including inline children. */
  planFolderWriteReceipts: ReadonlySet<string>
  /** 工作区变更触发版本：仅 live 事件递增，驱动变更区自动展开（历史恢复不触发） */
  activitiesVersion: number
  /** 当前会话的任务待办清单（todo_write 全量维护） */
  todos: AgentTodoItem[]
  /** 待办触发版本：仅 live 事件递增，驱动待办区自动展开（历史恢复不触发） */
  todosVersion: number
  /** 长文本写工具参数的实时只读预览；tool.result 后移除。 */
  liveToolDrafts: Record<string, AgentToolDraft>
  /** 工具卡点击后的内容导航请求，由 StudioWorkspace 消费。 */
  toolNavigationRequest: ToolNavigationRequest | null
  /** 记忆工具卡点击后的卡片定位请求，由 StudioWorkspace（切页签）与 AgentMemoryCards（开覆层闪卡）消费。 */
  memorySpotlight: MemorySpotlightRequest | null
  /** 事件 reducer：live 与 replay 共用同一构建逻辑 */
  applyEvent: (event: AgentStreamEvent) => void
  mergeLiveInputs: (sessionId: string, messages: AgentUIMessage[]) => void
  beginRun: (runId: string, userPrompt: string, sessionId: string | null, attachments?: AgentAttachmentMeta[], runGoalId?: string | null, optimisticMessageId?: string, expectedPreviousRunId?: string | null, requestModel?: AgentUIMessage['requestModel'], contextLabels?: AgentUIMessage['contextLabels']) => void
  /** 续接服务端仍在进行的 run（刷新后恢复）：不追加用户消息，从 seq 0 重放事件重建直播 */
  resumeRun: (runId: string, sessionId: string | null, runGoalId?: string | null, motionBoundary?: number | { historyThrough?: number; journalThrough?: number; explicitResume?: boolean }, questionSourceRunId?: string) => void
  reconcileRunTimings: (messages: AgentUIMessage[], sessionId: string, runId: string) => void
  /** 记录刷新后从服务端派生的可续跑 run（拉历史消息时写入，续跑成功后清空） */
  noteResumeableRun: (runId: string | null, interruption?: AgentInterruption, inputSupported?: boolean) => void
  /** 刷新历史或终态事件提供作者结束事实，并优先采用其最终待办快照。 */
  setAuthorEnded: (value: AgentAuthorEnded | null) => void
  setRunOutcome: (value: AgentRunOutcome | null) => void
  restoreMessages: (messages: AgentUIMessage[], sessionId?: string | null, snapshot?: AgentTodoSnapshot | null, nextPrompt?: AgentNextPrompt, observedCompletedRunId?: string | null, pendingNextPromptRunId?: string) => void
  reconcileTodoSnapshot: (snapshot: AgentTodoSnapshot, sessionId: string, runId: string, expectedVersion: number) => void
  /** 加载更早对话：把更早轮次前插合并（按 id 去重），不触碰进行中的 run */
  prependMessages: (messages: AgentUIMessage[], refreshIds?: ReadonlySet<string>) => void
    /** 标记指定会话开始/结束历史水合：与 loadedSessionId 一同构成加载态判定依据 */
  beginSessionHydration: (sessionId: string) => void
  endSessionHydration: (sessionId: string) => void
  setGoalSnapshot: (goal: AgentGoalSnapshot | null, sessionId: string | null, sequence?: number, forceClear?: boolean) => void
  setGoalMode: (value: boolean) => void
  resetRun: () => void
  clearError: () => void
  /** 记录当前查看的会话，并消除该会话的未读完成提示 */
  dismissSessionSignal: (sessionId: string | null) => void
  /** 侧栏轮询兑底：同步服务端 run 状态，维护运行中登记并产出完成/失败未读信号 */
  syncRemoteRunStatuses: (statuses: Record<string, AgentSessionRunStatus | null>) => void
  setComposerDraft: (value: string) => void
  setComposerAttachments: (list: AgentAttachmentMeta[]) => void
  addComposerAttachment: (meta: AgentAttachmentMeta) => void
  removeComposerAttachment: (id: string) => void
  addComposerReference: (reference: ComposerReference) => void
  removeComposerReference: (id: string) => void
  clearComposerReferences: () => void
  setComposerContent: (draft: string, references: ComposerReference[]) => void
  bumpComposerUploading: (delta: number) => void
  setComposerSkillIds: (ids: string[]) => void
  /** 输入框“+”菜单里勾选/取消一个技能；上限与后端 schema 一致为 3 个。 */
  toggleComposerSkill: (skillId: string) => void
  setAutoFollow: (value: boolean) => void
  requestToolNavigation: (toolName: string, args: unknown, display?: AgentToolDisplayPayload) => void
  clearToolNavigationRequest: () => void
  requestMemorySpotlight: (memoryType: string, title: string, memoryId?: string, scope?: MemorySpotlightRequest['scope']) => void
  /** 将刚通过作者审查的写入活动标记为已接受；执行成功本身仍只是已完成。 */
  markWorkspaceActivitiesAccepted: (criteria: { chapterId?: string; planId?: string; toolNames?: string[]; all?: boolean; receipts?: Array<{ runId: string; callId: string }>; runId?: string; reviewAfter?: string }) => void
}

const emptyUsage: AgentTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }

/** 把终态/挂起信号写入对应会话；无归属会话时静默跳过 */
function noteSessionSignal(state: { activeSessionId: string | null; runId: string | null; sessionSignals: Record<string, SessionSignal> }, kind: SessionSignalKind) {
  const sessionId = state.activeSessionId
  if (!sessionId) return {}
  return { sessionSignals: { ...state.sessionSignals, [sessionId]: { runId: state.runId ?? '', kind, at: Date.now() } } }
}

function withoutRunningSession(state: { activeSessionId: string | null; runningSessionIds: Set<string> }) {
  if (!state.activeSessionId || !state.runningSessionIds.has(state.activeSessionId)) return {}
  const next = new Set(state.runningSessionIds)
  next.delete(state.activeSessionId)
  return { runningSessionIds: next }
}

/** 任务不再需要确认（已回答/已审批/自动兜底继续）时撤下当前会话的未读黄点 */
function withoutActiveSessionSignal(state: { activeSessionId: string | null; sessionSignals: Record<string, SessionSignal> }) {
  const sessionId = state.activeSessionId
  if (!sessionId || !state.sessionSignals[sessionId]) return {}
  const next = { ...state.sessionSignals }
  delete next[sessionId]
  return { sessionSignals: next }
}

// 自动追踪开关持久化：刷新/重开页面后保持用户上次的选择（默认开启）
const AUTO_FOLLOW_STORAGE_KEY = 'chevoink-agent-auto-follow'
const ACCEPTED_TOOL_CALLS_STORAGE_KEY = 'chevoink-agent-accepted-tool-calls'

function readAcceptedToolCalls(): Set<string> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(ACCEPTED_TOOL_CALLS_STORAGE_KEY) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

let acceptedToolCalls = readAcceptedToolCalls()

const acceptedReceiptKey = (messageId: string, callId: string) => JSON.stringify([messageId, callId])
function isAcceptedReceipt(messageId: string, callId: string) {
  // Keep existing persisted acceptances readable; new decisions are message-scoped.
  return acceptedToolCalls.has(acceptedReceiptKey(messageId, callId)) || acceptedToolCalls.has(callId)
}

function persistAcceptedToolCalls() {
  try {
    const recent = Array.from(acceptedToolCalls).slice(-500)
    acceptedToolCalls = new Set(recent)
    window.localStorage.setItem(ACCEPTED_TOOL_CALLS_STORAGE_KEY, JSON.stringify(recent))
  } catch {
    // 持久化不可用时，本会话内仍保留正确状态。
  }
}

function decorateAcceptedMessages(messages: AgentUIMessage[]): AgentUIMessage[] {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) =>
      part.type === 'tool-call' && isAcceptedReceipt(message.id, part.callId) ? { ...part, accepted: true } : part,
    ),
  }))
}

function readStoredAutoFollow(): boolean {
  try {
    return window.localStorage.getItem(AUTO_FOLLOW_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

function writeStoredAutoFollow(value: boolean) {
  try {
    window.localStorage.setItem(AUTO_FOLLOW_STORAGE_KEY, value ? '1' : '0')
  } catch {
    // localStorage 不可用时降级为会话内开关
  }
}

/** 从工具事件提取变更条所需的章节/字数信息 */
function activityFromDisplay(display: unknown): { label: string | null; chapterId: string | null; deltaChars: number | null; before?: string; after?: string } {
  const applied = qualityAppliedBodyChange(display)
  if (applied) return { label: applied.chapterTitle, chapterId: applied.chapterId, deltaChars: applied.after.length - applied.before.length,
    before: applied.before, after: applied.after }
  if (display && typeof display === 'object' && 'kind' in display) {
    const payload = display as { kind: string; [key: string]: unknown }
    if (payload.kind === 'chapterDiff') {
      const before = typeof payload.before === 'string' ? payload.before : ''
      const after = typeof payload.after === 'string' ? payload.after : ''
      return {
        label: typeof payload.chapterTitle === 'string' ? payload.chapterTitle : null,
        chapterId: typeof payload.chapterId === 'string' ? payload.chapterId : null,
        deltaChars: after.length - before.length,
        before,
        after,
      }
    }
    if (payload.kind === 'chapterRef') {
      return {
        label: typeof payload.title === 'string' ? payload.title : null,
        chapterId: typeof payload.chapterId === 'string' ? payload.chapterId : null,
        deltaChars: typeof payload.wordCount === 'number' && payload.wordCount > 0 ? payload.wordCount : null,
      }
    }
  }
  return { label: null, chapterId: null, deltaChars: null }
}

/** 从历史消息的工具轨迹推导会话级的工作区变更与待办清单（刷新/切换会话后恢复） */
function deriveSessionStateFromMessages(messages: AgentUIMessage[]): {
  workspaceActivities: WorkspaceActivity[]
  planFolderWriteReceipts: ReadonlySet<string>
  todos: AgentTodoItem[]
} {
  const workspaceActivities: WorkspaceActivity[] = []
  const planFolderWriteReceipts = new Set<string>()
  let todos: AgentTodoItem[] = []

  for (const message of messages) {
    for (const part of message.parts) {
      const receipt = planFolderWriteReceipt(message, part)
      if (receipt) planFolderWriteReceipts.add(receipt)
      if (part.type !== 'tool-call' || part.preparing || part.subagentCallId) {
        continue
      }
      if (part.status === 'success' && part.display?.kind === 'todoList' && message.runId === messages.at(-1)?.runId) {
        todos = part.display.items
      }
      if (!WORKSPACE_WRITE_TOOLS.has(part.toolName) && part.display?.kind !== 'chapterDiff' && part.display?.kind !== 'planDiff'
        && !(part.status === 'success' && qualityAppliedBodyChange(part.display))) {
        continue
      }
      const extracted = activityFromDisplay(part.display)
      workspaceActivities.push({
        callId: part.callId,
        messageId: message.id,
        toolName: part.toolName,
        label: extracted.label ?? WRITE_TOOL_LABELS[part.toolName] ?? part.title,
        chapterId: extracted.chapterId,
        deltaChars: extracted.deltaChars,
        display: part.display,
        before: extracted.before,
        after: extracted.after,
        summary: part.summary,
        status: part.status === 'running' ? 'running' : part.status === 'success' ? 'done' : 'failed',
        accepted: Boolean(part.accepted || isAcceptedReceipt(message.id, part.callId)),
      })
    }
  }

  return { workspaceActivities, planFolderWriteReceipts, todos }
}

function planFolderWriteReceipt(message: Pick<AgentUIMessage, 'id' | 'runId' | 'role'>, part: AgentMessagePart) {
  if (message.role !== 'assistant' || part.type !== 'tool-call' || part.preparing
    || part.status !== 'success' || !isPlanFolderWriteTool(part.toolName)) return undefined
  return JSON.stringify([message.runId, message.id, part.subagentCallId ?? null, part.callId])
}

// Browser state and caches retain returned reasoning separately from reply prose.
function projectStoredParts(parts: AgentMessagePart[]): AgentMessagePart[] {
  // Project each contiguous settled span once. Preparing parts keep their
  // transient identity in the store until the matching tool receipt arrives.
  const first = parts.findIndex(part => part.type === 'tool-call' && part.preparing)
  if (first < 0) return projectAgentAuthorParts(parts)
  const visible = projectAgentAuthorParts(parts.slice(0, first))
  for (let i = first; i < parts.length; i++) {
    const part = parts[i]
    if (part.type === 'tool-call' && part.preparing) visible.push(part)
    else visible.push(...projectAgentAuthorParts([part]))
  }
  return visible
}

function projectStoredMessage(message: AgentUIMessage): AgentUIMessage {
  return message.role === 'assistant' ? { ...message, parts: projectStoredParts(message.parts) } : message
}

function messageBelongsToRun(message: AgentUIMessage, runId: string): boolean {
  return message.runId === runId || Boolean(message.runTiming?.scopeId?.startsWith('root:') && message.runTiming.sourceRunId === runId)
}

function matchesToolEvent(part: AgentMessagePart, event: { callId: string; subagentCallId?: string }): part is Extract<AgentMessagePart, { type: 'tool-call' }> {
  return part.type === 'tool-call' && part.callId === event.callId && part.subagentCallId === event.subagentCallId
}

/** Reconnection may start mid-message. Restore only its exact owned assistant message. */
function ensureAssistantMessage(messages: AgentUIMessage[], event: { messageId: string; runId: string; ts: string }, goalId: string | null): AgentUIMessage[] | null {
  const last = messages.at(-1)
  const existing = last?.id === event.messageId ? last : messages.find(message => message.id === event.messageId)
  if (existing) return messageBelongsToRun(existing, event.runId) && existing.role === 'assistant' ? messages : null
  return [...messages, { id: event.messageId, runId: event.runId, role: 'assistant', goalId, parts: [], createdAt: event.ts,
    runTiming: messages.find(message => (message.runTiming?.sourceRunId ?? message.runId) === event.runId)?.runTiming }]
}

function updateMessageParts(
  messages: AgentUIMessage[],
  messageId: string,
  update: (parts: AgentMessagePart[]) => AgentMessagePart[],
): AgentUIMessage[] {
  const index = messages.at(-1)?.id === messageId ? messages.length - 1 : messages.findIndex(item => item.id === messageId)
  if (index < 0) return messages
  const message = messages[index]
  const parts = update(message.parts)
  if (parts === message.parts) return messages
  const next = messages.slice()
  next[index] = { ...message, parts: projectStoredParts(parts) }
  return next
}

/** Reasoning may have distinct segments on either side of actual tool calls. */
function appendReasoningDelta(
  parts: AgentMessagePart[],
  delta: string,
  activity?: true,
): AgentMessagePart[] {
  const last = parts[parts.length - 1]

  if (last?.type === 'reasoning') {
    return [...parts.slice(0, -1), { ...last, text: last.text + delta, ...(activity ? { activity } : {}) }]
  }

  return [...parts, { type: 'reasoning', text: delta, ...(activity ? { activity } : {}) }]
}

/** Keep an existing prose slot. New prose follows witnessed tool execution
 * and precedes previews or saved tool receipts not yet reached in replay. */
function replaceAuthorText(parts: AgentMessagePart[], text: string, replayedCalls?: ReadonlySet<string>): AgentMessagePart[] {
  const withoutText = parts.filter(part => part.type !== 'text')
  if (!text) return withoutText
  let at = parts.findIndex(part => part.type === 'text')
  if (at < 0) {
    let after = 0
    for (const [index, part] of parts.entries()) {
      if (part.type === 'tool-call' && !part.preparing && (!replayedCalls || replayedCalls.has(part.callId))) after = index + 1
    }
    const nextTool = parts.findIndex((part, index) => index >= after && part.type === 'tool-call')
    at = nextTool < 0 ? parts.length : nextTool
  }
  return [...withoutText.slice(0, at), { type: 'text', text }, ...withoutText.slice(at)]
}

function appendAuthorText(parts: AgentMessagePart[], delta: string, replayedCalls?: ReadonlySet<string>): AgentMessagePart[] {
  let index = parts.length - 1
  while (index >= 0 && parts[index].type !== 'text') index--
  if (index < 0) return replaceAuthorText(parts, delta, replayedCalls)
  return parts.map((part, at) => at === index && part.type === 'text' ? { ...part, text: part.text + delta } : part)
}

/** A partial replay never shrinks saved text; only new suffixes or text.final replace it. */
function reconcileReplayedText(parts: AgentMessagePart[], replay: MessageReplay): AgentMessagePart[] {
  const saved = parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('')
  if (saved.startsWith(replay.text) || !replay.text.startsWith(saved)) return parts
  return appendAuthorText(parts, replay.text.slice(saved.length), replay.seenCalls)
}

function reconcileReplayedReasoning(parts: AgentMessagePart[], replay: MessageReplay, final = false, activity?: true): AgentMessagePart[] {
  const start = replay.afterCallId ? parts.findIndex(part => part.type === 'tool-call' && part.callId === replay.afterCallId) + 1 : 0
  const next = parts.findIndex((part, index) => index >= start && part.type === 'tool-call' && !part.preparing)
  const end = next < 0 ? parts.length : next
  const slots = parts.flatMap((part, index) => index >= start && index < end && part.type === 'reasoning' ? [index] : [])
  const target = slots[replay.reasoningSlot]
  if (target === undefined) return [...parts.slice(0, end), { type: 'reasoning', text: replay.reasoning, ...(activity ? { activity } : {}) }, ...parts.slice(end)]
  return parts.map((part, index) => index === target && part.type === 'reasoning'
    && (final || !part.text.startsWith(replay.reasoning) || activity && !part.activity)
    ? { ...part, text: replay.reasoning, ...(activity ? { activity } : {}) } : part)
}

function finalizeReplayedReasoning(messages: AgentUIMessage[], event: { runId: string; messageId: string; callId: string }): AgentUIMessage[] {
  const replay = restoredMessageReplay.get(`${event.runId}:${event.messageId}`)
  return replay?.started && replay.lastPart === 'reasoning' && !replay.seenCalls.has(event.callId)
    ? updateMessageParts(messages, event.messageId, parts => reconcileReplayedReasoning(parts, replay, true)) : messages
}

function noteReplayedTool(event: { runId: string; messageId: string; callId: string }) {
  const replay = restoredMessageReplay.get(`${event.runId}:${event.messageId}`)
  if (!replay || replay.seenCalls.has(event.callId)) return
  replay.seenCalls.add(event.callId)
  if (!replay.started) return
  replay.afterCallId = event.callId
  replay.reasoningSlot = -1
  replay.lastPart = 'tool'
}

/** 任务停止/结束后把仍处于「执行中」的工具卡片就地收尾：
 * 被中止的工具永远收不到 tool.result 事件，不收尾会导致卡片无限转圈 */
function settleRunningToolParts(messages: AgentUIMessage[], summary: string, preserveRunId?: string): AgentUIMessage[] {
  return messages.map((message) => {
    if (message.runId === preserveRunId || !message.parts.some((part) => part.type === 'tool-call' && part.status === 'running')) {
      return message
    }
    return {
      ...message,
      parts: message.parts.filter((part) => !(part.type === 'tool-call' && part.preparing)).map((part) =>
        part.type === 'tool-call' && part.status === 'running'
          ? { ...part, status: 'failed' as const, summary }
          : part,
      ),
    }
  })
}

/** 同步收尾变更区里还在转圈的写入活动 */
function settleRunningActivities(activities: WorkspaceActivity[]): WorkspaceActivity[] {
  return activities.map((activity) =>
    activity.status === 'running' ? { ...activity, status: 'failed' as const } : activity,
  )
}

/** 会话消息缓存：切回读过的任务窗口时同步复原，做到「有缓存直接显示」而不是重新拉取闪加载态。
    store 只能持有当前会话一份 messages，因此缓存放在模块层（不参与订阅，不引发重渲染） */
const SESSION_MESSAGES_CACHE_LIMIT = 12
const sessionMessagesCache = new Map<string, { messages: AgentUIMessage[]; todos: AgentTodoItem[] }>()

function writeSessionMessagesCache(sessionId: string | null, messages: AgentUIMessage[], todos: AgentTodoItem[]) {
  if (!sessionId) return
  if (messages.length === 0) {
    sessionMessagesCache.delete(sessionId)
    return
  }
  // 重新插入以维持访问顺序，超出上限时淘汰最久未用的会话
  sessionMessagesCache.delete(sessionId)
  sessionMessagesCache.set(sessionId, { messages, todos })
  while (sessionMessagesCache.size > SESSION_MESSAGES_CACHE_LIMIT) {
    const oldest = sessionMessagesCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    sessionMessagesCache.delete(oldest)
  }
}

export function discardAgentSessionHistory(sessionId: string) {
  const store = useAgentStore.getState()
  if (store.loadedSessionId === sessionId || store.activeSessionId === sessionId) store.resetRun()
  store.endSessionHydration(sessionId)
  sessionMessagesCache.delete(sessionId)
}

export function discardAgentRunHistory(sessionId: string, runId: string, dismissedRunIds = [runId]) {
  const store = useAgentStore.getState()
  const dismissed = new Set(dismissedRunIds)
  const remaining = (messages: AgentUIMessage[]) => messages.filter(message => message.runId !== runId)
  if (dismissed.has(store.sessionSignals[sessionId]?.runId)) {
    const sessionSignals = { ...store.sessionSignals }
    delete sessionSignals[sessionId]
    useAgentStore.setState({ sessionSignals })
  }
  if (store.loadedSessionId !== sessionId) {
    const cached = sessionMessagesCache.get(sessionId)
    if (cached) writeSessionMessagesCache(sessionId, remaining(cached.messages), cached.todos)
    return
  }
  if (isRunActive(store.phase)) return
  const messages = remaining(store.messages)
  if (dismissed.has(store.runId ?? '') || dismissed.has(store.resumeableRunId ?? '')) {
    store.restoreMessages(messages, sessionId)
    return
  }
  const { workspaceActivities, planFolderWriteReceipts } = deriveSessionStateFromMessages(messages)
  writeSessionMessagesCache(sessionId, messages, store.todos)
  useAgentStore.setState({ messages, workspaceActivities, planFolderWriteReceipts })
}

export function readSessionMessagesCache(sessionId: string): AgentUIMessage[] | null {
  return sessionMessagesCache.get(sessionId)?.messages ?? null
}

/** Signing out must not save the departing transcript into the window-switch cache. */
export function clearAgentAccountState() {
  authorTextStreams.clear()
  restoredMessageReplay.clear()
  sessionMessagesCache.clear()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useOutgoingMessages.setState(useOutgoingMessages.getInitialState(), true)
}

export const useAgentStore = create<AgentStoreState>((set, get) => ({
  runId: null,
  runGoalId: null,
  resumeableRunId: null,
  phase: 'idle',
  authorEnded: null,
  outcome: null,
  nextPrompt: null,
  pendingNextPromptRunId: null,
  agentTitle: '写作主控',
  messages: [],
  pendingApproval: null,
  pendingQuestion: null,
  runningSessionIds: new Set<string>(),
  sessionSignals: {},
  viewedSessionId: null,
  sessionTerminals: {},
  usage: emptyUsage,
  requestContext: null,
  currentTurn: 0,
  lastSeq: 0,
  lastVisibleOutput: null,
  outputSummary: '',
  errorMessage: null,
  errorCode: null, interruptionAt: null,
  activeSessionId: null,
  loadedSessionId: null,
  hydratingSessionId: null,
  goal: null,
  goalSessionId: null,
  goalEventSequence: 0,
  composerDraft: '',
  goalMode: false,
  composerAttachments: [],
  composerReferences: [],
  composerUploading: 0,
  composerSkillIds: [],
  composerSubagent: null,
  skillRoute: null,
  finalizedTextIds: [],
  openReportIds: [],
  textRevealTargets: {},
  motionAfterSeq: null,
  trackLocalRequestTiming: false,
  localAdmission: false,
  resumeAwaitingOutput: false,
  liveToolCallIds: new Set<string>(),
  liveToolReceiptIds: new Set<string>(),
  finishTextReveal: (messageId, text) => set(state => {
    if (state.textRevealTargets[messageId] !== text) return {}
    const targets = { ...state.textRevealTargets }; delete targets[messageId]
    return { textRevealTargets: targets }
  }),
  autoFollow: readStoredAutoFollow(),
  workspaceActivities: [],
  planFolderWriteReceipts: new Set(),
  activitiesVersion: 0,
  todos: [],
  todosVersion: 0,
  liveToolDrafts: {},
  toolNavigationRequest: null,
  memorySpotlight: null,

  mergeLiveInputs: (sessionId, incoming) => set(state => {
    if (state.loadedSessionId !== sessionId) return state
    const messages = [...state.messages]
    let changed = false
    for (const message of incoming) {
      if (!message.liveInput || message.role !== 'user') continue
      const existing = messages.findIndex(item => item.id === message.id || Boolean(message.clientRequestId && item.clientRequestId === message.clientRequestId))
      if (existing >= 0) {
        if (messages[existing].id === message.id && messages[existing].createdAt === message.createdAt) {
          if (JSON.stringify(message.contextLabels) !== JSON.stringify(messages[existing].contextLabels)) {
            messages[existing] = { ...messages[existing], contextLabels: message.contextLabels }
            changed = true
          }
          if (message.inkSender && messages[existing].inkSender !== message.inkSender) {
            messages[existing] = { ...messages[existing], inkSender: message.inkSender }
            changed = true
          }
          continue
        }
        messages.splice(existing, 1)
      }
      const next = messages.findIndex(item => item.createdAt > message.createdAt || item.createdAt === message.createdAt && item.id > message.id)
      messages.splice(next < 0 ? messages.length : next, 0, message)
      changed = true
    }
    return changed ? { messages } : state
  }),
  beginRun: (runId, userPrompt, sessionId, attachments, runGoalId = null, optimisticMessageId, expectedPreviousRunId, requestModel, contextLabels) =>
    set((state) => {
      const existingUser = state.messages.some(message => message.role === 'user' && message.runId === runId)
      const userMessage: AgentUIMessage = {
          id: optimisticMessageId ?? `local-${Date.now()}`,
          requestModel,
          ...(contextLabels?.length ? {contextLabels} : {}),
          runId,
          role: 'user' as const,
          goalId: runGoalId,
          // 附件随提示词一起发送：本地用户消息即时回显附件 part
          parts: [
            { type: 'text', text: userPrompt },
            ...(attachments ?? []).map((attachment) => ({
              type: 'attachment' as const,
              kind: attachment.kind,
              name: attachment.name,
              url: attachment.url,
              size: attachment.size,
            })),
          ],
          createdAt: new Date().toISOString(),
        }
      const runMessages = state.messages.filter(message => message.runId === runId || message.runTiming?.sourceRunId === runId)
      const observedStopped = runMessages.some(message => message.runId === runId && Boolean(message.completedAt)
        || (message.runTiming?.sourceRunId ?? message.runId) === runId && (message.runTiming?.status === 'finished' || message.runTiming?.status === 'paused'))
      const lastRunIndex = state.messages.map(message => message.runId).lastIndexOf(runId)
      const observedNewerRun = lastRunIndex >= 0 && state.messages.slice(lastRunIndex + 1).some(message => message.runId !== runId)
      const supersededReceipt = expectedPreviousRunId !== undefined && state.runId !== null && state.runId !== runId
        && (state.runId !== expectedPreviousRunId || isRunActive(state.phase))
      if (state.runId === runId || observedStopped || observedNewerRun || supersededReceipt) {
        if (existingUser || supersededReceipt && runMessages.length === 0) return {}
        const firstRunMessage = state.messages.findIndex(message => message.runId === runId)
        const index = firstRunMessage < 0 ? state.messages.length : firstRunMessage
        return { messages: [...state.messages.slice(0, index), userMessage, ...state.messages.slice(index)] }
      }
      return ({
      runId,
      runGoalId,
      phase: 'starting',
      authorEnded: null,
      outcome: null,
      nextPrompt: null,
      pendingNextPromptRunId: null,
      activeSessionId: sessionId,
      loadedSessionId: sessionId,
      pendingApproval: null,
      pendingQuestion: null,
      usage: emptyUsage,
      currentTurn: 0,
      lastSeq: 0,
      lastVisibleOutput: null,
      outputSummary: '',
      errorMessage: null,
      errorCode: null, interruptionAt: null,
      liveToolDrafts: {},
      toolNavigationRequest: null,
      // 新一轮重新路由技能：上一轮的技能标识不能留到本轮
      skillRoute: null,
      finalizedTextIds: [],
      openReportIds: [],
      textRevealTargets: {},
      motionAfterSeq: 0,
      trackLocalRequestTiming: true,
      localAdmission: true,
      resumeAwaitingOutput: false,
      inPlaceResumeRunId: undefined,
      liveToolCallIds: new Set<string>(),
      liveToolReceiptIds: new Set<string>(),
      // 开新 run 后旧的「可续跑」派生状态失效，避免按钮误留
      resumeableRunId: null,
      // 新 run 开跑：登记运行中供侧栏展示；同一会话的旧终态信号视为已消费
      ...(sessionId
        ? {
            runningSessionIds: new Set(state.runningSessionIds).add(sessionId),
            ...(state.sessionSignals[sessionId] ? (() => { const next = { ...state.sessionSignals }; delete next[sessionId]; return { sessionSignals: next } })() : {}),
          }
        : {}),
      // 待办属于逻辑任务，等待服务端恢复当前任务，不能继承整个会话的旧清单。
      todos: [],
      todosVersion: state.todosVersion + 1,
      // 工作区变更仍按会话累计；
      // 上一个任务若被停止后遗留了「执行中」的工具卡片（终态事件丢失时），开新任务前一并收尾
      workspaceActivities: settleRunningActivities(state.workspaceActivities),
      ...(state.loadedSessionId === sessionId ? {} : { planFolderWriteReceipts: new Set<string>() }),
      messages: [
        ...settleRunningToolParts(state.messages, '已停止', runId),
        ...(existingUser ? [] : [userMessage]),
      ],
    }) }),

  resumeRun: (runId, sessionId, runGoalId = null, motionBoundary, questionSourceRunId) =>
    set((state) => {
      // The answer endpoint has admitted a new attempt of this stopped
      // question's original root. Its replay reuses the same message IDs.
      // The next history read supplies the new attempt's actual start time.
      const messages = questionSourceRunId && state.loadedSessionId === sessionId ? state.messages.map(message => {
        const timing = message.runTiming
        if (!timing?.scopeId?.startsWith('root:') || timing.sourceRunId !== questionSourceRunId) return message
        return { ...message, runTiming: { ...timing, sourceRunId: runId, lastSeq: 0, activeSince: null } }
      }) : state.messages
      restoredMessageReplay.clear()
      for (const message of messages) if (messageBelongsToRun(message, runId) && message.role === 'assistant') {
        restoredMessageReplay.set(`${runId}:${message.id}`, { journalThrough: typeof motionBoundary === 'object' ? motionBoundary.journalThrough : undefined,
          started: false, text: '', reasoning: '', afterCallId: null, reasoningSlot: -1, lastPart: null, seenCalls: new Set() })
      }
      return ({
      messages,
      openReportIds: [],
      textRevealTargets: {},
      motionAfterSeq: typeof motionBoundary === 'number' ? motionBoundary : motionBoundary?.historyThrough ?? null,
      trackLocalRequestTiming: typeof motionBoundary === 'number',
      localAdmission: typeof motionBoundary === 'number' || motionBoundary?.explicitResume === true || Boolean(questionSourceRunId),
      resumeAwaitingOutput: typeof motionBoundary === 'number' || motionBoundary?.explicitResume === true,
      inPlaceResumeRunId: typeof motionBoundary === 'number' && (state.runId === runId || state.resumeableRunId === runId) ? runId : undefined,
      liveToolCallIds: new Set<string>(),
      liveToolReceiptIds: new Set<string>(),
      runId,
      runGoalId,
      resumeableRunId: null,
      phase: 'starting',
      authorEnded: null,
      outcome: null,
      nextPrompt: null,
      pendingNextPromptRunId: null,
      activeSessionId: sessionId,
      loadedSessionId: sessionId,
      ...(state.loadedSessionId === sessionId ? {} : { planFolderWriteReceipts: new Set<string>() }),
      pendingApproval: null,
      pendingQuestion: null,
      usage: emptyUsage,
      currentTurn: 0,
      lastSeq: typeof motionBoundary === 'number' ? motionBoundary : 0,
      lastVisibleOutput: null,
      outputSummary: '',
      errorMessage: null,
      errorCode: null, interruptionAt: null,
      liveToolDrafts: {},
      toolNavigationRequest: null,
      // 续接仍在进行的 run：侧栏保持运行中展示（刷新后恢复场景）；
      // 任务重新跑起来后上一轮的异常中止红点不再成立，一并撤下
      ...(sessionId
        ? {
            runningSessionIds: new Set(state.runningSessionIds).add(sessionId),
            ...(state.sessionSignals[sessionId] ? (() => { const next = { ...state.sessionSignals }; delete next[sessionId]; return { sessionSignals: next } })() : {}),
          }
        : {}),
      // Persisted tool history is authoritative; replay only reconciles later witnesses.
    }) }),

  restoreMessages: (messages, sessionId = null, snapshot, nextPrompt, observedCompletedRunId, pendingNextPromptRunId) => {
    authorTextStreams.clear()
    restoredMessageReplay.clear()
    const restored = decorateAcceptedMessages(messages.map(projectStoredMessage))
    const derived = deriveSessionStateFromMessages(restored)
    const cached = sessionId ? sessionMessagesCache.get(sessionId) : undefined
    const todos = snapshot !== undefined ? snapshot?.items ?? [] : cached?.messages === messages ? cached.todos : derived.todos
    const stateBeforeRestore = get()
    const textRevealTargets: Record<string, string> = {}
    if (observedCompletedRunId && observedCompletedRunId === stateBeforeRestore.runId
      && sessionId === stateBeforeRestore.activeSessionId && stateBeforeRestore.motionAfterSeq !== null) {
      // A terminal poll may beat the final SSE frame or arrive while its text is still being revealed.
      const reply = [...restored].reverse().find(message => message.role === 'assistant' && (message.runTiming?.sourceRunId ?? message.runId) === observedCompletedRunId)
      if (reply) {
        const text = reply.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('')
        const previous = stateBeforeRestore.messages.find(message => message.id === reply.id)
        const previousText = previous?.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('') ?? ''
        if (text && (text !== previousText || reply.id in stateBeforeRestore.textRevealTargets)) textRevealTargets[reply.id] = text
      }
    }
    writeSessionMessagesCache(sessionId, restored, todos)
    set((state) => ({
      textRevealTargets,
      motionAfterSeq: null,
      trackLocalRequestTiming: false,
      localAdmission: false,
      resumeAwaitingOutput: false,
      inPlaceResumeRunId: undefined,
      liveToolCallIds: new Set<string>(),
      liveToolReceiptIds: new Set<string>(),
      messages: restored,
      lastVisibleOutput: null,
      phase: 'idle',
      runId: null,
      runGoalId: null,
      authorEnded: null,
      outcome: null,
      nextPrompt: nextPrompt ?? (sessionId && state.loadedSessionId === sessionId
        && state.nextPrompt && (state.nextPrompt.runId === observedCompletedRunId || state.nextPrompt.runId === pendingNextPromptRunId) ? state.nextPrompt : null),
      pendingNextPromptRunId: nextPrompt ? null : pendingNextPromptRunId ?? null,
      resumeableRunId: null,
      activeSessionId: null,
      loadedSessionId: sessionId,
      pendingApproval: null,
      pendingQuestion: null,
      errorMessage: null,
      errorCode: null, interruptionAt: null,
      liveToolDrafts: {},
      toolNavigationRequest: null,
      // 工作区活动取历史轨迹，待办取任务级快照；分页不应覆盖此快照。
      workspaceActivities: derived.workspaceActivities,
      planFolderWriteReceipts: derived.planFolderWriteReceipts,
      todos,
      // 只清除属于本会话的水合标记，避免覆盖后发起的其它会话
      hydratingSessionId: state.hydratingSessionId === sessionId ? null : state.hydratingSessionId,
    }))
  },

  reconcileTodoSnapshot: (snapshot, sessionId, runId, expectedVersion) => set(state => {
    if (state.loadedSessionId !== sessionId || state.runId !== runId || snapshot.runId !== runId || state.todosVersion !== expectedVersion) return {}
    return { todos: snapshot.items }
  }),

  beginSessionHydration: (sessionId) => set({ hydratingSessionId: sessionId }),

  endSessionHydration: (sessionId) =>
    set((state) => (state.hydratingSessionId === sessionId ? { hydratingSessionId: null } : {})),

  setGoalSnapshot: (goal, sessionId, sequence = 0, forceClear = false) =>
    set((state) => {
      // A new view must first be able to replace the old session's snapshot;
      // once scoped, later events from that old stream are still rejected.
      if (sessionId && state.goalSessionId && state.goalSessionId !== sessionId) {
        if (goal === null) return { goal: null, goalSessionId: sessionId, goalEventSequence: sequence > 0 ? sequence : 0 }
        return {}
      }
      // A delayed initial null snapshot must not erase a newer local/API snapshot.
      // Goals remain as terminal rows, so a same-session null never represents a
      // legitimate replacement once a snapshot has been observed.
      if (!forceClear && sessionId && goal === null && state.goalSessionId === sessionId && state.goal) return {}
      if (sessionId && sequence > 0 && sequence <= state.goalEventSequence) return {}
      if (goal && state.goal && state.goalSessionId === sessionId && goal.id !== state.goal.id && !forceClear) {
        if (goal.createdAt < state.goal.createdAt || (sequence === 0 && goal.createdAt === state.goal.createdAt)) return {}
      }
      if (goal && state.goal && state.goalSessionId === sessionId && goal.id === state.goal.id && goal.stateVersion < state.goal.stateVersion) return {}
      return { goal, goalSessionId: sessionId, goalEventSequence: sequence > 0 ? sequence : state.goalEventSequence }
    }),

  setGoalMode: (value) => set({ goalMode: value }),

  prependMessages: (incoming, refreshIds) =>
    set((state) => {
      const known = new Set(state.messages.map((message) => message.id))
      const older = decorateAcceptedMessages(incoming.map(projectStoredMessage)).filter((message) =>
        !known.has(message.id) || Boolean(refreshIds?.has(message.id) && message.runId !== state.runId))
      if (older.length === 0) {
        return {}
      }
      let merged = [...older, ...state.messages]
      if (refreshIds) {
        // A reader may have opened an earlier page while this page was pending.
        // Insert its refreshed rows at their original time, leaving live rows intact.
        const updatedIds = new Set(older.map(message => message.id))
        const retained = state.messages.filter(message => !updatedIds.has(message.id))
        const first = older[0]
        const index = retained.findIndex(message => message.createdAt > first.createdAt
          || message.createdAt === first.createdAt && message.id > first.id)
        const before = index < 0 ? retained.length : index
        merged = [...retained.slice(0, before), ...older, ...retained.slice(before)]
      }
      const derived = deriveSessionStateFromMessages(merged)
      return {
        messages: merged,
        // 分页仅补充会话活动，绝不把任务待办倒退到旧消息快照。
        workspaceActivities: derived.workspaceActivities,
        planFolderWriteReceipts: derived.planFolderWriteReceipts,
      }
    }),

  resetRun: () => {
    authorTextStreams.clear()
    restoredMessageReplay.clear()
    // 离开旧会话前把最新消息（含刚直播完的内容）快照进缓存：切回来可零延迟复原
    const { loadedSessionId: leavingSessionId, messages: leavingMessages, todos } = get()
    writeSessionMessagesCache(leavingSessionId, leavingMessages, todos)
    set({
      runId: null,
      runGoalId: null,
      resumeableRunId: null,
      phase: 'idle',
      authorEnded: null,
      outcome: null,
      nextPrompt: null,
      pendingNextPromptRunId: null,
      activeSessionId: null,
      loadedSessionId: null,
      goal: null,
      goalSessionId: null,
      goalEventSequence: 0,
      pendingApproval: null,
      pendingQuestion: null,
      usage: emptyUsage,
      currentTurn: 0,
      lastSeq: 0,
      lastVisibleOutput: null,
      outputSummary: '',
      errorMessage: null,
      errorCode: null, interruptionAt: null,
      workspaceActivities: [],
      planFolderWriteReceipts: new Set(),
      todos: [],
      liveToolDrafts: {},
      toolNavigationRequest: null,
      skillRoute: null,
      finalizedTextIds: [],
      openReportIds: [],
      textRevealTargets: {},
      motionAfterSeq: null,
      trackLocalRequestTiming: false,
      localAdmission: false,
      resumeAwaitingOutput: false,
      inPlaceResumeRunId: undefined,
      liveToolCallIds: new Set<string>(),
      liveToolReceiptIds: new Set<string>(),
      // 切换会话视为“离开旧对话”：清空消息，由渲染层按「未水合」展示图标流光；
      // 同会话重挂载/续活走早退路径（loadedSessionId 命中）不会经过这里
      messages: [],
    })
  },

  clearError: () => set({ errorMessage: null, errorCode: null }),

  noteResumeableRun: (runId, interruption, inputSupported) =>
    set(state => ({ buttonOnlyResumeId: inputSupported === false ? runId : state.buttonOnlyResumeId,
      ...(interruption?.code === 'review_receipt_pending'
      ? { resumeableRunId: runId, ...(state.errorCode === 'review_receipt_pending' ? { errorCode: null, errorMessage: null, interruptionAt: null } : {}) }
      : runId && interruption ? { resumeableRunId: runId, errorCode: interruption.code,
      errorMessage: interruption.message, interruptionAt: interruption.at } : state.resumeableRunId === runId ? {} : { resumeableRunId: runId }) })),

  setRunOutcome: (value) => set({ outcome: value }),

  setAuthorEnded: (value) => set((state) => ({
    authorEnded: value,
    ...(value?.todoItems ? { todos: value.todoItems, todosVersion: state.todosVersion + 1 } : {}),
  })),

  dismissSessionSignal: (sessionId) =>
    set((state) => {
      if (!sessionId || state.sessionSignals[sessionId]?.kind !== 'done') {
        return state.viewedSessionId === sessionId ? state : { viewedSessionId: sessionId }
      }
      const signals = { ...state.sessionSignals }
      delete signals[sessionId]
      return { viewedSessionId: sessionId, sessionSignals: signals }
    }),
  syncRemoteRunStatuses: (statuses) =>
    set((state) => {
      const running = new Set(state.runningSessionIds)
      const signals = { ...state.sessionSignals }
      const terminals = { ...state.sessionTerminals }
      let outcome = state.outcome
      let authorEnded = state.authorEnded
      let authorEndedTodos: AgentTodoItem[] | undefined
      let phase = state.phase
      let runId = state.runId
      let runGoalId = state.runGoalId
      let pendingApproval = state.pendingApproval
      let pendingQuestion = state.pendingQuestion
      let liveToolDrafts = state.liveToolDrafts
      let textRevealTargets = state.textRevealTargets
      let motionAfterSeq = state.motionAfterSeq
      let messages = state.messages
      let workspaceActivities = state.workspaceActivities
      let changed = false
      for (const [sessionId, entry] of Object.entries(statuses)) {
        if (!entry) continue
        const remoteAuthorEnded = (entry as AgentSessionRunStatus & { authorEnded?: AgentAuthorEnded }).authorEnded
        const isActiveSession = sessionId === state.activeSessionId
        const isViewed = sessionId === (state.viewedSessionId ?? state.activeSessionId ?? state.loadedSessionId)
        const isRemoteActive = entry.status === 'running' || entry.status === 'queued' || entry.status === 'awaiting_approval'
        const observedAt = timestamp(entry.updatedAt) ?? timestamp(entry.finishedAt)
        const terminal = terminals[sessionId]
        if (terminal && (observedAt !== null && observedAt < terminal.at
          || isRemoteActive && terminal.runId === entry.runId && (observedAt ?? -Infinity) <= terminal.at)) continue
        if (isActiveSession && isRunActive(state.phase) && state.runId && state.runId !== entry.runId) continue
        // The current stream/history verifies the new journal boundary. A coarse
        // sidebar status alone can repeat the earlier terminal state of this ID.
        if (isActiveSession && isRunActive(state.phase) && !isRemoteActive && state.inPlaceResumeRunId === entry.runId) continue
        // A slow poll can return the previous pause after another device has
        // resumed this same run. Compare server timestamps, never handset time.
        const stoppedAt = timestamp(entry.finishedAt)
        if (stoppedAt !== null && isActiveSession && state.runId === entry.runId && isRunActive(state.phase)
          && ['paused', 'completed', 'failed', 'cancelled'].includes(entry.status)
          && state.messages.some(message => (message.runTiming?.sourceRunId ?? message.runId) === entry.runId
            && (timestamp(message.runTiming?.activeSince) ?? -Infinity) > stoppedAt)) continue
        if (isActiveSession && state.runId === entry.runId && runGoalId !== (entry.runGoalId ?? null)) {
          runGoalId = entry.runGoalId ?? null
          changed = true
        }
        // A late status for an older run must not overwrite a live newer run.
        // Once the same run has authorEnded, however, a stale `running` poll must
        // not clear that terminal fact again.
        const acceptsAuthorEnded = isActiveSession && Boolean(remoteAuthorEnded)
          && (!isRunActive(state.phase) || !state.runId || state.runId === entry.runId)
        const appliesAuthorEnded = Boolean(remoteAuthorEnded) && (!isActiveSession || acceptsAuthorEnded)
        if (acceptsAuthorEnded && remoteAuthorEnded) {
          authorEnded = remoteAuthorEnded
          authorEndedTodos = remoteAuthorEnded.todoItems
          runId = entry.runId
          runGoalId = entry.runGoalId ?? null
          phase = remoteAuthorEnded.fulfilled ? 'succeeded' : 'cancelled'
          if (!remoteAuthorEnded.fulfilled) { textRevealTargets = {}; motionAfterSeq = null }
          changed = true
        }
        if (appliesAuthorEnded && signals[sessionId]) {
          delete signals[sessionId]
          changed = true
        }
        if (isRemoteActive) {
          if (isActiveSession && outcome && runId !== entry.runId) { outcome = null; changed = true }
          const sameAuthorEndedRun = isActiveSession && Boolean(authorEnded) && runId === entry.runId
          if (isActiveSession && authorEnded && !sameAuthorEndedRun) {
            authorEnded = null
            authorEndedTodos = undefined
            changed = true
          }
          if (sameAuthorEndedRun) continue
          if (!running.has(sessionId)) { running.add(sessionId); changed = true }
          if (entry.status === 'awaiting_approval') {
            // 挂起持续提示：兜底刷新或跨窗口期间丢失的本地黄点
            if (signals[sessionId]?.kind !== 'attention' || signals[sessionId]?.runId !== entry.runId) {
              signals[sessionId] = { runId: entry.runId, kind: 'attention', at: Date.now() }
              changed = true
            }
          } else if (signals[sessionId]) {
            // 任务已从挂起/异常中止恢复运行，未读黄点与红点都不再成立
            delete signals[sessionId]
            changed = true
          }
          continue
        }
        if (observedAt !== null && (terminal?.runId !== entry.runId || observedAt > terminal.at)) {
          terminals[sessionId] = { runId: entry.runId, at: observedAt }
          changed = true
        }
        // 终态：仅此前已登记运行中的会话才产出一次性信号（历史终态不回传，避免误报未读）；
        // paused 为作者主动停止，只撤登记不提示
        const isCurrentTerminal = isActiveSession && state.runId === entry.runId && isRunActive(state.phase)
        if (isCurrentTerminal) {
          outcome = entry.outcome ?? null
          // SSE 连接恰好在终态帧前断开时，服务端的已持久化 run-status 是唯一可信兜底。
          // 这里收敛本地运行态，不把最终回答或工具结果伪造成新的 SSE 事件。
          phase = entry.status === 'completed'
            ? 'succeeded'
            : entry.status === 'paused'
              ? 'paused'
              : entry.status === 'cancelled'
                ? 'cancelled'
                : 'failed'
          pendingApproval = null
          pendingQuestion = null
          liveToolDrafts = {}
          if (entry.status !== 'completed') { textRevealTargets = {}; motionAfterSeq = null }
          messages = settleRunningToolParts(messages, '本轮已结束，未收到工具完成结果').map((message) =>
            (message.runTiming?.sourceRunId ?? message.runId) === entry.runId
              ? { ...message, ...(entry.status === 'completed' && message.role === 'assistant' && entry.finishedAt ? { completedAt: entry.finishedAt } : {}),
                  // A status without a stop time ends the UI activity, but keep
                  // the start witness so a late real terminal frame can settle it.
                  runTiming: timestamp(entry.finishedAt) === null ? message.runTiming
                    : settleRunTiming(message.runTiming, entry.finishedAt, entry.status === 'paused') }
              : message,
          )
          workspaceActivities = settleRunningActivities(workspaceActivities)
          changed = true
        }
        if (!running.has(sessionId)) continue
        running.delete(sessionId)
        changed = true
        const kind: SessionSignalKind | null = appliesAuthorEnded
          ? null
          : entry.status === 'completed' ? 'done' : entry.status === 'failed' || entry.status === 'cancelled' ? 'failed' : null
        if (!kind) continue
        // 已完成（绿）不打扰正在查看该任务的作者；异常中止（红）当前窗口内同样要显示
        if (kind === 'done' && isViewed) continue
        signals[sessionId] = { runId: entry.runId, kind, at: Date.now() }
      }
      return changed ? {
        runningSessionIds: running,
        sessionSignals: signals,
        sessionTerminals: terminals,
        phase,
        runId,
        runGoalId,
        authorEnded,
        outcome,
        pendingApproval,
        pendingQuestion,
        liveToolDrafts,
        textRevealTargets,
        motionAfterSeq,
        messages,
        workspaceActivities,
        ...(authorEndedTodos ? { todos: authorEndedTodos, todosVersion: state.todosVersion + 1 } : {}),
        ...(authorEnded ? { resumeableRunId: null } : {}),
      } : {}
    }),

  setComposerDraft: (value) => set({ composerDraft: value }),

  setComposerAttachments: (list) => set({ composerAttachments: list }),

  addComposerAttachment: (meta) =>
    set((state) => ({ composerAttachments: [...state.composerAttachments, meta] })),

  removeComposerAttachment: (id) =>
    set((state) => ({
      composerAttachments: state.composerAttachments.filter((attachment) => attachment.id !== id),
    })),

  addComposerReference: (reference) =>
    set((state) => ({
      composerReferences: [
        ...state.composerReferences.filter((item) => item.id !== reference.id),
        normalizeComposerReference(reference),
      ],
    })),

  removeComposerReference: (id) =>
    set((state) => ({ composerReferences: state.composerReferences.filter((item) => item.id !== id) })),

  clearComposerReferences: () => set({ composerReferences: [] }),

  setComposerContent: (draft, references) => set({ composerDraft: draft, composerReferences: normalizeComposerReferences(references) }),

  bumpComposerUploading: (delta) =>
    set((state) => ({ composerUploading: Math.max(0, state.composerUploading + delta) })),

  setComposerSkillIds: (ids) => set({ composerSkillIds: ids.slice(0, 3) }),

  toggleComposerSkill: (skillId) =>
    set((state) => {
      if (state.composerSkillIds.includes(skillId)) {
        return { composerSkillIds: state.composerSkillIds.filter((id) => id !== skillId) }
      }
      // 超过上限时丢掉最早选的一个，避免作者先去取消才能换
      const next = [...state.composerSkillIds, skillId]
      return { composerSkillIds: next.slice(-3) }
    }),

  setAutoFollow: (value) => {
    writeStoredAutoFollow(value)
    set({ autoFollow: value })
  },

  requestToolNavigation: (toolName, args, display) => set({
    toolNavigationRequest: { nonce: Date.now(), toolName, args, display },
  }),

  clearToolNavigationRequest: () => set({ toolNavigationRequest: null }),

  requestMemorySpotlight: (memoryType, title, memoryId, scope) => set({
    memorySpotlight: { nonce: Date.now(), memoryType, title, memoryId, scope },
  }),

  markWorkspaceActivitiesAccepted: (criteria) =>
    set((state) => {
      const matching: string[] = []
      const scoped = criteria.receipts !== undefined || criteria.runId !== undefined
      for (const message of state.messages) {
        for (const part of message.parts) {
          if (part.type !== 'tool-call' || part.status !== 'success' || part.accepted || part.subagentCallId) continue
          if (criteria.receipts !== undefined && !criteria.receipts.some(receipt => receipt.callId === part.callId && messageBelongsToRun(message, receipt.runId))) continue
          if (criteria.runId !== undefined && !messageBelongsToRun(message, criteria.runId)) continue
          const display = part.display
          if (criteria.chapterId !== undefined) {
            const change = display?.kind === 'chapterDiff' ? display : qualityAppliedBodyChange(display)
            if (change?.chapterId !== criteria.chapterId || change.before === change.after || (criteria.reviewAfter !== undefined && change.after !== criteria.reviewAfter)) continue
          } else if (criteria.planId !== undefined) {
            if ((display?.kind !== 'planDiff' && display?.kind !== 'planFile') || display.artifactId !== criteria.planId) continue
            if (display.kind === 'planDiff' && display.before === display.after) continue
            if (criteria.reviewAfter !== undefined && (display.kind === 'planDiff' ? display.after : display.content) !== criteria.reviewAfter) continue
          } else if (!criteria.all && !criteria.toolNames?.includes(part.toolName)) continue
          if (criteria.toolNames && !criteria.toolNames.includes(part.toolName)) continue
          // Do not accept a tool which never contributed to the workspace activity list.
          const activity = state.workspaceActivities.find(item => item.callId === part.callId && (item.messageId === undefined || item.messageId === message.id))
          if (!activity || activity.status !== 'done' || activity.accepted) continue
          matching.push(acceptedReceiptKey(message.id, part.callId))
        }
      }
      // A legacy stored review has only the last run and resulting body. Mark it
      // only if one receipt matches that evidence unambiguously.
      const selected = criteria.runId !== undefined && criteria.receipts === undefined && criteria.reviewAfter !== undefined
        ? (matching.length === 1 ? matching : [])
        : scoped || criteria.all || criteria.chapterId || criteria.planId ? matching : matching.slice(-1)
      const receiptKeys = new Set(selected)
      if (receiptKeys.size === 0) return state
      for (const key of receiptKeys) acceptedToolCalls.add(key)
      persistAcceptedToolCalls()
      return {
        workspaceActivities: state.workspaceActivities.map((activity) =>
          activity.messageId !== undefined && receiptKeys.has(acceptedReceiptKey(activity.messageId, activity.callId)) ? { ...activity, accepted: true } : activity,
        ),
        messages: state.messages.map((message) => ({
          ...message,
          parts: message.parts.map((part) =>
            part.type === 'tool-call' && receiptKeys.has(acceptedReceiptKey(message.id, part.callId)) ? { ...part, accepted: true } : part,
          ),
        })),
      }
    }),

  reconcileRunTimings: (history, sessionId, runId) => set(state => {
    if (state.activeSessionId !== sessionId || state.runId !== runId) return {}
    const timings = new Map(history.filter(message => message.runTiming).map(message => [message.runId, message.runTiming!]))
    const scopes = new Map(history.filter(message => message.runTiming?.sourceRunId).map(message => [message.runTiming!.sourceRunId!, message.runTiming!]))
    return { messages: state.messages.map(message => {
      const incoming = timings.get(message.runId) ?? scopes.get(message.runId)
      const current = message.runTiming
      if (!incoming || incoming.sourceRunId && incoming.sourceRunId !== runId || current && current.sourceRunId === incoming.sourceRunId && (current.lastSeq > incoming.lastSeq
        || current.lastSeq === incoming.lastSeq && (current.status === 'finished' && incoming.status !== 'finished'
          || incoming.awaitingExecution && !current.awaitingExecution && (current.activeSince || current.status !== 'unknown')))) return message
      return { ...message, runTiming: incoming }
    }) }
  }),

  applyEvent: (incomingEvent) =>
    set((state) => {
      const event = publicAgentProgressEvent(incomingEvent)
      // 重放/重连去重：只接受更新的 seq
      if (event.seq <= state.lastSeq && event.runId === state.runId) {
        return state
      }
      // A late stream from another run cannot change the current message,
      // cursor or draft lifecycle, including preparation-end cleanup.
      if (event.runId !== state.runId && (event.durableTiming !== undefined || ['run.started', 'message.start', 'execution.progress', 'activity.title', 'text.delta', 'text.final', 'reasoning.delta', 'tool.call', 'tool.result', 'tool.delta', 'tool.deferred', 'tool.preparation.end', 'step.finish', 'run.paused', 'run.question_wait', 'run.finished', 'error'].includes(event.type))) return state

      // Only accepted live transitions may advance the local request clock.
      if (state.trackLocalRequestTiming && state.motionAfterSeq !== null && event.seq > state.motionAfterSeq) useOutgoingMessages.getState().observeEvent(event)

      const timingEvent = event.durableTiming !== undefined || ['run.started', 'run.paused', 'run.question_wait', 'run.finished'].includes(event.type) || event.type === 'error' && !event.recoverable
      const timedMessages = timingEvent ? state.messages.map(message => {
        const timing = message.runTiming
        if (event.durableTiming) {
          const incoming = event.durableTiming
          if ((timing?.sourceRunId ?? message.runId) === event.runId || incoming.scopeId && timing?.scopeId === incoming.scopeId) {
            return { ...message, runTiming: incoming }
          }
          return message
        }
        if (event.durableTiming === null && (event.type === 'run.started' || event.type === 'execution.progress')) return message
        if ((timing?.sourceRunId ?? message.runId) !== event.runId) return message
        // A new durable attempt replays the original root's admission event.
        // Its actual start is supplied by the new attempt's history timing.
        if (event.type === 'run.started' && message.runId !== event.runId && timing?.scopeId?.startsWith('root:') && !event.authorContinue) return message
        return { ...message, runTiming: advanceRunTiming(timing, event) }
      }) : state.messages
      const liveToolEvent = state.motionAfterSeq !== null && event.seq > state.motionAfterSeq
        && (event.type === 'tool.delta' || event.type === 'tool.call' || event.type === 'tool.result')
      const liveReceipt = liveToolEvent ? JSON.stringify([event.messageId, 'subagentCallId' in event ? event.subagentCallId ?? null : null, event.callId]) : undefined
      const base = { lastSeq: event.seq,
        ...(liveReceipt && !state.liveToolReceiptIds.has(liveReceipt)
          ? { liveToolReceiptIds: new Set([...state.liveToolReceiptIds, liveReceipt]) } : {}), ...(timingEvent ? { messages: timedMessages } : {}),
        ...(liveToolEvent && !state.liveToolCallIds.has(event.callId)
          ? { liveToolCallIds: new Set([...state.liveToolCallIds, event.callId]) } : {}) }


      switch (event.type) {
        case 'goal.snapshot': {
          const snapshot = event.snapshot
          if (event.runId !== state.runId || snapshot.currentRunId !== event.runId || snapshot.sessionId !== state.activeSessionId
            || (state.goal && state.goalSessionId === snapshot.sessionId && (snapshot.id === state.goal.id
              ? snapshot.stateVersion < state.goal.stateVersion : snapshot.createdAt <= state.goal.createdAt))) return {}
          return { ...base, goal: snapshot, goalSessionId: snapshot.sessionId, goalMode: true }
        }
        case 'run.started':
          return { ...base, phase: 'running', agentTitle: event.agent.title }

        case 'run.question_wait':
          if (!isRunActive(state.phase)) return base
          return event.waiting ? { ...base, phase: 'awaiting_input', ...noteSessionSignal(state, 'attention') }
            : { ...base, phase: 'running', ...withoutActiveSessionSignal(state) }

        // 技能路由已由服务端完成：落到 store 才能告诉作者本轮到底用了哪些技能
        case 'skill.route':
          return {
            ...base,
            skillRoute: {
              runId: event.runId,
              phase: event.phase,
              selected: event.selected.map(({ id, name }) => ({ id, name })),
              reasonCodes: event.reasonCodes,
            },
          }

        case 'message.start': {
          const existing = state.messages.find(message => message.id === event.messageId)
          if (existing) {
            const key = `${event.runId}:${event.messageId}`, replay = restoredMessageReplay.get(key)
            if (messageBelongsToRun(existing, event.runId) && existing.role === 'assistant' && replay && !replay.started) {
              replay.started = true
              replay.seenCalls.clear()
              authorTextStreams.delete(key)
            }
            return base
          }
          return {
            ...base,
            ...(state.lastVisibleOutput?.replyOnly ? { lastVisibleOutput: null } : {}),
            messages: [
              ...state.messages,
              {
                id: event.messageId,
                runId: event.runId,
                role: 'assistant',
                goalId: event.runId === state.runId ? state.runGoalId : null,
                parts: [],
                createdAt: event.ts,
                runTiming: state.messages.find(message => (message.runTiming?.sourceRunId ?? message.runId) === event.runId)?.runTiming,
              },
            ],
          }

        }

        case 'text.delta': {
          const owned = ensureAssistantMessage(state.messages, event, state.runGoalId)
          if (!owned) return {}
          const key = `${event.runId}:${event.messageId}`
          const stream = authorTextStreams.get(key) ?? createAgentAuthorTextStream({ filterLegacyActivityHeader: true })
          authorTextStreams.set(key, stream)
          const delta = stream.push(event.delta)
          const replay = restoredMessageReplay.get(key)
          if (replay?.started) { replay.text += delta; if (delta) replay.lastPart = 'text' }
          const messages = delta ? updateMessageParts(owned, event.messageId, parts => replay?.started
            ? reconcileReplayedText(parts, replay) : appendAuthorText(parts, delta, replay?.seenCalls)) : state.messages
          const text = messages.find(message => message.id === event.messageId)?.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('') ?? ''
          return {
            ...base,
            ...(event.runId === state.runId && delta.trim()
              ? { lastVisibleOutput: { runId: event.runId, at: Date.now() }, resumeAwaitingOutput: false } : {}),
            ...(delta && !state.openReportIds.includes(event.messageId) ? { openReportIds: [...state.openReportIds, event.messageId] } : {}),
            ...(delta ? { messages, ...(state.motionAfterSeq !== null && event.seq > state.motionAfterSeq
              ? { textRevealTargets: { ...state.textRevealTargets, [event.messageId]: text } } : {}) } : {}),
          }
        }

        case 'execution.progress':
          if (state.lastVisibleOutput?.replyOnly && (event.stage === 'model' || event.stage === 'tool')) {
            return { ...base, lastVisibleOutput: null }
          }
          return base
        case 'context.usage':
          if (event.runId !== state.runId) return {}
          return { ...base, requestContext: { ...event, sessionId: state.activeSessionId } }

        case 'context.compaction': {
          if (event.runId !== state.runId) return {}
          const owned = ensureAssistantMessage(state.messages, event, state.runGoalId)
          if (!owned) return {}
          return { ...base,
            messages: updateMessageParts(owned, event.messageId, parts => {
              const previous = parts.find(part => part.type === 'context-compaction')
              if (previous?.state === 'completed' || previous?.state === event.state) return parts
              return [...parts.filter(part => part.type !== 'context-compaction'), { type: 'context-compaction', state: event.state }]
            }) }
        }
        case 'activity.title': {
          const owned = ensureAssistantMessage(state.messages, event, state.runGoalId)
          if (!owned) return {}
          return { ...base, messages: updateMessageParts(owned, event.messageId, parts => prependAgentActivityTitle(parts, event.title)) }
        }

        case 'text.final': {
          const owned = ensureAssistantMessage(state.messages, event, state.runGoalId)
          if (!owned) return {}
          authorTextStreams.delete(`${event.runId}:${event.messageId}`)
          const text = event.asReasoning ? '' : projectAgentAuthorText(normalizeAgentFinalText(event.text))
          const replay = restoredMessageReplay.get(`${event.runId}:${event.messageId}`)
          if (replay?.journalThrough !== undefined && event.seq <= replay.journalThrough) return base
          const messages = updateMessageParts(text ? owned : state.messages, event.messageId, parts =>
            event.afterTools ? appendAgentFinalTextAfterTools(parts, text) : replaceAuthorText(parts, text, replay?.seenCalls))
          const revealedText = event.afterTools
            ? messages.find(message => message.id === event.messageId)?.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('') ?? ''
            : text
          if (replay?.started) { replay.text = revealedText; replay.lastPart = 'text' }
          const previousText = state.messages.find(message => message.id === event.messageId)?.parts
            .filter(part => part.type === 'text').map(part => part.text).join('') ?? ''
          // A tool-only turn may have no rendered assistant row to finish a
          // reveal. An empty final must also clear any prior partial reveal.
          const visible = Boolean(text.trim())
          const animateText = visible && revealedText !== previousText && state.motionAfterSeq !== null && event.seq > state.motionAfterSeq
          const revealTargets = animateText || (!visible && event.messageId in state.textRevealTargets) ? { ...state.textRevealTargets } : undefined
          if (revealTargets) {
            if (animateText) revealTargets[event.messageId] = revealedText
            else delete revealTargets[event.messageId]
          }
          return {
            ...base,
            ...(visible && (event.replyOnly || revealedText !== previousText)
              ? { lastVisibleOutput: { runId: event.runId, at: Date.now(), ...(event.replyOnly ? { replyOnly: true as const } : {}) },
                resumeAwaitingOutput: false } : {}),
            ...(revealTargets ? { textRevealTargets: revealTargets } : {}),
            ...(state.openReportIds.includes(event.messageId) ? { openReportIds: state.openReportIds.filter(id => id !== event.messageId) } : {}),
            finalizedTextIds: state.finalizedTextIds.includes(event.messageId)
              ? state.finalizedTextIds : [...state.finalizedTextIds, event.messageId],
            messages,
          }
        }

        case 'reasoning.delta': {
          if (!isRunActive(state.phase)) return base
          const key = `${event.runId}:${event.messageId}`
          const replay = restoredMessageReplay.get(key)
          if (replay?.journalThrough !== undefined && event.seq <= replay.journalThrough) return base
          if (replay?.started && replay.lastPart !== 'reasoning') {
            replay.reasoning = ''
            replay.reasoningSlot++
            replay.lastPart = 'reasoning'
          }
          if (replay?.started) replay.reasoning += event.delta
          const messages = updateMessageParts(state.messages, event.messageId, parts => replay?.started
            ? reconcileReplayedReasoning(parts, replay, false, event.activity) : appendReasoningDelta(parts, event.delta, event.activity))
          return { ...base, messages,
            ...(event.activity ? { lastVisibleOutput: { runId: event.runId, at: Date.now() } } : {}) }
        }

        case 'tool.call': {
          const owned = ensureAssistantMessage(state.messages, event, event.runId === state.runId ? state.runGoalId : null)
          if (!owned) return {}
          const messages = finalizeReplayedReasoning(owned, event)
          noteReplayedTool(event)
          const isWrite = WORKSPACE_WRITE_TOOLS.has(event.toolName)
          // 子 Agent 内嵌执行内部的写工具不进主活动区（卡片已嵌套在子 Agent 容器内展示）
          const isSubagentInternal = Boolean(event.subagentCallId)
          const priorCall = state.messages.find(message => message.id === event.messageId)?.parts
            .find(part => matchesToolEvent(part, event))
          const question = event.toolName === 'ask_user' ? parseQuestionArgs(event.callId, event.args) : null
          // 同一 callId 可能先收到参数生成中的预告事件（args 为 null），再收到执行时的正式事件：按 callId upsert 保证只有一张卡片
          const existingActivity = state.workspaceActivities.some((activity) => activity.callId === event.callId && activity.messageId === event.messageId)
          return {
            ...base,
            ...(!isSubagentInternal && (!priorCall || priorCall.type === 'tool-call' && priorCall.preparing)
              ? { lastVisibleOutput: { runId: event.runId, at: Date.now() },
                  ...(event.toolName !== 'task_respond' ? { resumeAwaitingOutput: false } : {}) } : {}),
            // 进入工具执行即证明该消息正文流已结束：登记定稿，text.final 因断线重连等丢失时光标也不残留
            ...(state.openReportIds.includes(event.messageId) ? { openReportIds: state.openReportIds.filter(id => id !== event.messageId) } : {}),
            ...(state.finalizedTextIds.includes(event.messageId) ? {} : { finalizedTextIds: [...state.finalizedTextIds, event.messageId] }),
            ...(question ? { phase: 'awaiting_input' as const, pendingQuestion: question } : {}),
            ...(event.importWaiting ? { phase: 'awaiting_input' as const } : {}),
            ...(question || event.importWaiting ? noteSessionSignal(state, 'attention') : {}),
            ...(isWrite && !isSubagentInternal && !existingActivity
              ? {
                  activitiesVersion: state.activitiesVersion + 1,
                  workspaceActivities: [
                    ...state.workspaceActivities,
                    {
                      callId: event.callId,
                      messageId: event.messageId,
                      toolName: event.toolName,
                      label: getAgentToolPresentation(event.toolName).label,
                      chapterId: null,
                      deltaChars: null,
                      status: 'running' as const,
                    },
                  ],
                }
              : {}),
            messages: updateMessageParts(messages, event.messageId, (parts) => {
              const index = parts.findIndex(part => matchesToolEvent(part, event))
              const previous = index >= 0 ? parts[index] : undefined
              // Preview order is the model's proposal order. Server-inserted
              // prerequisite checks may execute first; render actual calls
              // before all remaining previews, matching the persisted journal.
              if (!previous || previous.type === 'tool-call' && previous.preparing) {
                const ordered = index >= 0 ? parts.filter((_, at) => at !== index) : [...parts]
                const previewIndex = ordered.findIndex(part => part.type === 'tool-call' && part.preparing)
                const started: AgentMessagePart = {
                  ...(previous?.type === 'tool-call' ? previous : {}),
                  type: 'tool-call', callId: event.callId, toolName: event.toolName, title: getAgentToolPresentation(event.toolName).label,
                  args: event.args ?? (previous?.type === 'tool-call' ? previous.args : null),
                  status: 'running', preparing: false,
                  ...(event.importWaiting ? { importWaiting: event.importWaiting } : {}),
                  ...(event.subagentCallId ? { subagentCallId: event.subagentCallId } : {}),
                }
                ordered.splice(previewIndex < 0 ? ordered.length : previewIndex, 0, started)
                return ordered
              }
              if (index >= 0) {
                return parts.map((part, at) =>
                  at === index && part.type === 'tool-call'
                    ? {
                        ...part,
                        toolName: event.toolName,
                        title: getAgentToolPresentation(event.toolName).label,
                        args: event.args ?? part.args,
                        preparing: false,
                        ...(event.importWaiting ? { importWaiting: event.importWaiting } : {}),
                        ...(event.subagentCallId && !part.subagentCallId ? { subagentCallId: event.subagentCallId } : {}),
                      }
                    : part,
                )
              }
              return [
                ...parts,
                {
                  type: 'tool-call',
                  callId: event.callId,
                  toolName: event.toolName,
                  title: getAgentToolPresentation(event.toolName).label,
                  args: event.args,
                  status: 'running',
                  ...(event.importWaiting ? { importWaiting: event.importWaiting } : {}),
                  ...(event.subagentCallId ? { subagentCallId: event.subagentCallId } : {}),
                },
              ]
            }),
          }
        }

        case 'tool.delta': {
          // Late or foreign previews cannot resurrect stopped tasks or settled calls.
          if (event.runId !== state.runId || !isRunActive(state.phase)) return {}
          const messages = ensureAssistantMessage(timedMessages, event, state.runGoalId)
          if (!messages) return state
          const last = messages.at(-1)
          const message = last?.id === event.messageId ? last : messages.find(item => item.id === event.messageId)
          const tail = message?.parts.at(-1)
          const existing = tail && matchesToolEvent(tail, event) ? tail : message?.parts.find(part => matchesToolEvent(part, event))
          if (existing?.type === 'tool-call' && existing.status !== 'running') return base
          const toolName = event.toolName ?? event.draft?.toolName
          return {
            ...base,
            ...(!existing && toolName ? { lastVisibleOutput: { runId: event.runId, at: Date.now() },
              ...(toolName !== 'task_respond' ? { resumeAwaitingOutput: false } : {}) } : {}),
            ...(event.draft ? { liveToolDrafts: { ...state.liveToolDrafts, [event.callId]: event.draft } } : {}),
            messages: updateMessageParts(messages, event.messageId, (parts) => {
              if (!existing && toolName) return [...parts, {
                type: 'tool-call', callId: event.callId, toolName, title: getAgentToolPresentation(toolName).label,
                args: null, status: 'running', preparing: true, progressChars: event.argsChars,
              }]
              if (existing?.type !== 'tool-call' || existing.progressChars === event.argsChars) return parts
              const next = parts.slice()
              next[existing === tail ? parts.length - 1 : parts.indexOf(existing)] = { ...existing, progressChars: event.argsChars }
              return next
            }),
          }
        }

        case 'tool.deferred':
        case 'tool.preparation.end': {
          const callIds = new Set(event.type === 'tool.deferred' ? [event.callId] : event.callIds)
          return {
            ...base,
            liveToolDrafts: Object.fromEntries(Object.entries(state.liveToolDrafts).filter(([callId]) => !callIds.has(callId))),
            messages: updateMessageParts(state.messages, event.messageId, parts => parts.filter(part =>
              !(part.type === 'tool-call' && !part.subagentCallId && callIds.has(part.callId)
                && (part.preparing || event.type === 'tool.deferred' && part.status === 'running')))),
          }
        }

        case 'subagent.progress':
          // 子 Agent 内嵌执行进度：更新到对应的 subagent_run 容器卡片
          return {
            ...base,
            messages: updateMessageParts(state.messages, event.messageId, (parts) =>
              parts.map((part) =>
                matchesToolEvent(part, event)
                  ? { ...part, subagentProgress: { step: event.step, message: event.message } }
                  : part,
              ),
            ),
          }

        case 'tool.result': {
          // A reconnect can deliver the terminal witness without its call/start.
          // Restore only this exact message/call, never another tool with the same name.
          const owned = ensureAssistantMessage(state.messages, event, event.runId === state.runId ? state.runGoalId : null)
          if (!owned) return {}
          const messages = finalizeReplayedReasoning(owned, event)
          noteReplayedTool(event)
          const extracted = activityFromDisplay(event.display)
          const subject = owned.find(message => message.id === event.messageId)
          const previousCall = subject?.parts.find(part => matchesToolEvent(part, event))
          const resultStatus = event.ok ? 'success' : 'failed'
          const settled: AgentMessagePart = {
            ...previousCall,
            type: 'tool-call', callId: event.callId, toolName: event.toolName,
            title: previousCall?.title ?? getAgentToolPresentation(event.toolName).label,
            args: previousCall ? previousCall.args : null,
            status: resultStatus, preparing: false,
            ...(event.argumentRejected ? { argumentRejected: true } : {}),
            summary: event.summary, display: event.display, durationMs: event.durationMs, reviewOutcome: event.reviewOutcome,
            ...(event.reviewedChapter ? { reviewedChapter: event.reviewedChapter } : {}),
            ...(event.subagentCallId ? { subagentCallId: event.subagentCallId } : {}),
          }
          const planReceipt = subject && planFolderWriteReceipt(subject, settled)
          const visibleResultChanged = !previousCall || previousCall.type === 'tool-call' && (previousCall.status !== resultStatus || previousCall.reviewOutcome !== event.reviewOutcome
            || projectAgentToolSummary(previousCall.summary ?? '', previousCall.status) !== projectAgentToolSummary(event.summary, resultStatus))
          const clearQuestion = state.pendingQuestion?.callId === event.callId
          const clearImport = event.toolName === 'novel_import' && state.messages.some(message => message.parts.some(part =>
            part.type === 'tool-call' && part.callId === event.callId && part.importWaiting))
          // todo_write 成功后同步待办快照并递增触发版本（驱动待办区自动展开）
          const todoUpdate =
            event.ok && event.display?.kind === 'todoList'
              ? { todos: event.display.items, todosVersion: state.todosVersion + 1 }
              : {}
          return {
            ...base,
            ...(planReceipt && !state.planFolderWriteReceipts.has(planReceipt)
              ? { planFolderWriteReceipts: new Set([...state.planFolderWriteReceipts, planReceipt]) } : {}),
            ...(!event.subagentCallId && visibleResultChanged ? { lastVisibleOutput: { runId: event.runId, at: Date.now() },
              ...(event.toolName !== 'task_respond' ? { resumeAwaitingOutput: false } : {}) } : {}),
            // 工具结果到达同样证明正文流早已结束：兜底登记定稿，确保光标不残留
            ...(state.openReportIds.includes(event.messageId) ? { openReportIds: state.openReportIds.filter(id => id !== event.messageId) } : {}),
            ...(state.finalizedTextIds.includes(event.messageId) ? {} : { finalizedTextIds: [...state.finalizedTextIds, event.messageId] }),
            ...(clearQuestion ? { phase: 'running' as const, pendingQuestion: null, ...withoutActiveSessionSignal(state) } : {}),
            ...(clearImport ? { phase: 'running' as const, ...withoutActiveSessionSignal(state) } : {}),
            ...todoUpdate,
            liveToolDrafts: event.subagentCallId ? state.liveToolDrafts : Object.fromEntries(Object.entries(state.liveToolDrafts).filter(([callId]) => callId !== event.callId)),
            workspaceActivities: [...state.workspaceActivities, ...(!event.subagentCallId
              && (WORKSPACE_WRITE_TOOLS.has(event.toolName) || event.ok && (event.display?.kind === 'chapterDiff' || event.display?.kind === 'planDiff' || qualityAppliedBodyChange(event.display)))
              && !state.workspaceActivities.some(activity => activity.callId === event.callId && activity.messageId === event.messageId)
              ? [{ callId: event.callId, messageId: event.messageId, toolName: WORKSPACE_WRITE_TOOLS.has(event.toolName) || qualityAppliedBodyChange(event.display) ? event.toolName : 'body_edit',
                  label: extracted.label ?? WRITE_TOOL_LABELS[event.toolName] ?? '正文变更', chapterId: extracted.chapterId, deltaChars: extracted.deltaChars, status: event.ok ? 'done' as const : 'failed' as const }] : [])].map((activity) =>
              !event.subagentCallId && activity.callId === event.callId && activity.messageId === event.messageId
                ? {
                    ...activity,
                    status: event.ok ? ('done' as const) : ('failed' as const),
                    label: extracted.label ?? activity.label,
                    chapterId: extracted.chapterId ?? activity.chapterId,
                    deltaChars: extracted.deltaChars ?? activity.deltaChars,
                    display: event.display,
                    before: extracted.before ?? activity.before,
                    after: extracted.after ?? activity.after,
                    summary: projectAgentToolSummary(event.summary, event.ok ? 'success' : 'failed'),
                  }
                : activity,
            ),
            messages: updateMessageParts(messages, event.messageId, (parts) => {
              const index = parts.findIndex(part => matchesToolEvent(part, event))
              return index < 0 ? [...parts, settled] : parts.map((part, at) => at === index ? settled : part)
            }),
          }
        }

        case 'permission.ask':
          if (event.taskApproved || event.authorApplied) return base
          return {
            ...base,
            phase: 'awaiting_approval',
            pendingApproval: {
              approvalId: event.approvalId,
              callId: event.callId,
              toolName: event.toolName,
              title: getAgentToolPresentation(event.toolName).label,
              args: event.args,
              allowAlways: event.allowAlways,
              expiresAt: event.expiresAt,
            },
            ...noteSessionSignal(state, 'attention'),
          }

        case 'permission.resolved':
          if (!state.pendingApproval || state.pendingApproval.callId !== event.callId
            || state.pendingApproval.approvalId !== event.approvalId) return base
          return { ...base, phase: 'running', pendingApproval: null, ...withoutActiveSessionSignal(state) }

        case 'step.finish':
          return {
            ...base,
            openReportIds: [],
            // All admitted tools have settled at a step boundary. Reconcile old/speculative
            // events and discard parameter-only drafts even when admission was blocked.
            messages: settleRunningToolParts(state.messages, '本轮已结束，未收到工具完成结果'),
            liveToolDrafts: {},
            currentTurn: event.turn,
            usage: {
              promptTokens: state.usage.promptTokens + event.usage.promptTokens,
              completionTokens: state.usage.completionTokens + event.usage.completionTokens,
              totalTokens: state.usage.totalTokens + event.usage.totalTokens,
            },
          }

        case 'run.paused':
          // 停止时正在执行的工具永远等不到 tool.result，就地收尾避免卡片一直「执行中」；
          // 用户主动停止不产生未读信号，仅撤下运行中登记
          return {
            ...base,
            phase: 'paused',
            ...(pauseExplanation(event.reason) && (!state.errorCode || event.reason === 'server_timeout' || event.reason === 'save_conflict' || event.reason === 'model_configuration_changed' || event.reason === 'custom_model_not_found' || event.reason === 'provider_routes_exhausted' || event.reason === 'provider_service_unavailable' || event.reason === 'model_receipt_pending')
              ? { errorCode: event.reason, errorMessage: pauseExplanation(event.reason), interruptionAt: event.ts } : {}),
            openReportIds: [],
            textRevealTargets: {},
            motionAfterSeq: null,
            ...(event.reason === 'model_stalled' ? { outputSummary: '模型连续多次没有生成新内容，请调整要求或重试。' } : {}),
            pendingApproval: null,
            pendingQuestion: null,
            liveToolDrafts: {},
            messages: settleRunningToolParts(timedMessages, '已停止'),
            workspaceActivities: settleRunningActivities(state.workspaceActivities),
            ...withoutRunningSession(state),
            ...(state.activeSessionId && { sessionTerminals: { ...state.sessionTerminals, [state.activeSessionId]: { runId: event.runId, at: Date.parse(event.ts) } } }),
          }

        case 'run.finished':
          // 完成（绿）不写未读信号：SSE 连着当前会话，收到 finished 时作者必然正在看，
          // 若写入信号，切走后信号才显现（绿点“突然亮”假象）；切走后才完成的绿点由 run-status 轮询层产生。
          // 异常中止（红）相反：必须当场写入并持续提示，直到作者发新提示词或任务恢复运行
          return {
            ...base,
            phase: event.status,
            ...(event.status === 'failed' && !state.errorCode ? { errorCode: 'run_failed',
              errorMessage: '任务执行中断，请重试。', interruptionAt: event.ts } : {}),
            pendingNextPromptRunId: null,
            nextPrompt: event.status === 'succeeded' && event.nextPrompt ? { runId: event.runId, text: event.nextPrompt } : null,
            ...(event.status !== 'succeeded' ? { textRevealTargets: {}, motionAfterSeq: null } : {}),
            authorEnded: event.authorEnded ?? null,
            outcome: event.outcome ?? null,
            usage: event.usage,
            outputSummary: event.outputSummary === undefined ? '' : projectAgentAuthorText(event.outputSummary),
            pendingApproval: null,
            pendingQuestion: null,
            liveToolDrafts: {},
            messages: settleRunningToolParts(timedMessages, '已中断').map(message => message.role === 'assistant' && (message.runTiming?.sourceRunId ?? message.runId) === event.runId
              ? { ...message, completedAt: event.status === 'succeeded' ? event.ts : null } : message),
            workspaceActivities: settleRunningActivities(state.workspaceActivities),
            ...(event.authorEnded?.todoItems ? { todos: event.authorEnded.todoItems, todosVersion: state.todosVersion + 1 } : {}),
            ...withoutRunningSession(state),
            ...(state.activeSessionId && { sessionTerminals: { ...state.sessionTerminals, [state.activeSessionId]: { runId: event.runId, at: Date.parse(event.ts) } } }),
            ...(event.status === 'succeeded' || event.authorEnded ? withoutActiveSessionSignal(state) : noteSessionSignal(state, 'failed')),
          }

        case 'error':
          return {
            ...base,
            errorMessage: projectAgentToolSummary(event.message, 'failed'),
            errorCode: event.code,
            interruptionAt: event.ts,
            ...(event.recoverable
              ? {}
              : {
                  phase: 'failed' as const,
                  openReportIds: [],
                  textRevealTargets: {},
                  motionAfterSeq: null,
                  liveToolDrafts: {},
                  messages: settleRunningToolParts(timedMessages, '已中断'),
                  workspaceActivities: settleRunningActivities(state.workspaceActivities),
                  // 不可恢复错误可能没有后续的 run.finished，这里就把红点落下
                  ...noteSessionSignal(state, 'failed'),
                }),
          }

        default:
          return base
      }
    }),
}))

export function isRunActive(phase: AgentRunPhase): boolean {
  return phase === 'starting' || phase === 'running' || phase === 'awaiting_approval' || phase === 'awaiting_input'
}

/** API history is a saved journal, never disposable scaffolding for SSE replay. */
export function restoreActiveRunHistory(messages: AgentUIMessage[], runId: string, sessionId: string, todoSnapshot?: AgentTodoSnapshot | null, runGoalId?: string | null, activeRunLastSeq?: number, activeRunHistoryThroughSeq?: number) {
  const store = useAgentStore.getState()
  store.restoreMessages(messages, sessionId, todoSnapshot)
  store.resumeRun(runId, sessionId, runGoalId, activeRunLastSeq === undefined ? undefined : { historyThrough: Math.max(activeRunHistoryThroughSeq ?? 0, activeRunLastSeq), journalThrough: activeRunHistoryThroughSeq })
}

/** A failed older HTTP read cannot discard a newer run or a same-session journal. */
export function failSessionHistoryHydration(sessionId: string, expectedRunId: string | null): boolean {
  const store = useAgentStore.getState()
  if (store.loadedSessionId && store.loadedSessionId !== sessionId || store.activeSessionId && store.activeSessionId !== sessionId
    || store.runId !== expectedRunId || isRunActive(store.phase) && store.activeSessionId === sessionId) return false
  if (store.loadedSessionId === sessionId) return true
  if (store.hydratingSessionId !== sessionId) return false
  store.restoreMessages([], null)
  return true
}
