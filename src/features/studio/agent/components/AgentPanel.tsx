import { FoldAction } from '../../mobile/FoldActions'
import { loadWithNetworkRetry } from '@/app/resource-load'
import { lazyPage } from '@/app/lazy-page'
import { isStudioPocketViewport } from '@/lib/handheld'
import {localContextLabels} from '../../context-display'
import { useTouchMessage } from './TouchMessage'
import SelectionAction from '../../components/SelectionAction'
import { InkOrigin } from '../../../ink-assistant/InkOrigin'
import { wakeInkConversation } from '../../../ink-assistant/ink-studio-sync'
import { deviceRequestId } from '../device-runtime-support'
import { useDeviceHealth } from '../device-execution-client'
import { executionWaitLabel, executionWaitTarget } from '../execution-wait'
import { isContinuationRequest } from '../../../../../shared/agent-continuation.js'
import { getAgentToolPresentation } from '../../../../../shared/agent-tool-presentation.js'
import type { AgentModelSelection } from '../../../../../shared/contracts/agent-model-assignments.js'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import { StudioPresence } from '@/features/studio/components/StudioPresence'
import { studioPhoneRequired } from '@/features/account/studio-phone-access'
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  CircleAlert,
  CircleCheck,
  Copy,
  FolderClosed,
  GitBranch,
  History,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  PencilLine,
  Pin,
  ShieldCheck,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  Wrench,
  Workflow,
  X,
} from 'lucide-react'

import { useWorkConversation } from '../../components/work-conversation-context'
import { WorkConversationRestore } from '../../components/WorkConversationRestore'
import { Skeleton } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast-context'
import { COPY_TASK_ID_LABEL, UNSAVED_TASK_ID_HINT, copyStudioTaskId } from '../../lib/copy-task-id'
import { copyToClipboard } from '@/lib/clipboard'
import { cn } from '@/lib/utils'
import { useShellStore } from '@/store/useShellStore'
import type {
  AgentAttachmentMeta,
  AgentGoalSnapshot,
  AgentRollbackImpactPreview,
  AgentSession,
  AgentStreamEvent,
  AgentUIMessage,
  CreativeFreedom,
  EntityId,
  PendingAgentQuestion,
  StoryCompilerMode,
} from '../../../../../shared/contracts/index.js'
import { readCreditResetCardCommand } from '../../../../../shared/credit-reset-card-command.js'
import { fetchCustomModels, fetchReferral } from '@/features/account/credits-api'
import { useModelCreditSummary } from '@/features/account/use-model-prices'
import type { NovelImportModelSelection } from '../../../../../shared/contracts/novel-import.js'
import { isPlainRunContinuation, liveInputRequest } from '../../../../../shared/contracts/agent-queue.js'
import { AgentCreditLimitCard } from './AgentCreditLimit'
import { useAgentCreditLimit } from '../hooks/use-agent-credit-limit'
import InviteCreditsDialog from '@/features/account/InviteCreditsDialog'
import ConfirmDialog from '../../components/ConfirmDialog'
import DangerConfirmDialog from '../../components/DangerConfirmDialog'
import ImageLightbox from '../../components/ImageLightbox'
import { getNovelSkills } from '../../api'

import {
  AgentApiError,
  agentAccountGuard,
  enqueueAgentRequest,
  fetchAgentQueue,
  actOnAgentQueue,
  actOnAgentGoal,
  createAgentGoal,
  createAgentGoalForNovel,
  deleteAgentSession,
  deleteAgentSessionMessage,
  fetchAgentSessionMessages,
  fetchAgentSessionPendingQuestion,
  fetchAgentGoal,
  fetchAgentGoalCapabilities,
  fetchAgentSessions,
  fetchRollbackImpactPreview,
  fetchSessionsRunStatus,
  forkAgentSession,
  renameAgentSession,
  rollbackAgentSessionMessage,
  startAgentLoopRun,
  updateAgentGoal,
  type ContinueAgentLoopRunModel,
} from '../agentApi'
import { projectOutgoingMessages, unconfirmedStart, useOutgoingMessages } from '../outgoing-messages'
import { unknownRunTiming } from '../../../../../shared/agent-timing.js'
import { discardAgentRunHistory, isRunActive, readSessionMessagesCache, restoreActiveRunHistory, failSessionHistoryHydration, useAgentStore, type ComposerReference } from '../agentStore'
import { selectAgentActivityRunActive, selectAgentGoalView, selectAgentPanelPhase } from '../goal-selectors'
import { formatSessionTime, getMessageText, shouldKeepLiveSessionMessages, skillPhaseLabel } from '../lib/panel-helpers'
import { useAgentStream } from '../useAgentStream'
import { useMissingNextPrompt } from '../useMissingNextPrompt'
import { resolveComposerModelEffort, useAgentModelPreference } from '../useAgentModelPreference'
import { useAgentGoalStream } from '../useAgentGoalStream'
import { useGoalBarVisibility } from '../useGoalBarVisibility'
import { openGoalEntry } from '../goal-entry'
import { projectBlockTimings, projectMessages, shouldRenderAuthorMessage } from '../lib/message-projection'
import { activityAnswerText, activityReportVisibility, hasVisibleActivityText } from '../lib/activity-groups'
import { previewPreface, useActivityPresentation, usePreparationHandoff } from '../lib/use-activity-presentation'
import MobileConversationScrollbar from './MobileConversationScrollbar'
import { AgentReturnOrb } from './AgentReturnOrb'
import { useConversationDistance } from './use-conversation-distance'
import { useMessageScroll } from './use-message-scroll'
import { useComposerInset } from './use-composer-inset'
import { useRunControls, type ContinueModelIntent } from './use-run-controls'
import { exportReplies } from '../lib/export-replies'
import { AgentExport } from './AgentExport'
import { AgentInterruptionNotice } from './AgentInterruptionNotice'
import { interruptionMessage, isCustomModelInterruption, pauseExplanation } from '../../../../../shared/agent-interruption'
import { AgentConnectionNotice } from './AgentConnectionNotice'
import { AgentActivityBar } from './AgentActivityBar'
import { MessageTime, UserMessageActions } from './MessageActions'
import { AgentComposer } from './AgentComposer'
import { AgentGoalBar } from './AgentGoalBar'
import { GoalEditorDialog, type GoalEditBase } from './GoalEditorDialog'
import { AgentQueueTray } from './AgentQueueTray'
import type { ActivityChapters } from './AuthorActivityParts'
import { AuthorRequestBubble } from './AuthorRequestBubble'
import { ModelChangeNotice } from './ModelChangeNotice'
import { useProcessingHint } from '../useProcessingHint'
import { AgentWaitNotice, AuthorThinking } from './AuthorThinking'
import { AgentProcessRegion } from './AgentProcessRegion'
import { useMessageBlockExpansion } from './use-message-block-expansion'
import { AgentPermissionCard } from './AgentPermissionCard'
import { AgentQuestionCard } from './AgentQuestionCard'
import AgentEmptyWelcome, { AgentWelcomeSuggestions, AgentWelcomeTitle } from './AgentEmptyWelcome'
import './agent-welcome-layout.css'
import ChevoinkAgentMark from './ChevoinkAgentMark'

function historyRevisionKey(sessionId: string, head: Pick<import('../../../../../shared/contracts/agent-queue.js').AgentQueueSnapshot, 'latestRunId' | 'latestRunStatus' | 'historyRevision'>) {
  return JSON.stringify([sessionId, head.latestRunId, head.latestRunStatus, head.historyRevision])
}

const loadAuthorActivity = () => import('./AuthorActivityParts')
const CONVERSATION_SKELETON_DELAY_MS = 120
const INITIAL_HISTORY_RUN_LIMIT = 10
const AuthorActivityParts = lazyPage(loadAuthorActivity, module => module.AuthorActivityParts)
const AuthorActivitySummary = lazyPage(loadAuthorActivity, module => module.AuthorActivitySummary)
const AuthorProgressText = lazyPage(loadAuthorActivity, module => module.AuthorProgressText)

/**
 * Agent Loop 主面板（plan/13 §5）：
 * - 消息流由 SSE 事件实时构建，历史通过 /sessions/:id/messages 恢复
 * - 状态栏展示模式/轮次/token；paused/failed 提供"继续"续跑
 */

type AgentPanelProps = {
  voiceScopeKey?: string
  voiceDisabled?: boolean
  mobileScrollbar?: boolean
  layoutIdentity?: string
  /** 未建会话时为 null，首次发送前通过 ensureSession 懒创建 */
  sessionId: EntityId | null
  novelId: EntityId
  /** 空对话欢迎区使用真实作品名；占位作品会展示“创建小说”引导。 */
  novelName: string
  initializingNovel?: boolean
  emptyStateSeed?: string
  chapterId?: EntityId | null
  activityChapters?: ActivityChapters
  coverAssets?: ReadonlyArray<{ id: string; imageUrl: string }>
  questionAuthorId?: string
  ensureSession: () => Promise<EntityId>
  onSessionNamed?: (sessionId: string, title: string) => void
  /** SSE 事件透传：宿主据此同步章节树/编辑器等工作区状态 */
  onStreamEvent?: (event: AgentStreamEvent) => void
  onRemoteTurnCompleted?: (messages: AgentUIMessage[]) => void
  /** 待审查变更总数（正文审查 + 计划审查）：驱动工作区变更头部的接受/拒绝按钮 */
  pendingReviewCount?: number
  reviewBusy?: boolean
  /** 一键接受全部待审变更 / 拒绝并撤回（宿主弹自定义确认框） */
  onApproveAllReviews?: () => void
  onRejectAllReviews?: () => void
  /** 历史任务对话：点击列表项切换会话 */
  onSelectSession?: (sessionId: EntityId) => void
  /** 历史列表删除会话成功后回调：宿主同步移除对应任务窗口，避免僵尸 sessionId 写回本地快照 */
  onSessionDeleted?: (sessionId: EntityId) => void
  /** 新建任务对话：宿主重置 sessionId 为 null（首次发送时懒创建） */
  onNewSession?: () => void
  /** 无会话目标由后端原子创建 session 后，宿主提升本地草稿作用域。 */
  onGoalSessionCreated?: (sessionId: EntityId, objective: string) => void
  /** 从某条对话切出分支成功：宿主把新会话登记为任务窗口并切过去 */
  onTaskForked?: (session: AgentSession) => void
  /** 回退成功后宿主刷新工作区（章节树/编辑器/小说信息） */
  onWorkspaceRollback?: () => void
  onClose?: () => void
  className?: string
  taskStatus?: { available: boolean; dockId?: string; toggle: () => void }
  /** 手机工作台在视图导航下保留紧凑的 Agent 任务控件行。 */
  mobileIntegratedHeader?: boolean
  /** 桌面端顶栏展示当前任务标题（替代 Chevoink Agent 标识位），空则回退「新任务」。 */
  taskTitle?: string | null
  /** 标题提示中的作品名与视角。 */
  taskSubtitle?: string | null
  /** 当前任务的置顶、重命名和分支操作。 */
  onPinTask?: () => void
  onRenameTask?: (title: string) => void
  onOpenBranches?: () => void
  /** Work 桌面端由全局任务顶栏承载标题与操作，避免重复出现第二条 Agent 顶栏。 */
  hideHeader?: boolean
  /** “+”菜单可直接选择的目录/计划/章节；章节正文由输入框按需读取。 */
  referenceOptions?: Array<Omit<ComposerReference, 'offset'>>
  /** 桌面端由工作区左下角统一承载额度提醒；手机端没有该侧栏时在输入框上方展示。 */
  showEmptySuggestions?: boolean
  /** 宿主正在异步解析当前任务窗口的会话（切换作品/首载/快照与服务端合并）：
      期间 sessionId 尚未定案，禁止渲染空态欢迎页，避免欢迎页在中间态显示数百毫秒 */
  sessionResolving?: boolean
  taskReadNotice?: { message: string; retry: () => void }
  onOpenStudioSettings?: (section: 'general' | 'models' | 'operations' | 'archives') => void
  /** 打开技能区：输入框「+」菜单里发现需要新建/导入/启用技能时直达。 */
  onOpenSkills?: () => void
  onCoverModelSelection?: (selection: AgentModelSelection | undefined) => void
  directImport?: { runId: string; callId?: string }
  onImportModelSelection?: (novelId: string, selection: NovelImportModelSelection | null) => void
}

const taskMenuItem = 'flex min-h-9 w-full items-center gap-2 px-2.5 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-45'

function ConversationSkeleton() {
  return <div role="status" aria-label="正在载入对话" className="w-full space-y-7 py-4">
    <div aria-hidden="true" className="ml-auto w-2/5 max-w-64 rounded-[18px] bg-[var(--surface-muted)] px-4 py-3">
      <Skeleton className="h-2.5 w-4/5" />
    </div>
    <div aria-hidden="true" className="space-y-3">
      <Skeleton className="mb-5 h-2.5 w-20" />
      <Skeleton className="h-3 w-11/12" />
      <Skeleton className="h-3 w-4/5" />
      <Skeleton className="h-3 w-7/12" />
    </div>
  </div>
}

export function AgentPanel({
  voiceScopeKey,
  voiceDisabled = false,
  mobileScrollbar = false,
  layoutIdentity,
  sessionId,
  novelId,
  novelName,
  initializingNovel = false,
  emptyStateSeed,
  chapterId,
  activityChapters,
  coverAssets,
  questionAuthorId,
  ensureSession,
  onSessionNamed,
  onStreamEvent,
  onRemoteTurnCompleted,
  pendingReviewCount = 0,
  reviewBusy = false,
  onApproveAllReviews,
  onRejectAllReviews,
  onSelectSession,
  onSessionDeleted,
  onNewSession,
  onGoalSessionCreated,
  onTaskForked,
  onWorkspaceRollback,
  onClose,
  className,
  taskStatus,
  mobileIntegratedHeader = false,
  taskTitle,
  taskSubtitle,
  onPinTask,
  onRenameTask,
  onOpenBranches,
  hideHeader = false,
  showEmptySuggestions = true,
  sessionResolving = false,
  taskReadNotice,
  onOpenStudioSettings,
  onOpenSkills,
  onCoverModelSelection,
  onImportModelSelection, directImport,
  referenceOptions = [],
}: AgentPanelProps) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const copyableTaskId = sessionResolving ? null : sessionId
  const workConversation = useWorkConversation()
  const dockExpanded = workConversation.activityDock === 'expanded'
  const dockAction = dockExpanded ? '折叠任务状态' : '展开任务状态'
  const userId = useShellStore((state) => state.sessionUser?.id)
  const needsVerifiedPhone = useShellStore((state) => studioPhoneRequired(state.sessionUser))
  const runId = useAgentStore((state) => state.runId)
  const runGoalId = useAgentStore((state) => state.runGoalId)
  const phase = useAgentStore((state) => state.phase)
  const interruptionAt = useAgentStore((state) => state.interruptionAt)
  const authorEnded = useAgentStore((state) => state.authorEnded)
  const completedNextPrompt = useAgentStore((state) => state.nextPrompt)
  const requestMissingNextPrompt = useMissingNextPrompt(sessionId)
  const resumeableRunId = useAgentStore((state) => state.resumeableRunId)
  const canonicalMessages = useAgentStore((state) => state.messages)
  // The opening accompanies the first live draft, before the provider's
  // final message. It is view-only and never advances the journal cursor.
  const [opening, setOpening] = useState<Extract<AgentStreamEvent, { type: 'tool.delta' }> | null>(null)
  const openReportIds = useAgentStore(state => state.openReportIds)
  const previewMessages = useMemo(() => {
    if (!opening?.draft || opening.runId !== runId || !isRunActive(phase)) return canonicalMessages
    const { preface, callId, draft: { toolName }, argsChars } = opening
    return canonicalMessages.map(message => {
      if (message.id !== opening.messageId || message.runId !== runId || message.role !== 'assistant'
        || message.parts.some(part => part.type === 'tool-call' && part.callId === callId)) return message
      const parts = previewPreface(message.parts, preface, openReportIds.includes(message.id))
      parts.push({ type: 'tool-call', callId, toolName, title: getAgentToolPresentation(toolName).label,
        status: 'running', preparing: true, args: null, progressChars: argsChars })
      return { ...message, parts }
    })
  }, [canonicalMessages, opening, phase, runId, openReportIds])
  const hydratingSessionId = useAgentStore((state) => state.hydratingSessionId)
  const storeLoadedSessionId = useAgentStore((state) => state.loadedSessionId)
  const outgoing = useOutgoingMessages(state => state.items)
  const requestClocks = useOutgoingMessages(state => state.requestClocks)
  const sendScope = voiceScopeKey ?? `${novelId}:${sessionId ?? 'new'}`
  const projectedMessages = useMemo(() => projectOutgoingMessages(storeLoadedSessionId === sessionId ? previewMessages : [], outgoing, sendScope, novelId, sessionId, requestClocks), [previewMessages, outgoing, sendScope, novelId, sessionId, storeLoadedSessionId, requestClocks])
  const messages = useMemo(() => !directImport ? projectedMessages : projectedMessages.map(message =>
    message.runId !== directImport.runId || message.role !== 'assistant' ? message : {
      ...message, parts: message.parts.map(part => part.type === 'tool-call' && part.callId === directImport.callId && part.importWaiting
        ? { ...part, title: '正在导入', importWaiting: undefined } : part),
    }), [projectedMessages, directImport])
  const currentTurn = useAgentStore(state => state.currentTurn)
  const displayedMessages = usePreparationHandoff(messages, isRunActive(phase) ? runId : null, currentTurn)
  const lastUserRequest = [...messages].reverse().find(message => message.role === 'user' && !message.liveInput)
  const deliveryErrorRef = useRef<{ clientRequestId: string; scope: string; sessionId: string | null; message: string } | null>(null)
  const { recentConversationText, blockInfoById, blockByAuthorId, lastAssistantId, modelChanges, lastUserId } = useMemo(() => projectMessages(displayedMessages), [displayedMessages])
  const textRevealTargets = useAgentStore(state => state.textRevealTargets)
  const resumeAwaitingOutput = useAgentStore(state => state.resumeAwaitingOutput)
  const liveToolReceiptIds = useAgentStore(state => state.liveToolReceiptIds)
  const exportsByMessage = useMemo(() => exportReplies(displayedMessages, blockInfoById, liveToolReceiptIds),
    [displayedMessages, blockInfoById, liveToolReceiptIds])
  const finishTextReveal = useAgentStore(state => state.finishTextReveal)
  const pendingApproval = useAgentStore((state) => state.pendingApproval)
  const streamedQuestion = useAgentStore((state) => state.pendingQuestion)
  const questionOwner = questionAuthorId ?? userId
  const pendingQuestionKey = useMemo(() => ['agent', 'pending-question', questionOwner, sessionId] as const, [questionOwner, sessionId])
  const pendingQuestionQuery = useQuery({
    queryKey: pendingQuestionKey,
    queryFn: ({ signal }) => fetchAgentSessionPendingQuestion(sessionId!, signal),
    enabled: Boolean(questionOwner && sessionId),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => query.state.data?.question ? 5_000 : false,
    retry: false,
  })
  const questionFetchError = pendingQuestionQuery.error
  const questionAccessLost = questionFetchError instanceof AgentApiError && [401, 403, 404].includes(questionFetchError.status)
  const savedQuestion = pendingQuestionQuery.isFetchedAfterMount && !questionAccessLost ? pendingQuestionQuery.data?.question ?? null : null
  const pendingQuestion = storeLoadedSessionId === sessionId && !pendingApproval
    ? (streamedQuestion && !streamedQuestion.longWait ? streamedQuestion : savedQuestion)
    : null
  const [historyReadIssue, setHistoryReadIssue] = useState<{ sessionId: string; partial?: true } | null>(null)
  const historyIssue = historyReadIssue?.sessionId === sessionId ? historyReadIssue : null
  const conversationReady = messages.length > 0
  const conversationLoading = !conversationReady && (sessionId
    ? storeLoadedSessionId !== sessionId && !historyIssue
    : sessionResolving)
  const { scrollRef, scrollContentRef, returnFrameRef, pinnedToBottomRef, lastScrollTopRef, handleMessagesScroll, captureRemoteViewport } = useMessageScroll({
    scopeKey: sendScope, messages, pendingApproval, pendingQuestion, conversationLoading, collapsed: workConversation.collapsed,
    revealingText: Object.keys(textRevealTargets).length > 0,
  })
  useTouchMessage(scrollRef, sendScope)
  const refreshPendingQuestion = useCallback(() => {
    if (!questionOwner || !sessionId) return
    // A request issued before a stop, new question or terminal commit may
    // still be in flight when the corresponding stream event arrives.
    void queryClient.cancelQueries({ queryKey: pendingQuestionKey, exact: true }).then(() =>
      queryClient.invalidateQueries({ queryKey: pendingQuestionKey, exact: true }))
  }, [pendingQuestionKey, queryClient, questionOwner, sessionId])
  const clearPendingQuestion = useCallback((requestId: string) => {
    queryClient.setQueryData<{ question: PendingAgentQuestion | null }>(pendingQuestionKey, previous =>
      previous?.question?.requestId === requestId ? { question: null } : previous)
    refreshPendingQuestion()
  }, [pendingQuestionKey, queryClient, refreshPendingQuestion])
  const errorMessage = useAgentStore((state) => state.errorMessage)
  const errorCode = useAgentStore((state) => state.errorCode)
  const workspaceActivities = useAgentStore((state) => state.workspaceActivities)
  const activitiesVersion = useAgentStore((state) => state.activitiesVersion)
  const todos = useAgentStore((state) => state.todos)
  const todosVersion = useAgentStore((state) => state.todosVersion)
  // 本轮服务端技能路由结果：让作者看得见 Agent 到底用了哪些技能
  const skillRoute = useAgentStore((state) => state.skillRoute)
  const goal = useAgentStore((state) => state.goal)
  const goalSessionId = useAgentStore((state) => state.goalSessionId)
  const setGoalSnapshot = useAgentStore((state) => state.setGoalSnapshot)
  const setGoalMode = useAgentStore((state) => state.setGoalMode)

  const viewSession = useRef(sessionId)
  viewSession.current = sessionId
  const paginationOwner = useRef({ scope: sendScope, sessionId })
  if (paginationOwner.current.scope !== sendScope || paginationOwner.current.sessionId !== sessionId) paginationOwner.current = { scope: sendScope, sessionId }
  const paginationEffects = useRef<{ frame?: number; timer?: number }>({})
  useEffect(() => () => {
    if (paginationEffects.current.frame !== undefined) cancelAnimationFrame(paginationEffects.current.frame)
    if (paginationEffects.current.timer !== undefined) clearTimeout(paginationEffects.current.timer)
  }, [sendScope])
  const viewScope = useRef(voiceScopeKey)
  viewScope.current = voiceScopeKey
  const resumedAttempt = useRef<{ sessionId: string; previousRunId: string; runId: string; eventStartSeq?: number } | null>(null)
  const recordResumedAttempt = useCallback((previousRunId: string, resumedRunId: string, eventStartSeq?: number) => {
    if (sessionId) resumedAttempt.current = { sessionId, previousRunId, runId: resumedRunId, eventStartSeq }
  }, [sessionId])
  const disconnectObservedRun = useRef<() => void>(() => {})
  const terminalProbe = useRef<{ runId: string | null; at: number }>({ runId: null, at: 0 })
  const reconcileActiveStreamError = useCallback((candidateRunId: string) => {
    if (!sessionId) return
    const live = useAgentStore.getState()
    if (live.activeSessionId !== sessionId || live.runId !== candidateRunId || !isRunActive(live.phase)) return
    const now = Date.now()
    if (terminalProbe.current.runId === candidateRunId && now - terminalProbe.current.at < 1_500) return
    terminalProbe.current = { runId: candidateRunId, at: now }
    const admission = resumedAttempt.current
    void fetchSessionsRunStatus([sessionId]).then(({ statuses }) => {
      if (viewSession.current !== sessionId || admission !== resumedAttempt.current) return
      const current = useAgentStore.getState()
      const remote = statuses[sessionId]
      if (
        !remote ||
        current.activeSessionId !== sessionId ||
        current.runId !== candidateRunId ||
        !isRunActive(current.phase)
      ) return
      if (remote.runId !== candidateRunId) {
        // Another attempt may have superseded a disconnected observer.
        // Let the queue observer confirm the latest attempt and its history.
        void queryClient.invalidateQueries({ queryKey: ['agent-queue', sessionId], exact: true })
        return
      }
      if (admission?.sessionId === sessionId && admission.runId === candidateRunId
        && admission.previousRunId === candidateRunId && admission.eventStartSeq !== undefined) {
        // An in-place retry shares its run ID with the earlier pause. Only the journal establishes the attempt.
        void queryClient.invalidateQueries({ queryKey: ['agent-queue', sessionId], exact: true })
        return
      }
      current.syncRemoteRunStatuses({ [sessionId]: remote })
      if (!isRunActive(useAgentStore.getState().phase)) {
        disconnectObservedRun.current()
        void queryClient.invalidateQueries({ queryKey: ['agent-queue', sessionId], exact: true })
      }
    }).catch(() => {
      // EventSource 会继续按 Last-Event-ID 重连；状态查询失败不能把任务误判为中止。
    })
  }, [queryClient, sessionId])
  const liveCreditRejection = useRef<() => void>(() => {})
  const configurationHandler = useRef<(event: Extract<AgentStreamEvent, { type: 'run.configuration' }>) => void>(() => {})
  const preferenceRefresh = useRef<() => void>(() => {})
  const lastTerminal = useRef<{ runId: string; seq: number; observedAt: number } | null>(null)
  const streamGeneration = useRef(0)
  const streamedLongQuestionId = streamedQuestion?.longWait ? streamedQuestion.requestId : undefined
  // These transitions include persisted terminal status discovered after a
  // dropped final SSE frame and a replayed long-wait request after reconnect.
  useEffect(() => {
    if (storeLoadedSessionId === sessionId && (streamedLongQuestionId || runId && ['paused', 'succeeded', 'failed', 'cancelled'].includes(phase))) {
      refreshPendingQuestion()
    }
  }, [phase, refreshPendingQuestion, runId, sessionId, storeLoadedSessionId, streamedLongQuestionId])
  const goalSnapshotHandler = useCallback((streamSessionId: string, snapshot: AgentGoalSnapshot | null, sequence: number) => {
    if (viewSession.current === streamSessionId) setGoalSnapshot(snapshot, streamSessionId, sequence)
  }, [setGoalSnapshot])
  const pendingConversation = useRef<{ sessionId: string; again: boolean } | null>(null)
  const refreshConversation = useCallback((changedSessionId: string) => {
    if (viewSession.current !== changedSessionId || document.visibilityState === 'hidden') return
    if (wakeInkConversation(queryClient, changedSessionId)) return
    if (pendingConversation.current?.sessionId === changedSessionId) {
      pendingConversation.current.again = true
      return
    }
    const filter = { queryKey: ['agent-queue', changedSessionId], exact: true }
    const reading = { sessionId: changedSessionId, again: queryClient.isFetching(filter) > 0 }
    pendingConversation.current = reading
    void (async () => {
      try {
        await queryClient.invalidateQueries(filter, { cancelRefetch: false })
        while (reading.again && pendingConversation.current === reading && viewSession.current === changedSessionId && document.visibilityState !== 'hidden') {
          reading.again = false
          await queryClient.invalidateQueries(filter, { cancelRefetch: false })
        }
      } finally {
        if (pendingConversation.current === reading) pendingConversation.current = null
      }
    })()
  }, [queryClient])
  const pendingDraft = useRef<typeof opening>(null)
  const previewOwner = useRef<typeof opening>(null)
  const handleStreamEvent = useCallback((event: AgentStreamEvent) => {
    if (event.type === 'tool.delta' && event.previewOnly) {
      const owner = previewOwner.current
      if (owner?.messageId !== event.messageId || owner.runId !== event.runId || owner.callId !== event.callId) {
        if (!useAgentStore.getState().messages.some(message => message.id === event.messageId && message.runId === event.runId
          && !message.parts.some(part => part.type === 'tool-call' && part.callId === event.callId))) return
        previewOwner.current = event
        pendingDraft.current = event
        setOpening(event)
        return
      }
      if (pendingDraft.current?.messageId === event.messageId && pendingDraft.current.runId === event.runId) {
        pendingDraft.current = event
        return
      }
    }
    if (event.type === 'tool.call' || event.type === 'tool.result' || event.type === 'message.start'
      || event.type === 'run.paused' || event.type === 'run.finished' || event.type === 'error') {
      const settles = (current: typeof opening) => current?.runId === event.runId && (event.type === 'message.start'
        ? current.messageId !== event.messageId : event.type === 'tool.call' || event.type === 'tool.result' ? current.callId === event.callId : true)
      if (settles(pendingDraft.current)) pendingDraft.current = null
      if (settles(previewOwner.current)) previewOwner.current = null
      setOpening(current => settles(current) ? null : current)
    }
    if (event.type === 'error' && event.code === 'credits_exhausted' && event.runId === useAgentStore.getState().runId) liveCreditRejection.current()
    if (event.type === 'run.started') streamGeneration.current++
    if (event.type === 'message.start' && event.messageId.startsWith('live-reply-') && sessionId) refreshConversation(sessionId)
    if (event.type === 'run.paused' || event.type === 'run.finished' || (event.type === 'error' && !event.recoverable)) {
      streamGeneration.current++
      lastTerminal.current = { runId: event.runId, seq: event.seq, observedAt: Date.now() }
      // A resume hint on another device can arrive before this connection delivers the pause.
      if (event.type === 'run.paused' && sessionId) refreshConversation(sessionId)
    }
    if (event.type === 'run.configuration') configurationHandler.current(event)
    if (event.type === 'tool.result' && (event.toolName === 'agent_configure' || event.toolName === 'model_assign')) preferenceRefresh.current()
    onStreamEvent?.(event)
  }, [onStreamEvent, refreshConversation, sessionId])
  const { connect, disconnect, reconnectingRunId, reconnectAttempt, reconnectStatus, wait } = useAgentStream(handleStreamEvent, reconcileActiveStreamError)
  disconnectObservedRun.current = disconnect
  const { connect: connectGoal, disconnect: disconnectGoal } = useAgentGoalStream(goalSnapshotHandler, refreshConversation)
  const goalCapabilitiesQuery = useQuery({
    queryKey: ['agent-goal-capabilities'],
    queryFn: fetchAgentGoalCapabilities,
    enabled: true,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const goalCreationEnabled = goalCapabilitiesQuery.data?.enabled === true
  const queueQuery = useQuery({ queryKey: ['agent-queue', sessionId], queryFn: ({ signal }) => fetchAgentQueue(sessionId!, signal), enabled: Boolean(sessionId), refetchInterval: 30_000, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always' })
  const queueRetry = useRef<{ signature: string; id: string } | null>(null)

  useEffect(() => {
    if (!sessionId) {
      disconnectGoal()
      setGoalSnapshot(null, null)
      return
    }
    const current = useAgentStore.getState()
    const sameSession = current.goalSessionId === sessionId
    if (!sameSession) {
      setGoalSnapshot(null, sessionId, 0)
    }
    connectGoal(sessionId, sameSession ? current.goalEventSequence : 0)
    let cancelled = false
    void fetchAgentGoal(sessionId).then(snapshot => {
      if (!cancelled && viewSession.current === sessionId) setGoalSnapshot(snapshot, sessionId, 0)
    }).catch(() => {
      // SSE remains the live source; the next reconnect will provide a snapshot.
    })
    return () => {
      cancelled = true
      disconnectGoal()
    }
  }, [connectGoal, disconnectGoal, sessionId, setGoalSnapshot])

  const appliedHistory = useRef<string | null>(null)
  const pendingHistoryRetry = useRef<{ revision: string; attempts: number } | null>(null)
  const recordHistoryRead = useCallback((scope: string, revision: string | null, pending?: true) => {
    setHistoryReadIssue(pending ? { sessionId: scope, partial: true } : null)
    if (pending) {
      appliedHistory.current = null
      if (revision && pendingHistoryRetry.current?.revision !== revision) pendingHistoryRetry.current = { revision, attempts: 0 }
    } else {
      pendingHistoryRetry.current = null
      if (revision) appliedHistory.current = revision
    }
  }, [])
  const observedLiveInput = useRef<string | null>(null)
  // Server dispatch works even with no browser open. Discover each new run and
  // hydrate its history before connecting, including runs finished between polls.
  useEffect(() => {
    const head = queueQuery.data
    if (!sessionId || !head) return
    const latestId = head.latestRunId
    const live = useAgentStore.getState()
    if (live.loadedSessionId !== sessionId || live.hydratingSessionId === sessionId) return
    const revision = historyRevisionKey(sessionId, head)
    const resumed = resumedAttempt.current
    if (resumed?.sessionId === sessionId && resumed.runId !== latestId
      && (latestId === resumed.previousRunId || !latestId && resumed.runId === live.runId && isRunActive(live.phase))) return
    const sameActive = Boolean(latestId && live.runId === latestId && isRunActive(live.phase))
    const remoteActive = ['running', 'queued', 'awaiting_approval'].includes(head.latestRunStatus ?? '')
    const liveKey = head.liveInputMessageId && JSON.stringify([sessionId, latestId, head.liveInputMessageId, head.liveInputRevision ?? 0])
    const missingLiveInput = Boolean(liveKey && observedLiveInput.current !== liveKey)
    // EventSource cannot surface a rejected HTTP cursor. Only probe on a
    // repeated handshake failure, using the existing authenticated history GET.
    const verifyCursor = sameActive && remoteActive && reconnectingRunId === latestId && reconnectAttempt === 2 && live.lastSeq > 0
    if (sameActive && (!head.latestRunStatus || remoteActive) && !missingLiveInput && !verifyCursor) { appliedHistory.current = revision; return }
    if (!head.historyRevision && (!latestId || live.messages.some(message => message.runId === latestId)) && !verifyCursor) return
    // A pause and same-id resume may both happen between two observer polls.
    const stopped = lastTerminal.current
    const verifyResume = remoteActive && !sameActive && stopped?.runId === latestId && queueQuery.dataUpdatedAt > (stopped?.observedAt ?? 0)
    if (appliedHistory.current === revision && !verifyResume && !missingLiveInput && !verifyCursor) return
    if (!latestId && !live.messages.length) { appliedHistory.current = revision; return }
    const pendingRetry = pendingHistoryRetry.current
    if (pendingRetry?.revision === revision && !verifyResume && !missingLiveInput) {
      if (pendingRetry.attempts >= 3) return
      pendingRetry.attempts++
    }
    let cancelled = false
    // A slow history read survives repeated wakeups. The scoped key prevents old sessions sharing results.
    void queryClient.fetchQuery({
      queryKey: ['agent', 'observed-run-history', sessionId, revision, liveKey, verifyCursor ? live.lastSeq : null],
      queryFn: async () => {
        const generation = streamGeneration.current
        const loadedRuns = new Set(live.messages.map(message => message.runId))
        if (latestId) loadedRuns.add(latestId)
        const runLimit = Math.min(200, Math.max(INITIAL_HISTORY_RUN_LIMIT, loadedRuns.size))
        return { generation, payload: await fetchAgentSessionMessages(sessionId, { runLimit }) }
      },
      staleTime: 0,
      gcTime: 0,
    }).then(({ generation, payload }) => {
      if (cancelled || viewSession.current !== sessionId || generation !== streamGeneration.current || resumed !== resumedAttempt.current) return
      if (!payload.activeRunId && resumed?.sessionId === sessionId && resumed.runId === latestId
        && resumed.previousRunId === latestId && resumed.eventStartSeq !== undefined
        && (payload.terminalRunLastSeq ?? 0) <= resumed.eventStartSeq) return
      if (payload.historyHead && (payload.historyHead.latestRunId !== latestId
        || head.historyRevision && historyRevisionKey(sessionId, payload.historyHead) !== revision && !(missingLiveInput && payload.activeRunId === latestId && sameActive))) return
      if (payload.activeRunId && payload.activeRunId !== latestId) return
      const now = useAgentStore.getState()
      if (now.loadedSessionId !== sessionId || (now.runId !== live.runId && isRunActive(now.phase))) return
      const expiredCursor = verifyCursor && now.lastSeq === live.lastSeq && payload.observerIndependent
        && payload.activeRunId === now.runId && payload.historyHead?.latestRunId === now.runId
        && payload.activeRunLastSeq !== undefined && payload.activeRunLastSeq < now.lastSeq && !payload.historySyncPending
      if (!expiredCursor && payload.activeRunId && now.runId === payload.activeRunId && isRunActive(now.phase)) {
        const existing = new Map(now.messages.map(message => [message.id, message]))
        if (payload.messages.some(message => message.liveInput && message.role === 'user' &&
          (!existing.has(message.id) || message.inkSender && existing.get(message.id)?.inkSender !== message.inkSender))) {
          captureRemoteViewport()
        }
        now.mergeLiveInputs(sessionId, payload.messages)
        if (liveKey && payload.messages.some(message => message.id === head.liveInputMessageId)) observedLiveInput.current = liveKey
        return
      }
      if (shouldKeepLiveSessionMessages(now.runId, now.phase, now.activeSessionId, sessionId)) {
        // Another device can begin a new turn while we were offline for the old turn's final frame.
        const last = payload.messages.at(-1)
        const observedRun = payload.historyHead?.latestRunId ?? payload.activeRunId ?? payload.resumeRunId ?? last?.runTiming?.sourceRunId ?? last?.runId
        if (!latestId || observedRun !== latestId || (remoteActive && !payload.activeRunId)) return
        if (payload.historySyncPending) {
          recordHistoryRead(sessionId, revision, payload.historySyncPending)
          return
        }
      }
      // Keep pages the reader explicitly loaded before this recent-history window.
      const overlap = payload.messages[0] ? now.messages.findIndex(message => message.id === payload.messages[0].id) : -1
      const coveredRuns = new Set(payload.messages.map(message => message.runId))
      const older = overlap > 0 && payload.pagination?.hasMore
        ? now.messages.slice(0, overlap).filter(message => !coveredRuns.has(message.runId)) : []
      const keepOlderPages = older.length > 0
      const history = keepOlderPages ? [...older, ...payload.messages] : payload.messages
      captureRemoteViewport()
      if (!keepOlderPages && payload.pagination) setOlderPagination({ hasMore: payload.pagination.hasMore, before: payload.pagination.earliestRunStartedAt })
      recordHistoryRead(sessionId, revision, payload.historySyncPending)
      if (payload.activeRunId) {
        // A continued run keeps its id. Replaying a previous pause would close the new subscription.
        if (expiredCursor) {
          disconnect()
          lastTerminal.current = null
        }
        const cursor = Math.max(payload.activeRunReplayAfterSeq ?? 0, lastTerminal.current?.runId === payload.activeRunId ? lastTerminal.current.seq : 0)
        restoreActiveRunHistory(history, payload.activeRunId, sessionId, payload.todoSnapshot, payload.runGoalId, payload.activeRunLastSeq, payload.activeRunHistoryThroughSeq)
        connect(payload.activeRunId, cursor, undefined, payload.observerIndependent)
      } else {
        disconnect()
        now.restoreMessages(history, sessionId, payload.todoSnapshot, payload.nextPrompt,
          head.latestRunStatus === 'completed' ? latestId : undefined, payload.pendingNextPromptRunId)
        if (latestId && head.latestRunStatus === 'completed' && now.runId === latestId && isRunActive(now.phase)
          && !now.runGoalId && !payload.authorEnded) requestMissingNextPrompt(latestId, payload.nextPrompt?.text, !now.localAdmission)
        now.setAuthorEnded(payload.authorEnded ?? null)
        now.setRunOutcome(payload.outcome ?? null)
        now.noteResumeableRun(payload.resumeRunId ?? null, payload.interruption, payload.resumeInputSupported)
        const visibleIds = new Set(history.map(message => message.id))
        const removed = now.messages.filter(message => !visibleIds.has(message.id))
        onRemoteTurnCompleted?.([...removed, ...payload.messages.filter(message => (message.runTiming?.sourceRunId ?? message.runId) === latestId)])
      }
    }).catch(() => { /* Next queue poll retries; never erase existing history. */ })
    return () => { cancelled = true }
  }, [sessionId, storeLoadedSessionId, hydratingSessionId, phase, queueQuery.data, queueQuery.dataUpdatedAt, queryClient, connect, disconnect, reconnectingRunId, reconnectAttempt, onRemoteTurnCompleted, captureRemoteViewport, requestMissingNextPrompt, recordHistoryRead])

  // 开始/结束时仅同步当前任务清单；请求期间有新待办事件或切换任务则丢弃响应。
  const todoSyncStage = phase === 'starting' ? null : isRunActive(phase) ? 'active' : 'settled'
  useEffect(() => {
    if (!sessionId || !runId || !todoSyncStage) return
    let cancelled = false
    const version = useAgentStore.getState().todosVersion
    void fetchAgentSessionMessages(sessionId, { runLimit: 1 }).then(payload => {
      if (cancelled || viewSession.current !== sessionId) return
      const current = useAgentStore.getState()
      current.reconcileRunTimings(payload.messages, sessionId, runId)
      if (payload.todoSnapshot) current.reconcileTodoSnapshot(payload.todoSnapshot, sessionId, runId, version)
      if (current.activeSessionId === sessionId && current.runId === runId && current.phase === 'succeeded' && payload.nextPrompt?.runId === runId) {
        useAgentStore.setState({ nextPrompt: payload.nextPrompt })
      }
    }).catch(() => { /* 保留直播进度，刷新历史时再次校准。 */ })
    return () => { cancelled = true }
  }, [sessionId, runId, todoSyncStage])

  // 更早对话分页：每页最多 50 轮 run，用户手动点击顶部按钮加载更早内容
  const [olderPagination, setOlderPagination] = useState<{ hasMore: boolean; before: string | null } | null>(null)
  const [pendingOlderPages, setPendingOlderPages] = useState<Array<{ before: string; insertedIds: Set<string> }>>([])
  const [loadingOlder, setLoadingOlder] = useState(false)
  useLayoutEffect(() => { setLoadingOlder(false); setOlderPagination(null); setPendingOlderPages([]) }, [sendScope])
  const [historyReadAttempt, setHistoryReadAttempt] = useState(0)
  const retryHistorySession = useRef<string | null>(null)
  const refreshHistory = useCallback(() => {
    if (!sessionId) return
    retryHistorySession.current = sessionId
    pendingHistoryRetry.current = null
    setHistoryReadIssue(current => current?.sessionId === sessionId && current.partial ? current : null)
    setHistoryReadAttempt(value => value + 1)
  }, [sessionId])
  useEffect(() => {
    if (!sessionId || !historyIssue || historyIssue.partial) return
    const resumeRead = () => { if (document.visibilityState === 'visible') refreshHistory() }
    window.addEventListener('online', resumeRead)
    document.addEventListener('visibilitychange', resumeRead)
    return () => {
      window.removeEventListener('online', resumeRead)
      document.removeEventListener('visibilitychange', resumeRead)
    }
  }, [sessionId, historyIssue, refreshHistory])
  const historyReadNotice = historyIssue ? {
    message: historyIssue.partial ? '部分对话仍待同步。' : '对话记录暂未同步。',
    retry: refreshHistory,
  } : null
  const [conversationSkeleton, setConversationSkeleton] = useState<{ sessionId: string | null; visible: boolean }>({ sessionId: null, visible: false })
  useEffect(() => {
    if (!conversationLoading) {
      setConversationSkeleton({ sessionId, visible: false })
      return
    }
    setConversationSkeleton({ sessionId, visible: false })
    const timer = window.setTimeout(() => setConversationSkeleton({ sessionId, visible: true }), CONVERSATION_SKELETON_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [conversationLoading, sessionId])
  const showConversationSkeleton = conversationLoading && conversationSkeleton.sessionId === sessionId && conversationSkeleton.visible
  const conversationLoadPhase = showConversationSkeleton ? 'skeleton' : conversationLoading ? 'pending' : 'ready'
  const reportConversationLoad = workConversation.setConversationLoadPhase
  useLayoutEffect(() => {
    reportConversationLoad?.(conversationLoadPhase)
    return () => reportConversationLoad?.('ready')
  }, [conversationLoadPhase, reportConversationLoad])
  const hasCapsules = conversationReady && (workspaceActivities.length > 0 || todos.length > 0 || pendingReviewCount > 0)
  // Keep the visible row for its grid transition, never a previous task's controls.
  const { rendered: capsuleScope } = useStudioPresence(hasCapsules && !dockExpanded ? sendScope : null, 230)
  const taskStatusAvailable = taskStatus?.available
  const composerScopePending = conversationLoading || (sessionResolving && !voiceScopeKey)
  const decisionVisible = storeLoadedSessionId === sessionId && conversationReady && !conversationLoading && !workConversation.collapsed
  const visibleQuestion = decisionVisible ? pendingQuestion : null
  const visibleApproval = decisionVisible ? pendingApproval : null
  const questionRunId = visibleQuestion && 'runId' in visibleQuestion ? visibleQuestion.runId : runId
  const questionDraftKey = visibleQuestion && questionOwner && sessionId && questionRunId
    ? `chevoink:question-draft:v1:${JSON.stringify([questionOwner, sessionId,
      visibleQuestion.requestId ? ['request', visibleQuestion.requestId] : ['call', questionRunId, visibleQuestion.callId]])}`
    : undefined
  const questionCoverImages = useMemo(() => {
    if (!visibleQuestion) return undefined
    const ids = new Set((visibleQuestion.questions ?? [visibleQuestion]).flatMap(({ options }) =>
      options.flatMap(({ coverAssetId }) => coverAssetId ? [coverAssetId] : [])))
    if (!ids.size) return undefined
    const images = new Map<string, string>()
    for (const asset of coverAssets ?? []) {
      if (ids.has(asset.id)) images.set(asset.id, asset.imageUrl)
    }
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type !== 'tool-call' || part.status !== 'success' || part.display?.kind !== 'coverImages') continue
        for (const { id, url } of part.display.images) {
          if (ids.has(id)) images.set(id, url)
        }
      }
    }
    return images
  }, [visibleQuestion, coverAssets, messages])
  const [actionError, setActionError] = useState<string | null>(null)
  const [goalBusy, setGoalBusy] = useState(false)
  const [goalEditorOpen, setGoalEditorOpen] = useState(false)
  const [goalEditorInitialObjective, setGoalEditorInitialObjective] = useState<string | undefined>(undefined)
  const [goalError, setGoalError] = useState<string | undefined>(undefined)
  const goalEditorEpoch = useRef(0)
  useEffect(() => {
    goalEditorEpoch.current += 1
    setGoalEditorOpen(false)
    setGoalEditorInitialObjective(undefined)
    setGoalBusy(false)
    setGoalError(undefined)
  }, [sessionId, goal?.id])
  const continueModelRef = useRef<ContinueModelIntent | null>(null)
  function chooseContinueModel(model: ContinueAgentLoopRunModel | undefined, effortOnly = false) {
    const target = runId ?? resumeableRunId
    if (!target || !model) return
    // An effort change cannot authorize a different endpoint or refresh a stale pick.
    if (effortOnly && model.modelTier === 'custom') {
      const prior = continueModelRef.current
      if (prior?.runId === target && prior.model.customModelId === model.customModelId && !prior.model.creditRecoveryOnly) {
        continueModelRef.current = { runId: target, model: { ...prior.model, reasoningEffort: model.reasoningEffort } }
      }
      return
    }
    const picked = model.modelTier === 'custom' && model.customModelId
      ? customModelsQuery.data?.models.find(item => item.id === model.customModelId) : undefined
    continueModelRef.current = { runId: target, model: picked?.revision ? { ...model, customModelRevision: picked.revision } : model }
  }
  const { stoppingRunId, continuingRunId,
    handleStop, handleContinue, handleResolveApproval, handleResolveQuestion } = useRunControls({
    runId, resumeableRunId, sessionId, authorId: questionOwner, phase, pendingApproval, pendingQuestion, connect, setActionError,
    refreshPendingQuestion, clearPendingQuestion, refreshHistory, onResumedAttempt: recordResumedAttempt,
    onCreditExhausted: () => { setAdmissionCreditBlock({ scope: sendScope, code: 'credits_exhausted' }); liveCreditRejection.current() },
    selectedModelRef: continueModelRef,
  })
  // 任务「更多」菜单与重命名弹窗（原 StudioCommandBar 任务三点按钮迁入）
  const [taskMenuOpen, setTaskMenuOpen] = useState(false)
  const [taskRenaming, setTaskRenaming] = useState(false)
  const [taskTitleDraft, setTaskTitleDraft] = useState('')
  const taskMenuRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!taskMenuOpen) return
    const close = (event: MouseEvent) => { if (!taskMenuRef.current?.contains(event.target as Node)) setTaskMenuOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [taskMenuOpen])
  const qualityMode: StoryCompilerMode = 'premium'
  /** 用户气泡附件图片的大图预览 */
  const [attachmentPreview, setAttachmentPreview] = useState<{ url: string; name: string } | null>(null)
  const [admissionCreditBlock, setAdmissionCreditBlock] = useState<{scope: string; code: string} | null>(null)
  useEffect(() => { setAdmissionCreditBlock(null) }, [runId, phase, sendScope])
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false)
  const [inviteCopied, setInviteCopied] = useState(false)
  const autoCopyInviteRef = useRef(false)

  // 历史任务对话列表
  const [historyOpen, setHistoryOpen] = useState(false)
  useEffect(()=>{
    if(!historyOpen||!mobileIntegratedHeader||!isStudioPocketViewport())return
    const closeIfOutside=(event:MouseEvent)=>{
      const el=event.target
      if(!(el instanceof Element)||el.closest('.agent-task-history, [aria-label="展开或收起历史任务对话"], [data-workspace-confirm-dialog]'))return
      setHistoryOpen(false)
    }
    const dismissHistory=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||document.querySelector('[data-workspace-confirm-dialog],dialog[open]')||event.target instanceof HTMLInputElement)return
      event.preventDefault()
      setHistoryOpen(false)
      document.querySelector<HTMLButtonElement>('[data-agent-mobile-header] button[aria-haspopup="dialog"]')?.focus({preventScroll:true})
    }
    document.addEventListener('click',closeIfOutside,true)
    document.addEventListener('keydown',dismissHistory)
    return ()=>{
      document.removeEventListener('click',closeIfOutside,true)
      document.removeEventListener('keydown',dismissHistory)
    }
  },[historyOpen,mobileIntegratedHeader])
  const [sessions, setSessions] = useState<AgentSession[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')

  // 消息操作：悬停复制展开删除/回退；移动端长按展开；复制成功短暂打勾
  const [touchActionsId, setTouchActionsId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'deleteMessage'; messageId: string }
    | { kind: 'rollbackMessage'; messageId: string }
    | { kind: 'deleteSession'; sessionId: string; title: string }
    | null
  >(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  // 回退影响预览：弹窗打开时拉取，与服务端执行共享同一分类逻辑
  const [rollbackPreview, setRollbackPreview] = useState<RollbackPreviewState | null>(null)
  // 操作成功提示（如回退后保留已发布章节）：下次操作或发送时清除
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [acceptedContinuation, setAcceptedContinuation] = useState<string>()
  const reconcileOutgoingDelivery = useCallback(() => {
    if (storeLoadedSessionId !== sessionId) return
    const failure = deliveryErrorRef.current
    if (failure && (failure.scope === sendScope || Boolean(sessionId && failure.sessionId === sessionId))
      && canonicalMessages.some(message => message.role === 'user' && message.clientRequestId === failure.clientRequestId)) {
      deliveryErrorRef.current = null
      if (actionError === failure.message) {
        setActionError(null)
        setActionNotice('请求已由服务端接纳。')
      }
    }
    useOutgoingMessages.getState().reconcile(canonicalMessages, sendScope, novelId, sessionId)
  }, [storeLoadedSessionId, sessionId, sendScope, canonicalMessages, actionError, novelId])
  useEffect(reconcileOutgoingDelivery, [reconcileOutgoingDelivery, outgoing])
  // 分支溯源：本会话是副本时后端随消息一起返回，用于底部「从聊天中继续」提示
  const [forkInfo, setForkInfo] = useState<{ sessionId: string; forkedAt: string | null } | null>(null)
  // 待确认的分支创建：messageId 为空表示从整段对话切分支
  const [forkTarget, setForkTarget] = useState<{ messageId: string | null } | null>(null)
  const [forkBusy, setForkBusy] = useState(false)
  const longPressTimerRef = useRef<number | null>(null)
  const copyResetTimerRef = useRef<number | null>(null)
  // 懒创建会话：首次发送时 sessionId 从 null 变为新建 id，此时正在流式输出，需跳过历史恢复避免冲掉直播消息
  const lazySessionRef = useRef<string | null>(null)

  const goalView = selectAgentGoalView({ goal, goalSessionId, sessionId, runId, resumeableRunId, phase, runGoalId })
  const goalBar = useGoalBarVisibility(userId, sessionId, goalView.goal)
  const panelPhase = selectAgentPanelPhase(goalView, phase)
  const waitingQuestion = pendingQuestion && 'runId' in pendingQuestion && pendingQuestion.state === 'waiting' ? pendingQuestion : null
  const active = isRunActive(panelPhase) || Boolean(waitingQuestion)
  const stoppingCurrentRun = stoppingRunId !== null && (stoppingRunId === runId || stoppingRunId === waitingQuestion?.runId)
  const observingInterrupted = Boolean(runId && runId === reconnectingRunId)
  const livePresentationRun = active && !stoppingCurrentRun && !observingInterrupted ? runId : null
  const recordedContinuation = queueQuery.data?.latestRunId === runId ? queueQuery.data?.liveInputContinuationId : undefined
  const presentation = useActivityPresentation(displayedMessages, textRevealTargets, livePresentationRun, pendingApproval?.callId, liveToolReceiptIds,
    phase !== 'awaiting_input' && !pendingQuestion && !pendingApproval ? openReportIds : undefined, recordedContinuation ?? acceptedContinuation, opening)
  const draftRowReady = Boolean(opening && opening.runId === livePresentationRun && presentation.groups.byMessage.get(opening.messageId)?.has(opening.callId))
  useLayoutEffect(() => {
    if (!draftRowReady || !opening || opening.runId !== runId || !isRunActive(phase)) return
    // The transcript may still be painting a report. Start the viewer only
    // once this actual writing row is in the presented group projection.
    const ticket = requestAnimationFrame(() => {
      const draft = pendingDraft.current
      if (draft?.messageId !== opening.messageId || draft.runId !== runId || draft.callId !== opening.callId) return
      pendingDraft.current = null
      onStreamEvent?.(draft)
    })
    return () => cancelAnimationFrame(ticket)
  }, [draftRowReady, opening, runId, phase, onStreamEvent])
  const presentedRevealTargets = presentation.revealTargets
  useEffect(() => {
    if (!presentedRevealTargets || presentedRevealTargets === textRevealTargets) return
    for (const [id, text] of Object.entries(textRevealTargets)) {
      if (presentedRevealTargets[id] === undefined) finishTextReveal(id, text)
    }
  }, [presentedRevealTargets, textRevealTargets, finishTextReveal])
  const settlingBlocks = useMemo(() => {
    const ids = Object.keys(presentedRevealTargets ?? {})
    if (presentation.motion.messageId) ids.push(presentation.motion.messageId)
    return new Set(ids.map(id => blockInfoById.get(id)?.firstId))
  }, [presentedRevealTargets, presentation.motion.messageId, blockInfoById])
  const activityGroups = presentation.groups
  const replySettling = Boolean(lastAssistantId && settlingBlocks.has(blockInfoById.get(lastAssistantId)?.firstId))
  const nextPrompt = !replySettling && completedNextPrompt && sessionId && storeLoadedSessionId === sessionId
    && (panelPhase === 'idle' || panelPhase === 'succeeded' && runId === completedNextPrompt.runId)
    && (!lastUserRequest?.delivery || lastUserRequest.delivery.status === 'sent' && lastUserRequest.runId === completedNextPrompt.runId)
    && !queueQuery.data?.items.length
    ? completedNextPrompt : null
  const blockTimings = useMemo(() => projectBlockTimings(messages, blockInfoById, active ? runId : null), [messages, blockInfoById, active, runId])
  const { isExpanded: isBlockExpanded, toggle: toggleBlock } = useMessageBlockExpansion({
    sessionId, messages, blocks: blockInfoById, goalView, phase: panelPhase, runId: runId ?? resumeableRunId,
  })
  const activityRunActive = !stoppingCurrentRun && !observingInterrupted && selectAgentActivityRunActive(goalView, phase)
  const working = activityRunActive && (panelPhase === 'starting' || panelPhase === 'running') && !pendingApproval && !pendingQuestion
  const deviceHealth = useDeviceHealth()
  const activeTiming = useMemo(() => {
    if (!working || !runId) return
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message.runTiming && (message.runTiming.sourceRunId ?? message.runId) === runId) return message.runTiming
    }
  }, [working, runId, messages])
  const executionWait = working && runId && !wait && !observingInterrupted && !stoppingCurrentRun
    ? executionWaitLabel(activeTiming, deviceHealth, queueQuery.data?.latestRunId === runId && queueQuery.data.latestRunStatus === 'queued')
    : undefined
  const waitTarget = executionWait && runId ? executionWaitTarget(presentation.messages, runId, blockInfoById) : undefined
  const showResumeThinking = Boolean(continuingRunId) || working && resumeAwaitingOutput
  const liveInputWaiting = useMemo(() => {
    if (!working || !runId) return undefined
    // Only this task's visible reply to the author can end the wait. Old
    // tools and prose may still arrive while the input is being picked up.
    let durableWorkStarted = false
    for (let index = presentation.messages.length - 1; index >= 0; index--) {
      const message = presentation.messages[index]
      if (message.runId !== runId && message.runTiming?.sourceRunId !== runId) continue
      if (message.role === 'user' && message.liveInput && message.delivery?.status !== 'failed') {
        return durableWorkStarted && (message.id === acceptedContinuation || message.id === recordedContinuation) ? undefined : message.id
      }
      if (message.role !== 'assistant' || !/^(?:live-reply-|dm-)/.test(message.id)) continue
      const visible = hasVisibleActivityText(message.parts, activityReportVisibility(presentation.reports.get(message.id), true))
        || message.parts.some(part => part.type === 'tool-call' && !part.preparing && !part.subagentCallId)
      if (!visible) continue
      if (message.id.startsWith('live-reply-')) break
      durableWorkStarted = true
    }
  }, [presentation.messages, presentation.reports, working, runId, acceptedContinuation, recordedContinuation])
  const lastBlock = lastAssistantId ? blockInfoById.get(lastAssistantId) : undefined
  const lastActivity = working && runId ? activityGroups.lastGroupByRun.get(runId) : undefined
  // Keep the existing tool animation in charge until it hands off. Only an
  // already visible, silent reply needs the same fallback as an opening wait.
  const silentReply = useProcessingHint(displayedMessages, livePresentationRun, panelPhase, !working,
    Boolean((lastActivity || lastBlock?.hasAuthorOutput && livePresentationRun && lastBlock.runIds?.includes(livePresentationRun))
      && !Object.keys(presentedRevealTargets ?? {}).length && !presentation.motion.groupId && !presentation.motion.ticket))
  const currentActivity = activityRunActive && runId ? activityGroups.activeByRun.get(runId) : undefined
  const continuingActivity = working && runId ? activityGroups.continuingByRun.get(runId) : undefined
  // The painted activity owns the loading indication, including gaps between calls.
  const waitReason = working && wait?.runId === runId ? wait.reason : null
  const correcting = lastActivity && !lastActivity.closed && !lastActivity.completed && lastActivity.calls.at(-1)?.argumentRejected
  const activityVisible = Boolean(waitReason || currentActivity || continuingActivity || correcting || presentation.motion.groupId)
  const resuming = showResumeThinking && goalView.ownedRun || working && lastUserRequest?.runId === runId
    && lastUserRequest.parts.some(part => part.type === 'text' && isContinuationRequest(part.text)) && !lastBlock?.hasAuthorOutput
  const showThinkingAfterRun = !executionWait && !activityVisible && !liveInputWaiting && (showResumeThinking || resuming || silentReply
    || working && presentation.waitingAfterFailure && !presentation.motion.ticket && !presentation.motion.text)
  const toolMotion = waitReason || showThinkingAfterRun || (!activityVisible && liveInputWaiting) || stoppingCurrentRun || observingInterrupted
    ? { ...presentation.motion, suspended: true as const } : presentation.motion
  const creditSummaryQuery = useModelCreditSummary(active ? 20_000 : 60_000)
  const { exhausted, reportExhausted } = useAgentCreditLimit(creditSummaryQuery.data, creditSummaryQuery.dataUpdatedAt)
  liveCreditRejection.current = () => { reportExhausted(); void creditSummaryQuery.refetch() }
  const creditBlock = admissionCreditBlock?.scope === sendScope ? admissionCreditBlock.code : errorCode
  const refetchCredits = creditSummaryQuery.refetch
  const previousActiveRef = useRef(active)
  const customModelsQuery = useQuery({ queryKey: ['credits', 'custom-models'], queryFn: fetchCustomModels, staleTime: 30_000 })
  useEffect(() => {
    if (isCustomModelInterruption(errorCode)) void queryClient.invalidateQueries({ queryKey: ['credits', 'custom-models'] })
  }, [errorCode, interruptionAt, queryClient])
  const modelPreference = useAgentModelPreference(novelId, sessionId, voiceScopeKey, {
    builtIn: creditSummaryQuery.data?.models, custom: customModelsQuery.data?.models,
  })
  const windowConfiguration = modelPreference.windowConfiguration
  const creativeFreedom = windowConfiguration.configuration.creativeFreedom
  const setCreativeFreedom = (value: CreativeFreedom) => { void windowConfiguration.update({ creativeFreedom: value }).catch(() => {}) }
  const { modelTier, customModelId, reasoningSelections, inheritMain, explicit: modelSelectionExplicit } = modelPreference
  const selectedBuiltIn = modelTier === 'custom' ? undefined : creditSummaryQuery.data?.models.find(model => model.tier === modelTier)
  const usesOwnOrFreeModel = modelTier === 'custom' || selectedBuiltIn?.multiplier === 0
  // Window preferences can refresh independently of the run already admitted.
  const activeFreeRun = useRef<string | null>(null)
  const modelReady = !sessionResolving && !modelPreference.loading && !modelPreference.catalogPending
  useLayoutEffect(() => {
    if (!active) activeFreeRun.current = null
    else if (modelReady && usesOwnOrFreeModel) activeFreeRun.current = runId
  }, [active, modelReady, runId, usesOwnOrFreeModel])
  const quotaDialogOpen = !needsVerifiedPhone && exhausted && !creditSummaryQuery.data?.suspended
    && modelReady && (selectedBuiltIn?.multiplier ?? 0) > 0 && !(active && runId && activeFreeRun.current === runId)
  const referralQuery = useQuery({
    queryKey: ['credits', 'referral'],
    queryFn: fetchReferral,
    staleTime: 60_000,
    enabled: inviteDialogOpen || quotaDialogOpen,
  })
  configurationHandler.current = event => {
    modelPreference.applyConfiguration(event)
  }
  preferenceRefresh.current = () => {
    void queryClient.invalidateQueries({ queryKey: ['agent', 'window-configuration'] })
    void queryClient.invalidateQueries({ queryKey: ['agent', 'model-assignments'] })
  }
  // 与技能区共享同一份缓存；skill2 未开通时接口直接报错，此处静默让「+」菜单不展示技能分组
  const skillsQuery = useQuery({
    queryKey: ['studio', novelId, 'skills'],
    queryFn: () => getNovelSkills(novelId),
    staleTime: 30_000,
    retry: false,
  })
  // 只列出真正可被路由装载的技能：未启用或未发布的版本手动指定也不会生效
  const pinnableSkills = useMemo(
    () => (skillsQuery.data?.items ?? []).filter((skill) => skill.enabled && skill.status === 'active'),
    [skillsQuery.data],
  )

  const selectedModelCapability = modelTier === 'custom'
    ? customModelsQuery.data?.models.find((model) => model.id === customModelId)
    : selectedBuiltIn
  const selectedModelKey = modelTier === 'custom' ? `custom:${customModelId ?? ''}` : `tier:${modelTier}`
  const savedReasoningEffort = reasoningSelections[selectedModelKey]
  const selectedReasoningEffort = resolveComposerModelEffort(modelPreference.preferredEffort, modelSelectionExplicit || inheritMain,
    savedReasoningEffort, selectedModelCapability)
  const coverModelReady = modelReady && !modelPreference.missing && !modelPreference.unavailable && !modelPreference.loadError
  useLayoutEffect(() => {
    onCoverModelSelection?.(coverModelReady && modelTier !== 'basic' && (modelTier !== 'custom' || customModelId)
      ? { modelTier, ...(modelTier === 'custom' && customModelId ? { customModelId } : {}), reasoningEffort: selectedReasoningEffort }
      : undefined)
  }, [onCoverModelSelection, coverModelReady, modelTier, customModelId, selectedReasoningEffort])
  useEffect(() => {
    // Import follows the active composer. The server chooses a supported
    // lightweight effort without changing the user's writing preference.
    onImportModelSelection?.(novelId, modelTier === 'custom'
      ? customModelId ? { kind: 'custom', customModelId } : null
      : modelTier === 'basic' ? { kind: 'basic' } : { kind: 'builtin', modelTier })
  }, [novelId, modelTier, customModelId, onImportModelSelection])

  const openGoalEditor = useCallback((initialObjective?: string) => {
    goalEditorEpoch.current += 1
    setGoalEditorInitialObjective(initialObjective)
    setGoalError(undefined)
    setGoalEditorOpen(true)
  }, [])

  const handleGoalAction = useCallback(async (action: 'pause' | 'cancel') => {
    if (!goal || !sessionId) {
      if (action === 'cancel') setGoalMode(false)
      else setGoalError('当前没有可操作的目标。')
      return
    }
    setGoalBusy(true)
    setGoalError(undefined)
    try {
      const snapshot = await actOnAgentGoal(sessionId, goal.id, {
        requestId: deviceRequestId(), expectedStateVersion: goal.stateVersion, action,
      })
      setGoalSnapshot(snapshot, sessionId)
      if (action === 'cancel') setGoalMode(false)
    } catch (error) {
      const message = error instanceof Error ? error.message : '目标操作失败，请稍后重试。'
      setGoalError(message)
      setActionError(message)
    } finally {
      setGoalBusy(false)
    }
  }, [goal, sessionId, setGoalMode, setGoalSnapshot])

  const handleGoalResume = useCallback(async () => {
    if (!goal || !sessionId) {
      setGoalError('当前没有可继续的目标。')
      return
    }
    if (goalBusy) return
    setGoalBusy(true)
    setGoalError(undefined)
    setActionError(null)
    try {
      const snapshot = await actOnAgentGoal(sessionId, goal.id, {
        requestId: deviceRequestId(), expectedStateVersion: goal.stateVersion, action: 'resume',
      })
      if (viewSession.current !== sessionId || useAgentStore.getState().goal?.id !== goal.id) return
      setGoalSnapshot(snapshot, sessionId)
      useAgentStore.getState().clearError()
      return true
    } catch (error) {
      if (viewSession.current !== sessionId || useAgentStore.getState().goal?.id !== goal.id) return
      const message = error instanceof Error ? error.message : '目标继续失败，请稍后重试。'
      setGoalError(message)
      setActionError(message)
    } finally {
      if (viewSession.current === sessionId && useAgentStore.getState().goal?.id === goal.id) setGoalBusy(false)
    }
  }, [goal, goalBusy, sessionId, setGoalSnapshot])

  const handleGoalSubmit = useCallback(async (objective: string, attachments: AgentAttachmentMeta[], freedom: CreativeFreedom, selectedQualityMode: StoryCompilerMode, pinnedSkillIds: string[], pinnedSubagentId?: string) => {
    const checkAccount = agentAccountGuard()
    if (goal && goal.status !== 'cancelled' && goal.status !== 'completed') {
      openGoalEditor(objective)
      return
    }
    setGoalBusy(true)
    setGoalError(undefined)
    setActionError(null)
    try {
      await windowConfiguration.ready()
      checkAccount()
      const picked = modelPreference.hasPickedModel()
      const input = {
        requestId: deviceRequestId(),
        objective,
        options: {
          mode: 'build' as const,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          attachments: attachments.length > 0 ? attachments : undefined,
          creativeFreedom: freedom,
          qualityMode: selectedQualityMode,
          ...(!inheritMain ? {
            modelTier: modelTier === 'basic' ? undefined : modelTier,
            customModelId: modelTier === 'custom' ? customModelId ?? undefined : undefined,
            reasoningEffort: selectedReasoningEffort,
            ...(modelPreference.sendModelExplicit ? { modelSelectionExplicit: true as const } : {}),
            ...(picked ? { composerModelPicked: true as const } : {}),
          } : {}),
          pinnedSkillIds: pinnedSkillIds.length > 0 ? pinnedSkillIds : undefined,
          pinnedSubagentId,
        },
      }
      const snapshot = sessionId
        ? await createAgentGoal(sessionId, input)
        : await createAgentGoalForNovel(novelId, input)
      checkAccount()
      if (picked) modelPreference.acknowledgePick()
      setGoalSnapshot(snapshot, snapshot.sessionId, 0, true)
      setGoalMode(false)
      if (!sessionId) {
        // Creation already succeeded; a preference save failure must not replay it.
        try { await windowConfiguration.promote(snapshot.sessionId, modelPreference.fallback) }
        catch (error) { setActionError(error instanceof Error ? error.message : '窗口配置保存失败。') }
        checkAccount()
        onGoalSessionCreated?.(snapshot.sessionId, objective)
      }
    } catch (error) {
      checkAccount()
      const message = error instanceof Error ? error.message : '目标创建失败，请稍后重试。'
      setGoalError(message)
      setActionError(message)
      throw error
    } finally {
      setGoalBusy(false)
    }
  }, [customModelId, goal, inheritMain, modelPreference, modelTier, novelId, onGoalSessionCreated, openGoalEditor, selectedReasoningEffort, sessionId, setGoalMode, setGoalSnapshot, windowConfiguration])

  const handleGoalSave = useCallback(async (objective: string, base?: GoalEditBase) => {
    if (!goal || !sessionId || !base || base.id !== goal.id || base.sessionId !== sessionId) return
    const editorEpoch = goalEditorEpoch.current
    setGoalBusy(true)
    setGoalError(undefined)
    try {
      const snapshot = await updateAgentGoal(sessionId, base.id, {
        requestId: deviceRequestId(), expectedStateVersion: base.stateVersion, expectedRevision: base.revision, objective,
      })
      if (viewSession.current !== sessionId || goalEditorEpoch.current !== editorEpoch || useAgentStore.getState().goal?.id !== base.id) return
      setGoalSnapshot(snapshot, sessionId, 0)
      goalEditorEpoch.current += 1
      setGoalBusy(false)
      setGoalEditorOpen(false)
      setGoalEditorInitialObjective(undefined)
    } catch (error) {
      if (viewSession.current !== sessionId || goalEditorEpoch.current !== editorEpoch || useAgentStore.getState().goal?.id !== base.id) return
      const message = error instanceof Error ? error.message : '目标修改失败，请重新打开目标后重试。'
      setGoalError(message)
      setActionError(message)
    } finally {
      if (viewSession.current === sessionId && goalEditorEpoch.current === editorEpoch) setGoalBusy(false)
    }
  }, [goal, sessionId, setGoalSnapshot])

  const handleGoalOpen = useCallback((source: 'menu' | 'command' = 'menu') => {
    openGoalEntry(goal, !goalBar.visible, source, openGoalEditor, () => setGoalMode(true))
  }, [goal, goalBar.visible, openGoalEditor, setGoalMode])

  const handleGoalCommand = useCallback(async (action: 'edit' | 'pause' | 'resume' | 'clear') => {
    if (action === 'edit') { handleGoalOpen('command'); return }
    if (action === 'clear' && !goal) { setGoalMode(false); return }
    if (action === 'resume') {
      if (!goal) { setGoalError('当前没有可继续的目标。'); return }
      await handleGoalResume()
      return
    }
    await handleGoalAction(action === 'clear' ? 'cancel' : action)
  }, [goal, handleGoalAction, handleGoalOpen, handleGoalResume, setGoalMode])

  useEffect(() => {
    if (errorCode === 'credits_exhausted' || errorCode === 'credits_globally_paused' || errorCode === 'credits_account_suspended') {
      void refetchCredits()
    }
  }, [errorCode, refetchCredits])

  useEffect(() => {
    if (previousActiveRef.current && !active) {
      void refetchCredits()
      void queryClient.invalidateQueries({ queryKey: ['agent', 'model-assignments'] })
    }
    previousActiveRef.current = active
  }, [active, queryClient, refetchCredits])

  const copyInviteLink = useCallback(async () => {
    const url = referralQuery.data?.inviteUrl
    if (!url || !navigator.clipboard) return
    await navigator.clipboard.writeText(url)
    setInviteCopied(true)
    window.setTimeout(() => setInviteCopied(false), 1800)
  }, [referralQuery.data?.inviteUrl])

  const openInviteDialog = useCallback(async () => {
    setInviteDialogOpen(true)
    autoCopyInviteRef.current = true
    const url = referralQuery.data?.inviteUrl
    if (url) {
      autoCopyInviteRef.current = false
      try {
        await navigator.clipboard.writeText(url)
        setInviteCopied(true)
      } catch {
        // 浏览器禁止自动复制时，弹窗仍保留显式复制按钮。
      }
    }
  }, [referralQuery.data?.inviteUrl])

  useEffect(() => {
    if (!inviteDialogOpen || !autoCopyInviteRef.current || !referralQuery.data?.inviteUrl) return
    autoCopyInviteRef.current = false
    void copyInviteLink()
  }, [copyInviteLink, inviteDialogOpen, referralQuery.data?.inviteUrl])


  useEffect(
    () => () => {
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current)
      }
      if (copyResetTimerRef.current) {
        window.clearTimeout(copyResetTimerRef.current)
      }
    },
    [],
  )

  // 恢复会话历史（切换会话时优先用缓存，无缓存才拉取；懒创建触发的 sessionId 变化跳过）
  // 用 layout effect：会话复位与缓存复原在浏览器绘制前完成，切换只有一次绘制，不会闪旧对话内容
  useLayoutEffect(() => {
    const retrying = Boolean(sessionId && retryHistorySession.current === sessionId)
    retryHistorySession.current = null
    if (sessionId && lazySessionRef.current === sessionId) {
      lazySessionRef.current = null
      return
    }

    // 面板重挂载（沉浸切换/路由往返）时：若 store 中仍有本会话的活跃 run，续接 SSE 直播而非重置，
    // 避免冲掉进行中的任务状态（后端 run 独立运行，事件支持 sinceSeq 续传）
    const live = useAgentStore.getState()
    if (!retrying && live.runId && isRunActive(live.phase) && live.activeSessionId === sessionId) {
      connect(live.runId, live.lastSeq, undefined, undefined, true)
      return
    }

    // Work / IDE 只是同一任务的两种视图。消息已经属于当前会话时直接复用
    // Zustand 中的完整内容，避免重新拉取、闪现 loading，亦避免旧响应覆盖直播收尾。
    if (live.loadedSessionId === sessionId && !retrying) {
      if (live.phase === 'succeeded' && Object.keys(live.textRevealTargets).length) {
        useAgentStore.setState({ textRevealTargets: {} })
      }
      return
    }

    // 切换/重载会话语义上就是「跳到对话最新处」：强制复位贴底跟随。
    // 否则旧对话内容清空/替换时容器高度骤减，浏览器把 scrollTop 钳制回 0 并触发 scroll 事件，
    // 会被误判为用户上滑而关闭自动滚底，导致历史载入后永远停在最顶部
    if (!retrying) {
      pinnedToBottomRef.current = true
      lastScrollTopRef.current = 0
      disconnect()
      useAgentStore.getState().resetRun()
    }

    let cancelled = false

    if (!sessionId) {
      // 新任务窗口（会话尚未懒创建）：resetRun 已清空，直接展示欢迎页
      return
    }

    const cachedHistory = readSessionMessagesCache(sessionId)
    // A running session's cached tail is a departure point, not current progress.
    const cached = retrying || live.runningSessionIds.has(sessionId) ? null : cachedHistory
    const cachedRunCount = new Set(cachedHistory?.map(message => message.runId) ?? []).size
    const historyRunLimit = Math.min(200, Math.max(INITIAL_HISTORY_RUN_LIMIT, cachedRunCount))
    setHistoryReadIssue(current => current?.sessionId === sessionId && current.partial ? current : null)
    // 切到别的会话才丢弃分支信息，回到同一会话时保留，避免提示闪一下再出现
    setForkInfo((current) => (current && current.sessionId === sessionId ? current : null))
    if (cached) {
      // 有缓存：绘制前同步复原，切换即显示，全程不进任何加载态（后续请求静默修正）
      useAgentStore.getState().restoreMessages(cached, sessionId)
    }

    useAgentStore.getState().beginSessionHydration(sessionId)
    // Fetch the formatted timeline alongside its history, without blocking the composer.
    void loadWithNetworkRetry(loadAuthorActivity).catch(() => undefined)
    const historyRunId = useAgentStore.getState().runId
    const historyGeneration = streamGeneration.current
    const control = new AbortController()
    const readHistory = () => fetchAgentSessionMessages(sessionId, { runLimit: historyRunLimit, signal: control.signal })
    readHistory()
      .catch(error => {
        if (control.signal.aborted || !(error instanceof TypeError || error instanceof AgentApiError
          && (error.status >= 500 || error.status === 408 || error.status === 429 || error.code === 'RUNTIME_CONTENTION_TIMEOUT'))) throw error
        return readHistory()
      })
      .then((payload) => {
        const ownership = useAgentStore.getState()
        if (cancelled || historyGeneration !== streamGeneration.current || viewSession.current !== sessionId
          || ownership.loadedSessionId !== sessionId && ownership.hydratingSessionId !== sessionId) return
        setOlderPagination(payload.pagination ? { hasMore: payload.pagination.hasMore, before: payload.pagination.earliestRunStartedAt } : null)
        setForkInfo(payload.fork ? { sessionId, forkedAt: payload.fork.forkedAt } : null)
        const history = payload.messages
        // The tail run state is read after the messages. If a new run appeared in between,
        // the observer will load its prompt before attaching the stream.
        const activeRunId = payload.historyHead && payload.historyHead.latestRunId !== payload.activeRunId ? null : payload.activeRunId
        const live = useAgentStore.getState()
        if (shouldKeepLiveSessionMessages(live.runId, live.phase, live.activeSessionId, sessionId)) {
          // 新会话首次发送会与空历史请求并发；直播态始终比更早发出的历史快照新。
          if (retrying) recordHistoryRead(sessionId, null, payload.historySyncPending)
          return
        }
        recordHistoryRead(sessionId, payload.historyHead ? historyRevisionKey(sessionId, payload.historyHead) : null, payload.historySyncPending)
        if (activeRunId) {
          // Keep saved tools and changes; a legacy live bus may replay only this attempt.
          restoreActiveRunHistory(history, activeRunId, sessionId, payload.todoSnapshot, payload.runGoalId, payload.activeRunLastSeq, payload.activeRunHistoryThroughSeq)
          connect(activeRunId, payload.activeRunReplayAfterSeq ?? 0, undefined, payload.observerIndependent)
        } else {
          useAgentStore.getState().restoreMessages(history, sessionId, payload.todoSnapshot, payload.nextPrompt, undefined, payload.pendingNextPromptRunId)
          useAgentStore.getState().setAuthorEnded(payload.authorEnded ?? null)
          useAgentStore.getState().setRunOutcome(payload.outcome ?? null)
          // 无活跃 run：若服务端派生出可续跑的 failed/paused run，刷新后仍保留「继续执行」按钮
          useAgentStore.getState().noteResumeableRun(payload.resumeRunId ?? null, payload.interruption, payload.resumeInputSupported)
        }
      })
      .catch(() => {
        if (!cancelled && viewSession.current === sessionId) {
          const live = useAgentStore.getState()
          if (shouldKeepLiveSessionMessages(live.runId, live.phase, live.activeSessionId, sessionId)
            || !failSessionHistoryHydration(sessionId, historyRunId)) return
          // Keep this session's saved journal; only an empty failed hydration resets ownership.
          setHistoryReadIssue({ sessionId })
          setOlderPagination(null)
        }
      })
      .finally(() => {
        if (!cancelled) {
          useAgentStore.getState().endSessionHydration(sessionId)
        }
      })

    return () => {
      cancelled = true
      control.abort()
      // 兜底：会话切换/面板卸载时结束水合标记，不让加载态悬挂
      useAgentStore.getState().endSessionHydration(sessionId)
    }
  }, [sessionId, connect, disconnect, pinnedToBottomRef, lastScrollTopRef, historyReadAttempt, recordHistoryRead])


  const handleSend = useCallback(
    async (prompt: string, attachments: AgentAttachmentMeta[], freedom: CreativeFreedom, selectedQualityMode: StoryCompilerMode, pinnedSkillIds: string[], pinnedSubagentId?: string, publicWebQuestion?: string, taskApprovalTools?: string[], contextRefs?:import('../../../../../shared/contracts/context-refs').ContextRef[]) => {
      // View refs on an unmounted panel still describe the departed account.
      // Check its shell generation before a follow-up write or local receipt.
      const checkAccount = agentAccountGuard()
      setActionError(null)
      setActionNotice(null)
      deliveryErrorRef.current = null
      // 用户主动发言视为回到对话最新处，重新开启自动跟随
      pinnedToBottomRef.current = true
      const sendingState = useAgentStore.getState()
      // Quoted passages (including old draft chips) are serialized in the
      // author prompt. The open chapter is context, never a new edit binding.
      const requestChapterId = chapterId ?? null
      const previousRunId = sendingState.runId
      const targetRunId = isRunActive(sendingState.phase) && sendingState.activeSessionId === sessionId ? previousRunId : null
      if (!targetRunId && goalView.goal?.status === 'paused' && !attachments.length
        && !contextRefs?.length && !pinnedSubagentId && !pinnedSkillIds.length && !publicWebQuestion && !taskApprovalTools?.length
        && isContinuationRequest(prompt)) {
        if (!await handleGoalResume()) throw new Error('未能继续原目标，已保留输入。')
        return
      }
      const cardCommand = !contextRefs?.length && !targetRunId && !attachments.length && !publicWebQuestion && !pinnedSubagentId && readCreditResetCardCommand(prompt)
      const candidateRunId = !contextRefs?.length && !targetRunId && !cardCommand && !publicWebQuestion && !pinnedSkillIds.length && !pinnedSubagentId && sessionId && sendingState.loadedSessionId === sessionId && !sendingState.authorEnded
        ? sendingState.resumeableRunId ?? (sendingState.activeSessionId === sessionId && ['paused', 'failed'].includes(sendingState.phase) ? previousRunId : null)
        : null
      const resumeRunId = candidateRunId === sendingState.buttonOnlyResumeId ? null : candidateRunId
      const resumeModel = resumeRunId && continueModelRef.current?.runId === resumeRunId ? continueModelRef.current.model : undefined
      const picked = !targetRunId && !cardCommand && modelPreference.hasPickedModel()
      const lastCanonicalMessage = sendingState.loadedSessionId === sessionId ? sendingState.messages.at(-1) : undefined
      const signature = JSON.stringify([novelId, requestChapterId, prompt, attachments, freedom, selectedQualityMode, pinnedSkillIds,
        pinnedSubagentId, publicWebQuestion, taskApprovalTools, contextRefs, modelTier, customModelId, selectedReasoningEffort])
      const retryKey = JSON.stringify([sessionId, targetRunId, resumeRunId, resumeModel, signature])
      const uncertain = unconfirmedStart(useOutgoingMessages.getState().items, sendScope, novelId, sessionId, signature)
      const clientRequestId = uncertain?.clientRequestId ?? (queueRetry.current?.signature === retryKey ? queueRetry.current.id : deviceRequestId())
      let unconfirmed = uncertain?.unconfirmed
      if (uncertain) useOutgoingMessages.getState().remove(uncertain.id)
      const contextLabels = localContextLabels(contextRefs)
      const outgoingId = useOutgoingMessages.getState().add(sendScope, novelId, sessionId, prompt, attachments, { messageId: lastCanonicalMessage?.id ?? null, runId: lastCanonicalMessage?.runId ?? null }, clientRequestId, targetRunId ?? undefined, contextLabels)
      let ensuredSessionId = unconfirmed?.input.sessionId ?? sessionId
      try {
        if (cardCommand || resumeRunId) queueRetry.current = { signature: retryKey, id: clientRequestId }
        if (!unconfirmed && !cardCommand && !targetRunId && modelPreference.unavailable) throw new Error('暂无可用模型，请先选择已配置的模型。')
        await windowConfiguration.ready()
        checkAccount()
        if (!ensuredSessionId) {
          ensuredSessionId = await ensureSession()
          checkAccount()
          useOutgoingMessages.getState().update(outgoingId, { sessionId: ensuredSessionId })
          await windowConfiguration.promote(ensuredSessionId, modelPreference.fallback)
          checkAccount()
          if (viewScope.current === voiceScopeKey || viewSession.current === ensuredSessionId) lazySessionRef.current = ensuredSessionId
        }
        const resolvedSessionId = ensuredSessionId
        const startRun = async (targetChapterId: string | null) => {
          const input = {
            clientRequestId,
            ...(resumeRunId ? { resumeRunId, resumeModel } : {}),
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            sessionId: resolvedSessionId,
            novelId,
            chapterId: targetChapterId,
            // Agent 默认最大权限：恒以 build 模式运行（后端路由也有强制兜底）
            mode: 'build' as const,
            prompt,
            ...(contextRefs?.length ? {contextRefs}:{}),
            ...(publicWebQuestion ? { publicWebQuestion } : {}),
            ...(taskApprovalTools?.length ? { taskApprovalTools } : {}),
            predictNextPrompt: true as const,
            supplementNextPrompt: true as const,
            agentQuestionProtocol: 2 as const,
            selection: null,
            attachments: attachments.length > 0 ? attachments : undefined,
            creativeFreedom: freedom,
            qualityMode: selectedQualityMode,
            ...(!inheritMain ? {
              modelTier,
              customModelId: modelTier === 'custom' ? customModelId ?? undefined : undefined,
              reasoningEffort: selectedReasoningEffort,
              ...(modelPreference.sendModelExplicit ? { modelSelectionExplicit: true as const } : {}),
              ...(picked ? { composerModelPicked: true as const } : {}),
            } : {}),
            // 作者在「+」菜单里点选的技能：本轮绕过评分门槛必定装载
            pinnedSkillIds: pinnedSkillIds.length > 0 ? pinnedSkillIds : undefined,
            pinnedSubagentId,
          }
          const independent = contextRefs?.some(r=>['skill','style','subagent','web','create_skill','create_style'].includes(r.kind))
          const enqueue = async (requireActiveOnly: boolean) => {
            if(independent)requireActiveOnly=false
            queueRetry.current = { signature: retryKey, id: clientRequestId }
            const receipt = await enqueueAgentRequest({ id: clientRequestId, input: requireActiveOnly && (targetRunId || !taskApprovalTools?.length) ? liveInputRequest(input) : input,
              ...(requireActiveOnly && targetRunId ? { targetRunId } : requireActiveOnly && !taskApprovalTools?.length ? { requireActiveOnly: true } : {}) })
            checkAccount()
            if (picked && !requireActiveOnly && !receipt.targetRunId) modelPreference.acknowledgePick()
            const sent = useOutgoingMessages.getState().items.find(message => message.id === outgoingId)
            if (receipt.targetRunId && receipt.messageId) {
              if (sent) useAgentStore.getState().mergeLiveInputs(resolvedSessionId, [{ ...sent.message, id: receipt.messageId, runId: receipt.targetRunId,
                createdAt: receipt.messageCreatedAt ?? sent.message.createdAt, liveInput: true }])
              if (viewSession.current === resolvedSessionId && isPlainRunContinuation(input)) setAcceptedContinuation(receipt.messageId)
            }
            queueRetry.current = null
            await queueQuery.refetch()
            return null
          }
          const current = useAgentStore.getState()
          if (unconfirmed) return startAgentLoopRun(unconfirmed.input)
          if (!resumeRunId && (targetRunId || current.activeSessionId === resolvedSessionId && isRunActive(current.phase))) return enqueue(true)
          const latestStatus = queueQuery.data?.latestRunStatus
          const stopped = current.activeSessionId === resolvedSessionId && (current.phase === 'paused' || current.phase === 'failed')
            || current.loadedSessionId === resolvedSessionId && Boolean(current.resumeableRunId || current.authorEnded)
            || latestStatus === 'paused' || latestStatus === 'failed' || latestStatus === 'cancelled'
          if (!cardCommand && !resumeRunId && !stopped && (queueQuery.data?.items.length ?? 0) > 0) return enqueue(false)
          try { return await startAgentLoopRun(input) }
          catch (error) {
            checkAccount()
            if (!cardCommand && (!(error instanceof AgentApiError) || error.status >= 500 || error.status < 300 || error.status === 408)) {
              unconfirmed = { signature, input }
            }
            // Another tab/worker may start between the UI check and this request.
            if (!resumeRunId && error instanceof AgentApiError && error.code === 'RUN_IN_PROGRESS') return enqueue(true)
            throw error
          }
        }
        let result: Awaited<ReturnType<typeof startAgentLoopRun>> | null
        try {
          result = await startRun(requestChapterId)
        } catch (error) {
          checkAccount()
          // 当前打开的章节被回退删除等导致 chapterId 失效：丢弃失效章节重试一次。
          // 与会话删除严格区分（此前两者共用 404 NOT_FOUND，章节 404 会被误判成
          // 「会话已被删除」而清空整段对话并新建会话——P0 数据丢失事故根因）
          if (
            chapterId &&
            error instanceof AgentApiError &&
            error.status === 404 &&
            error.code === 'CHAPTER_NOT_FOUND'
          ) {
            result = await startRun(null)
          } else {
            throw error
          }
        }
        checkAccount()
        if (!result) { useOutgoingMessages.getState().remove(outgoingId); return }
        if (queueRetry.current?.id === clientRequestId) queueRetry.current = null
        unconfirmed = undefined
        if (result.sessionTitle) onSessionNamed?.(resolvedSessionId, result.sessionTitle)
        if (cardCommand) {
          queueRetry.current = null
          if (cardCommand === 'use') void refetchCredits()
        }
        if (result.resumed) {
          queueRetry.current = null
          const outgoing = useOutgoingMessages.getState()
          const sent = outgoing.items.find(item => item.id === outgoingId)
          if (result.messageId) outgoing.update(outgoingId, { sessionId: ensuredSessionId, status: 'sent' })
          else outgoing.remove(outgoingId)
          const observed = useAgentStore.getState()
          const sameView = viewSession.current === ensuredSessionId
          // A network retry may return a receipt for a run that ended meanwhile.
          // Keep the accepted author message, but never reopen a terminal stream.
          if (sameView && result.messageId && sent && observed.loadedSessionId === ensuredSessionId) {
            observed.mergeLiveInputs(ensuredSessionId, [{ ...sent.message, id: result.messageId,
              runId: result.runId, createdAt: result.messageCreatedAt ?? sent.message.createdAt, liveInput: true }])
            outgoing.remove(outgoingId)
          }
          if (!['queued', 'running', 'awaiting_approval'].includes(result.status)) {
            if (sameView && !isRunActive(observed.phase)) refreshHistory()
            return
          }
          if (sameView && (observed.runId === previousRunId || observed.runId === result.runId)) {
            if (observed.runId !== result.runId || !isRunActive(observed.phase)) {
              const prior = observed.runId ?? observed.resumeableRunId
              if (prior) resumedAttempt.current = { sessionId: ensuredSessionId, previousRunId: prior, runId: result.runId, eventStartSeq: result.eventStartSeq }
              observed.resumeRun(result.runId, ensuredSessionId, result.runGoalId, result.eventStartSeq ?? { explicitResume: true })
            }
            connect(result.runId, Math.max(result.eventStartSeq ?? 0, useAgentStore.getState().lastSeq), result.connectionStopToken, result.observerIndependent)
          }
          return
        }
        if (['completed', 'failed', 'paused', 'cancelled'].includes(result.status)) {
          useOutgoingMessages.getState().update(outgoingId, { sessionId: ensuredSessionId, runId: result.runId, status: 'sent' })
          if (viewSession.current === ensuredSessionId) refreshHistory()
          return
        }
        if (picked && result.requestModel?.picked) modelPreference.acknowledgePick()
        useOutgoingMessages.getState().update(outgoingId, { sessionId: ensuredSessionId, runId: result.runId, status: 'sent' })
        if (viewSession.current !== sessionId && viewSession.current !== ensuredSessionId) return
        if (viewScope.current !== voiceScopeKey && viewSession.current !== ensuredSessionId) return
        useAgentStore.getState().beginRun(result.runId, prompt, ensuredSessionId, attachments, result.runGoalId, outgoingId, previousRunId, result.requestModel, contextLabels)
        const admittedState = useAgentStore.getState()
        if (admittedState.runId === result.runId && isRunActive(admittedState.phase)) connect(result.runId, 0, result.observerIndependent ? undefined : result.connectionStopToken)
      } catch (error) {
        checkAccount()
        const observedState = useAgentStore.getState()
        const observedHistory = ensuredSessionId
          ? observedState.loadedSessionId === ensuredSessionId ? observedState.messages : readSessionMessagesCache(ensuredSessionId) ?? [] : []
        if (observedHistory.some(message => message.role === 'user' && message.clientRequestId === clientRequestId)) {
          useOutgoingMessages.getState().reconcile(observedHistory, sendScope, novelId, ensuredSessionId)
          if (viewScope.current === voiceScopeKey && viewSession.current === sessionId || viewSession.current === ensuredSessionId) {
            setActionNotice('请求已由服务端接纳。')
          }
          return
        }
        useOutgoingMessages.getState().update(outgoingId, { status: 'failed', unconfirmed, error: error instanceof Error ? error.message : '发送失败，草稿已保留。' })
        if (viewScope.current !== voiceScopeKey) throw error
        // 会话已在服务端被删除（如用户删了历史任务后本地快照残留僵尸 sessionId）：
        // 重置为新对话而不是让用户死循环卡在「会话不存在或无权访问」里
        if (sessionId && error instanceof AgentApiError && error.status === 404 && error.code === 'NOT_FOUND') {
          onNewSession?.()
          setActionError('上个会话已被删除，已为你新建对话，请重新发送。')
          throw error
        }
        const deliveryError = error instanceof Error ? error.message : '启动失败，请稍后再试。'
        deliveryErrorRef.current = { clientRequestId, scope: sendScope, sessionId: ensuredSessionId, message: deliveryError }
        setActionError(deliveryError)
        if (error instanceof AgentApiError && ['CREDITS_EXHAUSTED', 'CREDITS_GLOBALLY_PAUSED', 'CREDITS_ACCOUNT_SUSPENDED'].includes(error.code ?? '')) {
          setAdmissionCreditBlock({ scope: sendScope, code: error.code!.toLowerCase() })
          if (error.code === 'CREDITS_EXHAUSTED') reportExhausted()
          setActionError(null)
          void refetchCredits()
        }
        // 抛回输入框：发送失败时保留草稿，避免用户输入丢失
        throw error
      }
    },
    [goalView.goal, handleGoalResume, sessionId, voiceScopeKey, sendScope, novelId, chapterId, ensureSession, onSessionNamed, connect, onNewSession, inheritMain, modelTier, customModelId, selectedReasoningEffort, refetchCredits, reportExhausted, queueQuery, pinnedToBottomRef, windowConfiguration, modelPreference, refreshHistory],
  )


  const canContinue = savedQuestion?.state !== 'stopped' && !authorEnded
    && ((Boolean(runId) && (panelPhase === 'paused' || panelPhase === 'failed')) || (!runId && Boolean(resumeableRunId)))
  const modelCatalog = modelTier === 'custom' ? customModelsQuery : creditSummaryQuery
  const modelReadError = modelPreference.loadError ?? (!modelCatalog.data && modelCatalog.error instanceof Error ? modelCatalog.error.message : null)
  const modelLabelPending = !modelReadError && (sessionResolving || modelPreference.loading || modelPreference.catalogPending || (!modelCatalog.data && modelCatalog.isPending))
  const abnormalStop = panelPhase === 'failed' || Boolean(canContinue && (errorCode || errorMessage?.trim()))
  const retryRunId = runId ?? resumeableRunId
  const retryScope = messages.find(message => (message.runTiming?.sourceRunId ?? message.runId) === retryRunId && message.runTiming?.scopeId)?.runTiming?.scopeId ?? retryRunId
  const personalLimit = creditBlock?.toLowerCase() === 'credits_exhausted'
  const retryRun = canContinue ? goalView.runBelongsToGoal && !goalView.terminal ? async () => { await handleGoalResume() } : () => {
    // A persisted window choice survives a reload while the run-bound click ref does not.
    if (continueModelRef.current?.runId !== retryRunId && usesOwnOrFreeModel && !modelPreference.fallback
      && !isCustomModelInterruption(errorCode) && (personalLimit || exhausted || creditBlock?.toLowerCase() === 'credits_reserved')) {
      chooseContinueModel({ modelTier, customModelId, reasoningEffort: selectedReasoningEffort, creditRecoveryOnly: true })
    }
    return handleContinue()
  } : undefined
  const combinedError = actionError ?? windowConfiguration.error ?? modelReadError
  const creditSpendable = creditSummaryQuery.data?.formalMembership?.spendable ?? (creditSummaryQuery.data?.totalRemaining ?? 0) > 0
  const creditAvailableAgain = personalLimit && !needsVerifiedPhone && !exhausted && !creditSummaryQuery.data?.suspended && creditSpendable
  // On history restore the generic pause can arrive before the quota cause.
  // Keep the actionable card as the only quota notice; retain unrelated errors.
  const genericPause = pauseExplanation('needs_input')!
  const quotaPause = quotaDialogOpen && (personalLimit ||
    interruptionMessage(errorCode ?? null, errorMessage ?? genericPause) === genericPause)
  const stoppedMessage = storeLoadedSessionId !== sessionId || quotaPause ? null
    : personalLimit && usesOwnOrFreeModel && canContinue ? '可以使用当前选择的模型继续任务。'
    : personalLimit ? creditAvailableAgain && canContinue ? '现在有可用额度了，可以接着完成这个任务。' : null
    : creditBlock === 'credits_account_suspended' ? '这个账号的创作额度已暂停使用。请联系管理员。'
    : creditBlock === 'credits_globally_paused' || creditSummaryQuery.data?.suspended && creditSummaryQuery.data.globallyPaused ? '内置模型正在维护。你可以换用自己的模型，或等维护结束后重试。'
    : errorMessage?.trim() || (abnormalStop ? genericPause : null)

  const handleCopyText = useCallback(async (id: string, text: string) => {
    if (await copyToClipboard(text)) {
      setCopiedId(id)
      if (copyResetTimerRef.current) {
        window.clearTimeout(copyResetTimerRef.current)
      }
      copyResetTimerRef.current = window.setTimeout(() => setCopiedId(null), 1500)
    } else {
      setActionError('复制失败，请手动选择文本复制。')
    }
  }, [])

  const handleConfirmFork = useCallback(async () => {
    if (!sessionId || !forkTarget) {
      return
    }
    setForkBusy(true)
    try {
      const result = await forkAgentSession(sessionId, forkTarget.messageId ?? undefined)
      setForkTarget(null)
      onTaskForked?.(result.session)
    } catch (error) {
      setForkTarget(null)
      setActionError(error instanceof Error ? error.message : '创建分支失败，请稍后再试。')
    } finally {
      setForkBusy(false)
    }
  }, [forkTarget, onTaskForked, sessionId])

  // 分支底部「从聊天中继续」：只在副本还没有任何新对话时展示。
  // 复制过来的消息 createdAt 均早于 forkedAt，分支内新对话必然比它晚；
  // 本地刚发出的消息用客户端时钟（可能与服务端有偏差），额外按 local- 前缀与运行态兑底
  const branchContinueVisible = useMemo(() => {
    if (!sessionId || forkInfo?.sessionId !== sessionId || messages.length === 0 || active) {
      return false
    }
    const forkedAt = forkInfo.forkedAt ? new Date(forkInfo.forkedAt).getTime() : null
    return !messages.some(
      (message) =>
        message.id.startsWith('local-') ||
        (forkedAt != null && new Date(message.createdAt).getTime() > forkedAt),
    )
  }, [active, forkInfo, messages, sessionId])

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }, [])

  // 移动/平板端：长按 500ms 展开复制/删除/回退按钮
  const startLongPress = useCallback(
    (messageId: string) => {
      cancelLongPress()
      longPressTimerRef.current = window.setTimeout(() => {
        setTouchActionsId(messageId)
      }, 500)
    },
    [cancelLongPress],
  )

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true)
    try {
      const { items } = await fetchAgentSessions(novelId)
      setSessions(items)
    } catch {
      setSessions([])
    } finally {
      setSessionsLoading(false)
    }
  }, [novelId])

  const toggleHistory = useCallback(() => {
    setHistoryOpen((open) => {
      const next = !open
      if (next) {
        setEditingSessionId(null)
        void loadSessions()
      }
      return next
    })
  }, [loadSessions])

  const commitRename = useCallback(async () => {
    const targetId = editingSessionId
    const title = editingTitle.trim()
    setEditingSessionId(null)
    if (!targetId || !title) {
      return
    }
    try {
      const { session } = await renameAgentSession(targetId, title)
      setSessions((current) => current.map((item) => (item.id === session.id ? session : item)))
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '重命名失败，请稍后再试。')
    }
  }, [editingSessionId, editingTitle])

  const reloadMessages = useCallback(async () => {
    if (!sessionId) {
      return
    }
    try {
      // 删除/回退后的重拉：不带分页参数走全量，避免已加载的更早轮次被页窗口截掉；
      // 同时清掉分页游标，防止顶部按钮残留过期状态
      const beforeRunId = useAgentStore.getState().runId
      const generation = streamGeneration.current
      const { messages: history, authorEnded, outcome: restoredOutcome, todoSnapshot, nextPrompt, pendingNextPromptRunId, resumeRunId, resumeInputSupported, interruption, historySyncPending } = await fetchAgentSessionMessages(sessionId)
      const store = useAgentStore.getState()
      if (viewSession.current !== sessionId || store.loadedSessionId !== sessionId || store.runId !== beforeRunId
        || generation !== streamGeneration.current) return
      setOlderPagination(null)
      setPendingOlderPages([])
      recordHistoryRead(sessionId, null, historySyncPending)
      useAgentStore.getState().restoreMessages(history, sessionId, todoSnapshot, nextPrompt, undefined, pendingNextPromptRunId)
      useAgentStore.getState().setAuthorEnded(authorEnded ?? null)
      useAgentStore.getState().setRunOutcome(restoredOutcome ?? null)
      useAgentStore.getState().noteResumeableRun(resumeRunId ?? null, interruption, resumeInputSupported)
    } catch {
      /* 拉取失败保留现有消息 */
    }
  }, [sessionId, recordHistoryRead])

  // 加载更早对话：按 run 轮次向前翻页（50 轮/页），把视口重新对准加载前的首条消息避免跳动
  const loadOlderMessages = useCallback(async (retry = false) => {
    const pending = retry ? pendingOlderPages[0] : undefined
    const before = retry ? pending?.before : olderPagination?.before
    if (!sessionId || !before || loadingOlder || (!retry && !olderPagination?.hasMore)) return
    const owner = paginationOwner.current
    const anchorId = useAgentStore.getState().messages[0]?.id ?? null
    pinnedToBottomRef.current = false
    setLoadingOlder(true)
    try {
      const payload = await fetchAgentSessionMessages(sessionId, { runLimit: 50, beforeRunStartedAt: before })
      if (paginationOwner.current !== owner || viewSession.current !== sessionId || useAgentStore.getState().loadedSessionId !== sessionId) return
      const store = useAgentStore.getState()
      if (!pending) setOlderPagination(payload.pagination ? { hasMore: payload.pagination.hasMore, before: payload.pagination.earliestRunStartedAt } : null)
      if (payload.historySyncPending || pending) {
        const existing = new Set(store.messages.map(message => message.id))
        const insertedIds = new Set(pending?.insertedIds)
        for (const message of payload.messages) if (!existing.has(message.id)) insertedIds.add(message.id)
        setPendingOlderPages(pages => payload.historySyncPending
          ? pending ? pages.map(page => page.before === before ? { before, insertedIds } : page) : [...pages, { before, insertedIds }]
          : pages.filter(page => page.before !== before))
      }
      store.prependMessages(payload.messages, pending?.insertedIds)
      if (anchorId) {
        // content-visibility 虚拟化下前插内容高度初始为估算值：多帧对齐锚点直到布局稳定
        const alignAnchor = () => {
          if (paginationOwner.current !== owner) return
          const container = scrollRef.current
          const target = container?.querySelector<HTMLElement>(`[id="agent-message-${anchorId}"]`)
          if (!container || !target || container.clientHeight === 0) return
          container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top
          lastScrollTopRef.current = container.scrollTop
        }
        alignAnchor()
        paginationEffects.current.frame = requestAnimationFrame(alignAnchor)
        paginationEffects.current.timer = window.setTimeout(alignAnchor, 80)
      }
    } catch (error) {
      if (paginationOwner.current === owner) setActionError(error instanceof Error ? error.message : '加载更早对话失败，请稍后再试。')
    } finally {
      if (paginationOwner.current === owner) setLoadingOlder(false)
    }
  }, [sessionId, olderPagination, pendingOlderPages, loadingOlder, pinnedToBottomRef, scrollRef, lastScrollTopRef])
  const readNotice = historyReadNotice ?? taskReadNotice ?? (pendingOlderPages.length ? {
    message: '部分更早的对话仍待同步。',
    retry: () => { void loadOlderMessages(true) },
  } : null)

  // 刚发出的用户消息在本地是临时 id（local-*），服务端落库用的是另一个 uuid：
  // 直接拿临时 id 调删除/回退/预览会 404「消息不存在或已被删除」，先按 runId 对齐到真实 id
  const resolveTargetMessageId = useCallback(async (messageId: string): Promise<string> => {
    if (!messageId.startsWith('local-') || !sessionId) {
      return messageId
    }
    const localMessage = useAgentStore
      .getState()
      .messages.find((item) => item.id === messageId)
    const { messages: history } = await fetchAgentSessionMessages(sessionId)
    const serverMessage = history.find(
      (item) => item.role === 'user' && localMessage != null && item.runId === localMessage.runId,
    )
    return serverMessage?.id ?? messageId
  }, [sessionId])

  const handleConfirmAction = useCallback(async () => {
    if (!confirmAction) {
      return
    }
    setActionNotice(null)
    setConfirmBusy(true)
    try {
      if (confirmAction.kind === 'deleteSession') {
        await deleteAgentSession(confirmAction.sessionId)
        if (viewSession.current === confirmAction.sessionId) {
          streamGeneration.current++
          disconnect()
        }
        setSessions((current) => current.filter((item) => item.id !== confirmAction.sessionId))
        // 删当前会话的善后全交给宿主（onSessionDeleted 会回落到最近一个有记录的任务）；
        // 这里再调 onNewSession 会抢先插一个空白窗口，把作者丢到欢迎页
        onSessionDeleted?.(confirmAction.sessionId)
      } else if (sessionId) {
        // 预览已对齐过的目标直接用；否则按 runId 对齐（本地临时 id → 服务端 uuid）
        const targetMessageId = rollbackPreview?.sourceMessageId === confirmAction.messageId && rollbackPreview.targetMessageId
          ? rollbackPreview.targetMessageId
          : await resolveTargetMessageId(confirmAction.messageId)
        if (confirmAction.kind === 'deleteMessage') {
          const removed = await deleteAgentSessionMessage(sessionId, targetMessageId)
          if (viewSession.current === sessionId) streamGeneration.current++
          discardAgentRunHistory(sessionId, removed.runId, removed.dismissedRunIds)
          if (viewSession.current === sessionId) await reloadMessages()
        } else {
          const result = await rollbackAgentSessionMessage(sessionId, targetMessageId)
          if (result.protectedChapters?.length) {
            setActionNotice(`已保留 ${result.protectedChapters.length} 章已发布内容（${result.protectedChapters.map((chapter) => `《${chapter.title}》`).join('、')}），未随回退改动。`)
          }
          await reloadMessages()
          onWorkspaceRollback?.()
        }
      }
      setConfirmAction(null)
      setTouchActionsId(null)
    } catch (error) {
      // 服务端已经没有这条消息（如此前已删除成功但界面未同步）：重拉历史对齐界面，不再报错
      if (
        error instanceof AgentApiError &&
        error.status === 404 &&
        confirmAction.kind !== 'deleteSession'
      ) {
        await reloadMessages()
        setTouchActionsId(null)
      } else {
        setActionError(error instanceof Error ? error.message : '操作失败，请稍后再试。')
      }
      setConfirmAction(null)
    } finally {
      setConfirmBusy(false)
    }
  }, [confirmAction, disconnect, sessionId, onSessionDeleted, onWorkspaceRollback, reloadMessages, resolveTargetMessageId, rollbackPreview])

  const confirmDialogCopy = confirmAction
    ? confirmAction.kind === 'deleteSession'
      ? {
          title: '要删除聊天吗？',
          description: `将删除「${confirmAction.title}」及其全部对话记录，已写入作品的内容不受影响。`,
          confirmLabel: '删除',
        }
      : confirmAction.kind === 'deleteMessage'
        ? {
            title: '删除这轮对话',
            description: '将删除这条消息与对应的回复记录，已写入作品的内容不会被恢复。',
            confirmLabel: '删除',
          }
        : {
            title: '回退到此对话之前',
            description: '将撤销这轮及之后所有对话对作品的修改，并删除这些对话记录。已发布章节的标题与正文会保留，不受回退影响。',
            confirmLabel: '回退',
          }
    : null

  // 回退确认弹窗打开时加载影响预览：与服务端执行共享同一分类逻辑；
  // 加载失败不阻断操作（后端执行时仍会保护已发布章节，此处仅作展示）
  useEffect(() => {
    if (confirmAction?.kind !== 'rollbackMessage' || !sessionId) {
      setRollbackPreview(null)
      return
    }
    const sourceMessageId = confirmAction.messageId
    let cancelled = false
    setRollbackPreview({ status: 'loading', sourceMessageId })
    void (async () => {
      try {
        const targetMessageId = await resolveTargetMessageId(sourceMessageId)
        const preview = await fetchRollbackImpactPreview(sessionId, targetMessageId)
        if (!cancelled) {
          setRollbackPreview({ status: 'ready', sourceMessageId, targetMessageId, preview })
        }
      } catch (error) {
        if (!cancelled) {
          setRollbackPreview({
            status: 'error',
            sourceMessageId,
            error: error instanceof Error ? error.message : '影响预览加载失败，回退仍会保护已发布章节。',
          })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [confirmAction, sessionId, resolveTargetMessageId])

  useLayoutEffect(() => {
    const node = scrollRef.current
    if (!workConversation.collapsed && node) node.scrollTop = pinnedToBottomRef.current ? node.scrollHeight : lastScrollTopRef.current
  }, [layoutIdentity, workConversation.collapsed, scrollRef, pinnedToBottomRef, lastScrollTopRef])
  useEffect(() => {
    if (workConversation.collapsed && (pendingApproval || pendingQuestion || combinedError || stoppedMessage || quotaDialogOpen)) workConversation.expand()
  }, [workConversation, pendingApproval, pendingQuestion, combinedError, stoppedMessage, quotaDialogOpen])

  const floatingFooterRef = useComposerInset(scrollRef, pinnedToBottomRef, lastScrollTopRef, workConversation.collapsed, mobileScrollbar)

  const { away, deepHistory, returnToLive } = useConversationDistance({
    scrollRef, scrollContentRef, floatingFooterRef, pinnedToBottomRef, returnFrameRef, scopeKey: sendScope,
    collapsed: workConversation.collapsed, messages,
  })
  const showReturnOrb = away && !workConversation.collapsed && Boolean(sessionId && storeLoadedSessionId === sessionId && active && runId)

  const emptyTask = !conversationReady && !conversationLoading && !readNotice && !workConversation.collapsed && !active && !stoppedMessage
  const centeredWelcome = emptyTask && !mobileIntegratedHeader
  const welcomeSeed = emptyStateSeed ?? sessionId ?? novelId

  function openAgentOperations() {
    setTaskMenuOpen(false)
    setHistoryOpen(false)
    onOpenStudioSettings?.('operations')
  }

  const newTaskButton = (
    <button
      type="button"
      onClick={() => {
        setHistoryOpen(false)
        onNewSession?.()
      }}
      className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]', mobileIntegratedHeader ? 'h-11 w-11 motion-reduce:transition-none' : 'ml-auto')}
      aria-label="新建任务对话"
      title="新建任务对话"
    >
      <SquarePen className="h-4 w-4" />
    </button>
  )

  return (
    <div className={cn('agent-conversation-panel relative flex h-full min-h-0 flex-col', workConversation.collapsed && 'work-agent-compact', className)}>
      {/* 状态栏 */}
      {!hideHeader ? <div data-agent-mobile-header={mobileIntegratedHeader || undefined} data-task-header={mobileIntegratedHeader ? undefined : true} className={cn(
        'agent-conversation-header relative flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5',
        mobileIntegratedHeader && 'h-11 shrink-0 gap-1 bg-[var(--app-bg)] px-3 py-0',
      )}>
        {mobileIntegratedHeader ? (
          <>
            <ChevoinkAgentMark className="h-5 w-5 shrink-0" />
            <span className="min-w-0 truncate text-xs font-medium text-[var(--text-primary)]">Chevoink Agent</span>
          </>
        ) : (
          <div className="flex min-w-0 items-center gap-2.5" title={[taskTitle?.trim() || '新任务', taskSubtitle].filter(Boolean).join(' · ')}>
            <FolderClosed aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{taskTitle?.trim() || '新任务'}</p>
          </div>
        )}
        <FoldAction page="assistant" enabled={!!mobileIntegratedHeader}>
        {mobileIntegratedHeader ? <button
          type="button" onClick={openAgentOperations} aria-label="打开 Agent 操作中心" title="Agent 操作中心"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] motion-reduce:transition-none"
        ><SlidersHorizontal aria-hidden="true" className="h-4 w-4" /></button> : newTaskButton}
        <button
          type="button"
          onClick={() => { setTaskMenuOpen(false); toggleHistory() }}
          className={cn(
            'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md p-1 transition-colors',
            mobileIntegratedHeader && 'ml-auto h-11 w-11 motion-reduce:transition-none',
            historyOpen
              ? 'bg-[var(--surface-muted)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
          )}
          aria-label="展开或收起历史任务对话"
          aria-expanded={historyOpen}
          aria-haspopup="dialog"
          title="历史任务对话"
        >
          <History className="h-4 w-4" />
        </button>
        {mobileIntegratedHeader ? newTaskButton : null}
        {taskStatus && !mobileIntegratedHeader && conversationReady ? <button
          type="button"
          className="agent-task-status-toggle inline-flex shrink-0 items-center justify-center rounded-lg"
          onClick={taskStatus.toggle}
          aria-label={dockAction}
          aria-expanded={dockExpanded}
          aria-controls={taskStatus.dockId}
          title={!taskStatusAvailable ? '暂无任务状态' : workConversation.activityDock ? dockAction : '当前布局无法展示右侧任务状态栏'}
          disabled={!taskStatusAvailable || !workConversation.activityDock}
        >
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="5.5" cy="6.5" r="3" /><circle cx="5.5" cy="17.5" r="3" />
            <path d="M12.5 6.5h9m-9 11h9" />
          </svg>
        </button> : null}
        {!mobileIntegratedHeader && (copyableTaskId || onPinTask || onRenameTask || onOpenBranches || onOpenStudioSettings || onClose) ? <div ref={taskMenuRef} className="shrink-0" onKeyDown={event => {
          if (event.key === 'Escape' && taskMenuOpen) {
            event.stopPropagation()
            setTaskMenuOpen(false)
            taskMenuRef.current?.querySelector('button')?.focus()
          }
        }}>
          <button type="button" title="任务操作" onClick={() => { setHistoryOpen(false); setTaskMenuOpen(value => !value) }} className="agent-task-more transition-colors" aria-label="任务操作" aria-expanded={taskMenuOpen}><MoreHorizontal className="h-4 w-4" /></button>
          <StudioPresence kind="menu">{taskMenuOpen ? <div className="absolute right-2 top-full z-50 w-52 max-w-[calc(100%-1rem)] rounded-[12px] border border-[var(--border-subtle)] studio-popover-glass p-1 shadow-[0_18px_50px_rgba(15,23,42,.18)] [--studio-motion-origin:top_right]">
            {onOpenStudioSettings ? <button type="button" onClick={openAgentOperations} className={taskMenuItem}><Workflow aria-hidden="true" className="h-4 w-4" />Agent 操作中心</button> : null}
            {onPinTask ? <button type="button" disabled={!sessionId} className={taskMenuItem} onClick={() => { setTaskMenuOpen(false); onPinTask() }}><Pin className="h-3.5 w-3.5" />置顶当前任务</button> : null}
            {onRenameTask ? <button type="button" className={taskMenuItem} onClick={() => { setTaskTitleDraft(taskTitle?.trim() || '新任务'); setTaskRenaming(true); setTaskMenuOpen(false) }}><PencilLine className="h-3.5 w-3.5" />编辑任务名称</button> : null}
            <button type="button" disabled={!copyableTaskId} className={taskMenuItem}
              title={sessionResolving ? '正在读取任务' : copyableTaskId ? COPY_TASK_ID_LABEL : UNSAVED_TASK_ID_HINT}
              onClick={() => {
                if (!copyableTaskId) return
                setTaskMenuOpen(false)
                taskMenuRef.current?.querySelector('button')?.focus()
                void copyStudioTaskId(copyableTaskId, toast)
              }}><Copy aria-hidden="true" className="h-3.5 w-3.5" />{COPY_TASK_ID_LABEL}</button>
            {onOpenBranches ? <button type="button" className={taskMenuItem} onClick={() => { setTaskMenuOpen(false); onOpenBranches() }}><GitBranch className="h-3.5 w-3.5" />创建分支与版本</button> : null}
            {onClose ? <button type="button" className={taskMenuItem} onClick={() => { setTaskMenuOpen(false); onClose() }}><X aria-hidden="true" className="h-3.5 w-3.5" />关闭面板</button> : null}
          </div> : null}</StudioPresence>
        </div> : null}
        {mobileIntegratedHeader && onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
            aria-label="关闭面板"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}

        {/* 历史任务对话下拉：列表项可切换/重命名/删除 */}
        <StudioPresence kind="menu">{historyOpen ? (
          <div role="dialog" aria-label="历史任务对话" className="agent-task-history absolute left-2 right-2 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-[16px] border border-[var(--border-subtle)] studio-popover-glass p-1.5 shadow-[0_16px_40px_rgba(15,23,42,0.14)]">
            {sessionsLoading ? (
              <div className="flex items-center gap-2 px-2 py-2 text-xs text-[var(--text-secondary)]">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                正在载入历史任务…
              </div>
            ) : sessions.length === 0 ? (
              <p className="px-2 py-2 text-xs text-[var(--text-secondary)]">还没有历史任务对话</p>
            ) : (
              sessions.map((session) => (
                <div
                  key={session.id}
                  data-current={mobileIntegratedHeader&&session.id===sessionId||undefined}
                  className={cn(
                    'group/item flex items-center gap-1 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-[var(--surface-muted)]',
                    session.id === sessionId && 'bg-[var(--surface-muted)]',
                  )}
                >
                  {editingSessionId === session.id ? (
                    <input
                      autoFocus
                      aria-label="对话名称"
                      value={editingTitle}
                      onChange={(event) => setEditingTitle(event.target.value)}
                      onBlur={() => void commitRename()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void commitRename()
                        } else if (event.key === 'Escape') {
                          setEditingSessionId(null)
                        }
                      }}
                      maxLength={40}
                      className="min-w-0 flex-1 rounded-md border border-[var(--border-subtle)] bg-transparent px-1.5 py-0.5 text-xs text-[var(--text-primary)] outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryOpen(false)
                        onSelectSession?.(session.id)
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
                        {session.title}
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
                        {formatSessionTime(session.updatedAt)}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSessionId(session.id)
                      setEditingTitle(session.title)
                    }}
                    className="shrink-0 rounded-md p-1 text-[var(--text-secondary)] transition-all hover:text-[var(--text-primary)] md:opacity-0 md:group-hover/item:opacity-100"
                    aria-label="编辑名称"
                    title="编辑名称"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmAction({ kind: 'deleteSession', sessionId: session.id, title: session.title })
                    }
                    className="shrink-0 rounded-md p-1 text-[var(--text-secondary)] transition-all hover:text-rose-500 md:opacity-0 md:group-hover/item:opacity-100"
                    aria-label="删除对话"
                    title="删除对话"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        ) : null}</StudioPresence>
        </FoldAction>
      </div> : null}

      {/* 消息流 */}
      <div data-agent-body data-desktop={!mobileIntegratedHeader || undefined} data-centered-welcome={centeredWelcome || undefined} className={cn('agent-conversation-body relative', mobileIntegratedHeader && '[--agent-composer-gap:calc(16px+var(--bottom-bar-inset))]')}>
      {readNotice && <div role="status" className="agent-mobile-status absolute inset-x-0 top-2 z-10 mx-auto flex w-fit max-w-full items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--app-bg)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
        <span className="min-w-0 break-words">{readNotice.message}</span>
        <button type="button" onClick={readNotice.retry} className="shrink-0 underline underline-offset-2">重试</button>
      </div>}
      <div ref={scrollRef} onScroll={handleMessagesScroll} className={cn('agent-conversation-scroll min-h-0 overflow-y-auto', mobileScrollbar && 'agent-conversation-scroll--mobile')}>
      {!composerScopePending && <SelectionAction key={sendScope} selector="[data-agent-quote]" onAdd={text => {
        useAgentStore.getState().addComposerReference({
          id: deviceRequestId(), excerpt: true, offset: 0, kind: 'agent', name: 'Agent 回复',
          text, startLine: 1, endLine: 1,
        })
      }} />}
      <div ref={scrollContentRef} className="agent-conversation-width">
        {conversationLoading ? (showConversationSkeleton ? <ConversationSkeleton /> : null) : conversationReady ? (
          /* 已有内容直接呈现：切回已加载会话 / 同会话重用 / 直播收尾时不插任何加载态，做到「有缓存直接显示」。
             按会话取 key：跨会话切换重放淡入，同会话流式追加不重挂载 */
          <div className="agent-process-stack flex flex-col pb-2">
            <span role="status" className="sr-only">{copiedId ? '已复制' : ''}</span>
            {olderPagination?.hasMore ? (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void loadOlderMessages()}
                  disabled={loadingOlder}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border-default)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loadingOlder ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <History className="h-3.5 w-3.5" />}
                  {loadingOlder ? '正在载入更早对话…' : '加载更早对话'}
                </button>
              </div>
            ) : null}
            {presentation.messages.map((message) => {
              if (message.role === 'user') {
                // Expanding execution history must not turn internal goal
                // continuation context into another author request.
                if (!shouldRenderAuthorMessage(message)) return null
                const waitingForLiveReply = !executionWait && !activityVisible && message.id === liveInputWaiting
                const previousModel = modelChanges.get(message.id)
                const block = blockByAuthorId.get(message.id)
                const preparing = !message.liveInput && !block && message.id === lastUserRequest?.id && message.delivery?.status !== 'failed'
                  && (message.delivery?.status === 'sending' || message.requestTiming?.status === 'running' || working && message.runId === runId)
                const headerActive = preparing || (executionWait ? waitTarget === message.id : Boolean(active && runId && block?.runIds?.includes(runId)))
                const blockTiming = block ? blockTimings.get(block.firstId) : undefined
                const pendingBlockTiming = blockTiming?.elapsedMs === null && (blockTiming.status === 'unknown' || blockTiming.status === 'running')
                const timing = pendingBlockTiming && headerActive && message.requestTiming?.status === 'running'
                  && message.requestTiming.elapsedMs !== null ? message.requestTiming : blockTiming ?? message.requestTiming
                const showSummary = headerActive || Boolean(block && (block.ops || timing?.elapsedMs != null))
                const settling = block ? settlingBlocks.has(block.firstId) : false
                const summaryOpen = headerActive || settling || isBlockExpanded(block, message.runId)
                const messageActions = !message.delivery ? <UserMessageActions createdAt={message.createdAt} visible={touchActionsId === message.id} copied={copiedId === message.id} disabled={active}
                  onCopy={() => void handleCopyText(message.id, getMessageText(message.parts, message.role))}
                  onRollback={() => setConfirmAction({ kind: 'rollbackMessage', messageId: message.id })}
                  onDelete={() => setConfirmAction({ kind: 'deleteMessage', messageId: message.id })} /> : null
                return (
                <div
                  key={message.presentationId ?? message.id}
                  data-agent-author-turn=""
                  id={`agent-message-${message.id}`}
                  className={cn('flex min-w-0 max-w-full flex-col items-end gap-1.5', waitingForLiveReply && 'group/message', !message.delivery && message.id !== lastUserId && 'agent-msg-cv')}
                >
                  {message.inkSender && <InkOrigin name={message.inkSender} />}
                  {previousModel && message.requestModel && <ModelChangeNotice from={previousModel} to={message.requestModel}
                    models={creditSummaryQuery.data?.models} customModels={customModelsQuery.data?.models} />}
                  <div className={cn('flex min-w-0 max-w-[82%] flex-col items-end gap-1.5 mobile:gap-0.5', !waitingForLiveReply && 'group/message')}
                    onTouchStart={() => { if (!isStudioPocketViewport()) startLongPress(message.id) }}
                    onTouchEnd={cancelLongPress}
                    onTouchMove={cancelLongPress}
                    onTouchCancel={cancelLongPress}>
                    <AuthorRequestBubble parts={message.parts} contextLabels={message.contextLabels} onPreview={setAttachmentPreview} />
                    {!waitingForLiveReply && messageActions}
                  </div>
                  {message.delivery?.status === 'failed' ? <div className="flex max-w-full items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <span role="alert" className="agent-mobile-status-text">发送未确认：{message.delivery.error}</span>
                    <button type="button" onClick={() => useOutgoingMessages.getState().remove(message.id)} className="shrink-0 underline">移除这条本地消息</button>
                  </div> : !messageActions && showSummary ? <div aria-hidden className="h-7 mobile:h-10" /> : null}
                  {showSummary ? <div className="agent-reading-column pt-3">
                    <Suspense fallback={null}><AuthorActivitySummary timing={timing ?? unknownRunTiming()} active={headerActive} open={summaryOpen} waiting={Boolean(waitReason)}
                      pendingLabel={message.delivery?.status === 'sending' ? '正在发送' : executionWait}
                      openingPending={!showThinkingAfterRun && !activityVisible && !showResumeThinking && !resuming && !liveInputWaiting && headerActive && (preparing || working) && !block?.hasAuthorOutput}
                      onToggle={block?.ops && !headerActive && !settling ? () => toggleBlock(block.firstId) : undefined} /></Suspense>
                  </div> : null}
                  {waitingForLiveReply ? <div className="agent-reading-column agent-live-input-thinking flex items-start gap-3">
                    <AuthorThinking />
                    {messageActions ? <div className="ml-auto">{messageActions}</div> : null}
                  </div> : null}
                </div>
                )
              }

              const block = blockInfoById.get(message.id)
              const isBlockFirst = block?.firstId === message.id
              const isBlockLast = block?.lastId === message.id
              const messageRunActive = (message.runTiming?.sourceRunId ?? message.runId) === livePresentationRun
              const blockRunActive = executionWait ? waitTarget === (block?.authorId ?? block?.firstId) && Boolean(block) : active && runId !== null && Boolean(block?.runIds?.includes(runId))
              const messageActivities = activityGroups.byMessage.get(message.id)
              const hasActivity = message.parts.some(part => part.type === 'context-compaction') || messageActivities && [...messageActivities.values()].some(group => group.messageId === message.id)
              const hasProcess = Boolean(block?.ops)
              const reportVisibility = activityReportVisibility(presentation.reports.get(message.id), messageRunActive, pendingApproval?.callId)
              const hasAuthorText = hasVisibleActivityText(message.parts, reportVisibility)
              const finalText = isBlockLast ? activityAnswerText(message.parts) : ''
              const receipt = isBlockLast && !blockRunActive && message.completedAt && !finalText
                ? activityGroups.savedReplyByRun.get(message.runId) : undefined
              const timing = isBlockFirst && !block?.authorId ? blockTimings.get(message.id) : undefined
              const showSummary = timing && (blockRunActive || timing.elapsedMs !== null || hasProcess)
              const settling = settlingBlocks.has(block?.firstId)
              const processOpen = !hasProcess || blockRunActive || settling || isBlockExpanded(block, message.runId)
              const liveReply = message.id.startsWith('live-reply-')
              const exports = exportsByMessage.get(message.id)
              const wholeMessageIsProcess = !exports && hasProcess && !showSummary && !finalText && !receipt && !liveReply
              const messageKey = JSON.stringify([novelId, sessionId, voiceScopeKey ?? null, message.id])
              const revealText = presentedRevealTargets?.[message.id]
              const authorParts = <AuthorActivityParts
                key={messageKey}
                parts={message.parts}
                groups={messageActivities}
                activeGroupId={working ? currentActivity?.id : undefined}
                continuingGroupId={continuingActivity?.id}
                liveToolReceiptIds={messageRunActive || revealText !== undefined ? liveToolReceiptIds : undefined}
                messageId={message.id}
                revealText={revealText}
                onTextRevealed={finishTextReveal}
                activityMotion={toolMotion} onVisibleTextSettled={presentation.onVisibleTextSettled}
                runActive={messageRunActive}
                processOpen={hasProcess && !wholeMessageIsProcess ? processOpen : undefined}
                collapseText={hasProcess && !isBlockLast && !wholeMessageIsProcess && !liveReply}
                activityChapters={activityChapters}
                awaitingApprovalCallId={pendingApproval?.callId}
                reportVisibility={reportVisibility}
              />
              if (!showSummary && !hasActivity && !hasAuthorText && !receipt && !exports) {
                return revealText !== undefined && !reportVisibility?.deferred ? <Suspense key={messageKey} fallback={null}>{authorParts}</Suspense> : null
              }

              return (
                <AgentProcessRegion
                  key={messageKey}
                  open={!wholeMessageIsProcess || processOpen}
                  id={`agent-message-${message.id}`}
                  className={cn('agent-reading-column group/reply min-w-0', message.id !== lastAssistantId && !messageRunActive && 'agent-msg-cv')}
                >
                  <Suspense fallback={null}>
                  {showSummary ? <AuthorActivitySummary timing={timing} active={blockRunActive} open={processOpen} waiting={Boolean(waitReason)} pendingLabel={executionWait}
                    openingPending={!activityVisible && !showResumeThinking && !resuming && !liveInputWaiting && blockRunActive && working && !block?.hasAuthorOutput}
                    onToggle={hasProcess && !blockRunActive && !settling ? () => toggleBlock(message.id) : undefined} /> : null}
                  {authorParts}
                  {receipt ? <AuthorProgressText text={receipt} /> : null}
                  </Suspense>
                  {exports?.map(item => <AgentExport key={JSON.stringify([userId, item.url])} item={item} owner={userId} />)}
                  {/* Only confirmed completed replies expose copy and branch actions. */}
                  {isBlockLast && !messageRunActive && !settling && message.completedAt && (finalText || receipt) ? (
                    <div data-message-tools="reply" role="group" aria-label="回复操作" className="mt-1 flex items-center justify-start gap-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(message.id, finalText || receipt || '')
                        }
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
                        aria-label="复制回复"
                        title={copiedId === message.id ? '已复制' : '复制'}
                      >
                        {copiedId === message.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {sessionId ? (
                        <button
                          type="button"
                          onClick={() => setForkTarget({ messageId: message.id })}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
                          aria-label="从这条对话创建分支"
                          title="创建分支"
                        >
                          <GitBranch className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                      <MessageTime value={message.completedAt} label="完成时间" className="ml-2 opacity-0 transition-opacity group-hover/reply:opacity-100 group-focus-within/reply:opacity-100 mobile:opacity-100" />
                    </div>
                  ) : hasAuthorText && !messageRunActive && !wholeMessageIsProcess ? (
                    <div data-message-tools="created" className="hidden">
                      <MessageTime value={message.createdAt} label="消息时间" />
                    </div>
                  ) : null}
                </AgentProcessRegion>
              )
            })}
            {waitReason ? <div className="agent-reading-column -mt-1">
              <AgentWaitNotice reason={waitReason} />
            </div> : executionWait && !waitTarget ? <div className="agent-reading-column -mt-1">
              <span role="status" className="agent-processing-shimmer text-sm leading-6" data-awaiting-execution>{executionWait}</span>
            </div> : showThinkingAfterRun ? <div className="agent-reading-column -mt-1">
              {resuming ? <span role="status" className="text-sm text-[var(--text-secondary)]">正在接续原任务，核对已保存的进度…</span> : <AuthorThinking />}
            </div> : null}
            {/* 分支副本尚无新对话：底部分隔线提示可从此继续聊，一发新消息就消失 */}
            {branchContinueVisible ? (
              <div className="flex select-none items-center gap-3 py-1 text-[11px] text-[var(--text-tertiary)]">
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5" />
                  从聊天中继续
                </span>
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
              </div>
            ) : null}
          </div>
        ) : !emptyTask || !mobileIntegratedHeader ? null : (
          <AgentEmptyWelcome
            mobile={mobileIntegratedHeader}
            novelName={novelName}
            initializingNovel={initializingNovel}
            seed={welcomeSeed}
            showSuggestions={showEmptySuggestions}
          />
        )}
        {active && observingInterrupted && !stoppingCurrentRun && <AgentConnectionNotice attempt={reconnectAttempt} status={reconnectStatus} />}
        {stoppedMessage && <AgentInterruptionNotice key={JSON.stringify([sessionId, retryScope])}
          code={errorCode} message={stoppedMessage} at={interruptionAt} runId={retryRunId}
          identity={JSON.stringify([userId, sessionId, retryScope])} retry={retryRun} />}
      </div>
      </div>

      <div ref={floatingFooterRef} data-agent-floating-footer className="agent-floating-footer">
      <div className="agent-conversation-width">
      <AgentReturnOrb visible={showReturnOrb} onReturn={returnToLive} />
      {hasCapsules ? (
        <div data-agent-capsule-track data-dock-expanded={dockExpanded} data-hidden={deepHistory || dockExpanded} aria-hidden={deepHistory || dockExpanded || undefined}
          {...(deepHistory || dockExpanded ? { inert: '' as const } : {})}>
          <div className="agent-capsule-clip">{capsuleScope === sendScope && <div data-agent-activity className="px-4 pb-2">
          <AgentActivityBar key={String(deepHistory || dockExpanded)}
            activities={workspaceActivities}
            activitiesVersion={activitiesVersion}
            todos={todos}
            todosVersion={todosVersion}
            runActive={activityRunActive}
            pendingReviewCount={pendingReviewCount}
            reviewBusy={reviewBusy}
            behindQuestion={Boolean(visibleQuestion || visibleApproval)}
            onApproveAllReviews={onApproveAllReviews}
            onRejectAllReviews={onRejectAllReviews}
          />
          </div>}</div>
        </div>
      ) : null}

      {combinedError ? (
        <div role="status" className="agent-mobile-status-box mx-4 mb-2 flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)] px-4 py-3 text-sm text-[var(--text-secondary)]">
          <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1 break-words">{combinedError}</span>
          {modelReadError && combinedError === modelReadError ? <button type="button" className="shrink-0" onClick={() => void modelPreference.retryLoad()}>重试读取</button> : null}
        </div>
      ) : null}

      {/* 操作成功提示（如回退后保留已发布章节） */}
      {actionNotice ? (
        <div className="mx-4 mb-2 flex items-start gap-2 rounded-[14px] border border-emerald-200 bg-emerald-50 px-3 py-2">
          <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <p className="min-w-0 flex-1 text-xs leading-5 text-emerald-700">{actionNotice}</p>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="shrink-0 text-emerald-500 transition-colors hover:text-emerald-700"
            aria-label="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* 输入区 */}
      {skillRoute && skillRoute.selected.length > 0 ? (
        <div className="mx-4 mb-2 flex items-center gap-1.5 text-[11px] text-[var(--text-tertiary)]">
          <Wrench className="h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={`${skillPhaseLabel[skillRoute.phase] ?? skillRoute.phase}阶段已装载：${skillRoute.selected.map((skill) => skill.name).join('、')}`}>
            本轮技能：{skillRoute.selected.map((skill) => skill.name).join('、')}
          </span>
        </div>
      ) : null}
      {workConversation.collapsed ? <WorkConversationRestore onExpand={workConversation.expand} recentMessage={recentConversationText} /> : null}
      <div data-agent-composer className="px-4 pb-[var(--agent-composer-gap,16px)]">
      {centeredWelcome && <AgentWelcomeTitle novelName={novelName} initializingNovel={initializingNovel} />}
      <AgentCreditLimitCard open={quotaDialogOpen} summary={creditSummaryQuery.data} referral={referralQuery.data}
        onInvite={() => void openInviteDialog()} />
      {sessionId ? <AgentQueueTray key={sessionId} items={queueQuery.data?.items ?? []} onAction={async (item, action, prompt) => {
        const result = await actOnAgentQueue(sessionId, item.id, action, item.revision, prompt)
        await queueQuery.refetch()
        if (result.session && viewSession.current === sessionId) {
          if (onTaskForked) onTaskForked(result.session)
          else onSelectSession?.(result.session.id)
        }
      }} /> : null}
      {goal && goalBar.visible ? <AgentGoalBar
        goal={goal}
        busy={goalBusy}
        onEdit={() => openGoalEditor()}
        onPause={() => void handleGoalAction('pause')}
        onResume={() => void handleGoalResume()}
        onCancel={() => void handleGoalAction('cancel')}
        onExpand={() => openGoalEditor()}
        onDismiss={goalBar.dismiss}
      /> : null}
        {visibleApproval && <AgentPermissionCard key={JSON.stringify([runId, visibleApproval.approvalId, visibleApproval.callId])}
          approval={visibleApproval} onResolve={handleResolveApproval} />}
        {visibleQuestion ? (
          <AgentQuestionCard key={JSON.stringify([questionRunId, visibleQuestion.requestId, visibleQuestion.callId])}
            question={visibleQuestion} coverImages={questionCoverImages} draftStorageKey={questionDraftKey}
            submitLabel={'state' in visibleQuestion && visibleQuestion.state !== 'waiting' ? '提交并继续' : undefined}
            onAnswer={handleResolveQuestion} />
        ) : null}
        <AgentComposer
          welcome={emptyTask}
          centered={centeredWelcome}
          novelId={novelId}
          voiceScopeKey={voiceScopeKey}
          voiceDisabled={voiceDisabled || sessionResolving}
          running={active}
          nextPrompt={nextPrompt?.text}
          onContinue={abnormalStop || stoppedMessage ? undefined : retryRun}
          disabled={composerScopePending || modelLabelPending || Boolean(modelPreference.loadError)}
          draftReadOnly={composerScopePending || (modelPreference.loading && (!voiceScopeKey || sessionResolving))}
          modelLoading={modelLabelPending}
          modelLabelOverride={modelReadError ? '读取失败' : modelPreference.unavailable ? '暂无可用模型' : undefined}
          onSend={handleSend}
          creativeFreedom={creativeFreedom}
          onCreativeFreedomChange={setCreativeFreedom}
          qualityMode={qualityMode}
          modelTier={modelTier}
          modelOptions={creditSummaryQuery.data?.models ?? []}
          onModelTierChange={tier => chooseContinueModel(modelPreference.selectModelTier(tier))}
          customModels={customModelsQuery.data?.models ?? []}
          customModelId={customModelId}
          onCustomModelChange={id => chooseContinueModel(modelPreference.selectCustomModel(id))}
          reasoningSelections={{ ...reasoningSelections, [selectedModelKey]: selectedReasoningEffort }}
          onReasoningEffortChange={(key, effort) => chooseContinueModel(modelPreference.selectReasoningEffort(key, effort), true)}
          referenceOptions={referenceOptions}
          skills={pinnableSkills}
          onOpenSkillManager={onOpenSkills}
          onOpenModelSettings={() => onOpenStudioSettings?.('models')}
          goalCreationEnabled={goalCreationEnabled}
          onStop={() => {
            if (goalView.canPauseOwnedRun) void handleGoalAction('pause')
            else void handleStop()
          }}
          stopping={stoppingCurrentRun || (goalBusy && goalView.ownedRun)}
          goalActive={Boolean(goalView.goal && !goalView.terminal)}
          goalBusy={goalBusy}
          onGoalOpen={handleGoalOpen}
          onGoalSubmit={handleGoalSubmit}
          onGoalCommand={handleGoalCommand}
        />
        {centeredWelcome && showEmptySuggestions && <AgentWelcomeSuggestions seed={welcomeSeed} initializingNovel={initializingNovel} />}
      </div>
      </div>
      </div>
      {mobileScrollbar && !workConversation.collapsed ? <MobileConversationScrollbar scrollRef={scrollRef} contentRef={scrollContentRef} footerRef={floatingFooterRef} /> : null}
      </div>
      <GoalEditorDialog
        open={goalEditorOpen}
        goal={goal}
        initialObjective={goalEditorInitialObjective}
        busy={goalBusy}
        error={goalError}
        onClose={() => { if (!goalBusy) { goalEditorEpoch.current += 1; setGoalEditorOpen(false); setGoalEditorInitialObjective(undefined); setGoalError(undefined) } }}
        onSave={(objective, base) => { void handleGoalSave(objective, base) }}
      />
      {attachmentPreview && (
        <ImageLightbox
          src={attachmentPreview.url}
          alt={attachmentPreview.name}
          downloadName={attachmentPreview.name}
          onClose={() => setAttachmentPreview(null)}
        />
      )}

      {/* 消息删除/回退、历史对话删除确认 */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmDialogCopy?.title ?? ''}
        description={confirmDialogCopy?.description ?? ''}
        confirmLabel={confirmDialogCopy?.confirmLabel}
        tone="danger"
        busy={confirmBusy}
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => setConfirmAction(null)}
      >
        {confirmAction?.kind === 'rollbackMessage' && rollbackPreview?.sourceMessageId === confirmAction.messageId ? (
          <RollbackImpactPreviewBody state={rollbackPreview} />
        ) : null}
      </ConfirmDialog>
      <DangerConfirmDialog
        open={Boolean(forkTarget)}
        tone="default"
        title="创建任务分支"
        description="将复制一份同名任务（标题带角标区分），把当前到这条对话为止的上下文完整带过去，在新分支里接着聊不会影响原任务。"
        bullets={['原任务对话与已写入作品的内容保持不变', '分支里的新对话不会回流到原任务']}
        confirmLabel="创建分支"
        busy={forkBusy}
        onConfirm={() => void handleConfirmFork()}
        onCancel={() => setForkTarget(null)}
      />
      <InviteCreditsDialog
        open={inviteDialogOpen}
        referral={referralQuery.data ?? null}
        copied={inviteCopied}
        onCopy={() => void copyInviteLink()}
        onClose={() => { autoCopyInviteRef.current = false; setInviteDialogOpen(false) }}
      />
      {/* 任务重命名弹窗（原 StudioCommandBar 任务三点菜单迁入） */}
      <StudioPresence kind="dialog">{taskRenaming ? <div className="fixed inset-0 z-[170] flex items-center justify-center bg-black/25 p-4" onMouseDown={() => setTaskRenaming(false)}><form data-ink-quick-edit="task" role="dialog" aria-modal="true" aria-label="编辑任务名称" data-studio-motion-panel onSubmit={(event) => { event.preventDefault(); if (taskTitleDraft.trim()) onRenameTask?.(taskTitleDraft.trim()); setTaskRenaming(false) }} onMouseDown={(event) => event.stopPropagation()} className="w-full max-w-md rounded-[16px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5 shadow-2xl"><h2 className="text-sm font-semibold">编辑任务名称</h2><input autoFocus maxLength={160} value={taskTitleDraft} onChange={(event) => setTaskTitleDraft(event.target.value)} className="mt-4 h-10 w-full rounded-[9px] border border-[var(--border-subtle)] bg-transparent px-3 text-sm outline-none focus:border-[var(--border-strong)]" /><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setTaskRenaming(false)} className="h-9 rounded-[9px] px-3 text-xs hover:bg-[var(--surface-muted)]">取消</button><button type="submit" disabled={!taskTitleDraft.trim()} className="h-9 rounded-[9px] bg-[var(--surface-contrast)] px-4 text-xs font-medium text-[var(--text-contrast)] disabled:opacity-45">保存</button></div></form></div> : null}</StudioPresence>
    </div>
  )
}

const ROLLBACK_NOVEL_FIELD_LABELS: Record<string, string> = {
  title: '作品标题',
  summary: '作品简介',
  coverPrompt: '封面描述',
  coverAssetId: '作品封面',
  status: '发布状态',
}

type RollbackPreviewState = {
  status: 'loading' | 'ready' | 'error'
  sourceMessageId: string
  targetMessageId?: string
  preview?: AgentRollbackImpactPreview
  error?: string
}

/** 回退确认弹窗的影响清单：已发布章节的保留提示放在最前，让作者先看到什么不会被改动 */
function RollbackImpactPreviewBody({ state }: { state: RollbackPreviewState }) {
  if (state.status === 'loading') {
    return (
      <p className="mt-4 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-muted)]/60 px-3 py-2.5 text-xs leading-5 text-[var(--text-tertiary)]">
        正在计算影响范围…
      </p>
    )
  }
  if (state.status === 'error' || !state.preview) {
    return (
      <p className="mt-4 rounded-[14px] border border-[var(--border-subtle)] px-3 py-2.5 text-xs leading-5 text-[var(--text-secondary)]">
        {state.error ?? '影响预览加载失败，回退仍会保护已发布章节。'}
      </p>
    )
  }
  const { preview } = state
  return (
    <div className="mt-4 space-y-2 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-muted)]/60 px-3 py-2.5 text-xs leading-5 text-[var(--text-secondary)]">
      {preview.protectedChapters.length ? (
        <p className="flex items-start gap-1.5 text-emerald-700">
          <ShieldCheck className="mt-1 h-3.5 w-3.5 shrink-0" />
          <span>已发布章节保留不改动：{preview.protectedChapters.map((chapter) => `《${chapter.title}》`).join('、')}</span>
        </p>
      ) : null}
      {preview.removedChapters.length ? (
        <p>将删除未发布章节：{preview.removedChapters.map((chapter) => `《${chapter.title}》`).join('、')}</p>
      ) : null}
      {preview.restoredChapters.length ? (
        <p>将还原为历史正文：{preview.restoredChapters.map((chapter) => `《${chapter.title}》`).join('、')}</p>
      ) : null}
      {!preview.removedChapters.length && !preview.restoredChapters.length && !preview.protectedChapters.length ? (
        <p>未检测到对章节内容的改动。</p>
      ) : null}
      {preview.novelFields.length ? (
        <p>将还原作品信息：{preview.novelFields.map((field) => ROLLBACK_NOVEL_FIELD_LABELS[field] ?? field).join('、')}</p>
      ) : null}
      <p>
        将删除 {preview.removedRunCount} 轮对话记录
        {preview.removedMemoryCount > 0 || preview.removedArtifactCount > 0
          ? `（含 ${preview.removedMemoryCount} 条项目记忆、${preview.removedArtifactCount} 个产物）`
          : ''}
        。
      </p>
    </div>
  )
}
