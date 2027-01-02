import { FoldActions } from './mobile/FoldActions'
import { useNativeAndroidTabletLandscape } from '@/lib/handheld'
import { usePocketNavigation } from './use-pocket-navigation'
import { PocketTools, PhoneTabs } from './PocketTools'
import { useTaskNotifications } from './agent/task-notifications'
import { useAgentUnread } from '@/features/notifications/agent-unread'
import type { ViewerRange } from './components/ViewerLines'
import type { AgentModelSelection } from '../../../shared/contracts/agent-model-assignments.js'
import { takeGuestDraft } from './guest-composer-draft'
import { useStudioPresence } from './components/use-studio-presence'
import { appReleaseSupports } from '@/features/app-releases/bootstrap'
import { StudioPresence } from './components/StudioPresence'
import { createPortal } from 'react-dom'
import { defaultWorkConversation, useDesktopConversationHost, WorkConversationContext } from './components/work-conversation-context'
import { useInk } from '@/features/ink-assistant/ink-context'
import { dismissInkInspector } from '@/features/ink-assistant/thread/use-activity-panel'
import { inkDocument, studioDestination, type InkDocument } from '@/features/ink-assistant/ink-destinations'
import { inkWorkspaceLink, resolveInkDocument } from './lib/ink-document-navigation'
import { takeInkImport } from '@/features/ink-assistant/ink-import'
import { observeInkContentWrites, observeInkPlanWrites, reconcileInkStudio } from '@/features/ink-assistant/ink-studio-sync'
import { newerBookTitle, newerTaskTitles } from '@/features/ink-assistant/ink-studio-titles'
import { Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ComponentProps, ReactNode } from 'react'
import { hasComposerDraft, promoteComposerDraft, updateComposerDraft } from './agent/composer-drafts'
import { workspaceBodyChanges } from './agent/workspace-body-changes'
import { observePlanFolderWrites } from './lib/plan-folder-writes'
import { shouldRetainAgentTaskWindow } from './lib/agent-session'
import { acknowledgeAcceptedChapterBase, archivedChapterCopies, chapterRecoveryKey, currentChapterCopy, novelChapterCopies, reopenChapterCopy, storeChapterEdits } from './lib/chapter-recovery'
import ChapterDraftChoice from './components/ChapterDraftChoice'
import ChapterLocalCopies, { type ChapterLocalCopiesHandle } from './components/ChapterLocalCopies'
import { useShellStore } from '@/store/useShellStore'
import { BookOpen, BookOpenText, Brain, Bug, FileText, Flag, FolderDown, ImagePlus, Lightbulb, LogOut, MessageSquareText, Network, PanelRightOpen, PenLine, Settings, Trash2, Upload, Wrench } from 'lucide-react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useAppNavigationType, useAccountField, useAccountTrail } from '@/app/navigation-type'
import { protectWritingTask, readWorkspaceVisit, rememberWorkspaceVisit, type StudioSurface, type WorkspaceVisit } from './lib/workspace-history'
import { plainChapterTitle } from '../../../shared/structure/chapter-title'

import { useDialogFocusTrap } from './components/use-dialog-focus-trap'
import './components/studio-tool-dialog.css'
import './components/studio-modal.css'
import { useToast } from '@/components/ui/toast-context'
import { ApiClientError } from '@/app/api-client'
import StudioOpenError from '@/features/studio/components/StudioOpenError'
import { useAutoHideScrollbars } from '@/hooks/useAutoHideScrollbars'
import { updateShelfCover } from '@/features/home/local-shelf'
import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import { parseTagsText } from '@/lib/novel-tags'
import { isMobileClientPlatform } from '@/lib/desktop-app'
import { cn } from '@/lib/utils'
import { DEFAULT_AGENT2_FEATURE_FLAGS } from '../../../shared/contracts/index.js'
import type { AgentSession, AgentStreamEvent, AgentUIMessage, Chapter, CoverAsset, FeedbackKind, Novel, StudioPayload, UserMePayload, Visibility } from '../../../shared/contracts/index.js'
import { getMissingNovelPublishFields, isNovelPublicationTransition, NOVEL_PUBLISH_FIELDS, NOVEL_PUBLISH_METADATA_REQUIRED, type NovelPublishField } from '../../../shared/contracts/novel-publish.js'
import { createWritingAgentSession, createNovelWorkspace, createChapterDraft, deleteNovelWorkspace, deleteChapterDraft, getChapterContent, getStudioPayload, getWritingAgentSessionHistory, listNovelPlanFiles, updateNovelPlanFile, listWritingAgentSessions, publishNovelWorkspace, updateChapterDraft, updateWritingAgentSession, updateNovelMeta } from './api'
import { coverDownloadError, downloadCoverAssetImage } from './cover-image'
import { getMe } from '../community/api'
import ChapterSettingsPanel from './components/ChapterSettingsPanel'
import VolumeSettingsDialog from './components/VolumeSettingsDialog'
import ChangeSetDrawer from './components/ChangeSetDrawer'
import PlanSettingsPanel from './components/PlanSettingsPanel'
import CreatePlanDialog from './components/CreatePlanDialog'
import { StudioSkeleton } from '@/components/ui/Skeleton'
import ConfirmDialog from './components/ConfirmDialog'
import NovelDeleteConfirmDialog from './components/NovelDeleteConfirmDialog'
import CoverPanel from './components/CoverPanel'
import ExportDialog from './components/ExportDialog'
import StudioPaneSkeleton from './components/StudioPaneSkeleton'
import { useImportCapabilities } from './components/use-import-capabilities'
import { importDirectly } from './import-api'
import { liveImportHandoff, readImportHandoff, readImportJobId, clearImportHandoff, type ImportAgentAttachment } from './lib/import-handoff'
import type { NovelImportModelSelection } from '../../../shared/contracts/novel-import.js'
import { buildReviewDiff, resolveReviewHunk } from './components/diff'
import { recordAuthorChapterSave, recordAuthorPlanSave, authorReviewEdit, advanceAgentReview, chapterReviewHasChanges, planReviewHasChanges, reviewAlignment, reviewLineEdit, type ReviewEditSpan } from './lib/manual-review'
import { resolveAlignedReview, type ReviewAlignment } from './components/review-alignment'
import { ReviewEditHistory, planEditVersion, sameReviewEditPoint, type ReviewEditDirection } from './lib/review-edit-history'
import MetaPanel from './components/MetaPanel'
import NovelCoverCropDialog from './components/NovelCoverCropDialog'
import PublishMetadataDialog from './components/PublishMetadataDialog'
import PublishNovelDialog from './components/PublishNovelDialog'
import StudioCommandBar from './components/StudioCommandBar'
import StudioDesktopRail from './components/StudioDesktopRail'
import StudioDesktopContent from './components/StudioDesktopContent'
import { requestStudioPhoneVerification, studioPhoneRequired } from '@/features/account/studio-phone-access'
import { SiteAnnouncements } from '@/features/site-content/public'
import StudioDesktopInvite from './components/StudioDesktopInvite'
import StudioMobileAccountCard from './components/StudioMobileAccountCard'
import StudioMobileHeader from './components/StudioMobileHeader'
import StudioMobileNavigation from './components/StudioMobileNavigation'
import { useStudioMobileSwipe } from './components/use-studio-mobile-swipe'
import './components/studio-mobile-motion.css'
import { resolveStreamingChapterText } from './components/use-streaming-text'
import StudioMobileMenu from './components/StudioMobileMenu'
import type { ImportDestination } from './components/ImportDestinationMenu'
import { importReceiptMessage } from '../../../shared/novel-import-labels.js'
import { formats, importNovelTitle, validateImportFile } from './lib/import-file'
import CreateNovelDialog from './components/CreateNovelDialog'
import { AgentConversationRail } from './components/AgentTaskSidebar'
import StudioSettingsDialog, { type StudioSettingsSection } from './components/StudioSettingsDialog'
import { InkWorkspace } from '@/features/ink-assistant/InkWorkspace'
import { agentPersonalizationQueryKey } from './personalization-api'
import WorkInspector from './components/WorkInspector'
import IdePerspective from './components/IdePerspective'
import { AgentPanel } from './agent/components/AgentPanel'
import { fetchAgentSessions, updateAgentSessionSettings } from './agent/agentApi'
import { refreshMemoryAfterWrite } from './agent/lib/memory-read'
import { AgentActivityBar } from './agent/components/AgentActivityBar'
import ContextDetailDialog from './agent/components/ContextDetailDialog'
import { discardAgentSessionHistory, isPlanFolderWriteTool, memorySpotlightMatches, WORKSPACE_WRITE_TOOLS, useAgentStore, type ComposerReference } from './agent/agentStore'
import { selectAgentActivityRunActive, selectAgentGoalView } from './agent/goal-selectors'
import { getMessageText } from './agent/lib/panel-helpers'
import { PanelResizeHandle } from './panel-resize'
import type { AgentArtifact, AgentLocalRollbackSnapshot, AgentRunState, ChapterDraftState, ChapterPendingReview, CoverFormState, EditableNovelStatus, EditorSelectionState, MobileView, NovelFormState, PlanPendingReview, ProjectNotesState, SaveState, ToolPanel, WorkspaceDocumentView, WorkspacePlanFile } from './types'



import { buildArtifactsFromHistory, mergeHydratedArtifactsWithCurrentSnapshot, mergeRestoredArtifactsWithSnapshot, createWorkspaceSnapshotWriter, readStoredAgentWorkspace } from './lib/agent-persistence.js'
import { BOOTSTRAP_NOVEL_SUMMARY, BOOTSTRAP_NOVEL_TITLE, DEFAULT_NOVEL_ID, STUDIO_LAST_NOVEL_STORAGE_KEY, buildAgentTaskWindowFromSession, createLocalAgentTaskWindow, dedupeAgentTaskWindows, formatDateTime, formatWordCount, isBootstrapNovel, pickFallbackAgentTaskWindow, resolveNovelTitleState, shouldDisplayListedAgentSession, shouldShowWorkspaceNovel } from './lib/agent-session.js'
import { buildChapterDraft, buildLocalChapterCreateInput, buildCoverForm, buildNovelFormState, buildNovelUpdatePayload, buildProjectNotes, createIdleAgentRunState, isNovelFormDirty } from './lib/form-state.js'
import { buildCatalogPreview, buildChapterReviewDescription, buildPendingChapterReview, buildServerPlanFile, getSavedPlanSnapshot, mergeServerPlanFile, buildWorkspacePlanFiles, mergeWorkspacePlanFiles, mergeCatalogContentWithChapters, removeChapterAndCompact, replaceChapterItem, toChapterListItem, upsertChapterItem } from './lib/plan-review.js'
import { usePendingReviewStorage } from './components/use-pending-review-storage'
import type { AgentTaskWindowState, StoredAgentWorkspaceSnapshot } from './lib/workspace-types.js'
import { getPlatformCapabilities, subscribePlatformLifecycle } from './platform-capabilities.js'
import { resolveWorkViewer, useWorkPanelState, writeWorkPanelUi } from './components/use-work-panel-state'
import { reconcilePlanSelection } from './components/work-plan-selection'
import { consumeSessionDeepLink, matchesTaskWindow, selectInitialTask, selectRememberedTaskId, selectTaskFallback } from './lib/initial-task-selection'
import { createCatalogActions } from './components/catalog-actions'
import { useChapterPersistence } from './components/use-chapter-persistence'
import { useWorkspaceNovelTransition } from './components/use-workspace-novel-transition'
import { useDesktopStudioLayout, useWorkspaceLayout } from './components/use-workspace-layout'
import { useCoverActions } from './components/use-cover-actions'
import { usePlanSync } from './components/use-plan-sync'
import { createPlanDocumentActions } from './components/plan-document-actions'
import { createPlanReviewActions } from './components/plan-review-actions'
import { openWorkDocument } from './components/work-viewer-events'
import { adoptChapterResult, cacheChapterResult, canApplyChapterSnapshot, claimWorkspaceStreamEvent, isReviewStreamReplay, isStaleChapterReview, isWorkspaceStreamOwnerCurrent, type ReviewStreamCursor } from './components/chapter-stream-handoff'
import { useWritePreview } from './components/use-write-preview'
import type { ChapterPosition, WritePosition } from './components/chapter-viewer-layout'
import { WritePreview } from './components/WritePreview'
import { useLiveChapter } from './components/use-live-chapter'
import { hasChapterBuffer } from './lib/chapter-input-buffer'
import { useChapterSnapshot } from './components/use-chapter-snapshot'

import WorkPerspective from './components/WorkPerspective'
import StudioWorkspaceSidebar from './components/StudioWorkspaceSidebar'
import { loadStudioSurface } from './components/load-studio-surface'
import MemoryGraph from './components/MemoryGraph'
import { isWindowsDesktopApp } from '@/lib/desktop-app'

const AgentMemoryCenter = loadStudioSurface(() => import('./agent/components/AgentMemoryCenter'), '记忆中心', 'memory')
const SkillsPanel = loadStudioSurface(() => import('./components/SkillsPanel'), '技能')
const EditorCanvas = loadStudioSurface(() => import('./components/EditorCanvas'), '编辑器', 'document')
const ChapterSidebar = loadStudioSurface(() => import('./components/ChapterSidebar'), '作品目录')
const StudioChapterViewer = loadStudioSurface(() => import('./components/StudioChapterViewer'), '章节查看器', 'document')

function canWarmChapter() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  return document.visibilityState === 'visible' && !connection?.saveData
    && !['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')
}
const ImportDialog = loadStudioSurface(() => import('./components/ImportDialog'), '导入面板', props => props)

function MobileNovelActionHandoff({ run }: { run: () => void }) {
  const handled = useRef(false)
  useEffect(() => {
    if (handled.current) return
    handled.current = true
    run()
  }, [run])
  return null
}

export default function StudioWorkspace({ inkHostNovelId }: { inkHostNovelId?: string }) {
  const desktopLayout = useDesktopStudioLayout()
  const nativeTabletLandscape = useNativeAndroidTabletLandscape()
  const { novelId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const navigationType = useAppNavigationType()
  const toast = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeNovelId = novelId ?? inkHostNovelId ?? DEFAULT_NOVEL_ID
  const workspaceOwnerRef = useRef({ novelId: activeNovelId, epoch: 0 })
  if (workspaceOwnerRef.current.novelId !== activeNovelId) workspaceOwnerRef.current = { novelId: activeNovelId, epoch: workspaceOwnerRef.current.epoch + 1 }
  const [pendingMobileNovelAction, setPendingMobileNovelAction] = useState<{ novelId: string; epoch: number; key: string } | null>(null)
  const [volumeSettings, setVolumeSettings] = useState<{ novelId: string; volumeId: string; epoch: number } | null>(null)
  useEffect(() => () => { workspaceOwnerRef.current = { ...workspaceOwnerRef.current, epoch: workspaceOwnerRef.current.epoch + 1 } }, [])
  const phoneRequired = useShellStore(state => studioPhoneRequired(state.sessionUser))
  const taskUiUserId = useShellStore(state => state.sessionUser?.id)
  const queryClient = useQueryClient()
  const taskScopeOwner = taskUiUserId ?? queryClient.getQueryData<UserMePayload>(['community', 'me'])?.user?.id ?? 'current'
  const ink = useInk()
  const historyVisit = readWorkspaceVisit(location.state, taskScopeOwner, activeNovelId)
  const [openingWork] = useState(()=>location.state?.studioStart===true && !location.search && !historyVisit?.taskId
    ? {work:activeNovelId,owner:taskScopeOwner} : null)
  const phoneLanding = openingWork?.work===activeNovelId && openingWork?.owner===taskScopeOwner &&
    !historyVisit?.taskId && !searchParams.has('session')
  const studioSurface = historyVisit ? location.state?.studioSurface as StudioSurface | undefined : undefined
  const studioSettings = studioSurface?.kind === 'settings' ? studioSurface : undefined
  const studioSettingsOpen = Boolean(studioSettings)
  const surfaceLocation = useRef(location)
  surfaceLocation.current = location
  const closeStudioSurface = () => {
    // A dialog can finish an async action after the user has navigated away.
    if (surfaceLocation.current === location && window.history.state?.key === location.key) navigate(-1)
  }
  const returnFromSettings = () => { if (studioSettings) navigate(-studioSettings.depth) }

  const studioQuery = useQuery({
    queryKey: ['studio', activeNovelId],
    queryFn: () => getStudioPayload(activeNovelId),
    refetchOnWindowFocus: false,
    // 跨作品切换时沿用上一个作品的载荷渲染（Codex 式无骨架切换）：整个工作区不卸载，
    // 左侧栏保留滚动与展开状态，聊天区/右侧栏随新载荷到达后无缝替换；
    // 中间帧由 isPlaceholderData 驱动内容区禁点防误操作
    placeholderData: keepPreviousData,
  })
  const myNovelsQuery = useQuery({
    queryKey: ['studio', 'my-novels'],
    // 复用 ['community','me'] 共享缓存，避免与外壳/个人中心重复请求 /api/users/me
    queryFn: async () => {
      const me = await queryClient.fetchQuery({
        queryKey: ['community', 'me'],
        queryFn: getMe,
        staleTime: 30_000,
      })
      return Array.isArray(me?.authoredNovels) ? me.authoredNovels : []
    },
    refetchOnWindowFocus: false,
  })
  const navigationSessionsQuery = useQuery({
    queryKey: ['agent', 'sessions', 'workspace-navigation'],
    queryFn: () => fetchAgentSessions(),
    staleTime: 15_000,
    refetchInterval: 30_000,
    // subscribePlatformLifecycle also covers WebViews that only notify Capacitor.
    refetchOnWindowFocus: false,
  })

  const [currentNovel, setCurrentNovel] = useState<Novel | null>(null)
  const [novelForm, setNovelForm] = useState<NovelFormState | null>(null)
  const [projectNotes, setProjectNotes] = useState<ProjectNotesState | null>(null)
  const [coverForm, setCoverForm] = useState<CoverFormState | null>(null)
  const [coverAssets, setCoverAssets] = useState<CoverAsset[]>([])
  const [selectedCoverId, setSelectedCoverId] = useState<string | null>(null)
  const [chapters, setChapters] = useState<StudioPayload['chapters']>([])
  const [volumes, setVolumes] = useState<StudioPayload['volumes']>([])
  const importCapabilities = useImportCapabilities(activeNovelId, taskUiUserId)
  const [importRequest, setImportRequest] = useState<{ novelId: string; userId: string; attachment?: ImportAgentAttachment; jobId?: string; view?: 'history'; autoFile?: File; fromInk?: boolean; direct?: boolean; selection?: NovelImportModelSelection } | null>(null)
  const [importModel, setImportModel] = useState<{ novelId: string; selection: NovelImportModelSelection | null } | null>(null)
  const handleImportModelSelection = useCallback((ownerNovelId: string, selection: NovelImportModelSelection | null) => {
    setImportModel({ novelId: ownerNovelId, selection })
  }, [])
  const importAvailable = importCapabilities.data?.enabled === true && !studioQuery.isPlaceholderData && currentNovel?.id === activeNovelId
  const importHistoryAvailable = !!importCapabilities.data && !studioQuery.isPlaceholderData && currentNovel?.id === activeNovelId
  const openImportHistory = () => {
    if (importHistoryAvailable && taskUiUserId) setImportRequest({ novelId: activeNovelId, userId: taskUiUserId, view: 'history' })
  }
  const importPicker = useRef<HTMLInputElement>(null)
  const pickerTarget = useRef<{ novelId: string; userId: string; owner: typeof workspaceOwnerRef.current; destination: ImportDestination; selection?: NovelImportModelSelection } | null>(null)
  const openNovelImport = (destination: ImportDestination = 'current') => pickImportFile(activeNovelId, destination)
  function pickImportFile(novelId: string, destination: ImportDestination) {
    if (!taskUiUserId || createNovelMutation.isPending || !importPicker.current) return
    pickerTarget.current = { novelId, userId: taskUiUserId, owner: workspaceOwnerRef.current, destination,
      selection: importModel?.novelId === activeNovelId ? importModel.selection ?? undefined : undefined }
    importPicker.current.value = ''
    importPicker.current.click()
  }
  useEffect(() => {
    if (!importHistoryAvailable || !taskUiUserId) return
    const token = searchParams.get('inkImport')
    if (token) {
      const handoff = takeInkImport(token, taskUiUserId, activeNovelId)
      const next = new URLSearchParams(searchParams)
      next.delete('inkImport')
      setSearchParams(next, { replace: true })
      if (!handoff) return
      if (!importAvailable || importRequest || handoff.title !== currentNovel?.title) {
        toast.error('导入不可用、已有导入在处理或目标作品已变化，请核对后重新选择文件。')
        return
      }
      setImportRequest({ novelId: activeNovelId, userId: taskUiUserId, autoFile: handoff.file, fromInk: true })
      return
    }
    const attachment = importAvailable ? readImportHandoff(searchParams) : null
    const jobId = readImportJobId(searchParams)
    if (attachment || jobId) {
      setImportRequest({ novelId: activeNovelId, userId: taskUiUserId, attachment: attachment ?? undefined, jobId: jobId ?? undefined })
      const next = clearImportHandoff(searchParams)
      next.delete('importJobId')
      setSearchParams(next, { replace: true })
    }
  }, [activeNovelId, importAvailable, importHistoryAvailable, taskUiUserId, searchParams, setSearchParams, currentNovel?.title, importRequest, toast])
  useEffect(() => {
    setImportRequest((request) => request?.novelId === activeNovelId && request.userId === taskUiUserId ? request : null)
  }, [activeNovelId, taskUiUserId])
  const [activeChangeSetId, setActiveChangeSetId] = useState<string | null>(null)
  const [activeChangeSetSelection, setActiveChangeSetSelection] = useState<string[] | undefined>()
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null)
  const [selectedTreeItemId, setSelectedTreeItemId] = useState<string | null>(null)
  const [catalogDocument, setCatalogDocument] = useState<{
    title: string
    content: string
    manualTitle: boolean
    manualContent: boolean
  } | null>(null)
  const [chapterDraft, setChapterDraft] = useState<ChapterDraftState | null>(null)
  const [chapterDirty, setChapterDirty] = useState(false)
  const [chapterRecoveryVersion, bumpChapterRecoveryVersion] = useState(0)
  const [chapterDraftHistory, setChapterDraftHistory] = useState<{ key: string; nonce: number }>()
  const [chapterSaveState, setChapterSaveState] = useState<SaveState>('idle')
  const [chapterSaveMessage, setChapterSaveMessage] = useState('内容会在停止输入后自动保存。')
  const [chapterLastSavedAt, setChapterLastSavedAt] = useState<string | null>(null)
  const [novelDirty, setNovelDirty] = useState(false)
  const [novelSaveState, setNovelSaveState] = useState<SaveState>('idle')
  const [novelLastSavedAt, setNovelLastSavedAt] = useState<string | null>(null)
  const [novelMessage, setNovelMessage] = useState('作品设置支持自动保存，也可以手动点击保存。')
  const accountResume = useAccountTrail()?.resume
  const [mobileView, setMobileView] = useAccountField<MobileView>('studioView', 'assistant')
  const mobilePrimaryViewRef = useRef<'assistant' | 'editor'>('assistant')
  if (mobileView === 'assistant' || mobileView === 'editor') mobilePrimaryViewRef.current = mobileView
  const mobileBackView = mobileView === 'chapters' ? mobilePrimaryViewRef.current : 'assistant'
  const {
    workspacePerspective, setWorkspacePerspective,
    workspaceSidebarOpen, setWorkspaceSidebarOpen, setWorkspaceSidebarWidth,
    workRightOpen, setWorkRightOpen, workInspectorTab: savedWorkTab, setWorkInspectorTab,
    workViewer, setWorkViewer, ideTreeOpen, setIdeTreeOpen,
    ideSidebarTab: savedIdeTab, setIdeSidebarTab, ideAgentOpen, setIdeAgentOpen,
    panelWidths, beginPanelResize,
  } = useWorkspaceLayout(activeNovelId)
  const sidebarExpanded = workspacePerspective === 'ide' ? ideTreeOpen : workspaceSidebarOpen
  const toggleWorkspaceSidebar = () => workspacePerspective === 'ide' ? setIdeTreeOpen(value => !value) : setWorkspaceSidebarOpen(value => !value)
  const workInspectorTab = phoneRequired && (savedWorkTab === 'context' || savedWorkTab === 'memory') ? 'work' : savedWorkTab
  const ideSidebarTab = phoneRequired && (savedIdeTab === 'context' || savedIdeTab === 'memory') ? 'work' : savedIdeTab
  const settingsTrigger = useRef<HTMLButtonElement | null>(null)
  const featureFlags = studioQuery.data?.featureFlags ?? DEFAULT_AGENT2_FEATURE_FLAGS
  useEffect(() => {
    if (!featureFlags.memory2 || !isWindowsDesktopApp() || !window.requestIdleCallback) return
    // Warm only renderer code after Studio is ready. Graph data and AI jobs stay demand-driven.
    const idle = window.requestIdleCallback(() => { void import('./components/MemoryGraphCanvas').catch(() => {}) })
    return () => window.cancelIdleCallback(idle)
  }, [featureFlags.memory2])
  const workspaceActivities = useAgentStore((state) => state.workspaceActivities)
  const workspaceActivitiesVersion = useAgentStore((state) => state.activitiesVersion)
  const hasVisibleWorkspaceChanges = useMemo(() => workspaceBodyChanges(workspaceActivities).length > 0, [workspaceActivities])
  const agentTodos = useAgentStore((state) => state.todos)
  const agentTodosVersion = useAgentStore((state) => state.todosVersion)
  const agentPhase = useAgentStore((state) => state.phase)
  const agentRunId = useAgentStore((state) => state.runId)
  const agentRunGoalId = useAgentStore((state) => state.runGoalId)
  const agentGoal = useAgentStore((state) => state.goal)
  const agentGoalSessionId = useAgentStore((state) => state.goalSessionId)
  const agentMessages = useAgentStore((state) => state.messages)
  const loadedAgentSessionId = useAgentStore((state) => state.loadedSessionId)
  const liveToolDrafts = useAgentStore((state) => state.liveToolDrafts)
  const autoFollow = useAgentStore((state) => state.autoFollow)
  const setAutoFollow = useAgentStore((state) => state.setAutoFollow)
  const toolNavigationRequest = useAgentStore((state) => state.toolNavigationRequest)
  const [viewerReceipt, setViewerReceipt] = useState<{ scope: string | undefined; key: string; id: string; before: string; after: string }>()
  const clearToolNavigationRequest = useAgentStore((state) => state.clearToolNavigationRequest)
  const memorySpotlight = useAgentStore((state) => state.memorySpotlight)
  const [mobileMoreOpen, setMobileMoreOpen] = useAccountField('drawer', false)
  const unreadOwner = useShellStore(state => state.authStatus === 'authenticated' ? state.sessionUser?.id : null)
  const agentUnread = useAgentUnread(unreadOwner)
  const pocket=usePocketNavigation({owner:taskScopeOwner,agentUnread,view:mobileView, select:selectMobileView, ink, drawer:mobileMoreOpen,menu:setMobileMoreOpen,settings:studioSettingsOpen,adjacentBlocked:!!studioSurface})
  const setPhoneSettingsIndex = pocket.setIndex
  useLayoutEffect(() => {
    if (studioSettingsOpen && accountResume?.preferences) setPhoneSettingsIndex(true)
  }, [accountResume, studioSettingsOpen, setPhoneSettingsIndex])
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind | null>(null)
  const feedbackAfterNavigation = useRef<FeedbackKind | null>(null)
  const openFeedbackAfterNavigation = useCallback(() => {
    const kind = feedbackAfterNavigation.current
    feedbackAfterNavigation.current = null
    if (kind) setFeedbackKind(kind)
  }, [])
  // 创作区内滚动条静止时隐藏，滚动中才显示
  useAutoHideScrollbars()
  const [localToolPanel, setActiveToolPanel] = useState<ToolPanel | null>(null)
  const toolSurface = studioSurface?.kind === 'meta' || studioSurface?.kind === 'cover' ? studioSurface.kind : null
  const activeToolPanel = toolSurface ?? localToolPanel
  const closeToolPanel = () => { if (toolSurface) closeStudioSurface(); else setActiveToolPanel(null) }
  const metaDialog = useRef<HTMLDivElement>(null)
  useDialogFocusTrap({ panel: metaDialog, open: desktopLayout && activeToolPanel === 'meta' && Boolean(novelForm), onClose: closeToolPanel })
  const platformCapabilities = useMemo(() => getPlatformCapabilities(), [])
  const mobileMotion = pocket.swipePanes
  const mobilePrimary = mobileView === 'assistant' || mobileView === 'editor'
  const ownPrimaryHeaders = mobileMotion && mobilePrimary
  function selectMobileView(view: 'assistant' | 'editor' | 'chapters') {
    setMobileView(view)
    selectWorkspacePerspective(view === 'assistant' ? 'work' : 'ide')
  }
  const mobileSwipe = useStudioMobileSwipe(mobileMotion, mobileView, mobileMoreOpen, setMobileMoreOpen, selectMobileView, { enabled: pocket.adjacentEnabled && !desktopLayout, page: pocket.active, blocked: pocket.adjacentBlocked, change: pocket.change })
  const [agentPrompt, setAgentPrompt] = useState('')
  // 惰性初始化：从快照同步恢复当前会话 id，避免跨路由返回时 AgentPanel 先以 null 挂载冲掉进行中的任务直播
  // The same snapshot contains every task's artifacts. Parse it once for the
  // initial state and hand it to the first hydration effect.
  const [snapshotWriter] = useState(createWorkspaceSnapshotWriter)
  const mountSnapshot = useRef<{ novelId: string; data: StoredAgentWorkspaceSnapshot | null } | null | undefined>(undefined)
  if (mountSnapshot.current === undefined) {
    mountSnapshot.current = { novelId: activeNovelId, data: readStoredAgentWorkspace(activeNovelId) }
  }
  const mountData = mountSnapshot.current?.data
  const priorActiveTask = useRef(mountData?.activeTaskId ?? null)
  const readRememberedTask = (tasks: AgentTaskWindowState[], activeId: string | null | undefined, visit: WorkspaceVisit | null) =>
    selectRememberedTaskId(tasks, activeId, visit, id => hasComposerDraft(`${taskScopeOwner}:${activeNovelId}:${id}`))
  const mountSession = searchParams.get('session') ?? readRememberedTask(mountData?.tasks ?? [], mountData?.activeTaskId, historyVisit)
  const [agentSessionId, setAgentSessionId] = useState<string | null>(() =>
    phoneLanding ? null : selectInitialTask(mountData?.tasks ?? [], mountData?.activeTaskId, mountSession)?.sessionId ?? null,
  )
  const agentGoalView = selectAgentGoalView({ goal: agentGoal, goalSessionId: agentGoalSessionId, sessionId: agentSessionId, runId: agentRunId, phase: agentPhase, runGoalId: agentRunGoalId })
  const activityRunActive = selectAgentActivityRunActive(agentGoalView, agentPhase)
  // 会话解析中：切换作品/首载时任务窗口的 sessionId 需等服务端会话列表合并后才能定案，
  // 这段中间态禁止 AgentPanel 渲染空态欢迎页（否则欢迎页会显示整个网络请求时长）
  const [agentSessionsResolving, setAgentSessionsResolving] = useState(false)
  const [sessionResolutionError, setSessionResolutionError] = useState<string | null>(null)
  const [taskReadNotice, setTaskReadNotice] = useState<{ taskId: string; message: string; retry: () => void } | null>(null)
  const [sessionResolutionAttempt, setSessionResolutionAttempt] = useState(0)
  // 任务窗口同样从快照惰性恢复：挂载即落在该作品上次活跃的任务窗口，
  // 避免初始空窗口先触发快照写入效应清掉存档、或界面闪现「新任务」
  const [agentTaskWindows, setAgentTaskWindows] = useState<AgentTaskWindowState[]>(() =>
    mountData?.tasks ?? [],
  )
  const agentTaskWindowsRef = useRef(agentTaskWindows)
  agentTaskWindowsRef.current = agentTaskWindows
  const [activeAgentTaskWindowId, setActiveAgentTaskWindowId] = useState<string | null>(() =>
    phoneLanding ? null : selectInitialTask(mountData?.tasks ?? [], mountData?.activeTaskId, mountSession)?.id ?? null,
  )
  const routeTaskId = searchParams.get('session')
  const viewedTaskId = routeTaskId === 'new' ? null : routeTaskId ?? agentSessionId ?? activeAgentTaskWindowId
  const dismissSessionSignal = useAgentStore((state) => state.dismissSessionSignal)
  useEffect(() => {
    dismissSessionSignal(viewedTaskId)
    return () => dismissSessionSignal(null)
  }, [viewedTaskId, dismissSessionSignal])
  // 当前任务窗口状态归属的作品：切换作品后状态水合落地前，快照写入效应
  // 不得用旧作品窗口写入/删除（会污染目标作品快照），仅状态归属当前作品时才允许写
  const [agentStateNovelId, setAgentStateNovelId] = useState(activeNovelId)
  const unassigned = phoneLanding && !activeAgentTaskWindowId && agentStateNovelId===activeNovelId
  const taskUiScope = unassigned ? taskScopeOwner+':'+activeNovelId+':mobile-home' :
    activeAgentTaskWindowId && agentStateNovelId === activeNovelId
    ? `${taskScopeOwner}:${activeNovelId}:${activeAgentTaskWindowId}` : undefined
  const [reviewEvidence, setReviewEvidence] = useState<{ chapterId: string; scope: string; text: string }>()
  const taskDockId = useId()
  const [foldedTaskStatuses, setFoldedTaskStatuses] = useState<ReadonlySet<string>>(() => new Set())
  const taskStatusExpanded = !taskUiScope || !foldedTaskStatuses.has(taskUiScope)
  function toggleTaskStatus() {
    if (!taskUiScope || !hasTaskStatus) return
    setFoldedTaskStatuses(current => {
      const next = new Set(current)
      if (next.has(taskUiScope)) next.delete(taskUiScope)
      else next.add(taskUiScope)
      return next
    })
  }
  const taskLocationRef = useRef({ novelId: activeNovelId, taskId: activeAgentTaskWindowId })
  taskLocationRef.current = { novelId: activeNovelId, taskId: activeAgentTaskWindowId }
  const workPanelScope = useWorkPanelState(taskUiScope,
    { rightOpen: workRightOpen, viewer: workViewer, inspectorTab: workInspectorTab, selectedTreeItemId, selectedChapterId },
    { setRightOpen: setWorkRightOpen, setViewer: setWorkViewer, setInspectorTab: setWorkInspectorTab, setSelectedTreeItemId, setSelectedChapterId })
  const workPanelReady = Boolean(taskUiScope && workPanelScope === taskUiScope && currentNovel?.id === activeNovelId)
  const manuscriptKey = workPanelReady && chapterDraft
    ? chapterRecoveryKey(taskUiUserId, activeNovelId, chapterDraft.id) : undefined
  const currentMobileView = useRef(mobileView)
  currentMobileView.current = mobileView
  // Chapter and viewer selection already belong to the task's panel state.
  // The mobile editor is a separate view and otherwise reopens on the assistant.
  useEffect(() => {
    if (desktopLayout || !taskUiUserId || !taskUiScope || !workPanelReady) return
    const key = 'chevoink:resume-mobile-writing:' + taskUiScope
    try {
      if (localStorage.getItem(key)) {
        localStorage.removeItem(key)
        setMobileView('editor')
      }
    } catch { /* Optional view state. */ }
    const capture = () => {
      try {
        if (currentMobileView.current === 'editor') localStorage.setItem(key, '1')
        else localStorage.removeItem(key)
      } catch { /* Optional view state. */ }
    }
    window.addEventListener('chevoink:session-expired', capture)
    window.addEventListener('pagehide', capture)
    const background = () => { if (document.visibilityState === 'hidden') capture() }
    document.addEventListener('visibilitychange', background)
    return () => {
      window.removeEventListener('chevoink:session-expired', capture)
      window.removeEventListener('pagehide', capture)
      document.removeEventListener('visibilitychange', background)
    }
  }, [desktopLayout, taskUiUserId, taskUiScope, workPanelReady, setMobileView])
  const workViewerMode = workPanelReady ? resolveWorkViewer(workViewer, selectedTreeItemId, selectedChapterId) : null
  const viewerChapterId = selectedTreeItemId?.startsWith('chapter:') ? selectedTreeItemId.slice('chapter:'.length) : selectedChapterId
  const chapterStreamOwner = useMemo(() => ({ novelId: activeNovelId, scope: taskUiScope, sessionId: agentSessionId,
    epoch: workspaceOwnerRef.current.epoch }), [activeNovelId, taskUiScope, agentSessionId])
  const chapterStreamOwnerRef = useRef(chapterStreamOwner)
  chapterStreamOwnerRef.current = chapterStreamOwner
  const workspaceStreamCursorsRef = useRef(new Map<string, ReviewStreamCursor>())
  const [agentRunState, setAgentRunState] = useState<AgentRunState>(createIdleAgentRunState)
  useEffect(() => {
    if (agentRunState.active) return protectWritingTask(() => {
      setAgentRunState(current => ({ ...current, statusText: 'AI 生成中，暂时无法切换任务窗口。' }))
    })
  }, [agentRunState.active, location.key])
  const [agentArtifacts, setAgentArtifacts] = useState<AgentArtifact[]>([])
  const [activeAgentArtifactId, setActiveAgentArtifactId] = useState<string | null>(null)
  // 计划文件夹云端副本：覆盖非活跃任务窗口/历史会话的计划，刷新后不丢失
  const [serverPlanFiles, setServerPlanFiles] = useState<WorkspacePlanFile[]>([])
  const [plansLoadedNovelId, setPlansLoadedNovelId] = useState<string | null>(null)
  const [planSaveFailure, setPlanSaveFailure] = useState<{ scope: string; message: string } | null>(null)
  const planRefreshEpoch = useRef(0)
  const loadPlanLinks = useCallback(async () => {
    const owner = workspaceOwnerRef.current
    const account = useShellStore.getState().sessionUser?.id
    const epoch = ++planRefreshEpoch.current
    return listNovelPlanFiles(owner.novelId).then(items => {
      if (workspaceOwnerRef.current !== owner || planRefreshEpoch.current !== epoch || useShellStore.getState().sessionUser?.id !== account) return
      setServerPlanFiles(current => items.map(item => {
        const previous = current.find(plan => plan.backendArtifactId === item.id)
        return mergeServerPlanFile(item, previous)
      }))
      setPlansLoadedNovelId(owner.novelId)
      return true
    })
  }, [])
  const refreshPlanLinks = useCallback(() => {
    void loadPlanLinks().catch(() => { /* Keep current drafts until the next refresh. */ })
  }, [loadPlanLinks])
  useEffect(() => {
    if (!taskUiUserId) return
    const owner = workspaceOwnerRef.current
    const stop = observeInkPlanWrites(queryClient, taskUiUserId, activeNovelId, () => {
      if (workspaceOwnerRef.current === owner && useShellStore.getState().sessionUser?.id === taskUiUserId) refreshPlanLinks()
    })
    return () => {
      stop()
      // A request from a previous login must stay stale if that account returns.
      planRefreshEpoch.current += 1
    }
  }, [queryClient, taskUiUserId, activeNovelId, refreshPlanLinks])
  useEffect(() => {
    if (!agentSessionId) return
    const owner = workspaceOwnerRef.current
    return observePlanFolderWrites(agentSessionId, () => {
      if (workspaceOwnerRef.current === owner) refreshPlanLinks()
    })
  }, [activeNovelId, taskScopeOwner, agentSessionId, refreshPlanLinks])
  const authorPlanBaselines = useRef(new Map<string, { scope: string; title: string; content: string; version?: string }>())
  const { flushPlanServerSync, schedulePlanServerSync, awaitPlanServerSync, savePlanMetadata } = usePlanSync((item, novelId, savedContent) => {
    if (novelId !== `${workspaceOwnerRef.current.novelId}:${workspaceOwnerRef.current.epoch}`) return
    setServerPlanFiles(current => current.map(plan => plan.backendArtifactId === item.id
      ? { ...mergeServerPlanFile(item, plan, savedContent), id: plan.id, artifactId: plan.artifactId } : plan))
    if (savedContent !== undefined && item.content === savedContent) {
      const prior = authorPlanBaselines.current.get(item.id)
      if (prior?.scope === novelId) {
        const existing = pendingPlanReviewsRef.current.find(review => review.backendArtifactId === item.id) ?? null
        if (prior.content !== item.content || (existing && prior.title !== item.title)) {
          const updated = recordAuthorPlanSave(existing, prior, item)
          replacePlanReview(item.id, updated)
          if (prior.content !== item.content && prior.title === item.title && (!updated || updated.after === item.content)) {
            planEditHistory.record(reviewHistoryScope('plan', item.id), { content: prior.content, review: existing, version: prior.version ?? '' },
              { content: item.content, review: updated, version: planEditVersion(item) })
            refreshReviewHistory(value => value + 1)
          }
        }
        authorPlanBaselines.current.set(item.id, { scope: novelId, title: item.title, content: item.content, version: planEditVersion(item) })
      }
    }
    if (savedContent === undefined) {
      const existing = pendingPlanReviewsRef.current.find(review => review.backendArtifactId === item.id)
      if (existing && existing.after === item.content && existing.title !== item.title) replacePlanReview(item.id, recordAuthorPlanSave(existing, { title: existing.title, content: existing.after }, item))
      const prior = authorPlanBaselines.current.get(item.id)
      if (prior?.scope === novelId && prior.content === item.content) authorPlanBaselines.current.set(item.id, { ...prior, title: item.title, version: planEditVersion(item) })
    }
    if (savedContent !== undefined) setAgentArtifacts(current => current.map(artifact => {
      if (artifact.backendArtifactId !== item.id || !artifact.planLocalDraft) return artifact
      const saved = (artifact.rawContent ?? artifact.content) === item.content && artifact.title === item.title
      return { ...artifact, planLocalDraft: saved ? undefined : { basePlanHash: item.planHash } }
    }))
    refreshPlanLinks()
  }, (state, message, novelScope) => {
    if (novelScope !== `${workspaceOwnerRef.current.novelId}:${workspaceOwnerRef.current.epoch}`) return
    if (state === 'error') setPlanSaveFailure({ scope: novelScope, message })
    if (state === 'saved') setPlanSaveFailure(null)
    setChapterSaveState(state)
    setChapterSaveMessage(message)
  })
  const agentRunAbortControllerRef = useRef<AbortController | null>(null)
  const [capturedSelection, setCapturedSelection] = useState<{ source: string; range: EditorSelectionState } | null>(null)
  const [coverMessage, setCoverMessage] = useState('')
  const [pendingCoverUpload, setPendingCoverUpload] = useState<{ novelId: string; file: File } | null>(null)
  const [editorChapterSettingsOpen, setEditorChapterSettingsOpen] = useState(false)
  // 计划设置抽屉：值为计划文件 id（本地产物 id 或 server- 前缀 id）
  const [planSettingsPlanId, setPlanSettingsPlanId] = useState<string | null>(null)
  const [planCreateOwner, setPlanCreateOwner] = useState<typeof workspaceOwnerRef.current | null>(null)
  // 章节审查改为数组：Agent 连续写多章时各章审查态并存，互不覆盖（fix：新章写入导致旧审查被自动采纳）
  const [pendingChapterReviews, setPendingChapterReviews] = useState<ChapterPendingReview[]>([])
  const [pendingChapterReviewBusy, setPendingChapterReviewBusy] = useState(false)
  const chapterEditHistory = useRef(new ReviewEditHistory<ChapterPendingReview>()).current
  const planEditHistory = useRef(new ReviewEditHistory<PlanPendingReview>()).current
  const [, refreshReviewHistory] = useState(0)
  const reviewHistoryScope = (kind: 'chapter' | 'plan', id: string) => JSON.stringify([taskScopeOwner, activeNovelId, workspaceOwnerRef.current.epoch, kind, id])
    // 刚在哪一章完成全部定夺：仅该章展示「下一个文件」浮标，避免浏览其它未修改章节时误出现（fix）
    const [reviewHandoffChapterId, setReviewHandoffChapterId] = useState<string | null>(null)
  // 切章后收回流转浮标：只在定夺发生的那一章短暂展示
  useEffect(() => {
    setReviewHandoffChapterId(null)
  }, [selectedChapterId])
  // 计划审查条（plan/14 方案F）：plan_save 更新既有计划后非阻塞事后审，新建计划不触发
  const [pendingPlanReviews, setPendingPlanReviews] = useState<PlanPendingReview[]>([])
  const pendingPlanReviewsRef = useRef(pendingPlanReviews)
  pendingPlanReviewsRef.current = pendingPlanReviews
  const pendingPlanReview = pendingPlanReviews.at(-1) ?? null
  const replacePlanReview = (target: string, next: PlanPendingReview | null) => {
    const reviews = pendingPlanReviewsRef.current.filter(item => item.backendArtifactId !== target)
    if (next) reviews.push(next)
    pendingPlanReviewsRef.current = reviews
    setPendingPlanReviews(reviews)
  }
  const [pendingPlanReviewBusy, setPendingPlanReviewBusy] = useState(false)
  const pendingReviewBusyRef = useRef(pendingChapterReviewBusy || pendingPlanReviewBusy)
  pendingReviewBusyRef.current = pendingChapterReviewBusy || pendingPlanReviewBusy
  // 审查态持久化：刷新页面后恢复未定夺的审查条与 diff 视图（fix2b）
  const flushPendingReviews = usePendingReviewStorage(activeNovelId, pendingChapterReviews, pendingPlanReviews, setPendingChapterReviews, setPendingPlanReviews)
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    title: string
    description: string
    confirmLabel?: string
    cancelLabel?: string
    tone?: 'default' | 'danger'
    onConfirm: () => void | Promise<void>
  } | null>(null)
  const [workspaceDialogBusy, setWorkspaceDialogBusy] = useState(false)
  const [deleteNovelTarget, setDeleteNovelTarget] = useState<{ owner: typeof workspaceOwnerRef.current; title: string } | null>(null)
  const deletingNovel = useRef(false)
  const visibleDeleteNovel = deleteNovelTarget?.owner === workspaceOwnerRef.current ? deleteNovelTarget : null
  const [publishDialogOpen, setPublishDialogOpen] = useState(false)
  const [missingPublishFields, setMissingPublishFields] = useState<NovelPublishField[]>([])
  const [createNovelDialogOpen, setCreateNovelDialogOpen] = useState(false)
  const createChapterLockRef = useRef(false)
  const agentExecutionChapterTargetRef = useRef<string | null>(null)


  useEffect(() => {
    if (!featureFlags.dualWorkspace && workspacePerspective !== 'ide') {
      setWorkspacePerspective('ide')
    }
  }, [featureFlags.dualWorkspace, workspacePerspective, setWorkspacePerspective])

  const refreshWorkspaceNavigation = useCallback(() => {
    // my-novels reads the shared profile query. Mark it stale before refreshing the derived list.
    void queryClient.invalidateQueries({ queryKey: ['community', 'me'], refetchType: 'none' })
    void queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
    void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions', 'workspace-navigation'] })
  }, [queryClient])

  useEffect(() => {
    if (mobileMoreOpen) refreshWorkspaceNavigation()
  }, [mobileMoreOpen, refreshWorkspaceNavigation])

  const workspaceBack = useRef<() => void>()
  useLayoutEffect(() => {
    workspaceBack.current = () => {
      if (missingPublishFields.length) setMissingPublishFields([])
      else if (visibleDeleteNovel) {
        if (!deletingNovel.current) setDeleteNovelTarget(null)
      }
      else if (workspaceDialog) setWorkspaceDialog(null)
      else if (activeChangeSetId) setActiveChangeSetId(null)
      else if (mobileMoreOpen) setMobileMoreOpen(false)
      else if (pocket.phone && ink?.full && !studioSurface && !studioSettingsOpen) {
        if (dismissInkInspector()) return
        if (location.state?.workspaceVisit) navigate(-1)
        else ink.leave()
      }
      else if (!studioSurface&&pocket.route) pocket.back()
      else if (studioSurface) navigate(-1)
      else if (localToolPanel) setActiveToolPanel(null)
      else if (mobileView !== 'assistant') setMobileView(mobileBackView)
      else navigate('/')
    }
  })

  useEffect(() => subscribePlatformLifecycle({
    onBack: () => workspaceBack.current?.(),
    onResume: () => {
      // SSE 以 seq 去重续传；这里只失效查询缓存，不重新启动 run，避免 APP 切后台造成重复写入。
      if (!bufferedEditor.current() && !isNovelFormDirty(currentNovelStateRef.current, novelFormStateRef.current)) {
        void queryClient.invalidateQueries({ queryKey: ['studio', activeNovelId], exact: true })
      }
      if (!reconcileInkStudio(queryClient)) refreshWorkspaceNavigation()
    },
  }), [activeNovelId, queryClient, refreshWorkspaceNavigation])

  const createNovelMutation = useMutation({
    mutationFn: (request: string | { importTitle: string }) =>
      createNovelWorkspace({
        title: (typeof request === 'string' ? request : request.importTitle).trim() || BOOTSTRAP_NOVEL_TITLE,
        summary: BOOTSTRAP_NOVEL_SUMMARY,
        tags: [],
        visibility: 'private',
        status: 'draft',
      }),
    onMutate: request => {
      if (typeof request === 'string') resetWorkspaceDraftState()
    },
    onSuccess: (novel, request) => {
      if (typeof request !== 'string') return
      registerCreatedNovel(novel)
      navigate(`/studio/novel/${novel.id}`)
    },
    onError: (error: Error, request) => {
      if (typeof request !== 'string') return // handled by the workspace transition
      setChapterSaveState('error')
      setChapterSaveMessage(error.message || '新建作品失败，请稍后重试。')
      toast.error(error.message || '新建作品失败，请稍后重试。')
    },
  })

  function registerCreatedNovel(novel: Novel) {
    setCreateNovelDialogOpen(false)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STUDIO_LAST_NOVEL_STORAGE_KEY, novel.id)
    }
    queryClient.setQueryData<Novel[]>(['studio', 'my-novels'], (current) => {
      const nextNovels = Array.isArray(current) ? current.filter((item) => item.id !== novel.id) : []
      return [novel, ...nextNovels]
    })
    queryClient.setQueryData<UserMePayload>(['community', 'me'], (current) => {
      if (!current) {
        return current
      }

      const currentAuthoredNovels = Array.isArray(current.authoredNovels) ? current.authoredNovels : []
      return {
        ...current,
        authoredNovels: [novel, ...currentAuthoredNovels.filter((item) => item.id !== novel.id)],
      }
    })
    void queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
    void queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
  }

  /** 当前已应用（用户可见）的任务窗口 id：后台补载工件返回时据此判断用户是否已切走 */
  const appliedAgentTaskWindowIdRef = useRef<string | null>(null)
  const taskSelectionRevision = useRef(0)
  const historyRequestsRef = useRef(new Map<string, ReturnType<typeof getWritingAgentSessionHistory>>())

  const activateTaskWindowId = useCallback((id: string | null) => {
    if (appliedAgentTaskWindowIdRef.current !== id) taskSelectionRevision.current++
    appliedAgentTaskWindowIdRef.current = id
    setActiveAgentTaskWindowId(id)
  }, [])

  const applyAgentTaskWindowState = useCallback((taskWindow: AgentTaskWindowState | null) => {
    setSessionResolutionError(null)
    setTaskReadNotice(null)
    activateTaskWindowId(taskWindow?.id ?? null)
    if (!taskWindow) {
      setAgentSessionId(null)
      setAgentPrompt('')
      setAgentArtifacts([])
      setActiveAgentArtifactId(null)
      setAgentRunState(createIdleAgentRunState())
      return
    }

    const latestArtifact = taskWindow.artifacts[0] ?? null

    setAgentSessionId(taskWindow.sessionId)
    setAgentPrompt(taskWindow.prompt)
    setAgentArtifacts(taskWindow.artifacts)
    setActiveAgentArtifactId(
      taskWindow.activeArtifactId && taskWindow.artifacts.some((artifact) => artifact.id === taskWindow.activeArtifactId)
        ? taskWindow.activeArtifactId
        : latestArtifact?.id ?? null,
    )
    setAgentRunState(
      latestArtifact
        ? {
            active: false,
            task: latestArtifact.task,
            title: latestArtifact.title || 'Agent 对话',
            statusText: '已恢复当前任务窗口。',
            activeAgent: latestArtifact.activeAgent ?? null,
            routeDecision: latestArtifact.routeDecision ?? null,
            executionMode: latestArtifact.executionMode ?? null,
          }
        : createIdleAgentRunState(),
    )
  }, [activateTaskWindowId])

  async function hydrateAgentTaskWindow(taskWindow: AgentTaskWindowState, owner: typeof workspaceOwnerRef.current) {
    if (!taskWindow.sessionId || taskWindow.loaded) {
      return taskWindow
    }

    const requestKey = JSON.stringify([owner.novelId, owner.epoch, taskWindow.sessionId])
    let historyRequest = historyRequestsRef.current.get(requestKey)
    if (!historyRequest) {
      historyRequest = getWritingAgentSessionHistory(taskWindow.sessionId)
      historyRequestsRef.current.set(requestKey, historyRequest)
      void historyRequest.finally(() => {
        if (historyRequestsRef.current.get(requestKey) === historyRequest) {
          historyRequestsRef.current.delete(requestKey)
        }
      }).catch(() => undefined)
    }
    const historyItems = await historyRequest
    const restoredArtifacts = mergeRestoredArtifactsWithSnapshot(buildArtifactsFromHistory(historyItems), taskWindow.artifacts)

    return {
      ...taskWindow,
      artifacts: restoredArtifacts,
      activeArtifactId: restoredArtifacts[0]?.id ?? null,
      loaded: true,
      temporary: false,
      // 读取历史不是新活动；保留真实更新时间，避免仅点击任务就把它顶到列表首位。
      updatedAt: taskWindow.updatedAt,
    }
  }

  async function loadAgentTaskWindow(taskWindowId: string, materializedWindow?: AgentTaskWindowState) {
    const targetTaskWindow = materializedWindow ?? agentTaskWindows.find(
      (taskWindow) => taskWindow.id === taskWindowId || taskWindow.sessionId === taskWindowId,
    )
    if (!targetTaskWindow) {
      return
    }

    // 先切后载：立即把会话切过去，切换在同一帧内完成（对话内容由 Agent 面板按会话缓存复原）；
    // 工件历史在后台补齐，避免点击后整屏卡在 getWritingAgentSessionHistory 的网络往返上
    applyAgentTaskWindowState(targetTaskWindow)
    await loadTaskArtifacts(targetTaskWindow)
  }

  async function loadTaskArtifacts(targetTaskWindow: AgentTaskWindowState, requestedSessionId: string | null = null) {
    if (!targetTaskWindow.sessionId || targetTaskWindow.loaded) {
      return
    }

    const owner = workspaceOwnerRef.current
    let loadedTaskWindow: AgentTaskWindowState
    try {
      loadedTaskWindow = await hydrateAgentTaskWindow(targetTaskWindow, owner)
    } catch (error) {
      if (workspaceOwnerRef.current === owner && appliedAgentTaskWindowIdRef.current === targetTaskWindow.id) {
        if (error instanceof ApiClientError && [401, 403, 404].includes(error.status)) {
          setSessionResolutionError('这个任务已不可访问，请重新读取。')
        } else {
          setTaskReadNotice({ taskId: targetTaskWindow.id, message: '任务资料暂未同步，对话记录可继续查看。', retry: () => {
            setTaskReadNotice(null)
            void loadTaskArtifacts(targetTaskWindow, requestedSessionId)
          } })
        }
      }
      return
    }
    if (workspaceOwnerRef.current !== owner) return

    const currentTaskWindow = agentTaskWindowsRef.current.find(taskWindow =>
      taskWindow.id === targetTaskWindow.id && taskWindow.sessionId === targetTaskWindow.sessionId,
    )
    if (!currentTaskWindow) return
    const restoredArtifacts = mergeHydratedArtifactsWithCurrentSnapshot(
      loadedTaskWindow.artifacts,
      targetTaskWindow.artifacts,
      currentTaskWindow.artifacts,
    )
    const activeArtifactId = currentTaskWindow.activeArtifactId && restoredArtifacts.some(artifact => artifact.id === currentTaskWindow.activeArtifactId)
      ? currentTaskWindow.activeArtifactId
      : loadedTaskWindow.activeArtifactId

    setAgentTaskWindows((current) =>
      current.map(taskWindow => taskWindow.id === targetTaskWindow.id
        && taskWindow.sessionId === targetTaskWindow.sessionId
        ? { ...taskWindow, artifacts: restoredArtifacts, activeArtifactId, loaded: true }
        : taskWindow),
    )

    // 补载期间用户可能已切到别的任务窗口，此时不得用旧窗口状态覆盖
    if (appliedAgentTaskWindowIdRef.current !== targetTaskWindow.id) {
      return
    }

    // Only history was fetched; title, composer and run state may have changed while it was in flight.
    setAgentArtifacts(restoredArtifacts)
    setActiveAgentArtifactId(activeArtifactId)
    setTaskReadNotice(null)
    if (requestedSessionId) rememberResolvedTaskLink(requestedSessionId, currentTaskWindow)
  }

  function pruneTemporaryTaskWindows(nextActiveTaskId: string) {
    setAgentTaskWindows((current) =>
      current.filter((taskWindow) => shouldRetainAgentTaskWindow(
        taskWindow, nextActiveTaskId,
        hasComposerDraft(`${taskScopeOwner}:${activeNovelId}:${taskWindow.id}`),
      )),
    )
  }

  useEffect(() => {
    if (!activeAgentTaskWindowId) {
      return
    }

    setAgentTaskWindows((current) => current.map((taskWindow) => {
      if (taskWindow.id !== activeAgentTaskWindowId) return taskWindow
      const contentChanged = taskWindow.prompt !== agentPrompt || taskWindow.artifacts !== agentArtifacts
      return {
        ...taskWindow,
        sessionId: agentSessionId,
        prompt: agentPrompt,
        artifacts: agentArtifacts,
        activeArtifactId: activeAgentArtifactId,
        loaded: taskWindow.loaded || agentArtifacts.length > 0,
        temporary: taskWindow.temporary && !agentSessionId,
        firstPromptSubmitted:
          taskWindow.firstPromptSubmitted || Boolean(agentArtifacts.some((artifact) => artifact.promptText?.trim())),
        // 只在提示词或产物真正变化时更新排序时间；选择/水合任务不能改变其位置。
        updatedAt: contentChanged ? new Date().toISOString() : taskWindow.updatedAt,
      }
    }))
  }, [activeAgentArtifactId, activeAgentTaskWindowId, agentArtifacts, agentPrompt, agentSessionId])

  useEffect(() => {
    if(unassigned)return
    const fallbackTaskWindow = selectTaskFallback(agentTaskWindows, activeAgentTaskWindowId,
      searchParams.get('session') ?? historyVisit?.taskId ?? null, agentSessionsResolving || Boolean(sessionResolutionError), agentStateNovelId === activeNovelId)
    if (fallbackTaskWindow) {
      applyAgentTaskWindowState(fallbackTaskWindow)
    }
  }, [unassigned, activeAgentTaskWindowId, agentTaskWindows, searchParams, historyVisit?.taskId, agentSessionsResolving, sessionResolutionError, agentStateNovelId, activeNovelId, applyAgentTaskWindowState])

  useEffect(() => {
    const requestedPanel = searchParams.get('panel')

    if (!currentNovel || !requestedPanel || requestedPanel === 'operations') {
      return
    }

    if (requestedPanel === 'meta') {
      setActiveToolPanel('meta')
      setMobileView('meta')
    } else if (requestedPanel === 'cover') {
      if (window.innerWidth >= 1024) setActiveToolPanel('cover')
      else setMobileView('cover')
    }

    const nextSearchParams = new URLSearchParams(searchParams)
    nextSearchParams.delete('panel')
    setSearchParams(nextSearchParams, { replace: true })
  }, [currentNovel, searchParams, setSearchParams, setMobileView])

  // 记录最近一次由本地 setQueryData 写入缓存的 payload 对象引用：
  // 下方 studioQuery.data effect 用它区分「本地增量写入」与「真实网络拉取」，
  // 避免保存/发布等操作触发 effect 时用陈旧缓存覆盖掉 Agent 刚创建的章节（丢章 bug）
  const localStudioPayloadRef = useRef<StudioPayload | null>(null)

  useEffect(() => {
    localStudioPayloadRef.current = null
    // Codex 式无骨架切换：渲染基座（currentNovel/novelForm/projectNotes/coverForm）不清空，
    // 配合 studioQuery 的 keepPreviousData 占位帧继续渲染上一个作品视图（isPlaceholderData
    // 半透明禁点），新载荷到达后由下方同步 effect 全量替换——否则这里清成 null 会立刻
    // 命中渲染入口的骨架短路，整个工作区卸载重建，左侧栏滚动与展开状态全部丢失。
    // 仅清编辑态与选中态，防止旧作品的草稿/脏标记/封面选中泄漏进新作品上下文。
    setSelectedCoverId(null)
    setPendingCoverUpload(null)
    setChapters([])
    setVolumes([])
    // Selection is restored by the task-scoped panel hook, not by novel resets.
    setCatalogDocument(null)
    setChapterDraft(null)
    setChapterDirty(false)
    setChapterSaveState('idle')
    setChapterSaveMessage('内容会在停止输入后自动保存。')
    setChapterLastSavedAt(null)
    setNovelDirty(false)
    setNovelSaveState('idle')
    setNovelLastSavedAt(null)
    setNovelMessage('作品设置支持自动保存，也可以手动点击保存。')
    setMissingPublishFields([])
    setPublishDialogOpen(false)
    setEditorChapterSettingsOpen(false)
    setPlanSettingsPlanId(null)
  }, [activeNovelId])

  useEffect(() => {
    if (!studioQuery.data || studioQuery.isPlaceholderData || studioQuery.data.novel.id !== activeNovelId) {
      return
    }

    // 本地 setQueryData 增量写入（保存/发布/Agent 刷新等）不重置工作区状态：
    // 这些写入基于缓存做局部更新，本地 state 已经是最新，若在这里全量覆盖
    // 会把 selectedChapterId 重置、并可能用旧缓存冲掉刚同步的章节
    if (studioQuery.data === localStudioPayloadRef.current) {
      return
    }

    const payload = studioQuery.data
    const notes = buildProjectNotes(payload.novel)

    setCurrentNovel(payload.novel)
    setNovelForm(buildNovelFormState(payload.novel))
    setProjectNotes(notes)
    setCoverForm(buildCoverForm(payload.novel, notes))
    setCoverAssets(payload.coverAssets)
    setSelectedCoverId(payload.novel.coverAssetId ?? payload.coverAssets[0]?.id ?? null)
    setChapters(payload.chapters)
    setVolumes(payload.volumes)
    setSelectedChapterId(current => current && payload.chapters.some(chapter => chapter.id === current)
      ? current : payload.draftChapter?.id ?? payload.chapters[0]?.id ?? null)
  }, [studioQuery.data, studioQuery.isPlaceholderData, activeNovelId])

  useEffect(() => {
    agentRunAbortControllerRef.current?.abort()
    resetAgentWorkspace()
    setAgentSessionsResolving(true)
    setSessionResolutionError(null)
    setAgentStateNovelId(activeNovelId)

    const deepLink = searchParams.get('session')
    const snapshot = mountSnapshot.current?.novelId === activeNovelId
      ? mountSnapshot.current.data
      : readStoredAgentWorkspace(activeNovelId)
    mountSnapshot.current = null
    const storedTasks = snapshot?.tasks ?? []
    const requestedSessionId = deepLink ?? readRememberedTask(storedTasks, snapshot?.activeTaskId, historyVisit)
    const requestNewTask = deepLink === 'new'
    const restoreBlankId = !deepLink && historyVisit?.blankTask && !selectInitialTask(storedTasks, null, requestedSessionId)
      ? requestedSessionId : null
    const transfer = requestNewTask ? searchParams.get('guestDraft') : null
    // A refresh during resolution must reopen the very same local composer.
    const transferredId = transfer ? `local-agent-task-guest-${transfer}` : null
    const freshTaskWindow = requestNewTask ? createLocalAgentTaskWindow(transferredId ? { id: transferredId } : undefined) : restoreBlankId
      ? createLocalAgentTaskWindow({ id: restoreBlankId }) : null
    if (transfer && freshTaskWindow && taskUiUserId) {
      const text = takeGuestDraft(taskUiUserId, transfer)
      if (text !== null) updateComposerDraft(`${taskUiUserId}:${activeNovelId}:${freshTaskWindow.id}`, draft => ({ ...draft, composerDraft: text }))
    }
    const snapshotTasks = freshTaskWindow ? [freshTaskWindow, ...storedTasks.filter(task => task.id !== freshTaskWindow.id)] : storedTasks
    setAgentTaskWindows(snapshotTasks)
    setCatalogDocument(snapshot?.catalogDocument ?? null)

    const initialTaskWindow = phoneLanding ? null :
      freshTaskWindow ??
      selectInitialTask(snapshotTasks, snapshot?.activeTaskId, requestedSessionId)
    applyAgentTaskWindowState(initialTaskWindow)
    const restoreSessionId = initialTaskWindow?.sessionId ?? (!requestNewTask && (deepLink || historyVisit?.blankTask === false)
      ? requestedSessionId : null)

    let cancelled = false
    let resolvingTaskId = initialTaskWindow?.id ?? null

    const resolveSessions = async () => {
      const selectionRevision = taskSelectionRevision.current
      const stillSelected = () => !cancelled && selectionRevision === taskSelectionRevision.current
      try {
        const sessions = await listWritingAgentSessions(activeNovelId, restoreSessionId).catch((error: unknown) => {
          const selected = initialTaskWindow
          if (!selected?.sessionId || error instanceof ApiClientError && [401, 403, 404].includes(error.status)) throw error
          if (stillSelected() && appliedAgentTaskWindowIdRef.current === selected.id) {
            setTaskReadNotice({ taskId: selected.id, message: '任务列表暂未同步。', retry: () => {
              setTaskReadNotice(null)
              void resolveSessions()
            } })
          }
          return null
        })
        // A stale list, including an empty one, must never replace newer windows or drafts.
        if (!stillSelected() || !sessions) {
          return
        }

        // The server also resolves the selected session by ID when its normal list omits it.
        // Keep local drafts and discard stale cached sessions only after this response succeeds.
        const validSessionIds = new Set(sessions.map((session) => session.id))
        const aliveSnapshotTasks = snapshotTasks.filter(
          (taskWindow) => !taskWindow.sessionId || validSessionIds.has(taskWindow.sessionId),
        )

        if (phoneLanding && !sessions.length) {
        setAgentTaskWindows(aliveSnapshotTasks)
        return
      }
      if (sessions.length === 0) {
          if (requestedSessionId && !requestNewTask && !selectInitialTask(aliveSnapshotTasks, null, requestedSessionId)) throw new Error('目标任务暂不可用，请重试。')
          if (aliveSnapshotTasks.length === snapshotTasks.length && initialTaskWindow) {
            if (deepLink && requestNewTask) rememberResolvedTaskLink(deepLink, initialTaskWindow)
            return
          }
          const fallbackTasks = aliveSnapshotTasks.length > 0 ? aliveSnapshotTasks : [createLocalAgentTaskWindow()]
          setAgentTaskWindows(fallbackTasks)
          applyAgentTaskWindowState(fallbackTasks[0] ?? null)
          return
        }

        const mergedTasks = dedupeAgentTaskWindows(sessions.reduce<AgentTaskWindowState[]>((current, session) => {
          const existingTask = current.find(
            (taskWindow) => taskWindow.sessionId === session.id || taskWindow.id === session.id,
          )

          if (session.id !== requestedSessionId && !shouldDisplayListedAgentSession(session, Boolean(existingTask))) {
            return current
          }

          if (existingTask) {
            return current.map((taskWindow) =>
              taskWindow.sessionId === session.id || taskWindow.id === session.id
                ? {
                    ...taskWindow,
                    id: session.id,
                    sessionId: session.id,
                    title: taskWindow.customNamed ? taskWindow.title : session.title,
                    temporary: false,
                    updatedAt: session.updatedAt,
                    createdAt: session.createdAt,
                  }
                : taskWindow,
            )
          }

          return [...current, buildAgentTaskWindowFromSession(session)]
        }, dedupeAgentTaskWindows(aliveSnapshotTasks)))

        if(phoneLanding) {
        setAgentTaskWindows(mergedTasks)
        return
      }
        const restoredTask = selectInitialTask(mergedTasks, snapshot?.activeTaskId ?? initialTaskWindow?.id,
          freshTaskWindow?.id ?? requestedSessionId)
        const nextTaskWindow = inkDocument(searchParams) && !requestedSessionId && !restoredTask?.sessionId
          ? mergedTasks.find(task => task.sessionId) ?? restoredTask : restoredTask

        if (!nextTaskWindow && requestedSessionId && !requestNewTask) throw new Error('目标任务暂不可用，请重试。不会自动切换到其它任务。')

        if (!nextTaskWindow) {
          if (!requestedSessionId && !initialTaskWindow) {
            // Only start a blank local draft once the server has confirmed there is no restorable task.
            const emptyTask = createLocalAgentTaskWindow()
            setAgentTaskWindows([emptyTask])
            applyAgentTaskWindowState(emptyTask)
          }
          return
        }
        setAgentTaskWindows(mergedTasks)
        if (appliedAgentTaskWindowIdRef.current !== (initialTaskWindow?.id ?? null)) {
          return
        }

        // 先激活任务窗口：sessionId 立即生效，Agent 面板并行拉取会话消息；
        // 历史工件（计划/大纲等）在后台补载，不再串行阻塞对话上下文首屏
        if (appliedAgentTaskWindowIdRef.current !== nextTaskWindow.id || initialTaskWindow?.sessionId !== nextTaskWindow.sessionId) {
          applyAgentTaskWindowState(nextTaskWindow)
        }
        resolvingTaskId = nextTaskWindow.id
        // Keep the original target across a retry, even if a server session has since gone away.
        if (deepLink && (requestNewTask || nextTaskWindow.loaded || !nextTaskWindow.sessionId)) {
          rememberResolvedTaskLink(deepLink, nextTaskWindow)
        }
        void loadTaskArtifacts(nextTaskWindow, deepLink)
      } catch {
        if (stillSelected() && appliedAgentTaskWindowIdRef.current === resolvingTaskId) setSessionResolutionError('任务读取失败，请重试。已保存的对话保留，不会自动创建新任务。')
      } finally {
        // 会话解析结束（命中会话或确认为空）后解除占位，空态欢迎页才能正常出现
        if (!cancelled) {
          setAgentSessionsResolving(false)
        }
      }
    }
    void resolveSessions()

    return () => {
      cancelled = true
      setAgentSessionsResolving(false)
    }
    // 任务深链只在作品切换/首载时消费一次；把 searchParams 加入依赖会在删除
    // `session` 参数后再次重置工作区，反而覆盖刚恢复的目标任务。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNovelId, sessionResolutionAttempt])

  useEffect(() => {
    return () => {
      // 卸载时必须中止“当时最新”的请求，而不是 effect 建立时的旧 controller。
      // eslint-disable-next-line react-hooks/exhaustive-deps
      agentRunAbortControllerRef.current?.abort()
      flushPlanServerSync()
    }
  }, [flushPlanServerSync])

  // 计划文件夹云端持久化：作品切换时拉取全量计划（plan_save 已落库，这里跨会话聚合）
  useEffect(() => {
    let cancelled = false
    flushPlanServerSync()
    setServerPlanFiles([])
    setPlansLoadedNovelId(null)
    const epoch = ++planRefreshEpoch.current

    void listNovelPlanFiles(activeNovelId)
      .then((items) => {
        if (!cancelled && planRefreshEpoch.current === epoch) {
          setServerPlanFiles(items.map(buildServerPlanFile))
          setPlansLoadedNovelId(activeNovelId)
        }
      })
      .catch(() => {
        /* 拉取失败时保留本地派生的计划，不打断创作流程 */
      })

    return () => {
      cancelled = true
    }
     
  }, [activeNovelId, flushPlanServerSync])

  useEffect(() => {
    if (inkHostNovelId || typeof window === 'undefined' || !currentNovel?.id) {
      return
    }

    if (currentNovel.status !== 'archived') window.localStorage.setItem(STUDIO_LAST_NOVEL_STORAGE_KEY, currentNovel.id)
    else if (window.localStorage.getItem(STUDIO_LAST_NOVEL_STORAGE_KEY) === currentNovel.id) window.localStorage.removeItem(STUDIO_LAST_NOVEL_STORAGE_KEY)
  }, [inkHostNovelId, currentNovel?.id, currentNovel?.status])

  useEffect(() => {
    setNovelDirty(isNovelFormDirty(currentNovel, novelForm))
  }, [currentNovel, novelForm])

  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }

    // 任务窗口状态尚未水合到当前作品（切换后残留旧作品状态）：跳过写入，避免污染/误删当前作品快照
    if (agentStateNovelId !== activeNovelId || agentSessionsResolving || sessionResolutionError) {
      return
    }


    const meaningfulTasks = agentTaskWindows.filter(
      (taskWindow) => shouldRetainAgentTaskWindow(
        taskWindow, activeAgentTaskWindowId,
        hasComposerDraft(`${taskScopeOwner}:${activeNovelId}:${taskWindow.id}`),
      ),
    )

    const keepCatalog = catalogDocument?.manualTitle || catalogDocument?.manualContent
    const result = snapshotWriter.save(taskScopeOwner, activeNovelId, meaningfulTasks.length || keepCatalog ? {
      tasks: meaningfulTasks,
      activeTaskId: unassigned ? priorActiveTask.current : activeAgentTaskWindowId,
      selectedTreeItemId,
      catalogDocument,
    } : null)
    if (result === 'warn') {
      toast.info('本机未能保存本次工作区快照。关闭前请保存正在编辑的内容。')
    }
  }, [activeAgentTaskWindowId, activeNovelId, agentStateNovelId, agentTaskWindows, catalogDocument, selectedTreeItemId, taskScopeOwner, agentSessionsResolving, sessionResolutionError, snapshotWriter, toast, unassigned])

  async function handleWorkspaceDialogConfirm() {
    if (!workspaceDialog) {
      return
    }

    setWorkspaceDialogBusy(true)
    try {
      await workspaceDialog.onConfirm()
      setWorkspaceDialog(null)
    } finally {
      setWorkspaceDialogBusy(false)
    }
  }

  const chapterQuery = useQuery({
    queryKey: ['studio-chapter', activeNovelId, selectedChapterId],
    queryFn: () => getChapterContent(activeNovelId, selectedChapterId as string),
    initialData: () => {
      const chapter = studioQuery.data?.draftChapter
      return !studioQuery.isPlaceholderData && chapter?.novelId === activeNovelId && chapter.id === selectedChapterId ? chapter : undefined
    },
    initialDataUpdatedAt: studioQuery.dataUpdatedAt,
    enabled: Boolean(workPanelReady && selectedChapterId && !selectedChapterId.startsWith('local-')),
    refetchOnWindowFocus: false,
    retry: false,
  })

  const prepareChapter = useCallback((chapterId: string) => {
    if (!workPanelReady || !canWarmChapter() || chapterId === selectedChapterId || chapterId.startsWith('local-')
      || queryClient.isFetching({ queryKey: ['studio-chapter', activeNovelId] }) >= 2) return
    return queryClient.prefetchQuery({
      queryKey: ['studio-chapter', activeNovelId, chapterId],
      queryFn: () => getChapterContent(activeNovelId, chapterId),
      retry: false,
    })
  }, [activeNovelId, queryClient, selectedChapterId, workPanelReady])

  const workDesktop = desktopLayout && workspacePerspective === 'work'
  useEffect(() => {
    const layoutChanged = () => window.dispatchEvent(new Event('chevoink:studio-center-ime-layout'))
    layoutChanged()
    return () => { layoutChanged() }
  }, [workDesktop, activeNovelId, ink?.full])
  const [workConversation, setWorkConversation] = useState(defaultWorkConversation)
  const { host: desktopConversationHost, attach: attachDesktopConversation } = useDesktopConversationHost()
  const browsingChapters = desktopLayout
    ? (workDesktop ? workRightOpen && workInspectorTab === 'work' : ideTreeOpen && ideSidebarTab === 'work')
    : mobileView === 'chapters'
  const readingChapter = desktopLayout
    ? (workDesktop ? workViewerMode === 'chapter' : selectedTreeItemId?.startsWith('chapter:'))
    : mobileView === 'editor' && selectedTreeItemId !== 'catalog' && !selectedTreeItemId?.startsWith('plan:')
  useEffect(() => {
    if (!workPanelReady || (!browsingChapters && !readingChapter) || !canWarmChapter()) return
    let obsolete = false
    const warm = async () => {
      if (!canWarmChapter()) return
      if (workDesktop && browsingChapters) StudioChapterViewer.preload()
      if (chapterQuery.isFetching || chapterQuery.isError || queryClient.isFetching({ queryKey: ['studio-chapter', activeNovelId] })) return
      const currentId = selectedChapterId ?? studioQuery.data?.draftChapter?.id
      const index = chapters.findIndex(chapter => chapter.id === currentId)
      const neighbors = desktopLayout ? [chapters[index + 1], chapters[index - 1], chapters[index + 2]] : [chapters[index + 1]]
      for (const chapter of neighbors) {
        if (obsolete || !canWarmChapter() || queryClient.isFetching({ queryKey: ['studio-chapter', activeNovelId] })) return
        if (chapter) await prepareChapter(chapter.id)
      }
    }
    if (window.requestIdleCallback) {
      const idle = window.requestIdleCallback(warm)
      return () => { obsolete = true; window.cancelIdleCallback(idle) }
    }
    const timer = window.setTimeout(warm, 80)
    return () => { obsolete = true; window.clearTimeout(timer) }
  }, [activeNovelId, browsingChapters, chapterQuery.isError, chapterQuery.isFetching, chapters, desktopLayout, prepareChapter, queryClient, readingChapter,
    selectedChapterId, studioQuery.data?.draftChapter?.id, workDesktop, workPanelReady])

  useEffect(() => {
    if (!chapterQuery.isError) {
      return
    }

    setChapterSaveState('error')
    setChapterSaveMessage(
      chapterQuery.error instanceof Error ? chapterQuery.error.message : '章节暂时无法打开，请重试。',
    )
  }, [chapterQuery.error, chapterQuery.isError])

  const syncStudioPayload = useCallback(
    (updater: (current: StudioPayload | undefined) => StudioPayload | undefined) => {
      queryClient.setQueryData<StudioPayload>(['studio', activeNovelId], updater)
      // 标记这次缓存变更来自本地写入，studioQuery.data effect 据此跳过全量覆盖
      localStudioPayloadRef.current =
        queryClient.getQueryData<StudioPayload>(['studio', activeNovelId]) ?? null
    },
    [activeNovelId, queryClient],
  )

  // Agent Loop 写工具落库后同步工作区：直接刷新本地章节树/作品信息，
  // 同时把 fresh payload 写回 studioQuery 缓存（经 syncStudioPayload 标记，
  // 不会触发 effect 重置 selectedChapterId），避免缓存陈旧导致后续
  // 保存/发布等增量更新基于旧数据、再被 effect 覆盖回 state 时丢章
  const agentRefreshTimerRef = useRef<number | null>(null)
  const workspaceReadEpoch = useRef(0)
  const agentChangedChapterIdsRef = useRef<Set<string>>(new Set())
  const agentWorkspaceDirtyRef = useRef(false)
  const chapterQueryRefetchRef = useRef(chapterQuery.refetch)
  chapterQueryRefetchRef.current = chapterQuery.refetch
  const pendingChapterReviewsRef = useRef(pendingChapterReviews)
  pendingChapterReviewsRef.current = pendingChapterReviews
  const chaptersStateRef = useRef(chapters)
  chaptersStateRef.current = chapters
  const currentNovelStateRef = useRef(currentNovel)
  currentNovelStateRef.current = currentNovel
  const novelFormStateRef = useRef(novelForm)
  novelFormStateRef.current = novelForm
  const novelSaveSettledRef = useRef<Promise<{ error?: unknown }> | null>(null)
  const chapterDraftStateRef = useRef(chapterDraft)
  chapterDraftStateRef.current = chapterDraft
  const chapterDirtyRef = useRef(chapterDirty)
  chapterDirtyRef.current = chapterDirty
  const acceptedChapterChanges = useMemo(() => workspaceActivities.flatMap(activity => {
    const display = activity.display
    return activity.accepted && activity.status === 'done' && display?.kind === 'chapterDiff' && display.appliedDirectly
      && typeof display.revision === 'number' ? [{ chapterId: display.chapterId, title: display.chapterTitle,
        revision: display.revision, before: display.before, after: display.after }] : []
  }), [workspaceActivities])
  const resolvedChapterCopy = useRef<ReturnType<typeof useChapterPersistence>['resolveCopy']>()
  const onCopyResolved = useCallback<ReturnType<typeof useChapterPersistence>['resolveCopy']>((id, edits, slot) => resolvedChapterCopy.current?.(id, edits, slot), [])
  const chapterDraftChoice = useChapterSnapshot({ data: chapterQuery.data, selectedChapterId, novelId: activeNovelId, userId: taskUiUserId, scope: taskUiScope, onCopyResolved,
    hydratedScope: workPanelScope, acceptedChanges: acceptedChapterChanges, recoveryVersion: chapterRecoveryVersion, historyRequest: chapterDraftHistory, draftRef: chapterDraftStateRef, dirtyRef: chapterDirtyRef,
    setDraft: setChapterDraft, setDirty: setChapterDirty, setSaveState: setChapterSaveState,
    setLastSavedAt: setChapterLastSavedAt, setSaveMessage: setChapterSaveMessage })
  const bufferedEditor = useRef<() => boolean>(() => false)
  bufferedEditor.current = () => chapterDirtyRef.current || Boolean(chapterDraftChoice) || hasChapterBuffer(manuscriptKey)
  const { accept: previewWrite, preview, close: closePreview, browse, canFollow } = useWritePreview(chapterStreamOwner, autoFollow && !bufferedEditor.current())
  const previewKey = preview?.viewKey ?? preview?.key
  const chapterViewerLoading = StudioChapterViewer.usePendingImport()
  const previewingChapter = workDesktop && Boolean(preview?.chapter)
  useEffect(() => {
    if (previewingChapter) StudioChapterViewer.preload()
  }, [previewingChapter])
  const writePosition: WritePosition = useRef<ChapterPosition | null>(null)
  useLayoutEffect(() => { writePosition.current = null }, [chapterStreamOwner])
  useLayoutEffect(() => {
    if (previewKey && workspacePerspective === 'work') openWorkDocument(taskUiScope)
  }, [previewKey, taskUiScope, workspacePerspective])
  // 切章守卫与编辑器 blur flush 可能几乎同时触发保存，in-flight 期间直接跳过，避免并发写同一章节。
  const selectedChapterIdStateRef = useRef(selectedChapterId)
  selectedChapterIdStateRef.current = selectedChapterId

  // 自动追踪：Agent 写入章节时编辑器跟随跳转（用户正在手动编辑未保存时不打断）
  const agentFollowChapterRef = useRef<(chapterId: string) => void>(() => {})
  agentFollowChapterRef.current = (chapterId: string) => {
    if (!useAgentStore.getState().autoFollow || !canFollow(useAgentStore.getState().runId) || bufferedEditor.current()) {
      return
    }
    // 自动追踪更新正文查看器；检查区页签由用户选择，不随正文增量重置。
    if (workspacePerspective === 'work') {
      openWorkDocument(taskUiScope)
      setWorkRightOpen(true)
      setWorkViewer('chapter')
    } else {
      setIdeTreeOpen(true)
      setIdeSidebarTab('work')
    }
    setSelectedTreeItemId(`chapter:${chapterId}`)
    if (chapterId === selectedChapterId) {
      return
    }
    setSelectedChapterId(chapterId)
    selectedChapterIdStateRef.current = chapterId
    setEditorChapterSettingsOpen(false)
    setChapterDraft(null)
    chapterDraftStateRef.current = null
    setChapterSaveState('idle')
    setChapterSaveMessage('Agent 正在写这一章，已自动跟随…')
  }

  // Agent Loop 写正文后进入 IDE 式审查：用 chapterDiff 负载构造待审章节，按 chapterId upsert 进数组，
  // 编辑器随即以绿(新增)/红(删除) diff 呈现，由用户“保留/撤销”逐章定夺
  const captureAgentChapterReview = useCallback(
    (event: Extract<AgentStreamEvent, { type: 'tool.result' }>) => {
      const display = event.display
      if (!display || display.kind !== 'chapterDiff' || display.before === display.after) {
        return
      }

      const chapterListItem =
        chaptersStateRef.current.find((item) => item.id === display.chapterId) ?? null
      const draft = chapterDraftStateRef.current
      const draftMatches = draft?.id === display.chapterId ? draft : null
      const summary = draftMatches?.summary ?? chapterListItem?.summary ?? ''
      const status = draftMatches?.status ?? chapterListItem?.status ?? 'draft'
      const visibility = draftMatches?.visibility ?? chapterListItem?.visibility ?? 'private'
      const orderIndex =
        draftMatches?.orderIndex ?? chapterListItem?.orderIndex ?? chaptersStateRef.current.length + 1
      const currentReview = pendingChapterReviewsRef.current.find(
        (item) => item.chapterId === display.chapterId,
      )
      if (isReviewStreamReplay(currentReview?.lastAppliedEvent, event)
        || isStaleChapterReview(display.revision, currentReview?.after.revision, draftMatches?.revision, chapterListItem?.revision)) return

      const afterState: ChapterDraftState = {
        id: display.chapterId,
        title: display.chapterTitle,
        summary,
        content: display.after,
        status,
        visibility,
        orderIndex,
        revision:
          display.revision ??
          currentReview?.after.revision ??
          draftMatches?.revision ??
          chapterListItem?.revision ??
          1,
        localOnly: false,
      }

      const live = useAgentStore.getState()
      adoptChapterResult({ event, origin: chapterStreamOwner,
        current: chapterStreamOwnerRef.current, activeSessionId: live.activeSessionId, activeRunId: live.runId,
        selectedChapterId: selectedChapterIdStateRef.current, dirty: bufferedEditor.current(), draft: chapterDraftStateRef.current },
      afterState, { draftRef: chapterDraftStateRef, dirtyRef: chapterDirtyRef, setDraft: setChapterDraft,
        setDirty: setChapterDirty, setSaveState: setChapterSaveState })

      // 同一章节连续写入：新回执仅覆盖实际修改的段落，未触及的待审单元保留；
      // 其他章节的审查态不受影响（fix：新章写入不再覆盖旧章未定夺的审查）
      if (currentReview) {
        const previousBefore = currentReview.before?.content ?? ''
        const advanced = advanceAgentReview(previousBefore, currentReview.after.content, afterState.content, currentReview.alignment, !currentReview.runId)
        const next = pendingChapterReviewsRef.current.map((item) =>
            item.chapterId === display.chapterId
              ? {
                  ...item,
                  before: item.before || advanced.before !== previousBefore ? { ...(item.before ?? item.after), content: advanced.before } : null,
                  after: afterState,
                  runId: event.runId,
                  lastAppliedEvent: { runId: event.runId, seq: event.seq },
                  agentReceipts: [...(item.agentReceipts ?? []), { runId: event.runId, callId: event.callId }],
                  alignment: advanced.alignment,
                  description: buildChapterReviewDescription(
                    item.before === null ? 'create' : 'replace',
                    display.chapterTitle,
                  ),
                }
              : item,
          ).filter(item => item.chapterId !== display.chapterId || chapterReviewHasChanges(item))
        pendingChapterReviewsRef.current = next
        setPendingChapterReviews(next)
        return
      }

      const isCreate = event.toolName === 'chapter_create'
      const beforeTitle = chapterListItem?.title ?? display.chapterTitle
      const rollbackSnapshot: AgentLocalRollbackSnapshot = isCreate
        ? {
            kind: 'remove_created_chapter',
            chapter: {
              id: display.chapterId,
              title: display.chapterTitle,
              summary,
              content: display.after,
              status,
              visibility,
              wordCount: display.after.length,
              updatedAt: null,
            },
            previousSelectedChapterId:
              selectedChapterIdStateRef.current === display.chapterId
                ? null
                : selectedChapterIdStateRef.current,
          }
        : {
            kind: 'restore_chapter',
            chapter: {
              id: display.chapterId,
              title: beforeTitle,
              summary,
              content: display.before,
              status,
              visibility,
              wordCount: display.before.length,
              updatedAt: null,
            },
            selectedChapterId: selectedChapterIdStateRef.current,
          }

      const next = [
        ...pendingChapterReviewsRef.current.filter((item) => item.chapterId !== display.chapterId),
        { ...buildPendingChapterReview({
          before: isCreate
            ? null
            : { ...afterState, title: beforeTitle, content: display.before },
          after: afterState,
          rollbackSnapshot,
          description: buildChapterReviewDescription(
            isCreate ? 'create' : event.toolName === 'chapter_append' ? 'append' : 'replace',
            display.chapterTitle,
          ),
          runId: event.runId,
        }), lastAppliedEvent: { runId: event.runId, seq: event.seq }, agentReceipts: [{ runId: event.runId, callId: event.callId }], alignment: reviewAlignment(isCreate ? '' : display.before, afterState.content) },
      ]
      pendingChapterReviewsRef.current = next
      setPendingChapterReviews(next)
    },
    [chapterStreamOwner],
  )

  const refreshWorkspaceAfterAgentWrite = useCallback(async (throwOnError = false) => {
    const owner = workspaceOwnerRef.current
    if (owner.novelId !== activeNovelId) return
    const epoch = ++workspaceReadEpoch.current
    agentWorkspaceDirtyRef.current = false
    try {
      // A local save may change the cached tree while this GET is in flight.
      const previous = localStudioPayloadRef.current
      let payload = await getStudioPayload(activeNovelId)
      if (workspaceOwnerRef.current !== owner || epoch !== workspaceReadEpoch.current) return
      if (localStudioPayloadRef.current !== previous) {
        const newer = localStudioPayloadRef.current
        payload = await getStudioPayload(activeNovelId)
        if (workspaceOwnerRef.current !== owner || epoch !== workspaceReadEpoch.current) return
        if (localStudioPayloadRef.current !== newer) {
          agentWorkspaceDirtyRef.current = true
          if (throwOnError) throw new Error('作品正在更新，请稍后刷新。')
          return
        }
      }
      // Agent 改过书名/简介/标签后必须同步重置作品表单，否则 novelDirty 会被判为脏，
      // 1200ms 自动保存会用旧表单把 Agent 刚落库的内容覆盖回去；
      // 仅当用户自己有未保存的手动修改时才保留表单不动
      const userEditingNovelForm = isNovelFormDirty(currentNovelStateRef.current, novelFormStateRef.current)
      const previousCoverAssetId = currentNovelStateRef.current?.coverAssetId ?? null

      setChapters(payload.chapters)
      setVolumes(payload.volumes)
      // 当前打开的章节被回退删除：回落到首章或目录。
      // 失效的 selectedChapterId 会让后续发送在后端报章节 404，
      // 此前前端把它误判成会话删除而清空整段对话（P0 数据丢失事故根因）
      const currentChapterId = selectedChapterIdStateRef.current
      if (currentChapterId && !bufferedEditor.current() && !payload.chapters.some((chapter) => chapter.id === currentChapterId)) {
        const fallbackChapter = payload.chapters[0] ?? null
        setSelectedChapterId(fallbackChapter?.id ?? null)
        setSelectedTreeItemId(fallbackChapter ? `chapter:${fallbackChapter.id}` : 'catalog')
        setChapterDraft(null)
        setChapterDirty(false)
        setChapterSaveState('idle')
        setChapterSaveMessage(fallbackChapter ? '正在打开章节...' : '当前章节已被回退删除。')
      }
      setCurrentNovel(payload.novel)
      setCoverAssets(payload.coverAssets)
      // fresh payload 写回缓存，保持双源一致（避免丢章 bug）
      syncStudioPayload(() => payload)
      if (!userEditingNovelForm) {
        setNovelForm(buildNovelFormState(payload.novel))
        setNovelDirty(false)
      }
      if ((payload.novel.coverAssetId ?? null) !== previousCoverAssetId) {
        setSelectedCoverId(payload.novel.coverAssetId ?? payload.coverAssets[0]?.id ?? null)
        // Agent 换过封面：同步本机书架快照，书架不再停留在旧封面路径
        if (payload.novel.coverUrl) {
          updateShelfCover(payload.novel.id, payload.novel.coverUrl)
        }
      }

      // 站内其它页面（作品详情/个人中心/创作中心列表）同步看到 Agent 的修改
      void queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
      void queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
      void queryClient.invalidateQueries({ queryKey: ['novel-detail', activeNovelId] })
      void queryClient.invalidateQueries({ queryKey: ['studio', activeNovelId, 'memory-graph'] })

      const changedChapterIds = agentChangedChapterIdsRef.current
      agentChangedChapterIdsRef.current = new Set()
      for (const chapterId of changedChapterIds) {
        if (chapterId !== currentChapterId) {
          queryClient.removeQueries({ queryKey: ['studio-chapter', activeNovelId, chapterId], exact: true, type: 'inactive' })
        }
      }
      if (currentChapterId && changedChapterIds.has(currentChapterId)) {
        void chapterQueryRefetchRef.current()
      }
    } catch (error) {
      if (workspaceOwnerRef.current !== owner || epoch !== workspaceReadEpoch.current) return
      // 静默失败：run 结束或下一次写入事件仍会触发刷新
      agentWorkspaceDirtyRef.current = true
      if (throwOnError) throw error
    }
  }, [activeNovelId, queryClient, syncStudioPayload])

  useEffect(() => {
    if (!taskUiUserId) return
    return observeInkContentWrites(queryClient, { owner: taskUiUserId, novelId: activeNovelId, refresh(ids) {
      if (!ids.size || workspaceOwnerRef.current.novelId !== activeNovelId ||
          useShellStore.getState().sessionUser?.id !== taskUiUserId) return
      for (const id of ids) {
        if (id !== selectedChapterIdStateRef.current || !bufferedEditor.current()) agentChangedChapterIdsRef.current.add(id)
      }
      void refreshWorkspaceAfterAgentWrite()
    } })
  }, [taskUiUserId, activeNovelId, queryClient, refreshWorkspaceAfterAgentWrite])

  const refreshTree = useCallback(async () => {
    const owner = workspaceOwnerRef.current
    try {
      const read = refreshWorkspaceAfterAgentWrite(true)
      const epoch = workspaceReadEpoch.current
      const [, plans] = await Promise.all([read, loadPlanLinks()])
      if (plans && owner === workspaceOwnerRef.current && epoch === workspaceReadEpoch.current) toast.success('作品树已刷新')
    } catch {
      if (owner === workspaceOwnerRef.current) toast.error('作品树同步未完成，请重试。')
    }
  }, [loadPlanLinks, refreshWorkspaceAfterAgentWrite, toast])

  // A turn can finish on a second device before we attach to its stream.
  const refreshCompletedRemoteWrites = useCallback((messages: AgentUIMessage[]) => {
    let wrote = false
    let wrotePlans = false
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type !== 'tool-call' || part.status !== 'success') continue
        if (isPlanFolderWriteTool(part.toolName)) { wrotePlans = true; continue }
        if (!WORKSPACE_WRITE_TOOLS.has(part.toolName)) continue
        wrote = true
        if (part.display && 'chapterId' in part.display && typeof part.display.chapterId === 'string') {
          agentChangedChapterIdsRef.current.add(part.display.chapterId)
        }
      }
    }
    if (wrotePlans) refreshPlanLinks()
    if (wrote) void refreshWorkspaceAfterAgentWrite()
  }, [refreshWorkspaceAfterAgentWrite, refreshPlanLinks])

  const deletedNovelCleanupRef = useRef(handleNovelDeletedFromSidebar)
  deletedNovelCleanupRef.current = handleNovelDeletedFromSidebar
  const handleAgentStreamEvent = useCallback(
    (event: AgentStreamEvent) => {
      const live = useAgentStore.getState()
      if (!isWorkspaceStreamOwnerCurrent({ origin: chapterStreamOwner, current: chapterStreamOwnerRef.current,
        activeSessionId: live.activeSessionId, activeRunId: live.runId, eventRunId: event.runId })) return
      if (event.type === 'tool.delta' && event.previewOnly) {
        if (!live.autoFollow || bufferedEditor.current()) return
        const target = event.draft?.targetId
        if (target && target !== selectedChapterIdStateRef.current && chaptersStateRef.current.some(chapter => chapter.id === target)) {
          agentFollowChapterRef.current(target)
        }
        if (target && writePosition.capture) {
          const position = writePosition.capture()
          if (position?.chapterId === target) writePosition.current = position
        }
        previewWrite(event, chaptersStateRef.current, event.previewOnly === 'restored', chapterDraftStateRef.current)
        return
      }
      if (!claimWorkspaceStreamEvent(workspaceStreamCursorsRef.current, chapterStreamOwner, event)) return
      const journalReplay = live.motionAfterSeq !== null && event.seq <= live.motionAfterSeq
      if (!journalReplay && taskUiUserId && event.type === 'tool.call' && event.importWaiting && live.runId === event.runId) {
        const attachment = liveImportHandoff(activeNovelId, event, live.messages)
        if (attachment) {
          const model = live.messages.find(m => m.role === 'user' && m.runId === event.runId)?.requestModel
          const selection: NovelImportModelSelection | undefined = !model ? undefined : model.modelTier === 'custom'
            ? model.customModelId ? { kind: 'custom', customModelId: model.customModelId } : undefined
            : model.modelTier === 'basic' ? { kind: 'basic' } : { kind: 'builtin', modelTier: model.modelTier }
          setImportRequest(current => current?.novelId === activeNovelId && current.userId === taskUiUserId
            ? current : { novelId: activeNovelId, userId: taskUiUserId, attachment, direct: true, selection })
        }
      }
      if (live.autoFollow && !bufferedEditor.current()) {
        if (!journalReplay && event.type === 'tool.result' && event.ok && event.display?.kind === 'chapterDiff'
          && ['chapter_write', 'chapter_append', 'chapter_create'].includes(event.toolName)
          && event.display.after.startsWith(event.display.before.trimEnd()) && event.display.after !== event.display.before) {
          const position = writePosition.capture?.()
          if (position?.chapterId === event.display.chapterId) writePosition.current = position
        }
        previewWrite(event, chaptersStateRef.current, journalReplay)
      }
      if (event.type === 'run.finished' && event.status === 'succeeded' && event.deletedNovelId === activeNovelId) {
        agentWorkspaceDirtyRef.current = false
        if (agentRefreshTimerRef.current !== null) {
          window.clearTimeout(agentRefreshTimerRef.current)
          agentRefreshTimerRef.current = null
        }
        void deletedNovelCleanupRef.current(activeNovelId)
        return
      }
      if (event.type === 'tool.result' && event.ok && event.display?.kind === 'sessionRename') {
        const renamed = event.display
        setAgentTaskWindows(current => current.map(item => item.sessionId === renamed.sessionId ? { ...item, title: renamed.title, customNamed: true } : item))
        void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] })
      }
      if (!journalReplay && event.type === 'tool.delta' && event.draft?.kind === 'chapter') {
        const targetId = event.draft.targetId
          ?? (event.draft.toolName === 'chapter_create' ? null : selectedChapterIdStateRef.current)
        if (targetId) agentFollowChapterRef.current(targetId)
      }
      if (event.type === 'tool.result' && event.ok && ['memory_save', 'memory_event_save', 'memory_relation_save'].includes(event.toolName)) {
        void refreshMemoryAfterWrite(queryClient, ['studio', 'memory-sets', taskUiUserId, activeNovelId])
      }
      if (event.type === 'run.finished' || (event.type === 'context.compaction' && event.state === 'completed')) {
        void refreshMemoryAfterWrite(queryClient, ['studio', 'memory-context', taskUiUserId, activeNovelId, live.activeSessionId])
      }
      if (event.type === 'tool.result' && event.ok) {
        if (['style_learn', 'style_profile_extract', 'style_create', 'style_apply'].includes(event.toolName)) {
          void queryClient.invalidateQueries({ queryKey: ['studio', activeNovelId, 'style-learning'] })
        }
        if (event.toolName.startsWith('skill_') && !['skill_load', 'skill_catalog', 'skill_run_explain', 'skill_shared_invites'].includes(event.toolName)) {
          void queryClient.invalidateQueries({ queryKey: ['studio', activeNovelId, 'skills'] })
        }
      }
      if (event.type === 'tool.result' && event.ok && event.toolName.startsWith('memory_')) {
        void queryClient.invalidateQueries({ queryKey: ['studio', activeNovelId, 'memory-graph'] })
      }
      if (event.type === 'tool.result' && event.ok && (
        event.toolName === 'account_preferences_update'
        || event.toolName === 'account_memory_save'
        || event.toolName === 'account_memory_update'
        || event.toolName === 'account_memory_delete'
        || event.toolName === 'account_memory_restore'
        || event.toolName === 'account_memory_clear'
        || event.toolName === 'account_rule_set'
        || event.toolName === 'account_rule_remove'
      )) {
        void queryClient.invalidateQueries({ queryKey: agentPersonalizationQueryKey })
      }
      if (event.type === 'run.finished') {
        void queryClient.invalidateQueries({ queryKey: ['studio', activeNovelId, 'memory-graph'] })
      }

      // 跨任务编排新增的运行中窗口（task_spawn 派生 / task_send 投递）：
      // 立即登记进侧栏并亮起运行中标记，但不抢当前窗口的焦点（主控窗口还在跑）
      if (event.type === 'task.spawned') {
        const spawnedHere = event.sessions.filter((item) => item.novelId === activeNovelId)
        if (spawnedHere.length > 0) {
          setAgentTaskWindows((current) =>
            dedupeAgentTaskWindows([
              ...current,
              ...spawnedHere.map((item) =>
                createLocalAgentTaskWindow({
                  id: item.sessionId,
                  sessionId: item.sessionId,
                  title: item.title,
                  temporary: false,
                  customNamed: true,
                  createdAt: event.ts,
                  updatedAt: event.ts,
                }),
              ),
            ]),
          )
        }
        // 复用远端运行状态同步通道：不用等 10s 轮询，派生窗口的运行中小点当帧就亮
        useAgentStore.getState().syncRemoteRunStatuses(
          Object.fromEntries(
            event.sessions.map((item) => [
              item.sessionId,
              { runId: item.runId, runGoalId: null, status: 'running' as const, finishedAt: null },
            ]),
          ),
        )
        void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] })
      }

      // plan_save：把规划文档直接写进左侧「计划」文件夹并选中，无需用户手动存入
      if (event.type === 'tool.result' && event.ok && event.display?.kind === 'planFile') {
        const display = event.display
        const existing = pendingPlanReviewsRef.current.find(item => item.backendArtifactId === display.artifactId) ?? null
        if (isReviewStreamReplay(existing?.lastAppliedEvent, event)
          || (existing?.runId === event.runId && existing.after === display.content && existing.title === display.title)) return
        const planArtifact: AgentArtifact = {
          id: `plan-${display.artifactId}`,
          task: 'plan-chapter',
          type: 'chapter_plan',
          title: display.title,
          content: display.content,
          rawContent: display.content,
          createdAt: event.ts,
          status: 'ready',
          runId: event.runId,
          runStatusMode: 'none',
          backendArtifactId: display.artifactId,
          savedAsPlan: true,
        }

        setAgentArtifacts((current) => {
          const draft = current.find(artifact => artifact.backendArtifactId === display.artifactId && artifact.planLocalDraft)
          return [draft ?? planArtifact, ...current.filter(artifact => artifact.backendArtifactId !== display.artifactId)]
        })
        if (!journalReplay && live.autoFollow && canFollow(event.runId) && !bufferedEditor.current()) {
          setWorkViewer('document')
          setActiveAgentArtifactId(planArtifact.id)
          setSelectedTreeItemId(`plan:server-${display.artifactId}`)
        }
        // 同步写入云端副本，切换任务窗口/刷新后仍可见
        setServerPlanFiles((current) => {
          const previous = current.find(plan => plan.backendArtifactId === display.artifactId)
          if (previous?.localDraft) return current
          return [{
            ...previous,
            ...display.planLink,
            reviewState: previous?.reviewState ?? (display.planLink?.parentPlanId && display.planLink.target ? 'current' : undefined),
            id: `server-${display.artifactId}`,
            planHash: undefined,
            savedSnapshot: undefined,
            hasRemoteConflict: false,
            title: display.title,
            content: display.content,
            createdAt: previous?.createdAt ?? event.ts,
            artifactId: `server-${display.artifactId}`,
            backendArtifactId: display.artifactId,
          },
          ...current.filter((plan) => plan.backendArtifactId !== display.artifactId),
        ]})
        // 新建计划也挂审查条：空基线→全绿新增，撤销即从计划夹移除
        const advanced = existing ? advanceAgentReview(existing.before, existing.after, display.content, existing.alignment, !existing.runId) : null
        const review: PlanPendingReview = existing && advanced ? {
          ...existing, title: display.title, after: display.content, runId: event.runId,
          before: advanced.before, alignment: advanced.alignment, partialAccepted: existing.partialAccepted || advanced.before !== existing.before,
          lastAppliedEvent: { runId: event.runId, seq: event.seq },
          agentReceipts: [...(existing.agentReceipts ?? []), { runId: event.runId, callId: event.callId }],
        } : {
          id: `plan-review-${display.artifactId}-${Date.now()}`,
          backendArtifactId: display.artifactId,
          title: display.title,
          beforeTitle: display.title,
          before: '',
          after: display.content,
          description: `已新建计划《${display.title}》，确认是否保留`,
          isCreate: true,
          runId: event.runId,
          createdAt: event.ts,
          lastAppliedEvent: { runId: event.runId, seq: event.seq },
          agentReceipts: [{ runId: event.runId, callId: event.callId }],
          alignment: reviewAlignment('', display.content),
        }
        replacePlanReview(review.backendArtifactId, planReviewHasChanges(review) ? review : null)
        return
      }

      // plan_save 更新既有计划（planDiff）：先落库后审——同步新内容到计划夹，再挂出审查条供保留/撤销
      if (event.type === 'tool.result' && event.ok && event.display?.kind === 'planDiff') {
        const display = event.display
        const existing = pendingPlanReviewsRef.current.find(item => item.backendArtifactId === display.artifactId) ?? null
        if (isReviewStreamReplay(existing?.lastAppliedEvent, event)
          || (existing?.runId === event.runId && existing.after === display.after && existing.title === display.title)) return
        const planArtifact: AgentArtifact = {
          id: `plan-${display.artifactId}`,
          task: 'plan-chapter',
          type: 'chapter_plan',
          title: display.title,
          content: display.after,
          rawContent: display.after,
          createdAt: event.ts,
          status: 'ready',
          runId: event.runId,
          runStatusMode: 'none',
          backendArtifactId: display.artifactId,
          savedAsPlan: true,
        }

        setAgentArtifacts((current) => {
          const draft = current.find(artifact => artifact.backendArtifactId === display.artifactId && artifact.planLocalDraft)
          return [draft ?? planArtifact, ...current.filter(artifact => artifact.backendArtifactId !== display.artifactId)]
        })
        if (!journalReplay && live.autoFollow && canFollow(event.runId) && !bufferedEditor.current()) {
          setWorkViewer('document')
          setActiveAgentArtifactId(planArtifact.id)
          setSelectedTreeItemId(`plan:server-${display.artifactId}`)
        }
        setServerPlanFiles((current) => {
          const previous = current.find(plan => plan.backendArtifactId === display.artifactId)
          if (previous?.localDraft) return current
          return [{
            ...previous,
            ...display.planLink,
            id: `server-${display.artifactId}`,
            planHash: undefined,
            savedSnapshot: undefined,
            hasRemoteConflict: false,
            title: display.title,
            content: display.after,
            createdAt: previous?.createdAt ?? event.ts,
            artifactId: `server-${display.artifactId}`,
            backendArtifactId: display.artifactId,
          },
          ...current.filter((plan) => plan.backendArtifactId !== display.artifactId),
        ]})
        // 同一份计划连续修订：新回执覆盖实际改动的待审单元，保留其他单元
        const advanced = existing ? advanceAgentReview(existing.before, existing.after, display.after, existing.alignment, !existing.runId) : null
        const review: PlanPendingReview = existing && advanced
            ? {
                ...existing,
                before: advanced.before, alignment: advanced.alignment, partialAccepted: existing.partialAccepted || advanced.before !== existing.before,
                title: display.title,
                after: display.after,
                runId: event.runId,
                lastAppliedEvent: { runId: event.runId, seq: event.seq },
                agentReceipts: [...(existing.agentReceipts ?? []), { runId: event.runId, callId: event.callId }],
                description: `已更新计划《${display.title}》，确认是否保留本次修订`,
              }
            : {
                id: `plan-review-${display.artifactId}-${Date.now()}`,
                backendArtifactId: display.artifactId,
                title: display.title,
                beforeTitle: display.beforeTitle,
                before: display.before,
                after: display.after,
                description: `已更新计划《${display.title}》，确认是否保留本次修订`,
                runId: event.runId,
                createdAt: event.ts,
                lastAppliedEvent: { runId: event.runId, seq: event.seq },
                agentReceipts: [{ runId: event.runId, callId: event.callId }],
                alignment: reviewAlignment(display.before, display.after),
              }
        replacePlanReview(review.backendArtifactId, planReviewHasChanges(review) ? review : null)
        return
      }

      // plan_rename：就地同步计划标题，不新建副本
      if (event.type === 'tool.result' && event.ok && event.display?.kind === 'planRename') {
        const display = event.display
        setAgentArtifacts((current) =>
          current.map((artifact) =>
            artifact.backendArtifactId === display.artifactId
              ? { ...artifact, title: display.title }
              : artifact,
          ),
        )
        setServerPlanFiles((current) =>
          current.map((plan) =>
            plan.backendArtifactId === display.artifactId ? { ...plan, title: display.title } : plan,
          ),
        )
        return
      }

      // plan_delete：从计划文件夹移除（后端已同步 savedAsPlan=false）
      if (event.type === 'tool.result' && event.ok && event.display?.kind === 'planDelete') {
        const display = event.display
        setAgentArtifacts((current) =>
          current.map((artifact) =>
            artifact.backendArtifactId === display.artifactId
              ? { ...artifact, savedAsPlan: false }
              : artifact,
          ),
        )
        setServerPlanFiles((current) =>
          current.filter((plan) => plan.backendArtifactId !== display.artifactId),
        )
        setSelectedTreeItemId((current) =>
          current && current.startsWith('plan:') ? null : current,
        )
        return
      }


      if (event.type === 'tool.result' && event.ok && (WORKSPACE_WRITE_TOOLS.has(event.toolName)
        || (event.display?.kind === 'chapterDiff' && event.display.appliedDirectly))) {
        cacheChapterResult(queryClient, activeNovelId, event)
        agentWorkspaceDirtyRef.current = true
        const display = event.display as { chapterId?: unknown } | undefined
        if (display && typeof display.chapterId === 'string') {
          agentChangedChapterIdsRef.current.add(display.chapterId)
          // 自动追踪模式：跳转到 Agent 正在写的章节
          if (!journalReplay) agentFollowChapterRef.current(display.chapterId)
        }

        captureAgentChapterReview(event)

        // A new node must appear promptly. Other writes share one bounded window,
        // so a long stream of receipts cannot keep pushing a refresh back.
        const structural = event.chapterCreated || event.toolName === 'chapter_create' || event.toolName === 'volume_create'
        if (structural && !journalReplay) {
          if (agentRefreshTimerRef.current !== null) window.clearTimeout(agentRefreshTimerRef.current)
          agentRefreshTimerRef.current = null
          void refreshWorkspaceAfterAgentWrite()
        } else if (agentRefreshTimerRef.current === null) {
          agentRefreshTimerRef.current = window.setTimeout(() => {
            agentRefreshTimerRef.current = null
            void refreshWorkspaceAfterAgentWrite()
          }, 160)
        }
        return
      }

      if (event.type === 'run.finished' && agentWorkspaceDirtyRef.current) {
        if (agentRefreshTimerRef.current !== null) {
          window.clearTimeout(agentRefreshTimerRef.current)
          agentRefreshTimerRef.current = null
        }
        void refreshWorkspaceAfterAgentWrite()
      }
    },
    [activeNovelId, taskUiUserId, chapterStreamOwner, captureAgentChapterReview, previewWrite, canFollow, queryClient, refreshWorkspaceAfterAgentWrite, setWorkViewer],
  )

  useEffect(
    () => () => {
      if (agentRefreshTimerRef.current !== null) window.clearTimeout(agentRefreshTimerRef.current)
      agentRefreshTimerRef.current = null
      agentChangedChapterIdsRef.current = new Set()
      agentWorkspaceDirtyRef.current = false
    },
    [activeNovelId],
  )

  const selectedCover = useMemo(
    () => coverAssets.find((asset) => asset.id === selectedCoverId) ?? null,
    [coverAssets, selectedCoverId],
  )
  const novelOptions = useMemo(() => {
    const novelsWithSessions = new Set((navigationSessionsQuery.data?.items ?? []).map((session) => session.novelId))
    // “未命名、0 章、0 字”不等于可以丢弃：只要已产生 Agent 会话，它就是用户的真实作品。
    const source = (myNovelsQuery.data ?? []).filter(novel => novel.status === 'archived' || shouldShowWorkspaceNovel(novel, novelsWithSessions.has(novel.id)))
    const byId = new Map(source.map((novel) => [novel.id, novel]))
    if (currentNovel && !byId.has(currentNovel.id)) byId.set(currentNovel.id, currentNovel)
    return [...byId.values()].sort((left, right) => {
      const latest = new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
      return latest || new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
    })
  }, [currentNovel, myNovelsQuery.data, navigationSessionsQuery.data?.items])
  const activeNovelOptions = useMemo(() => novelOptions.filter(novel => novel.status !== 'archived'), [novelOptions])

  useEffect(() => {
    const items = navigationSessionsQuery.data?.items
    if (!items?.length || !taskUiUserId || agentStateNovelId !== activeNovelId || agentSessionsResolving) return
    setAgentTaskWindows(current => newerTaskTitles(current, items, taskUiUserId, activeNovelId))
  }, [navigationSessionsQuery.data?.items, taskUiUserId, activeNovelId, agentStateNovelId, agentSessionsResolving])

  const activityChapters = useMemo(() => new Map(
    chapters.filter(chapter => chapter.novelId === activeNovelId).map(chapter => [chapter.id, chapter]),
  ), [activeNovelId, chapters])
  const activeChapterListItem = useMemo(
    () => chapters.find((item) => item.id === selectedChapterId) ?? null,
    [chapters, selectedChapterId],
  )
  const activeVolumeTitle = useMemo(
    () => volumes.find((volume) => volume.id === activeChapterListItem?.volumeId)?.title ?? null,
    [activeChapterListItem?.volumeId, volumes],
  )
  const savedPlanFiles = useMemo(() => mergeWorkspacePlanFiles(buildWorkspacePlanFiles(agentArtifacts), serverPlanFiles, chapters, appReleaseSupports('sequentialWriting')), [agentArtifacts, serverPlanFiles, chapters])
  // 计划设置抽屉指向的计划：计划被删除/切换作品后自动收起
  const planSettingsPlan = planSettingsPlanId
    ? savedPlanFiles.find((plan) => plan.id === planSettingsPlanId) ?? null
    : null
  const catalogPreview = useMemo(
    () =>
      buildCatalogPreview(
        currentNovel?.displayTitle?.trim() || currentNovel?.title?.trim() || novelForm?.displayTitle.trim() || novelForm?.title.trim() || '当前作品',
        chapters,
        volumes,
      ),
    [chapters, currentNovel?.displayTitle, currentNovel?.title, novelForm?.displayTitle, novelForm?.title, volumes],
  )
  useEffect(() => {
    setCatalogDocument((current) => {
      if (!current) {
        return {
          title: catalogPreview.title,
          content: catalogPreview.content,
          manualTitle: false,
          manualContent: false,
        }
      }

      return {
        title: current.manualTitle ? current.title : catalogPreview.title,
        content: current.manualContent
          ? mergeCatalogContentWithChapters(current.content, catalogPreview.content)
          : catalogPreview.content,
        manualTitle: current.manualTitle,
        manualContent: current.manualContent,
      }
    })
  }, [catalogPreview])

  const activeWorkspaceDocument = useMemo<WorkspaceDocumentView | null>(() => {
    if (selectedTreeItemId === 'catalog') {
      return catalogDocument
        ? {
            kind: 'catalog',
            id: 'catalog',
            title: catalogDocument.title,
            content: catalogDocument.content,
            description: `${catalogPreview.description} 支持直接在正文区手动修改。`,
            editableTitle: true,
            editableContent: true,
          }
        : {
            kind: 'catalog',
            id: 'catalog',
            title: catalogPreview.title,
            content: catalogPreview.content,
            description: `${catalogPreview.description} 支持直接在正文区手动修改。`,
            editableTitle: true,
            editableContent: true,
          }
    }

    if (selectedTreeItemId?.startsWith('plan:')) {
      const targetPlan = savedPlanFiles.find((plan) => plan.id === selectedTreeItemId.slice('plan:'.length))
      if (!targetPlan) {
        return null
      }

      return {
        kind: 'plan',
        id: targetPlan.id,
        title: targetPlan.title,
        content: targetPlan.content,
        description: `已存入计划文件夹 · ${new Intl.DateTimeFormat('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(targetPlan.createdAt))} · 支持直接改名或补充计划内容。`,
        editableTitle: true,
        editableContent: true,
      }
    }

    return null
  }, [catalogDocument, catalogPreview, savedPlanFiles, selectedTreeItemId])

  const selectedPlanForReviewHistory = activeWorkspaceDocument?.kind === 'plan' ? savedPlanFiles.find(plan => plan.id === activeWorkspaceDocument.id) : undefined
  const selectedPlanForReviewHistoryRef = useRef(selectedPlanForReviewHistory)
  selectedPlanForReviewHistoryRef.current = selectedPlanForReviewHistory
  const chapterUnavailable = chapterQuery.error instanceof ApiClientError && [401, 403, 404].includes(chapterQuery.error.status)
  const workChapterDraft = workViewerMode === 'chapter' && chapterDraft?.id === viewerChapterId
    && !(chapterUnavailable && viewerChapterId === selectedChapterId) ? chapterDraft : null
  const showingChapter = workDesktop ? Boolean(workChapterDraft)
    : (desktopLayout || mobileView === 'editor') && Boolean(chapterDraft && !activeWorkspaceDocument)
  useLiveChapter({
    novelId: activeNovelId, chapterId: selectedChapterId, scope: workPanelReady && showingChapter ? taskUiScope : undefined,
    revision: () => chapterDraftStateRef.current?.id === selectedChapterId ? chapterDraftStateRef.current?.revision ?? 0 : 0,
    busy: () => !chapterDraftStateRef.current || chapterDraftStateRef.current.id !== selectedChapterId
      || chapterDirtyRef.current || Boolean(chapterDraftChoice) || hasChapterBuffer(manuscriptKey),
    accept: chapter => {
      const key = ['studio-chapter', activeNovelId, chapter.id]
      const cached = queryClient.getQueryData<Chapter>(key)
      if (cached && cached.revision >= chapter.revision) return
      queryClient.setQueryData(key, chapter)
      const item = toChapterListItem(chapter)
      setChapters(current => replaceChapterItem(current, null, item))
      syncStudioPayload(current => current ? { ...current,
        chapters: replaceChapterItem(current.chapters, null, item),
        draftChapter: current.draftChapter?.id === chapter.id ? chapter : current.draftChapter,
      } : current)
    },
  })
  const { rendered: visibleDraftChoice } = useStudioPresence(showingChapter && chapterDraftChoice ? {
    choice: chapterDraftChoice, scope: taskUiScope, chapterId: selectedChapterId,
  } : null)
  const workChapterLoadError = workViewerMode === 'chapter' && viewerChapterId === selectedChapterId
    && !workChapterDraft && chapterQuery.isError
    ? (chapterQuery.error instanceof Error ? chapterQuery.error.message : '章节暂时无法打开，请重试。')
    : null
  const selectionDocument = workDesktop && workViewerMode !== 'document' ? null : activeWorkspaceDocument
  const selectionChapter = selectionDocument ? null : workDesktop ? workChapterDraft : chapterDraft
  const selectionSource = selectionDocument ? `${activeNovelId}:${selectionDocument.kind}:${selectionDocument.id}`
    : selectionChapter ? `${activeNovelId}:chapter:${selectionChapter.id}` : null
  if (capturedSelection && capturedSelection.source !== selectionSource) setCapturedSelection(null)
  const editorSelection: EditorSelectionState = capturedSelection?.range ?? { start: 0, end: 0, text: '' }
  const handleEditorSelection = useCallback((range: EditorSelectionState) => {
    setCapturedSelection(selectionSource && range.text ? { source: selectionSource, range } : null)
  }, [selectionSource])

  const composerReferenceOptions = useMemo<Array<Omit<ComposerReference, 'offset'>>>(() => [
    {
      id: 'catalog',
      kind: 'catalog',
      name: catalogDocument?.title ?? catalogPreview.title,
      text: catalogDocument?.content ?? catalogPreview.content,
      startLine: 1,
      endLine: Math.max(1, (catalogDocument?.content ?? catalogPreview.content).split('\n').length),
    },
    ...savedPlanFiles.map((plan) => ({
      id: `plan:${plan.id}`,
      kind: 'plan' as const,
      name: plan.title,
      text: plan.content,
      startLine: 1,
      endLine: Math.max(1, plan.content.split('\n').length),
    })),
    ...chapters.map((chapter) => ({
      id: `chapter:${chapter.id}`,
      kind: 'chapter' as const,
      name: chapter.title.trim() ? `第 ${chapter.orderInVolume} 章 · ${plainChapterTitle(chapter.title) || chapter.title.trim()}` : `第 ${chapter.orderInVolume} 章`,
      text: '',
      startLine: 1,
      endLine: 1,
    })),
  ], [catalogDocument?.content, catalogDocument?.title, catalogPreview.content, catalogPreview.title, chapters, savedPlanFiles])

  const activeDraftEntry = useMemo(() => Object.entries(liveToolDrafts).at(-1), [liveToolDrafts])
  const activeLiveToolDraft = activeDraftEntry?.[1] ?? null
  const restoredDraft = useAgentStore(state => Boolean(activeDraftEntry && !state.liveToolCallIds.has(activeDraftEntry[0])))
  const livePlanTarget = activeLiveToolDraft?.kind === 'plan' && activeLiveToolDraft.targetId && activeLiveToolDraft.content
    ? savedPlanFiles.find((plan) => plan.id === activeLiveToolDraft.targetId || plan.backendArtifactId === activeLiveToolDraft.targetId) ?? null
    : null
  const chapterStreamingPreview = chapterDraft && chapterDraft.id === selectedChapterId
    ? resolveStreamingChapterText(chapterDraft, activeLiveToolDraft)
    : undefined
  const documentStreamingPreview = livePlanTarget && activeWorkspaceDocument?.kind === 'plan' && livePlanTarget.id === activeWorkspaceDocument.id
    ? activeLiveToolDraft?.content
    : undefined
  const workViewerStreamingPreview = workViewerMode === 'chapter'
    ? (viewerChapterId === selectedChapterId ? chapterStreamingPreview : undefined)
    : documentStreamingPreview
  const selectChapterFromToolRef = useRef(handleSelectChapter)
  const { handleSelectPlanFromTree: selectPlanFromTree, handleRequestDeletePlan, handleRequestCreatePlan, handleCreatePlanFile, handleSavePlanSettings, handleRenamePlan, handleWorkspaceDocumentChange: changeWorkspaceDocument } = createPlanDocumentActions({
    isCurrentNovel: (() => { const owner = workspaceOwnerRef.current; return () => workspaceOwnerRef.current === owner })(),
    onRequestCreate: () => setPlanCreateOwner(workspaceOwnerRef.current), onPlansChanged: refreshPlanLinks, savePlanMetadata, syncScope: `${activeNovelId}:${workspaceOwnerRef.current.epoch}`,
    activeNovelId, savedPlanFiles, agentArtifacts, selectedTreeItemId, catalogPreview, setSelectedTreeItemId, setWorkViewer, setMobileView, setActiveAgentArtifactId, setAgentArtifacts, setServerPlanFiles, setChapterSaveState, setChapterSaveMessage, setAgentRunState, setWorkspaceDialog, setCatalogDocument, updateAgentArtifact, schedulePlanServerSync,
  })
  const documentOwner = workspaceOwnerRef.current
  function handleWorkspaceDocumentChange(next: Parameters<typeof changeWorkspaceDocument>[0]) {
    if (workspaceOwnerRef.current !== documentOwner) return
    if (selectedTreeItemId?.startsWith('plan:')) {
      const target = savedPlanFiles.find(plan => plan.id === selectedTreeItemId.slice('plan:'.length))
      const scope = `${workspaceOwnerRef.current.novelId}:${workspaceOwnerRef.current.epoch}`
      if (target?.backendArtifactId && target.content !== next.content) {
        const savedSnapshot = getSavedPlanSnapshot(target); const prior = savedSnapshot ?? (!target.localDraft ? {title: target.title, content: target.content} : undefined)
        if (prior && (!target.localDraft || authorPlanBaselines.current.get(target.backendArtifactId)?.scope !== scope)) authorPlanBaselines.current.set(target.backendArtifactId, { scope, title: prior.title, content: prior.content, version: savedSnapshot ? planEditVersion(savedSnapshot) : undefined })
      }
    }
    if (selectedTreeItemId === 'catalog' || selectedTreeItemId?.startsWith('plan:')) {
      snapshotWriter.documentEdited(taskScopeOwner, activeNovelId, activeAgentTaskWindowId)
    }
    changeWorkspaceDocument(next)
  }
  const handleSelectPlanFromTree = (planId: string) => { browse(agentRunId); openWorkDocument(taskUiScope); selectPlanFromTree(planId) }
  const selectPlanFromToolRef = useRef(handleSelectPlanFromTree)
  const selectAgentTaskWindowFromToolRef = useRef(handleSelectAgentTaskWindow)
  selectChapterFromToolRef.current = handleSelectChapter
  selectPlanFromToolRef.current = handleSelectPlanFromTree
  selectAgentTaskWindowFromToolRef.current = handleSelectAgentTaskWindow

  useEffect(() => {
    if (!toolNavigationRequest) return
    const args = toolNavigationRequest.args && typeof toolNavigationRequest.args === 'object'
      ? toolNavigationRequest.args as Record<string, unknown>
      : {}
    const display = toolNavigationRequest.display
    const chapterId = display?.kind === 'chapterDiff' || display?.kind === 'chapterRef'
      ? display.chapterId
      : typeof args.chapterId === 'string' ? args.chapterId : null
    if (toolNavigationRequest.toolName === 'changeset_apply' && typeof args.changeSetId === 'string' && args.changeSetId) {
      setActiveChangeSetSelection(Array.isArray(args.selectedPatchIds) && args.selectedPatchIds.every(id => typeof id === 'string') ? args.selectedPatchIds : undefined)
      setActiveChangeSetId(args.changeSetId)
    } else if (display?.kind === 'changeSet') {
      setActiveChangeSetSelection(undefined)
      setActiveChangeSetId(display.changeSetId)
    } else if (chapterId) {
      if (!chapters.some((chapter) => chapter.id === chapterId)) {
        toast.error('目标章节尚未载入或已删除，请刷新作品后重试。')
        clearToolNavigationRequest()
        return
      }
      setViewerReceipt(display?.kind === 'chapterDiff' && display.before !== display.after
        ? { scope: taskUiScope, key: 'chapter:' + chapterId, id: String(toolNavigationRequest.nonce), before: display.before, after: display.after }
        : undefined)
      selectChapterFromToolRef.current(chapterId, {
        showInWork: workspacePerspective === 'work',
        reviewEvidence: typeof args.evidence === 'string' ? args.evidence : undefined,
      })
      if (workspacePerspective === 'work') {
        setWorkInspectorTab('work')
        setWorkRightOpen(true)
      } else {
        setIdeTreeOpen(true)
        setIdeSidebarTab('work')
      }
    } else if (display?.kind === 'planFile' || display?.kind === 'planDiff' || display?.kind === 'planRename' || toolNavigationRequest.toolName.startsWith('plan_')) {
      const artifactId = display?.kind === 'planFile' || display?.kind === 'planDiff' || display?.kind === 'planRename'
        ? display.artifactId
        : typeof args.planId === 'string' ? args.planId : null
      const target = savedPlanFiles.find((plan) => plan.id === artifactId || plan.backendArtifactId === artifactId)
      if (target) {
        openWorkDocument(taskUiScope)
        setViewerReceipt(display?.kind === 'planDiff' && display.before !== display.after
          ? { scope: taskUiScope, key: 'plan:' + display.artifactId, id: String(toolNavigationRequest.nonce), before: display.before, after: display.after }
          : undefined)
        selectPlanFromToolRef.current(target.id)
        if (workspacePerspective === 'work') {
          setWorkInspectorTab('work')
          setWorkRightOpen(true)
          setWorkViewer('document')
        } else {
          setIdeTreeOpen(true)
          setIdeSidebarTab('work')
        }
      } else {
        toast.error('目标计划尚未载入或已删除，请刷新作品后重试。')
      }
    } else if (display?.kind === 'taskOrchestration') {
      // 编排卡片里点某个并行窗口：直接切到那个任务窗口（主控还在跑时由切窗逻辑自己拦下来）
      const targetSessionId = typeof args.sessionId === 'string' ? args.sessionId : null
      if (targetSessionId) {
        void selectAgentTaskWindowFromToolRef.current(targetSessionId)
      }
    }
    clearToolNavigationRequest()
  }, [chapters, toast, clearToolNavigationRequest, savedPlanFiles, toolNavigationRequest, workspacePerspective, taskUiScope, setIdeSidebarTab, setIdeTreeOpen, setWorkInspectorTab, setWorkRightOpen, setWorkViewer])

  // 记忆沉淀卡点击：把记忆面板切到可见位置，由当前可见的记忆中心实例开覆层闪卡
  useEffect(() => {
    if (!memorySpotlight || !memorySpotlightMatches(memorySpotlight, taskUiUserId, activeNovelId, agentSessionId)) return
    if (Date.now() - memorySpotlight.nonce > 8000 || requestStudioPhoneVerification()) return
    if (window.innerWidth < 1024) {
      setMobileView('context')
      return
    }
    if (workspacePerspective === 'ide') {
      setIdeSidebarTab('context')
      setIdeTreeOpen(true)
    } else {
      setWorkInspectorTab('context')
      setWorkRightOpen(true)
    }
  }, [memorySpotlight, taskUiUserId, activeNovelId, agentSessionId, setMobileView, workspacePerspective, setIdeSidebarTab, setIdeTreeOpen, setWorkInspectorTab, setWorkRightOpen])

  // 当前计划文档命中审查态时，正文区呈现绿(新增)/红(删除) diff（与章节审查一致，fix1）
  const activePlanPendingReview = useMemo(() => {
    if (activeWorkspaceDocument?.kind !== 'plan') return null
    const targetPlan = savedPlanFiles.find((plan) => plan.id === activeWorkspaceDocument.id)
    return pendingPlanReviews.find(review => review.backendArtifactId === targetPlan?.backendArtifactId) ?? null
  }, [activeWorkspaceDocument, pendingPlanReviews, savedPlanFiles])

  const latestWordCount = useMemo(() => chapterDraft?.content.trim().length ?? 0, [chapterDraft])
  const activeAgentTaskWindow = useMemo(
    () =>
      agentTaskWindows.find((taskWindow) => taskWindow.id === activeAgentTaskWindowId) ??
      null,
    [activeAgentTaskWindowId, agentTaskWindows],
  )
  const viewingTask = !ink?.full && (desktopLayout ? workspacePerspective === 'work' : mobileView === 'assistant')
  useTaskNotifications(taskUiUserId, viewingTask ? activeAgentTaskWindow?.sessionId ?? agentSessionId : null,
    studioSettingsOpen, desktopLayout && workspacePerspective === 'work')
  const agentTaskSidebarItems = useMemo(
    () => agentTaskWindows.map((taskWindow) => ({
      id: taskWindow.sessionId ?? taskWindow.id,
      title: taskWindow.title,
      updatedAt: taskWindow.updatedAt,
      temporary: taskWindow.temporary,
      unstarted: taskWindow.temporary && !taskWindow.sessionId && !taskWindow.customNamed && !taskWindow.firstPromptSubmitted &&
        !taskWindow.prompt && !taskWindow.artifacts.length,
      prompt: taskWindow.prompt,
      artifactsCount: taskWindow.artifacts.length,
    })).sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()),
    [agentTaskWindows],
  )
  const agentConversationRailItems = useMemo(() => {
    const items: Array<{ id: string; userMessageId: string; userText: string; assistantText: string }> = []
    for (let index = 0; index < agentMessages.length; index += 1) {
      const message = agentMessages[index]
      if (message.role !== 'user') continue
      let assistantText = ''
      for (let replyIndex = index + 1; replyIndex < agentMessages.length; replyIndex += 1) {
        const reply = agentMessages[replyIndex]
        if (reply.role === 'user') break
        if (reply.role === 'assistant') assistantText += `${assistantText ? '\n' : ''}${getMessageText(reply.parts)}`
      }
      items.push({
        id: message.id,
        userMessageId: message.id,
        userText: getMessageText(message.parts, message.role),
        assistantText: assistantText.trim(),
      })
    }
    return items
  }, [agentMessages])

  useEffect(() => {
    if (!workPanelReady) return
    if (!selectedTreeItemId && selectedChapterId) {
      setSelectedTreeItemId(`chapter:${selectedChapterId}`)
    }
  }, [selectedChapterId, selectedTreeItemId, workPanelReady])

  useEffect(() => {
    // Empty lists during cross-novel/task hydration are not deletion evidence.
    if (!workPanelReady || agentSessionsResolving) return
    if (!selectedTreeItemId) {
      return
    }

    if (selectedTreeItemId === 'catalog') {
      return
    }

    if (selectedTreeItemId.startsWith('chapter:')) {
      const chapterId = selectedTreeItemId.slice('chapter:'.length)
      // Agent 刚创建的章节要等目录读回后才进入本地列表，此间不回弹选中项（fix2a 自动追踪）
      if (
        !chapters.some((chapter) => chapter.id === chapterId) &&
        !agentChangedChapterIdsRef.current.has(chapterId)
      ) {
        const fallbackId = chapters.find(chapter => chapter.id === selectedChapterId)?.id ?? chapters[0]?.id ?? null
        setSelectedTreeItemId(fallbackId ? `chapter:${fallbackId}` : 'catalog')
        setSelectedChapterId(fallbackId)
      } else if (chapterId !== selectedChapterId && selectedChapterId) {
        setSelectedTreeItemId(`chapter:${selectedChapterId}`)
      }
      return
    }

    if (selectedTreeItemId.startsWith('plan:')) {
      const next = reconcilePlanSelection(selectedTreeItemId, savedPlanFiles,
        plansLoadedNovelId === activeNovelId && Boolean(activeAgentTaskWindow?.loaded || !activeAgentTaskWindow?.sessionId))
      if (next !== selectedTreeItemId) setSelectedTreeItemId(next)
    }
  }, [chapters, savedPlanFiles, selectedChapterId, selectedTreeItemId, workPanelReady, activeNovelId, agentSessionsResolving, plansLoadedNovelId, activeAgentTaskWindow?.loaded, activeAgentTaskWindow?.sessionId])

  function handleSelectWorkspaceNovel(novelId: string) {
    if (ink?.full && novelId === activeNovelId) return pushWorkspaceVisit(activeAgentTaskWindow, workspacePerspective)
    void switchWorkspaceNovel(novelId)
  }

  function handleSelectMobileNovelAction(novelId: string, key: string, destination?: ImportDestination) {
    if (key === 'import' && destination) return pickImportFile(novelId, destination)
    if (novelId === activeNovelId) {
      void switchWorkspaceNovel(novelId)
      setPendingMobileNovelAction({ novelId, epoch: workspaceOwnerRef.current.epoch, key })
      return
    }
    void switchWorkspaceNovel(novelId, undefined, target => {
      setPendingMobileNovelAction({ novelId: target, epoch: workspaceOwnerRef.current.epoch + 1, key })
    })
  }

  function handleCreateWorkspaceNovel() {
    // Pending reviews belong to the old novel and remain persisted there.
    if (createNovelMutation.isPending) {
      return
    }

    setCreateNovelDialogOpen(true)
  }

  function resetWorkspaceDraftState() {
    void queryClient.cancelQueries({ queryKey: ['studio-chapter'] })
    agentExecutionChapterTargetRef.current = null
    setSelectedChapterId(null)
    setSelectedTreeItemId(null)
    setChapterDraft(null)
    setChapterDirty(false)
    setChapterLastSavedAt(null)
    setChapterSaveState('idle')
    setChapterSaveMessage('正在打开作品...')
    setEditorChapterSettingsOpen(false)
    setMobileView('editor')
  }

  const chapterTitle = chapterDraft
    ? chapterDraft.localOnly
      ? '新章节草稿'
      : chapterDraft.title || `第 ${chapterDraft.orderIndex} 章`
    : '选择章节开始创作'

  function syncUpdatedNovelState(updatedNovel: Novel, message?: string) {
    currentNovelStateRef.current = updatedNovel
    novelFormStateRef.current = buildNovelFormState(updatedNovel)
    setCurrentNovel(updatedNovel)
    setNovelForm(novelFormStateRef.current)
    setNovelDirty(false)
    setNovelSaveState('saved')
    setNovelLastSavedAt(updatedNovel.updatedAt)
    setCoverForm((current) =>
      current
        ? {
            ...current,
            novelTitle: updatedNovel.displayTitle?.trim() || updatedNovel.title,
            summary: updatedNovel.summary,
          }
        : current,
    )

    if (message) {
      setNovelMessage(message)
    }

    syncStudioPayload((current) =>
      current ? { ...current, novel: { ...current.novel, ...updatedNovel } } : current,
    )
    void queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
    void queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
    // 书名/简介/标签等元信息在阅读侧多处展示，保存后同步失效，否则首页/发现页/详情页仍显示旧值
    void queryClient.invalidateQueries({ queryKey: ['home'] })
    void queryClient.invalidateQueries({ queryKey: ['discover-novels'] })
    void queryClient.invalidateQueries({ queryKey: ['novel-detail', updatedNovel.id] })
    void queryClient.invalidateQueries({ queryKey: ['reader', updatedNovel.id] })
  }

  function syncSavedChapterState(
    savedChapter: Chapter,
    options: {
      message: string
      localDraftId?: string | null
      chapterCountDelta?: number
      wordCountDelta?: number
      preserveSelection?: boolean
    },
  ) {
    const chapterCountDelta = options.chapterCountDelta ?? 0
    const wordCountDelta = options.wordCountDelta ?? 0

    setChapters((current) => replaceChapterItem(current, options.localDraftId ?? null, toChapterListItem(savedChapter)))
    if (!options.preserveSelection) {
      agentExecutionChapterTargetRef.current = savedChapter.id
      setSelectedChapterId(savedChapter.id)
      setSelectedTreeItemId(`chapter:${savedChapter.id}`)
      setChapterDraft(buildChapterDraft(savedChapter))
      setChapterDirty(false)
      setChapterSaveState('saved')
      setChapterLastSavedAt(savedChapter.updatedAt)
      setChapterSaveMessage(options.message)
    }
    queryClient.setQueryData<Chapter>(['studio-chapter', activeNovelId, savedChapter.id], savedChapter)
    setCurrentNovel((current) =>
      current
        ? {
            ...current,
            chapterCount: Math.max(0, current.chapterCount + chapterCountDelta),
            wordCount: Math.max(0, current.wordCount + wordCountDelta),
            updatedAt: savedChapter.updatedAt,
          }
        : current,
    )
    syncStudioPayload((current) =>
      current
        ? {
            ...current,
            novel: {
              ...current.novel,
              chapterCount: Math.max(0, current.novel.chapterCount + chapterCountDelta),
              wordCount: Math.max(0, current.novel.wordCount + wordCountDelta),
              updatedAt: savedChapter.updatedAt,
            },
            draftChapter:
              savedChapter.status === 'draft'
                ? savedChapter
                : current.draftChapter?.id === savedChapter.id
                  ? null
                  : current.draftChapter,
            chapters: replaceChapterItem(current.chapters, options.localDraftId ?? null, toChapterListItem(savedChapter)),
          }
        : current,
    )
    void queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
    void queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
    // 已发布章节的内容更新需同步失效阅读侧缓存，避免读者看到旧正文
    if (savedChapter.status === 'published') {
      void queryClient.invalidateQueries({ queryKey: ['reader', activeNovelId] })
      void queryClient.invalidateQueries({ queryKey: ['novel-detail', activeNovelId] })
    }
  }

  const saveNovelMutation = useMutation({
    mutationFn: async ({
      statusOverride,
    }: {
      reason: 'manual' | 'auto' | 'publish'
      statusOverride?: EditableNovelStatus
    }) => {
      if (!currentNovel || !novelForm) {
        throw new Error('作品信息尚未加载完成')
      }

      const payload = buildNovelUpdatePayload({
        ...novelForm,
        status: statusOverride ?? novelForm.status,
      })
      if (statusOverride === undefined && novelForm.status === currentNovel.status) delete payload.status

      return updateNovelMeta(currentNovel.id, payload)
    },
    onMutate: ({ reason }) => {
      let settle!: (result: { error?: unknown }) => void
      const settled = new Promise<{ error?: unknown }>(resolve => { settle = resolve })
      novelSaveSettledRef.current = settled
      setNovelSaveState('saving')
      setNovelMessage(reason === 'auto' ? '正在自动保存作品设置...' : '正在保存作品设置...')
      return { owner: workspaceOwnerRef.current, form: novelFormStateRef.current, settled, settle }
    },
    onSuccess: (updatedNovel, variables, context) => {
      if (context?.owner !== workspaceOwnerRef.current) return
      if (novelFormStateRef.current !== context.form) {
        currentNovelStateRef.current = updatedNovel
        setCurrentNovel(updatedNovel)
        syncStudioPayload(current => current ? { ...current, novel: updatedNovel } : current)
        setNovelDirty(true)
        setNovelSaveState('pending')
        return
      }
      syncUpdatedNovelState(
        updatedNovel,
        variables.reason === 'publish'
          ? `作品已发布于 ${formatDateTime(updatedNovel.updatedAt)}`
          : variables.reason === 'auto'
            ? `作品已自动保存于 ${formatDateTime(updatedNovel.updatedAt)}`
            : `作品设置已保存于 ${formatDateTime(updatedNovel.updatedAt)}`,
      )
    },
    onError: (error: Error, _variables, context) => {
      if (context?.owner !== workspaceOwnerRef.current) return
      setNovelSaveState('error')
      setNovelMessage(error.message)
      showMissingPublishFieldsFromError(error)
    },
    onSettled: (_data, error, _variables, context) => {
      context?.settle(error ? { error } : {})
      if (novelSaveSettledRef.current === context?.settled) novelSaveSettledRef.current = null
    },
  })

  // 完结/恢复连载：仅切换作品状态，不触碰表单其它字段；completed ↔ published 双向可逆
  const novelCompletionMutation = useMutation({
    mutationFn: async ({ status }: { status: 'completed' | 'published' }) => {
      if (!currentNovel) {
        throw new Error('作品信息尚未加载完成')
      }

      return updateNovelMeta(currentNovel.id, { status })
    },
    onSuccess: (updatedNovel) => {
      syncUpdatedNovelState(
        updatedNovel,
        updatedNovel.status === 'completed' ? '作品已标记完结。' : '作品已恢复连载。',
      )
      toast.success(updatedNovel.status === 'completed' ? '作品已完结' : '已恢复连载')
    },
    onError: (error: Error) => {
      setNovelSaveState('error')
      setNovelMessage(error.message)
      if (!showMissingPublishFieldsFromError(error)) toast.error(error.message)
    },
  })

  const publishNovelMutation = useMutation({
    mutationFn: async ({ chapterIds, visibility }: { chapterIds: string[]; visibility?: Visibility }) => {
      const owner = workspaceOwnerRef.current
      const settingsSave = novelSaveSettledRef.current
      if (settingsSave) {
        const result = await settingsSave
        if (result.error) throw result.error
      }
      if (workspaceOwnerRef.current !== owner || owner.novelId !== activeNovelId) {
        throw new Error('作品已切换，请重新发起发布。')
      }
      if (isNovelFormDirty(currentNovelStateRef.current, novelFormStateRef.current)) {
        await saveNovelMutation.mutateAsync({ reason: 'manual' })
      }
      if (workspaceOwnerRef.current !== owner) throw new Error('作品已切换，请重新发起发布。')
      if (isNovelFormDirty(currentNovelStateRef.current, novelFormStateRef.current)) {
        throw new Error('作品设置已更新，请保存后重新发布。')
      }
      return publishNovelWorkspace(activeNovelId, { chapterIds, visibility })
    },
    onMutate: () => workspaceOwnerRef.current,
    onSuccess: ({ novel, publishedChapterIds }, variables, owner) => {
      if (owner !== workspaceOwnerRef.current) return
      const publishedSet = new Set(publishedChapterIds)
      const publishedAtFallback = novel.publishedAt ?? new Date().toISOString()

      setChapters((current) =>
        current.map((item) =>
          publishedSet.has(item.id)
            ? {
                ...item,
                status: 'published' as const,
                visibility: variables.visibility ?? (item.status === 'published' ? item.visibility : novel.visibility),
                publishedAt: item.publishedAt ?? publishedAtFallback,
                revision: item.revision + 1,
                publishedRevision: item.revision + 1,
              }
            : item,
        ),
      )
      setChapterDraft((current) =>
        current && publishedSet.has(current.id)
          ? {
              ...current,
              status: 'published',
              visibility: variables.visibility ?? (current.status === 'published' ? current.visibility : novel.visibility),
              revision: current.revision + 1,
            }
          : current,
      )
      syncStudioPayload((current) =>
        current
          ? {
              ...current,
              chapters: current.chapters.map((item) =>
                publishedSet.has(item.id)
                  ? {
                      ...item,
                      status: 'published' as const,
                      visibility: variables.visibility ?? (item.status === 'published' ? item.visibility : novel.visibility),
                      publishedAt: item.publishedAt ?? publishedAtFallback,
                      revision: item.revision + 1,
                      publishedRevision: item.revision + 1,
                    }
                  : item,
              ),
              draftChapter:
                current.draftChapter && publishedSet.has(current.draftChapter.id)
                  ? null
                  : current.draftChapter,
            }
          : current,
      )
      for (const chapterId of publishedChapterIds) {
        queryClient.setQueryData<Chapter>(['studio-chapter', activeNovelId, chapterId], (current) =>
          current
            ? {
                ...current,
                status: 'published',
                visibility: variables.visibility ?? (current.status === 'published' ? current.visibility : novel.visibility),
                publishedAt: current.publishedAt ?? publishedAtFallback,
                revision: current.revision + 1,
                publishedRevision: current.revision + 1,
              }
            : current,
        )
      }

      syncUpdatedNovelState(
        novel,
        publishedChapterIds.length > 0
          ? `作品已发布，${publishedChapterIds.length} 个章节已同步发布。`
          : '作品已发布。',
      )
      toast.success(
        publishedChapterIds.length > 0
          ? `发布成功，${publishedChapterIds.length} 个章节已同步发布`
          : '发布成功',
      )
      setPublishDialogOpen(false)
      void queryClient.invalidateQueries({ queryKey: ['novel-detail', activeNovelId] })
      // 发布后失效阅读器缓存，确保目录与正文能拉到新发布的章节
      void queryClient.invalidateQueries({ queryKey: ['reader', activeNovelId] })
      void queryClient.invalidateQueries({ queryKey: ['home'] })
    },
    onError: (error: Error, _variables, owner) => {
      if (owner !== workspaceOwnerRef.current) return
      setNovelSaveState('error')
      setNovelMessage(error.message)
      if (!showMissingPublishFieldsFromError(error)) toast.error(error.message)
    },
  })

  const deleteNovelMutation = useMutation({
    mutationFn: async (owner: typeof workspaceOwnerRef.current) => {
      await deleteNovelWorkspace(owner.novelId)
    },
    onSuccess: async (_data, owner) => {
      const deletedNovelId = owner.novelId
      setDeleteNovelTarget(target => target?.owner === owner ? null : target)
      if (typeof window !== 'undefined') {
        const lastNovelId = window.localStorage.getItem(STUDIO_LAST_NOVEL_STORAGE_KEY)
        if (lastNovelId === deletedNovelId) {
          window.localStorage.removeItem(STUDIO_LAST_NOVEL_STORAGE_KEY)
        }
      }

      // 先把已删作品从共享缓存里清掉再导航：/studio 会按 ['community','me'] 挑入口作品，
      // 只做 invalidate 的话首帧拿到的还是旧数据，会把用户直接送回刚删掉的那部作品
      queryClient.setQueryData<UserMePayload>(['community', 'me'], (current) => {
        if (!current) {
          return current
        }

        return {
          ...current,
          authoredNovels: (current.authoredNovels ?? []).filter((item) => item.id !== deletedNovelId),
          drafts: (current.drafts ?? []).filter((item) => item.novelId !== deletedNovelId),
        }
      })
      queryClient.setQueryData<Novel[]>(['studio', 'my-novels'], (current) =>
        Array.isArray(current) ? current.filter((item) => item.id !== deletedNovelId) : current,
      )
      // 这部作品自己的各级缓存已经没有意义，直接丢弃，避开重新渲染旧快照或回头请求 404
      queryClient.removeQueries({ queryKey: ['studio', deletedNovelId] })
      queryClient.removeQueries({ queryKey: ['studio-chapter', deletedNovelId] })
      queryClient.removeQueries({ queryKey: ['novel-detail', deletedNovelId] })
      queryClient.removeQueries({ queryKey: ['reader', deletedNovelId] })

      if (workspaceOwnerRef.current.novelId === deletedNovelId) navigate('/studio', { replace: true })
      toast.success('作品已删除。')
      await queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
      await queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
    },
    onError: (error: Error) => {
      toast.error(error.message)
    },
    onSettled: () => { deletingNovel.current = false },
  })

  useEffect(() => {
    if (!novelDirty || !novelForm || currentNovel?.id !== activeNovelId || saveNovelMutation.isPending) {
      return
    }

    const timeoutId = window.setTimeout(() => {
      saveNovelMutation.mutate({ reason: 'auto' })
    }, 1200)

    return () => {
      window.clearTimeout(timeoutId)
    }
  }, [novelDirty, novelForm, currentNovel?.id, activeNovelId, saveNovelMutation])

  useEffect(() => {
    if (!taskUiUserId || !currentNovel || !novelForm || currentNovel.id !== activeNovelId ||
      saveNovelMutation.isPending || studioQuery.isPlaceholderData || studioQuery.isFetching) return
    const row = myNovelsQuery.data?.find(item => item.id === activeNovelId)
    const next = row && newerBookTitle(currentNovel, novelForm, row, taskUiUserId)
    if (!next) return
    setCurrentNovel(next.novel)
    setNovelForm(next.form)
    const oldCover = currentNovel.displayTitle?.trim() || currentNovel.title
    setCoverForm(form => form?.novelTitle === oldCover ? { ...form, novelTitle: next.cover } : form)
    syncStudioPayload(prior => prior?.novel.id === activeNovelId ? { ...prior, novel: {
      ...prior.novel, title: row.title, displayTitle: row.displayTitle, updatedAt: row.updatedAt,
    } } : prior)
  }, [activeNovelId, currentNovel, myNovelsQuery.data, novelForm, saveNovelMutation.isPending,
    studioQuery.isPlaceholderData, studioQuery.isFetching, syncStudioPayload, taskUiUserId])

  function handleSaveNovel() {
    if (!novelForm || saveNovelMutation.isPending) {
      return
    }

    saveNovelMutation.mutate({ reason: 'manual' })
  }

  function handleRequestNovelStatusAction(nextStatus: EditableNovelStatus) {
    if (!novelForm || saveNovelMutation.isPending || novelForm.status === nextStatus) {
      return
    }
    if (isNovelPublicationTransition(novelForm.status, nextStatus) && !ensureNovelPublishMetadata()) return

    const actionMap: Record<
      EditableNovelStatus,
      { title: string; description: string; confirmLabel: string; tone?: 'default' | 'danger' }
    > = {
      draft: {
        title: '确认将作品状态设置为草稿',
        description: '执行后，这部作品会切回草稿状态，并自动保存当前作品设置。',
        confirmLabel: '确认设置为草稿',
      },
      published: {
        title: '确认立即上架作品',
        description: '执行后，这部作品会以已发布状态对外展示，并自动保存当前作品设置。',
        confirmLabel: '确认上架',
      },
      completed: {
        title: '是否完结？',
        description: '执行后，这部作品会标记为已完结并进入完结榜，同时自动保存当前作品设置。',
        confirmLabel: '确认完结',
      },
      archived: {
        title: '确认立即下架作品',
        description: '执行后，这部作品会切到已下架状态，并自动保存当前作品设置。',
        confirmLabel: '确认下架',
        tone: 'danger',
      },
    }

    const config = actionMap[nextStatus]
    setWorkspaceDialog({
      title: config.title,
      description: config.description,
      confirmLabel: config.confirmLabel,
      cancelLabel: '取消',
      tone: config.tone,
      onConfirm: () => {
        setNovelForm((current) => (current ? { ...current, status: nextStatus } : current))
      },
    })
  }

  function handleRequestNovelVisibilityAction(nextVisibility: NovelFormState['visibility']) {
    if (!novelForm || saveNovelMutation.isPending || novelForm.visibility === nextVisibility) {
      return
    }

    const actionMap: Record<
      NovelFormState['visibility'],
      { title: string; description: string; confirmLabel: string }
    > = {
      private: {
        title: '确认将作品可见范围设置为个人',
        description: '整书仅你可见，关闭公开试读并取消待发布安排。以后重新开放时，还需重新选择公开章节。',
        confirmLabel: '确认设置为个人',
      },
      followers: {
        title: '确认将作品可见范围设置为关注可见',
        description: '关注者可以阅读跟随作品的章节。单独公开的试读章仍可阅读，待发布安排将取消。',
        confirmLabel: '确认设置为关注可见',
      },
      public: {
        title: '确认将作品可见范围设置为公开',
        description: '作品和跟随作品的章节将公开。单独设置的章节保留原范围，待发布安排将取消。',
        confirmLabel: '确认设置为公开',
      },
    }

    const config = actionMap[nextVisibility]
    setWorkspaceDialog({
      title: config.title,
      description: config.description,
      confirmLabel: config.confirmLabel,
      cancelLabel: '取消',
      onConfirm: () => {
        setNovelForm((current) => (current ? { ...current, visibility: nextVisibility } : current))
      },
    })
  }

  function handlePublishNovel() {
    if (!novelForm || publishNovelMutation.isPending) {
      return
    }

    if (!ensureNovelPublishable('发布')) {
      return
    }

    // 打开发布弹窗：支持勾选需要一起发布的章节并选择可见范围（默认跟随作品）
    setPublishDialogOpen(true)
  }

  function showMissingPublishFieldsFromError(error: Error): boolean {
    if (!(error instanceof ApiClientError) || error.code !== NOVEL_PUBLISH_METADATA_REQUIRED) return false
    const missing = (Object.keys(NOVEL_PUBLISH_FIELDS) as NovelPublishField[])
      .filter((field) => Boolean(error.fieldErrors?.[field]))
    if (!missing.length) return false
    setPublishDialogOpen(false)
    setMissingPublishFields(missing)
    return true
  }

  function ensureNovelPublishMetadata(): boolean {
    if (!novelForm) return false
    const missing = getMissingNovelPublishFields({
      coverAssetId: currentNovel?.coverAssetId,
      summary: novelForm.summary,
      tags: parseTagsText(novelForm.tagsText),
    })
    if (!missing.length) return true
    setMissingPublishFields(missing)
    return false
  }

  function ensureNovelPublishable(action: '发布' | '完结') {
    if (!ensureNovelPublishMetadata()) return false

    // 0 章节的作品不允许上架，先引导去写第一章
    if (chapters.length === 0) {
      setWorkspaceDialog({
        title: `还不能${action}这部作品`,
        description: `${action}前需要至少写好一个章节。`,
        confirmLabel: '我知道了',
        onConfirm: () => undefined,
      })
      return false
    }

    return true
  }

  /** 完结 ↔ 继续连载：已完结恢复连载；连载中标记完结；草稿直接发布并完结（均弹确认框） */
  function handleToggleNovelCompletion() {
    if (!novelForm || novelCompletionMutation.isPending || publishNovelMutation.isPending) {
      return
    }

    const displayTitle = novelForm.title.trim() || currentNovel?.title || '当前作品'

    if (novelForm.status === 'completed') {
      setWorkspaceDialog({
        title: '继续连载这部作品？',
        description: `《${displayTitle}》将恢复为连载中，作品页的完结标识会移除，你可以继续写作并发布新章节。`,
        confirmLabel: '继续连载',
        cancelLabel: '取消',
        tone: 'default',
        onConfirm: async () => {
          try {
            await novelCompletionMutation.mutateAsync({ status: 'published' })
          } catch {
            // 失败原因已由 mutation onError 提示
          }
        },
      })
      return
    }

    if (novelForm.status === 'draft') {
      // 草稿完结 = 直接发布并完结：沿用发布前置校验，确认后全量发布再标记完结
      if (!ensureNovelPublishable('完结')) {
        return
      }
      setWorkspaceDialog({
        title: '发布并完结这部作品？',
        description: `《${displayTitle}》的全部章节将一并发布，保留已发布章节的单独设置，作品同时标记为完结；完结后仍可继续连载。`,
        confirmLabel: '发布并完结',
        cancelLabel: '取消',
        tone: 'default',
        onConfirm: async () => {
          try {
            await publishNovelMutation.mutateAsync({ chapterIds: chapters.map((item) => item.id) })
            await novelCompletionMutation.mutateAsync({ status: 'completed' })
          } catch {
            // 失败原因已由 mutation onError 提示
          }
        },
      })
      return
    }

    if (isNovelPublicationTransition(novelForm.status, 'completed') && !ensureNovelPublishMetadata()) return

    setWorkspaceDialog({
      title: '完结这部作品？',
      description: `《${displayTitle}》将标记为完结，作品页会展示完结标识；已发布章节不受影响，随时可以继续连载。`,
      confirmLabel: '标记完结',
      cancelLabel: '取消',
      tone: 'default',
      onConfirm: async () => {
        try {
          await novelCompletionMutation.mutateAsync({ status: 'completed' })
        } catch {
          // 失败原因已由 mutation onError 提示
        }
      },
    })
  }

  function handleRequestDeleteNovel() {
    if (deleteNovelMutation.isPending) {
      return
    }

    if (!novelForm || currentNovel?.id !== activeNovelId) {
      return
    }

    if (currentNovel.status === 'published' || novelForm.status === 'published') {
      // 不把入口置灰：允许点击并用 toast 说清该去哪里下架，比一个不可点的按钮更易理解
      toast.error('已发布作品不能直接删除，请先去「作品设置」将作品下架，之后再执行删除。')
      return
    }

    setDeleteNovelTarget({ owner: workspaceOwnerRef.current, title: novelTitle })
  }

  function promptConfirmPendingChapterReview(actionLabel: string) {
    setWorkspaceDialog({
      title: '请先确认当前正文改动',
      description: `当前章节还有待确认的正文变更，请先选择“接受”或“拒绝”，再继续${actionLabel}。`,
      confirmLabel: '我知道了',
      cancelLabel: '关闭',
      onConfirm: () => undefined,
    })
  }

  const localCopies = useRef<ChapterLocalCopiesHandle>(null)
  const persistChapter = useChapterPersistence({
    activeNovelId, userId: taskUiUserId, scope: taskUiScope, chapterDraft, chapterDirty, chapterDraftStateRef, chapterDirtyStateRef: chapterDirtyRef,
    recoveryPending: Boolean(chapterDraftChoice), onSaveError: toast.error,
    onReviewCopies: id => localCopies.current?.open(id),
    pendingChapterReviewsRef, setPendingChapterReviews,
    getSavedChapter: id => { const saved = queryClient.getQueryData<Chapter>(['studio-chapter', activeNovelId, id]); return saved ? buildChapterDraft(saved) : null },
    onAuthorSaved: (draft, saved, prior) => {
      const existing = pendingChapterReviewsRef.current.find(item => item.chapterId === draft.id || item.chapterId === saved.id)
      const savedDraft = buildChapterDraft(saved)
      const updated = recordAuthorChapterSave(existing, prior, savedDraft)
      if (prior && prior.id === saved.id && prior.content !== saved.content && prior.title === savedDraft.title && prior.summary === savedDraft.summary && prior.status === savedDraft.status && prior.visibility === savedDraft.visibility && prior.orderIndex === savedDraft.orderIndex && (!updated || updated.after.content === saved.content && updated.after.revision === saved.revision)) {
        chapterEditHistory.record(reviewHistoryScope('chapter', saved.id), { content: prior.content, review: existing ?? null, version: String(prior.revision) },
          { content: saved.content, review: updated, version: String(saved.revision) })
        refreshReviewHistory(value => value + 1)
      }
      const reviews = pendingChapterReviewsRef.current.filter(item => item.chapterId !== draft.id && item.chapterId !== saved.id)
      if (updated) reviews.push(updated)
      pendingChapterReviewsRef.current = reviews
      setPendingChapterReviews(reviews)
    },
    syncSavedChapter: chapter => queryClient.setQueryData(['studio-chapter', activeNovelId, chapter.id], chapter),
    selectedChapterIdStateRef, promptConfirmPendingChapterReview, setChapterSaveState, setChapterSaveMessage, setChapters, setSelectedTreeItemId, setSelectedChapterId, setChapterDraft, setChapterDirty, setChapterLastSavedAt, setCurrentNovel, syncStudioPayload,
  })

  resolvedChapterCopy.current = persistChapter.resolveCopy
  const novelTransitionOwner = useMemo(() => ({ novelId: activeNovelId, scope: taskUiScope, userId: taskUiUserId }), [activeNovelId, taskUiScope, taskUiUserId])
  const switchWorkspaceNovel = useWorkspaceNovelTransition({
    owner: novelTransitionOwner, novelId: activeNovelId,
    save: async () => {
      const owner = workspaceOwnerRef.current
      const checkOwner = () => {
        if (workspaceOwnerRef.current !== owner || currentNovelStateRef.current?.id !== owner.novelId || chapterStreamOwnerRef.current.scope !== novelTransitionOwner.scope) throw new Error('作品或任务已经切换，请稍后再试。')
      }
      checkOwner()
      if (pendingReviewBusyRef.current) throw new Error('当前变更正在保存，请稍后再切换作品。')
      await persistChapter.flushForSwitch()
      checkOwner()
      const settingsSave = novelSaveSettledRef.current
      if (settingsSave) {
        const result = await settingsSave
        if (result.error) throw result.error
        checkOwner()
      }
      if (isNovelFormDirty(currentNovelStateRef.current, novelFormStateRef.current)) {
        await saveNovelMutation.mutateAsync({ reason: 'auto' })
        checkOwner()
      }
      await awaitPlanServerSync()
      checkOwner()
      if (pendingReviewBusyRef.current || novelSaveSettledRef.current) throw new Error('当前变更正在保存，请稍后再切换作品。')
      // Awaited saves may have received newer author input. Never discard it to navigate.
      persistChapter.assertSettled()
      if (chapterDirtyRef.current || isNovelFormDirty(currentNovelStateRef.current, novelFormStateRef.current)) throw new Error('保存期间收到新输入，请稍后再切换作品。')
      flushPendingReviews(pendingChapterReviewsRef.current)
      // Keep outgoing task selection intact; the existing novel-change hydration
      // clears editor state and restores the destination's own task/UI snapshots.
    },
    navigate: (nextNovelId, sessionId) => navigate(`/studio/novel/${nextNovelId}${sessionId ? `?session=${encodeURIComponent(sessionId)}` : ''}`),
    onError: error => {
      const message = error instanceof Error ? error.message : '保存失败，尚未切换作品。'
      setChapterSaveState('error')
      setChapterSaveMessage(message)
      toast.error(message)
    },
  })

  async function beforeVolumeChange(): Promise<boolean> {
    const owner = workspaceOwnerRef.current
    if (owner.novelId !== activeNovelId || currentNovelStateRef.current?.id !== activeNovelId) return false
    if (pendingChapterReviewsRef.current.length) {
      toast.error('请先处理待审章节，再修改卷设置。')
      return false
    }
    if (chapterSaveState === 'saving' || novelSaveState === 'saving') {
      toast.error('当前修改正在保存，请保存完成后重试。')
      return false
    }
    if (chapterDirtyRef.current) {
      await persistChapter('manual')
      if (workspaceOwnerRef.current === owner) toast.error('已尝试保存章节，请确认保存成功后再次操作。')
      return false
    }
    if (novelDirty) {
      try { await saveNovelMutation.mutateAsync({ reason: 'manual' }) } catch { return false }
      if (workspaceOwnerRef.current === owner) toast.error('已保存作品设置，请再次操作以核对最新内容。')
      return false
    }
    return workspaceOwnerRef.current === owner
  }

  function handleOpenVolumeSettings(volumeId: string) {
    const owner = workspaceOwnerRef.current
    if (owner.novelId !== activeNovelId || currentNovelStateRef.current?.id !== activeNovelId) return
    setVolumeSettings({ novelId: activeNovelId, volumeId, epoch: owner.epoch })
  }

  async function refreshAfterVolumeChange() {
    const owner = workspaceOwnerRef.current
    await refreshWorkspaceAfterAgentWrite(true)
    if (workspaceOwnerRef.current !== owner) return
    const chapterId = selectedChapterIdStateRef.current
    if (!chapterId || chapterDirtyRef.current || pendingChapterReviewsRef.current.length) return
    const chapter = await getChapterContent(activeNovelId, chapterId)
    if (workspaceOwnerRef.current !== owner || selectedChapterIdStateRef.current !== chapterId || chapterDirtyRef.current || pendingChapterReviewsRef.current.length) return
    // Structure edits increment chapter revisions. Refresh the saved baseline
    // before another automatic save can send the previous revision/order.
    const draft = buildChapterDraft(chapter)
    chapterDraftStateRef.current = draft
    setChapterDraft(draft)
    queryClient.setQueryData(['studio-chapter', activeNovelId, chapterId], chapter)
  }

  const coverScope = JSON.stringify([taskUiUserId, activeNovelId, taskUiScope, agentSessionId])
  const [coverWriter, setCoverWriter] = useState<{ scope: string; selection?: AgentModelSelection }>()
  const handleCoverModelSelection = useCallback((selection: AgentModelSelection | undefined) => {
    setCoverWriter({ scope: coverScope, selection })
  }, [coverScope])
  const { recoveryLabel, recovery, recoveringImage, coverPromptMutation, coverImageMutation, coverUploadMutation, coverSelectMutation } = useCoverActions({
    modelSelection: coverWriter?.scope === coverScope ? coverWriter.selection : undefined,
    activeNovelId, currentNovel, coverForm, isActiveNovel: ((owner) => (novelId) => workspaceOwnerRef.current === owner && owner.novelId === novelId)(workspaceOwnerRef.current),
    setCoverForm, setCoverMessage, setCoverAssets, setSelectedCoverId, setCurrentNovel, syncStudioPayload,
  })

  function handleOpenCoverCropDialog(file: File) {
    if (currentNovel?.id === activeNovelId && !coverUploadMutation.isPending) {
      setPendingCoverUpload({ novelId: activeNovelId, file })
    }
  }

  function handleDownloadCoverAsset(asset: Pick<CoverAsset, 'imageUrl' | 'createdAt'>) {
    const baseTitle = (currentNovel?.title ?? '作品').replace(/[\\/:*?"<>|]+/g, '').trim() || '作品'
    const suffix = asset.createdAt ? new Date(asset.createdAt).toISOString().slice(0, 10) : 'cover'
    void downloadCoverAssetImage(asset.imageUrl, `${baseTitle}-封面-${suffix}.jpg`)
      .then(() => {
        if (isMobileClientPlatform()) toast.info('若下载未开始，可放大封面并长按保存。')
      }, () => toast.error(isMobileClientPlatform() ? '下载未能启动，可放大封面并长按保存。' : coverDownloadError))
  }

  function handleSelectChapter(nextChapterId: string, options?: { openSettings?: boolean; showInWork?: boolean; reviewEvidence?: string }) {
    const openSettings = options?.openSettings ?? false
    const selectChapter = () => {
      browse(agentRunId)
      setReviewEvidence(options?.reviewEvidence && taskUiScope ? { chapterId: nextChapterId, scope: taskUiScope, text: options.reviewEvidence } : undefined)
      setSelectedTreeItemId(`chapter:${nextChapterId}`)
      setEditorChapterSettingsOpen(openSettings)
      setMobileView('editor')
      if (options?.showInWork) {
        openWorkDocument(taskUiScope)
        setWorkViewer('chapter')
      }
    }

    if (nextChapterId === selectedChapterId) {
      selectChapter()

      // 同章点击不再用缓存覆盖草稿，避免丢掉未保存输入：有改动先落盘，干净时才同步缓存。
      if (chapterDirtyRef.current) {
        void persistChapter('auto')
        return
      }

      const cachedChapter = queryClient.getQueryData<Chapter>(['studio-chapter', activeNovelId, nextChapterId])
      if (cachedChapter) {
        const incoming = buildChapterDraft(cachedChapter)
        if (!canApplyChapterSnapshot(chapterDraftStateRef.current, incoming, chapterDirtyRef.current)) return
        chapterDraftStateRef.current = incoming
        setChapterDraft(incoming)
        setChapterDirty(false)
        setChapterSaveState('saved')
        setChapterLastSavedAt(cachedChapter.updatedAt)
        setChapterSaveMessage(`已同步到 ${formatDateTime(cachedChapter.updatedAt)}`)
      }
      return
    }

    void prepareChapter(nextChapterId)
    // Pending reviews retain their chapter-local recovery copy without deciding the review.
    if (chapterDirtyRef.current) void persistChapter('auto')
    selectChapter()
    setSelectedChapterId(nextChapterId)
    setChapterDraft(null)
    setChapterSaveState('idle')
    setChapterSaveMessage('正在打开章节...')
  }

  async function handleCreateLocalChapter(targetVolumeId?: string) {
    if (createChapterLockRef.current) {
      return
    }

    createChapterLockRef.current = true
    setChapterSaveState('saving')
    setChapterSaveMessage('正在创建新章节...')

    try {
      const targetVolume = targetVolumeId
        ? volumes.find(volume => volume.id === targetVolumeId)
        : volumes.find((volume) => volume.id === activeChapterListItem?.volumeId) ?? volumes.at(-1)
      if (!targetVolume) throw new Error('请先新建一卷，再创建章节。')
      const nextOrderInVolume = chapters.filter((chapter) => chapter.volumeId === targetVolume.id).length + 1
      const savedChapter = await createChapterDraft(activeNovelId, buildLocalChapterCreateInput(targetVolume.id, nextOrderInVolume))

      queryClient.setQueryData<Chapter>(['studio-chapter', activeNovelId, savedChapter.id], savedChapter)
      setChapters((current) => upsertChapterItem(current, toChapterListItem(savedChapter)))
      setVolumes((current) => current.map((volume) => volume.id === targetVolume.id
        ? { ...volume, chapterCount: volume.chapterCount + 1 }
        : volume))
      setSelectedChapterId(savedChapter.id)
      setSelectedTreeItemId(`chapter:${savedChapter.id}`)
      setChapterDraft(buildChapterDraft(savedChapter))
      setChapterDirty(false)
      setChapterSaveState('saved')
      setChapterSaveMessage(`已自动保存于 ${formatDateTime(savedChapter.updatedAt)}`)
      setChapterLastSavedAt(savedChapter.updatedAt)
      setMobileView('editor')
      setEditorChapterSettingsOpen(false)

      setCurrentNovel((current) =>
        current
          ? {
              ...current,
              chapterCount: current.chapterCount + 1,
              updatedAt: savedChapter.updatedAt,
            }
          : current,
      )

      syncStudioPayload((current) => {
        if (!current) {
          return current
        }

        return {
          ...current,
          novel: {
            ...current.novel,
            chapterCount: current.novel.chapterCount + 1,
            updatedAt: savedChapter.updatedAt,
          },
          draftChapter: savedChapter.status === 'draft' ? savedChapter : current.draftChapter,
          chapters: upsertChapterItem(current.chapters, toChapterListItem(savedChapter)),
          volumes: current.volumes.map((volume) => volume.id === targetVolume.id
            ? { ...volume, chapterCount: volume.chapterCount + 1 }
            : volume),
        }
      })
    } catch (error) {
      setChapterSaveState('error')
      setChapterSaveMessage(error instanceof Error ? error.message : '新章节创建失败，请稍后重试。')
    } finally {
      window.setTimeout(() => {
        createChapterLockRef.current = false
      }, 300)
    }
  }

  function handleRequestCreateChapter() {
    setWorkspaceDialog({
      title: '确认新建章节',
      description: '将会创建一个新的章节草稿。确定现在新建章节吗？',
      confirmLabel: '确认新建',
      cancelLabel: '取消',
      tone: 'default',
      onConfirm: async () => {
        await handleCreateLocalChapter()
      },
    })
  }

  function handleRequestCreateChapterInVolume(volumeId: string) {
    const target = volumes.find(volume => volume.id === volumeId)
    if (!target) return
    const owner = workspaceOwnerRef.current
    setWorkspaceDialog({
      title: '确认新建章节',
      description: `将在「${target.title}」末尾新建章节草稿。`,
      confirmLabel: '确认新建', cancelLabel: '取消', tone: 'default',
      onConfirm: async () => {
        if (workspaceOwnerRef.current === owner) await handleCreateLocalChapter(volumeId)
      },
    })
  }

  const storageWarningKey = useRef<string>()
  function handleChapterDraftChange(next: ChapterDraftState) {
    const key = workPanelReady ? chapterRecoveryKey(taskUiUserId, activeNovelId, next.id) : undefined
    if (key) {
      if (storeChapterEdits(key, next)) storageWarningKey.current = undefined
      else if (storageWarningKey.current !== key) {
        storageWarningKey.current = key
        toast.error('本地存储不可用。请复制未同步正文，或保持页面打开，联网后保存。')
      }
    }
    // An outgoing editor can flush after its target changed. Its recovery copy belongs
    // to that chapter, but it cannot replace the newly selected chapter's draft.
    if (chapterStreamOwnerRef.current !== chapterStreamOwner || selectedChapterIdStateRef.current !== next.id) return
    chapterDraftStateRef.current = next
    chapterDirtyRef.current = true
    setChapterDraft(next)
    setChapterDirty(true)
  }

  function handleEditorStatusChange(nextStatus: Chapter['status']) {
    if (!chapterDraft) {
      return
    }

    handleChapterDraftChange({ ...chapterDraft, status: nextStatus })
  }

  function handleRequestChapterStatusAction(nextStatus: Chapter['status']) {
    if (!chapterDraft || chapterDraft.status === nextStatus) {
      return
    }

    const actionMap: Record<
      Chapter['status'],
      { title: string; description: string; confirmLabel: string; tone?: 'default' | 'danger' }
    > = {
      draft: {
        title: '确认将状态设置为草稿',
        description: '执行后，这一章会切回草稿状态。',
        confirmLabel: '确认设置为草稿',
      },
      published: {
        title: '确认立即上架',
        description: '执行后，这一章会立刻切到上架状态。',
        confirmLabel: '确认上架',
      },
      scheduled: {
        title: '确认将状态设置为定时',
        description: '执行后，这一章会切到定时发布状态。',
        confirmLabel: '确认设置为定时',
      },
      archived: {
        title: '确认立即下架',
        description: '执行后，这一章会立刻从上架状态切到下架状态。',
        confirmLabel: '确认下架',
        tone: 'danger',
      },
    }

    const config = actionMap[nextStatus]
    setWorkspaceDialog({
      title: config.title,
      description: config.description,
      confirmLabel: config.confirmLabel,
      cancelLabel: '取消',
      tone: config.tone,
      onConfirm: () => {
        handleEditorStatusChange(nextStatus)
      },
    })
  }

  function handleRequestChapterVisibilityAction(nextVisibility: Chapter['visibility']) {
    if (!chapterDraft || chapterDraft.visibility === nextVisibility) {
      return
    }

    const actionMap: Record<
      Chapter['visibility'],
      { title: string; description: string; confirmLabel: string }
    > = {
      private: {
        title: '确认将可见范围设置为个人',
        description: '执行后，这一章只对你自己可见。',
        confirmLabel: '确认设置为个人',
      },
      followers: {
        title: '确认将可见范围设置为关注可见',
        description: '执行后，这一章只对关注你的用户可见。',
        confirmLabel: '确认设置为关注可见',
      },
      public: {
        title: '确认将可见范围设置为公开',
        description: '整书仅自己可见时，本章也仅自己可见。否则，所有读者都可以阅读本章。',
        confirmLabel: '确认设置为公开',
      },
    }

    const config = actionMap[nextVisibility]
    setWorkspaceDialog({
      title: config.title,
      description: config.description,
      confirmLabel: config.confirmLabel,
      cancelLabel: '取消',
      onConfirm: () => {
        handleChapterDraftChange({ ...chapterDraft, visibility: nextVisibility })
      },
    })
  }

  // Called before opening the prompt and again at dispatch. Dialog callbacks
  // capture the proposed target, never the go-ahead to remove its newer state.
  function canDeleteChapter(target: Pick<ChapterDraftState, 'id' | 'revision' | 'status'>, rollback?: ChapterPendingReview) {
    const current = chaptersStateRef.current.find(item => item.id === target.id)
    const active = chapterDraftStateRef.current
    if (!taskUiUserId || useShellStore.getState().sessionUser?.id !== taskUiUserId
      || chapterStreamOwnerRef.current !== chapterStreamOwner || workspaceOwnerRef.current !== documentOwner
      || currentNovelStateRef.current?.id !== activeNovelId) return false
    if ((!current && !(active?.localOnly && active.id === target.id)) || (current && (current.novelId !== activeNovelId
      || current.revision !== target.revision || current.status === 'published')) || target.status === 'published'
      || (active?.id === target.id && (active.revision !== target.revision || active.status === 'published'))) {
      toast.error('章节状态已变化或已发布，请重新核对。')
      return false
    }
    const key = chapterRecoveryKey(taskUiUserId, activeNovelId, target.id)
    const state = persistChapter.chapterState(target.id)
    if (state.saving || hasChapterBuffer(key)) {
      toast.error('章节还有正在输入或保存的内容，请稍后重试。')
      return false
    }
    if (state.choosing) {
      handleSelectChapter(target.id, { showInWork: true })
      return false
    }
    if (state.failed || state.dirty || novelChapterCopies(taskUiUserId, activeNovelId, target.id).some(item => !item.kept)) {
      localCopies.current?.open(target.id)
      toast.error('请先核对这章的本机草稿。')
      return false
    }
    if (pendingChapterReviewsRef.current.some(item => item.chapterId === target.id && item.id !== rollback?.id)) {
      promptConfirmPendingChapterReview('删除章节')
      return false
    }
    return !rollback || (rollback.chapterId === target.id && isCurrentChapterReview(rollback))
  }

  async function handleDeleteChapter() {
    if (!chapterDraft || selectedChapterIdStateRef.current !== chapterDraft.id || !canDeleteChapter(chapterDraft)) return

    const deletingChapter = chapterDraft
    const currentIndex = chapters.findIndex((chapter) => chapter.id === deletingChapter.id)
    const remainingChapters = removeChapterAndCompact(chapters, deletingChapter.id)
    const fallbackChapter =
      remainingChapters[Math.min(currentIndex, remainingChapters.length - 1)] ??
      remainingChapters[remainingChapters.length - 1] ??
      null

    if (!deletingChapter.localOnly) {
      await deleteChapterDraft(activeNovelId, deletingChapter.id, deletingChapter.revision)
      if (!canDeleteChapter(deletingChapter)) return
    }

    setChapters((current) => removeChapterAndCompact(current, deletingChapter.id))
    if (selectedChapterIdStateRef.current === deletingChapter.id) {
      setSelectedChapterId(fallbackChapter?.id ?? null)
      setEditorChapterSettingsOpen(false)
      setChapterDraft(null)
      setChapterDirty(false)
      setChapterLastSavedAt(null)
      setChapterSaveState('idle')
      setChapterSaveMessage(fallbackChapter ? '正在打开章节...' : '章节已删除。')
    }

    if (!deletingChapter.localOnly) {
      queryClient.removeQueries({
        queryKey: ['studio-chapter', activeNovelId, deletingChapter.id],
      })
      void queryClient.invalidateQueries({ queryKey: ['studio-chapter', activeNovelId] })
      setCurrentNovel((current) =>
        current
          ? {
              ...current,
              chapterCount: Math.max(0, current.chapterCount - 1),
              wordCount: Math.max(0, current.wordCount - deletingChapter.content.length),
            }
          : current,
      )
      syncStudioPayload((current) =>
        current
          ? {
              ...current,
              novel: {
                ...current.novel,
                chapterCount: Math.max(0, current.novel.chapterCount - 1),
                wordCount: Math.max(0, current.novel.wordCount - deletingChapter.content.length),
              },
              draftChapter:
                current.draftChapter?.id === deletingChapter.id ? null : current.draftChapter,
              chapters: removeChapterAndCompact(current.chapters, deletingChapter.id),
            }
          : current,
      )
    }
  }

  function syncLocalRollbackSnapshot(snapshot?: AgentLocalRollbackSnapshot | null) {
    if (!snapshot) {
      return
    }

    if (snapshot.kind === 'restore_chapter') {
      const restoredDraft: ChapterDraftState = {
        id: snapshot.chapter.id,
        title: snapshot.chapter.title,
        summary: snapshot.chapter.summary,
        content: snapshot.chapter.content,
        status: snapshot.chapter.status,
        visibility: snapshot.chapter.visibility,
        orderIndex:
          chapters.find((chapter) => chapter.id === snapshot.chapter.id)?.orderIndex ??
          chapterDraft?.orderIndex ??
          1,
        revision:
          chapters.find((chapter) => chapter.id === snapshot.chapter.id)?.revision ??
          chapterDraft?.revision ??
          1,
        localOnly: false,
      }

      setSelectedChapterId(snapshot.selectedChapterId ?? snapshot.chapter.id)
      setChapterDraft(restoredDraft)
      setChapterDirty(false)
      setChapterSaveState('saved')
      setChapterLastSavedAt(snapshot.chapter.updatedAt)
      setChapterSaveMessage('已回退到本轮对话开始前的正文状态。')
      setChapters((current) =>
        current.map((chapter) =>
          chapter.id === snapshot.chapter.id
            ? {
                ...chapter,
                title: snapshot.chapter.title,
                summary: snapshot.chapter.summary || null,
                wordCount: snapshot.chapter.wordCount,
                status: snapshot.chapter.status,
                visibility: snapshot.chapter.visibility,
              }
            : chapter,
        ),
      )
      queryClient.setQueryData<Chapter>(['studio-chapter', activeNovelId, snapshot.chapter.id], (current) =>
        current
          ? {
              ...current,
              title: snapshot.chapter.title,
              summary: snapshot.chapter.summary || null,
              content: snapshot.chapter.content,
              wordCount: snapshot.chapter.wordCount,
              status: snapshot.chapter.status,
              visibility: snapshot.chapter.visibility,
              updatedAt: snapshot.chapter.updatedAt ?? current.updatedAt,
            }
          : current,
      )
      return
    }

    const previousChapter = snapshot.previousChapter
    const restoredPreviousDraft = previousChapter
      ? {
          id: previousChapter.id,
          title: previousChapter.title,
          summary: previousChapter.summary,
          content: previousChapter.content,
          status: previousChapter.status,
          visibility: previousChapter.visibility,
          orderIndex:
            chapters.find((chapter) => chapter.id === previousChapter.id)?.orderIndex ??
            chapterDraft?.orderIndex ??
            1,
          revision:
            chapters.find((chapter) => chapter.id === previousChapter.id)?.revision ??
            chapterDraft?.revision ??
            1,
          localOnly: false,
        }
      : null

    setChapters((current) => removeChapterAndCompact(current, snapshot.chapter.id))
    queryClient.removeQueries({
      queryKey: ['studio-chapter', activeNovelId, snapshot.chapter.id],
      exact: true,
    })
    void queryClient.invalidateQueries({ queryKey: ['studio-chapter', activeNovelId] })
    setCurrentNovel((current) =>
      current
        ? {
            ...current,
            chapterCount: Math.max(0, current.chapterCount - 1),
            wordCount: Math.max(0, current.wordCount - snapshot.chapter.wordCount),
          }
        : current,
    )
    syncStudioPayload((current) =>
      current
        ? {
            ...current,
            novel: {
              ...current.novel,
              chapterCount: Math.max(0, current.novel.chapterCount - 1),
              wordCount: Math.max(0, current.novel.wordCount - snapshot.chapter.wordCount),
            },
            draftChapter:
              current.draftChapter?.id === snapshot.chapter.id
                ? previousChapter
                  ? {
                      ...current.draftChapter,
                      id: previousChapter.id,
                      title: previousChapter.title,
                      summary: previousChapter.summary || null,
                      content: previousChapter.content,
                      wordCount: previousChapter.wordCount,
                      status: previousChapter.status,
                      visibility: previousChapter.visibility,
                    }
                  : null
                : current.draftChapter,
            chapters: removeChapterAndCompact(current.chapters, snapshot.chapter.id),
          }
        : current,
    )

    if (selectedChapterIdStateRef.current === snapshot.chapter.id) {
      setSelectedChapterId(snapshot.previousSelectedChapterId)
      setChapterDraft(restoredPreviousDraft)
      setChapterDirty(false)
      setChapterSaveState('saved')
      setChapterLastSavedAt(previousChapter?.updatedAt ?? null)
      setChapterSaveMessage(previousChapter ? '已回退到本轮对话开始前的章节状态。' : '已回退并移除本轮新建章节。')
    }
  }

  function acknowledgeAcceptedReviewDraft(review: ChapterPendingReview) {
    const recoveryKey = chapterRecoveryKey(taskUiUserId, activeNovelId, review.chapterId)
    const owner = workspaceOwnerRef.current
    const original = review.rollbackSnapshot.kind === 'restore_chapter' ? review.rollbackSnapshot.chapter : null
    if (recoveryKey && original) {
      const accepted = { title: review.after.title, summary: review.after.summary, content: review.after.content, revision: review.after.revision }
      const protectSlot = chapterDraftStateRef.current?.id === review.chapterId && chapterDirtyRef.current ? currentChapterCopy(recoveryKey)?.slot : undefined
      void getChapterContent(activeNovelId, review.chapterId).then(chapter => {
        if (workspaceOwnerRef.current !== owner || chapter.id !== review.chapterId || chapter.novelId !== activeNovelId) return
        if (hasChapterBuffer(recoveryKey) || (chapterDraftStateRef.current?.id === review.chapterId && chapterDirtyRef.current)) return
        // The review's displayed before may have an inferred revision. Keep
        // matching old copies archived, never delete them, only after the
        // authoritative server confirms the accepted revision and text.
        acknowledgeAcceptedChapterBase(recoveryKey, { title: original.title, summary: original.summary ?? '', content: original.content },
          accepted, buildChapterDraft(chapter), protectSlot)
        bumpChapterRecoveryVersion(version => version + 1)
      }).catch(() => { /* Acceptance is already recorded; retain all recovery files if readback fails. */ })
    }
  }

  function handleKeepPendingChapterReview(review: ChapterPendingReview) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) {
      return
    }

    setPendingChapterReviewBusy(true)
    try {
      markChapterReviewAccepted(review)
      acknowledgeAcceptedReviewDraft(review)
      setPendingChapterReviews((current) => current.filter((item) => item.id !== review.id))
      // 本章定夺完毕：若还有其它章待审，在当前章底部给出「下一个文件」流转入口
      setReviewHandoffChapterId(review.chapterId)
      setChapterSaveState('saved')
      setChapterSaveMessage('已保留本次正文变更。')

      if (review.artifactId) {
        updateAgentArtifact(review.artifactId, (current) => ({
          ...current,
          pendingChapterReview: null,
        }))
      }
    } finally {
      setPendingChapterReviewBusy(false)
    }
  }

  function markChapterReviewAccepted(review: ChapterPendingReview) {
    if (review.agentReceipts?.length) useAgentStore.getState().markWorkspaceActivitiesAccepted({ chapterId: review.chapterId, receipts: review.agentReceipts })
    else if (review.runId && review.agentReceipts === undefined) useAgentStore.getState().markWorkspaceActivitiesAccepted({ chapterId: review.chapterId, runId: review.runId, reviewAfter: review.after.content })
  }

  async function handleRevertPendingChapterReview(review: ChapterPendingReview) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) return
    const keepsCreatedChapter = review.rollbackSnapshot.kind === 'remove_created_chapter' && review.before !== null
    const keepsAcceptedText = keepsCreatedChapter || (review.rollbackSnapshot.kind === 'restore_chapter' && review.before?.content !== review.rollbackSnapshot.chapter.content)

    const owner = workspaceOwnerRef.current
    const stillCurrent = () => workspaceOwnerRef.current === owner && isCurrentChapterReview(review)
    setPendingChapterReviewBusy(true)
    try {
      if (review.rollbackSnapshot.kind === 'restore_chapter' || keepsCreatedChapter) {
        const restored = review.rollbackSnapshot.kind === 'restore_chapter' ? review.rollbackSnapshot.chapter : (review.before ?? review.after)
        const restoredChapter = await updateChapterDraft(activeNovelId, restored.id, {
          title: restored.title,
          summary: restored.summary.trim() || undefined,
          content: review.before?.content ?? restored.content,
          status: restored.status,
          visibility: restored.visibility,
          expectedRevision: review.after.revision,
        })

        if (!stillCurrent()) return
        syncSavedChapterState(restoredChapter, {
          message: '已撤销本次正文变更。',
          wordCountDelta: restoredChapter.wordCount - review.after.content.length,
        })
      } else {
        if (!canDeleteChapter(review.after, review)) return
        await deleteChapterDraft(activeNovelId, review.after.id, review.after.revision)
        if (!stillCurrent() || !canDeleteChapter(review.after, review)) return
        syncLocalRollbackSnapshot(review.rollbackSnapshot)
      }

      setPendingChapterReviews((current) => current.filter((item) => item.id !== review.id))
      if (review.rollbackSnapshot.kind === 'restore_chapter' || keepsCreatedChapter) {
        // 整章撤销后同样给出流转入口（删除新建章的分支会切章，由切章 effect 清空）
        setReviewHandoffChapterId(review.chapterId)
      }
      if (review.artifactId) {
        updateAgentArtifact(review.artifactId, (current) => ({
          ...current,
          pendingChapterReview: null,
          ...(keepsAcceptedText ? {} : { replacedChapterContent: false, appendedToChapter: false }),
        }))
      }
    } catch (error) {
      if (!stillCurrent()) return
      setChapterSaveState('error')
      setChapterSaveMessage(error instanceof Error ? error.message : '撤销本次正文变更失败，请稍后重试。')
    } finally {
      if (workspaceOwnerRef.current === owner) setPendingChapterReviewBusy(false)
    }
  }

  function isCurrentChapterReview(review: ChapterPendingReview) {
    const current = pendingChapterReviewsRef.current.find(item => item.id === review.id)
    const sameDraft = (a: ChapterDraftState | null, b: ChapterDraftState | null) => a === b || Boolean(a && b &&
      a.id === b.id && a.revision === b.revision && a.content === b.content && a.title === b.title && a.summary === b.summary &&
      a.status === b.status && a.visibility === b.visibility && a.orderIndex === b.orderIndex && a.localOnly === b.localOnly)
    return Boolean(current && current.chapterId === review.chapterId && sameDraft(current.before, review.before) && sameDraft(current.after, review.after) &&
      current.lastAppliedEvent?.runId === review.lastAppliedEvent?.runId && current.lastAppliedEvent?.seq === review.lastAppliedEvent?.seq && current.alignment === review.alignment)
  }

  function resolveChapterReviewUnit(review: ChapterPendingReview, unit: number, decision: 'accept' | 'reject', paragraph: boolean) {
    const before = review.before?.content ?? '', after = review.after.content
    if (paragraph) return resolveAlignedReview(reviewAlignment(before, after, review.alignment, !review.runId), unit, decision)
    const resolved = resolveReviewHunk(before, after, unit, decision)
    return { ...resolved, alignment: reviewAlignment(resolved.before, resolved.after, undefined, !review.runId) }
  }

  // Agent 面板✕图标的拒绝入口：先弹自定义确认框，确认后才真正撤销
  function handleRequestRejectPendingChapterReview(review: ChapterPendingReview) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) return
    if (review.rollbackSnapshot.kind === 'remove_created_chapter' && review.before === null && !canDeleteChapter(review.after, review)) return

    const chapterTitle = review.after.title.trim() || '当前章节'
    setWorkspaceDialog({
      title: '拒绝全部待审正文修改？',
      description:
        review.rollbackSnapshot.kind === 'remove_created_chapter' && review.before === null
          ? `将删除本轮新建的《${chapterTitle}》并回到写入前的状态，删除后不可恢复。`
          : `《${chapterTitle}》将撤回仍待审的正文修改，已采纳的内容不会被撤回。`,
      confirmLabel: '全部拒绝',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: () => handleRevertPendingChapterReview(review),
    })
  }

  // 块级采纳（片段右下角✓）：把该变更块写进审查基线；全部块定夺完毕即视为整章保留
  function handleAcceptReviewHunk(review: ChapterPendingReview, hunkIndex: number, paragraph = false) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) {
      return
    }

    const resolved = resolveChapterReviewUnit(review, hunkIndex, 'accept', paragraph)
    if (!resolved) return
    if (buildReviewDiff(resolved.before, review.after.content).hunkCount === 0) {
      handleKeepPendingChapterReview(review)
      return
    }

    setPendingChapterReviews((current) =>
      current.map((item) =>
        item.id === review.id
          ? { ...item, before: { ...(item.before ?? item.after), content: resolved.before }, alignment: resolved.alignment }
          : item,
      ),
    )
  }

  // 块级撤回：把该变更块从章节结果中还原并落库；全部块定夺完毕即结束审查
  async function handleRejectReviewHunk(review: ChapterPendingReview, hunkIndex: number, paragraph = false) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) {
      return
    }

    const resolved = resolveChapterReviewUnit(review, hunkIndex, 'reject', paragraph)
    if (!resolved) return
    // Delete the new chapter only when no paragraph was accepted and this
    // decision removes all of the pending content.
    if (review.rollbackSnapshot.kind === 'remove_created_chapter' && review.before === null && !resolved.after) {
      await handleRevertPendingChapterReview(review)
      return
    }

    await applyChapterReviewResolution(review, resolved, false)
  }

  async function handleEditChapterReviewLine(review: ChapterPendingReview, line: number, expected: string, replacement: string) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) return false
    const edit = reviewLineEdit(review.after.content, line, expected, replacement)
    return edit ? handleEditChapterReviewRange(review, review.after.content, edit.content, edit.exact) : false
  }

  async function handleEditChapterReviewRange(review: ChapterPendingReview, expected: string, content: string, exact?: ReviewEditSpan) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review) || review.after.content !== expected) return false
    const resolved = authorReviewEdit(review.before?.content ?? '', expected, content, review.alignment, !review.runId, exact)
    return resolved ? applyChapterReviewResolution(review, resolved, true) : false
  }

  async function applyChapterReviewResolution(review: ChapterPendingReview, resolved: { before: string; after: string; alignment: ReviewAlignment }, authorEdit: boolean) {
    if (resolved.after === review.after.content) return true
    const owner = workspaceOwnerRef.current
    const stillCurrent = () => workspaceOwnerRef.current === owner && isCurrentChapterReview(review)
    setPendingChapterReviewBusy(true)
    try {
      const savedChapter = await updateChapterDraft(activeNovelId, review.after.id, {
        title: review.after.title,
        summary: review.after.summary.trim() || undefined,
        content: resolved.after,
        status: review.after.status,
        visibility: review.after.visibility,
        expectedRevision: review.after.revision,
      })

      if (!stillCurrent()) return false
      syncSavedChapterState(savedChapter, {
        message: authorEdit ? '已保存作者修改。' : '已撤回该处变更。',
        wordCountDelta: savedChapter.wordCount - review.after.content.length,
      })

      const nextReview: ChapterPendingReview | null = buildReviewDiff(resolved.before, resolved.after).hunkCount === 0 ? null : {
        ...review,
        before: authorEdit ? { ...(review.before ?? review.after), content: resolved.before } : review.before,
        alignment: resolved.alignment,
        after: { ...review.after, content: resolved.after, revision: savedChapter.revision },
      }
      if (!nextReview) {
        setPendingChapterReviews((current) => current.filter((item) => item.id !== review.id))
        // 逐块撤回至全部定夺完毕：同样给出「下一个文件」流转入口
        setReviewHandoffChapterId(review.chapterId)
        if (review.artifactId) {
          updateAgentArtifact(review.artifactId, (current) => ({
            ...current,
            pendingChapterReview: null,
          }))
        }
      } else {
        setPendingChapterReviews((current) => current.map(item => item.id === review.id ? nextReview : item))
      }
      if (authorEdit && savedChapter.content === resolved.after) {
        chapterEditHistory.record(reviewHistoryScope('chapter', review.chapterId),
          { content: review.after.content, review, version: String(review.after.revision) },
          { content: resolved.after, review: nextReview, version: String(savedChapter.revision) })
        refreshReviewHistory(value => value + 1)
      }
      return true
    } catch (error) {
      if (!stillCurrent()) return false
      setChapterSaveState('error')
      setChapterSaveMessage(error instanceof Error ? error.message : (authorEdit ? '保存作者修改失败，请稍后重试。' : '撤回该处变更失败，请稍后重试。'))
      return false
    } finally {
      if (workspaceOwnerRef.current === owner) setPendingChapterReviewBusy(false)
    }
  }

  // 块级✕撤回入口：自定义弹窗确认后才真正回滚该处片段
  function handleRequestRejectReviewHunk(review: ChapterPendingReview, hunkIndex: number, paragraph = false) {
    if (pendingChapterReviewBusy || !isCurrentChapterReview(review)) {
      return
    }

    const resolution = resolveChapterReviewUnit(review, hunkIndex, 'reject', paragraph)
    if (!resolution) return
    const deletesChapter = review.rollbackSnapshot.kind === 'remove_created_chapter' && review.before === null && !resolution.after
    if (deletesChapter && !paragraph) { handleRequestRejectPendingChapterReview(review); return }

    setWorkspaceDialog({
      title: paragraph ? '拒绝这一段修改？' : '撤回这一处变更？',
      description: paragraph ? (deletesChapter ? '这是本次新建章节最后一段待审内容，拒绝后将移除该章节。' : '仅撤回该段修改，其他待审内容及已采纳的内容不会受到影响。') : '此处正文将恢复为 AI 写入前的内容，撤回后不可恢复。',
      confirmLabel: paragraph ? '拒绝' : '撤回',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: () => handleRejectReviewHunk(review, hunkIndex, paragraph),
    })
  }

  // 计划审查条（plan/14 方案F）：✓保留仅清审查态；✕撤销把云端计划回写到本次修订前
  // Undo/redo restores only a confirmed author edit and its exact pending
  // comparison state. Never reinterpret a later Agent receipt as that edit.
  async function restoreChapterAuthorEdit(id: string, direction: ReviewEditDirection) {
    const scope = reviewHistoryScope('chapter', id)
    const draft = chapterDraftStateRef.current
    if (pendingReviewBusyRef.current || !draft || draft.id !== id || selectedChapterIdStateRef.current !== id || bufferedEditor.current()) return false
    const review = pendingChapterReviewsRef.current.find(item => item.chapterId === id) ?? null
    const current = { content: draft.content, version: String(draft.revision), review }
    const request = chapterEditHistory.begin(scope, current, direction)
    if (!request) return false
    const owner = workspaceOwnerRef.current
    const user = taskUiUserId
    const owned = () => workspaceOwnerRef.current === owner && useShellStore.getState().sessionUser?.id === user
    pendingReviewBusyRef.current = true
    setPendingChapterReviewBusy(true)
    try {
      const saved = await updateChapterDraft(activeNovelId, id, {
        title: draft.title, summary: draft.summary.trim() || undefined,
        content: request.target.content, status: draft.status, visibility: draft.visibility,
        expectedRevision: draft.revision,
      })
      if (!owned()) { chapterEditHistory.invalidate(scope); return false }
      const currentReview = pendingChapterReviewsRef.current.find(item => item.chapterId === id) ?? null
      const cached = queryClient.getQueryData<Chapter>(['studio-chapter', activeNovelId, id])
      if (saved.content !== request.target.content || saved.revision <= draft.revision ||
          (cached && cached.revision > saved.revision) ||
          !sameReviewEditPoint(current, { ...current, review: currentReview })) {
        chapterEditHistory.invalidate(scope)
        if (!cached || cached.revision < saved.revision) queryClient.setQueryData(['studio-chapter', activeNovelId, id], saved)
        return false
      }
      const nextReview = request.target.review ? { ...request.target.review, after: buildChapterDraft(saved) } : null
      const reviews = pendingChapterReviewsRef.current.filter(item => item.chapterId !== id)
      if (nextReview) reviews.push(nextReview)
      pendingChapterReviewsRef.current = reviews
      setPendingChapterReviews(reviews)
      if (review?.artifactId || nextReview?.artifactId) {
        const artifactId = nextReview?.artifactId ?? review?.artifactId
        if (artifactId) updateAgentArtifact(artifactId, artifact => ({ ...artifact, pendingChapterReview: nextReview }))
      }
      const stillSelected = selectedChapterIdStateRef.current === id && chapterDraftStateRef.current?.id === id &&
        chapterDraftStateRef.current.revision === draft.revision && !bufferedEditor.current()
      syncSavedChapterState(saved, { message: direction === 'undo' ? '已撤销编辑。' : '已重做编辑。',
        wordCountDelta: saved.wordCount - draft.content.length, preserveSelection: !stillSelected })
      if (stillSelected) chapterDraftStateRef.current = buildChapterDraft(saved)
      chapterEditHistory.complete(request, { content: saved.content, version: String(saved.revision), review: nextReview })
      if (stillSelected) setReviewHandoffChapterId(null)
      return true
    } catch (error) {
      chapterEditHistory.invalidate(scope)
      if (owned() && selectedChapterIdStateRef.current === id) {
        setChapterSaveState('error')
        setChapterSaveMessage(error instanceof Error ? error.message : '编辑历史无法恢复，请查看当前版本。')
      }
      return false
    } finally {
      if (owned()) { pendingReviewBusyRef.current = false; setPendingChapterReviewBusy(false); refreshReviewHistory(value => value + 1) }
    }
  }

  async function restorePlanAuthorEdit(id: string, direction: ReviewEditDirection) {
    const scope = reviewHistoryScope('plan', id)
    const selected = selectedPlanForReviewHistoryRef.current
    if (pendingReviewBusyRef.current || selected?.backendArtifactId !== id || selected.localDraft || selected.hasRemoteConflict) return false
    const owner = workspaceOwnerRef.current
    const user = taskUiUserId
    const owned = () => workspaceOwnerRef.current === owner && useShellStore.getState().sessionUser?.id === user
    const review = pendingPlanReviewsRef.current.find(item => item.backendArtifactId === id) ?? null
    pendingReviewBusyRef.current = true
    setPendingPlanReviewBusy(true)
    try {
      await awaitPlanServerSync()
      if (!owned() || selectedPlanForReviewHistoryRef.current?.backendArtifactId !== id || selectedPlanForReviewHistoryRef.current.localDraft) return false
      const item = (await listNovelPlanFiles(activeNovelId)).find(plan => plan.id === id)
      if (!owned() || selectedPlanForReviewHistoryRef.current?.backendArtifactId !== id || !item?.planHash || !item.updatedAt ||
          selectedPlanForReviewHistoryRef.current.content !== item.content || selectedPlanForReviewHistoryRef.current.title !== item.title ||
          selectedPlanForReviewHistoryRef.current.localDraft) {
        planEditHistory.invalidate(scope)
        return false
      }
      const current = { content: item.content, version: planEditVersion(item), review: pendingPlanReviewsRef.current.find(entry => entry.backendArtifactId === id) ?? null }
      if (!sameReviewEditPoint(current, { ...current, review })) { planEditHistory.invalidate(scope); return false }
      const request = planEditHistory.begin(scope, current, direction)
      if (!request) { planEditHistory.invalidate(scope); return false }
      const saved = await updateNovelPlanFile(id, { content: request.target.content,
        expectedPlanHash: item.planHash, expectedTitle: item.title, expectedUpdatedAt: item.updatedAt })
      if (!owned()) { planEditHistory.invalidate(scope); return false }
      const latestReview = pendingPlanReviewsRef.current.find(entry => entry.backendArtifactId === id) ?? null
      if (saved.content !== request.target.content || !planEditVersion(saved) || !sameReviewEditPoint(current, { ...current, review: latestReview })) {
        planEditHistory.invalidate(scope); refreshPlanLinks(); return false
      }
      const nextReview = request.target.review
      replacePlanReview(id, nextReview)
      setServerPlanFiles(currentFiles => currentFiles.map(plan => plan.backendArtifactId === id && !plan.localDraft
        ? { ...plan, planHash: saved.planHash, content: saved.content, hasRemoteConflict: false,
            updatedAt: saved.updatedAt, savedSnapshot: { title: saved.title, content: saved.content, planHash: saved.planHash, updatedAt: saved.updatedAt } } : plan))
      setAgentArtifacts(artifacts => artifacts.map(artifact => artifact.backendArtifactId === id && !artifact.planLocalDraft
        ? { ...artifact, content: saved.content, rawContent: saved.content } : artifact))
      if (!selectedPlanForReviewHistoryRef.current?.localDraft) authorPlanBaselines.current.set(id, { scope: `${activeNovelId}:${owner.epoch}`, title: saved.title, content: saved.content, version: planEditVersion(saved) })
      planEditHistory.complete(request, { content: saved.content, version: planEditVersion(saved), review: nextReview })
      refreshPlanLinks()
      setChapterSaveState('saved')
      setChapterSaveMessage(direction === 'undo' ? '已撤销编辑。' : '已重做编辑。')
      return true
    } catch (error) {
      planEditHistory.invalidate(scope)
      if (owned() && selectedPlanForReviewHistoryRef.current?.backendArtifactId === id) {
        setChapterSaveState('error')
        setChapterSaveMessage(error instanceof Error ? error.message : '编辑历史无法恢复，请查看当前版本。')
      }
      return false
    } finally {
      if (owned()) { pendingReviewBusyRef.current = false; setPendingPlanReviewBusy(false); refreshReviewHistory(value => value + 1) }
    }
  }

  const chapterHistoryId = chapterDraft?.id
  const chapterHistoryReview = pendingChapterReviews.find(item => item.chapterId === chapterHistoryId) ?? null
  const chapterHistoryAvailability = chapterHistoryId && chapterDraft && !chapterDirty && !pendingChapterReviewBusy
    ? chapterEditHistory.available(reviewHistoryScope('chapter', chapterHistoryId), chapterDraft.content, chapterHistoryReview, String(chapterDraft.revision))
    : { canUndo: false, canRedo: false }
  const chapterEditHistoryActions = {
    ...chapterHistoryAvailability,
    undo: () => chapterHistoryId ? restoreChapterAuthorEdit(chapterHistoryId, 'undo') : Promise.resolve(false),
    redo: () => chapterHistoryId ? restoreChapterAuthorEdit(chapterHistoryId, 'redo') : Promise.resolve(false),
  }
  const planHistoryId = selectedPlanForReviewHistory?.backendArtifactId
  const planHistoryAvailability = planHistoryId && selectedPlanForReviewHistory && !selectedPlanForReviewHistory.localDraft && !selectedPlanForReviewHistory.hasRemoteConflict && !pendingPlanReviewBusy
    ? planEditHistory.available(reviewHistoryScope('plan', planHistoryId), selectedPlanForReviewHistory.content, activePlanPendingReview, planEditVersion(selectedPlanForReviewHistory) || undefined)
    : { canUndo: false, canRedo: false }
  const planEditHistoryActions = {
    ...planHistoryAvailability,
    undo: () => planHistoryId ? restorePlanAuthorEdit(planHistoryId, 'undo') : Promise.resolve(false),
    redo: () => planHistoryId ? restorePlanAuthorEdit(planHistoryId, 'redo') : Promise.resolve(false),
  }

  const planReviewActions = (target: PlanPendingReview | null) => createPlanReviewActions({
    readCurrentPlan: async id => (await listNovelPlanFiles(activeNovelId)).find(plan => plan.id === id), getCurrentReview: () => pendingPlanReviewsRef.current.find(item => item.backendArtifactId === target?.backendArtifactId) ?? null, isCurrentNovel: (() => { const owner = workspaceOwnerRef.current; return () => workspaceOwnerRef.current === owner })(),
    onSaved: refreshPlanLinks,
    onAuthorEdit: (before, after) => { if (target) { planEditHistory.record(reviewHistoryScope('plan', target.backendArtifactId), before, after); refreshReviewHistory(value => value + 1) } },
    pendingPlanReview: target, pendingPlanReviewBusy, setPendingPlanReview: next => { if (target) { const current = pendingPlanReviewsRef.current.find(item => item.backendArtifactId === target.backendArtifactId) ?? null; replacePlanReview(target.backendArtifactId, typeof next === 'function' ? next(current) : next) } }, setPendingPlanReviewBusy, setServerPlanFiles, setAgentArtifacts, setSelectedTreeItemId, setChapterSaveState, setChapterSaveMessage, setWorkspaceDialog,
  })
  const { handleKeepPendingPlanReview, handleRequestRejectPendingPlanReview, handleAcceptPlanReviewHunk, handleRequestRejectPlanReviewHunk, handleEditPlanReviewLine, handleEditPlanReviewRange } = planReviewActions(activePlanPendingReview ?? pendingPlanReview)

  // 工作区变更头部的一键接受：逐章保留全部待审正文，再保留待审计划
  function handleApproveAllPendingReviews() {
    if (pendingChapterReviewBusy || pendingPlanReviewBusy) {
      return
    }

    for (const review of pendingChapterReviewsRef.current) {
      markChapterReviewAccepted(review)
      acknowledgeAcceptedReviewDraft(review)
      if (review.artifactId) {
        updateAgentArtifact(review.artifactId, (current) => ({
          ...current,
          pendingChapterReview: null,
        }))
      }
    }
    setPendingChapterReviews([])
    for (const review of [...pendingPlanReviewsRef.current]) planReviewActions(review).handleKeepPendingPlanReview()
    setChapterSaveState('saved')
    setChapterSaveMessage('已保留本次全部变更。')
  }

  // 一键拒绝全部：合并成一个确认框，确认后依次回滚全部待审正文与计划
  function handleRequestRejectAllPendingReviews() {
    if (pendingChapterReviewBusy || pendingPlanReviewBusy) {
      return
    }
    if (pendingChapterReviews.length === 0 && !pendingPlanReview) {
      return
    }

    const owner = workspaceOwnerRef.current
    const reviews = [...pendingChapterReviews]
    const deletions = reviews.filter(review => review.rollbackSnapshot.kind === 'remove_created_chapter' && review.before === null)
    if (!deletions.every(review => canDeleteChapter(review.after, review))) return
    const planReviews = [...pendingPlanReviewsRef.current]
    setWorkspaceDialog({
      title: '撤销全部变更？',
      description: '所有仍待审的正文修改和计划修订都将撤回，已采纳的内容不会受到影响。',
      confirmLabel: '全部撤销',
      cancelLabel: '再想想',
      tone: 'danger',
      onConfirm: async () => {
        if (!deletions.every(review => canDeleteChapter(review.after, review))) return
        for (const review of reviews) {
          if (workspaceOwnerRef.current !== owner) return
          await handleRevertPendingChapterReview(review)
        }
        for (const review of planReviews) {
          if (workspaceOwnerRef.current !== owner) return
          await planReviewActions(review).handleRevertPendingPlanReview()
        }
      },
    })
  }

  // 失焦即刷保存：配合 800ms 防抖，保证有改动就落盘。
  // LocalFirstTextarea 在失焦时先同步上报最后一批输入（同一事件批处理内排队），
  // 等 React 提交完成后再读最新 dirty 触发保存。
  function handleEditorBlurFlush() {
    window.setTimeout(() => {
      if (chapterDirtyRef.current) {
        void persistChapter('auto')
      }
    }, 0)
  }

  // 审查态按章节挂载：只在对应章节激活时展示绿增红减审查视图，切走不丢状态
  const activeChapterPendingReview =
    pendingChapterReviews.find((item) => item.chapterId === selectedChapterId) ?? null

  // IDE 式审查条「文件 x/y」：按待审数组顺序给出当前章节位置（1 基）
  const reviewFileCount = pendingChapterReviews.length
  const viewerDocumentKey = workViewerMode === 'chapter' && workChapterDraft
    ? 'chapter:' + workChapterDraft.id
    : workViewerMode === 'document' && activeWorkspaceDocument?.kind === 'plan'
      ? 'plan:' + savedPlanFiles.find(plan => plan.id === activeWorkspaceDocument.id)?.backendArtifactId : undefined
  // Only explicitly opened historical receipts remain available when no review is pending.
  const viewerHistory = useMemo(() => viewerDocumentKey && taskUiScope && viewerReceipt && viewerReceipt.scope === taskUiScope && viewerReceipt.key === viewerDocumentKey
    ? { ...viewerReceipt, preferred: true, dismiss: () => setViewerReceipt(undefined) } : undefined,
  [viewerDocumentKey, taskUiScope, viewerReceipt])
  const activeReviewFileIndex = activeChapterPendingReview
    ? pendingChapterReviews.findIndex((item) => item.id === activeChapterPendingReview.id) + 1
    : 0

  // 审查条「‹ 文件 ›」与「下一个文件」浮标：在多个待审章节之间循环跳转
  function handleNavigateReviewFile(offset: 1 | -1) {
    const list = pendingChapterReviewsRef.current
    if (list.length === 0) {
      return
    }
    const currentIndex = list.findIndex((item) => item.chapterId === selectedChapterId)
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + offset + list.length) % list.length
    const target = list[nextIndex]
    if (target && target.chapterId !== selectedChapterId) {
      handleSelectChapter(target.chapterId)
    }
  }

  function resetAgentWorkspace() {
    setAgentSessionId(null)
    setAgentArtifacts([])
    setActiveAgentArtifactId(null)
    setAgentRunState(createIdleAgentRunState())
    setAgentPrompt('')
  }

  function updateAgentArtifact(
    artifactId: string,
    updater: (artifact: AgentArtifact) => AgentArtifact,
  ) {
    setAgentArtifacts((current) =>
      current.map((artifact) => (artifact.id === artifactId ? updater(artifact) : artifact)),
    )
  }

  function handleCreateAgentTaskWindow() {
    if (agentRunState.active) {
      setAgentRunState((current) => ({
        ...current,
        statusText: 'AI 生成中，暂时无法切换任务窗口。',
      }))
      return
    }

    const nextTaskWindow = createLocalAgentTaskWindow()
    pushWorkspaceVisit(nextTaskWindow, workspacePerspective)
    pruneTemporaryTaskWindows(nextTaskWindow.id)
    setAgentTaskWindows((current) => [nextTaskWindow, ...current])
    applyAgentTaskWindowState(nextTaskWindow)
  }

  /** 侧栏作品行的「新建对话」：当前作品直接开窗口，其它作品带 ?session=new 跳过去后由深链逻辑开窗口 */
  function handleCreateTaskInNovel(novelId: string) {
    if (novelId === activeNovelId) {
      handleCreateAgentTaskWindow()
      return
    }

    void switchWorkspaceNovel(novelId, 'new')
  }

  /** 侧栏删除任务：移除任务窗口；删掉的是当前窗口时回落到最近一个有记录的任务，全删完了才补空白窗口 */
  function handleAgentTaskDeleted(deletedTaskId: string) {
    const deletedSessionId = agentTaskWindows.find(window => window.id === deletedTaskId)?.sessionId ?? deletedTaskId
    discardAgentSessionHistory(deletedSessionId)
    const wasActive = activeAgentTaskWindowId === deletedTaskId || agentSessionId === deletedTaskId
    setAgentTaskWindows((current) =>
      current.filter(
        (taskWindow) => taskWindow.sessionId !== deletedTaskId && taskWindow.id !== deletedTaskId,
      ),
    )

    if (!wasActive) {
      return
    }
    if (searchParams.get('session') === deletedTaskId) {
      setSearchParams(current => consumeSessionDeepLink(current, deletedTaskId), { replace: true })
    }

    // 回落目标从删除前的列表里算（setState 异步），已排除被删的那个
    const fallbackTaskWindow = pickFallbackAgentTaskWindow(agentTaskWindows, deletedTaskId)
    if (fallbackTaskWindow) {
      rememberWorkspaceVisit(makeVisit(fallbackTaskWindow, workspacePerspective))
      // 走 loadAgentTaskWindow 而非直接 apply：后者不会补载历史工件，作者会看到空壳任务
      void loadAgentTaskWindow(fallbackTaskWindow.id)
      return
    }

    const nextTaskWindow = createLocalAgentTaskWindow()
    rememberWorkspaceVisit(makeVisit(nextTaskWindow, workspacePerspective))
    setAgentTaskWindows([nextTaskWindow])
    applyAgentTaskWindowState(nextTaskWindow)
  }

  function handleNovelArchivedFromSidebar(archivedNovel: Novel) {
    if (archivedNovel.id !== activeNovelId || currentNovelStateRef.current?.id !== archivedNovel.id) return
    // Preserve other unsaved fields while the outgoing workspace saves and changes route.
    currentNovelStateRef.current = { ...currentNovelStateRef.current, status: archivedNovel.status }
    setCurrentNovel(currentNovelStateRef.current)
    if (novelFormStateRef.current) {
      novelFormStateRef.current = { ...novelFormStateRef.current, status: archivedNovel.status }
      setNovelForm(novelFormStateRef.current)
    }
    syncStudioPayload(current => current ? { ...current, novel: { ...current.novel, status: archivedNovel.status } } : current)
  }

  /**
   * 归档任务完成：归档与删除同为窗口回收，回收后任务不再留在列表里；
   * 但当前任务若仍在运行则保留现场，避免把正在进行的对话拉走
   * （服务端已置归档，刷新或重进作品后会从窗口列表自然消失）。
   */
  function handleAgentTaskArchived(archivedTaskId: string) {
    if (agentRunState.active && (activeAgentTaskWindowId === archivedTaskId || agentSessionId === archivedTaskId)) {
      return
    }
    handleAgentTaskDeleted(archivedTaskId)
  }

  /** 任务切出分支：把新会话登记成任务窗口并切过去（跳作品时走深链） */
  function handleAgentTaskForked(session: AgentSession) {
    void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] })

    if (session.novelId !== activeNovelId) {
      void switchWorkspaceNovel(session.novelId, session.id)
      return
    }

    // 分支已带全量历史，标为未加载让后续补载工件（对话内容由 Agent 面板自己拉）
    const forkedTaskWindow = buildAgentTaskWindowFromSession(session)
    pushWorkspaceVisit(forkedTaskWindow, workspacePerspective)
    pruneTemporaryTaskWindows(forkedTaskWindow.id)
    setAgentTaskWindows((current) => [
      forkedTaskWindow,
      ...current.filter((taskWindow) => taskWindow.id !== forkedTaskWindow.id),
    ])
    applyAgentTaskWindowState(forkedTaskWindow)
  }

  /** 侧栏已调完删除接口，这里只做缓存清理；删的是当前作品才需要换页 */
  async function handleNovelDeletedFromSidebar(deletedNovelId: string) {
    await queryClient.cancelQueries({ queryKey: ['studio', deletedNovelId] })
    await queryClient.cancelQueries({ queryKey: ['studio-chapter', deletedNovelId] })
    if (typeof window !== 'undefined' && window.localStorage.getItem(STUDIO_LAST_NOVEL_STORAGE_KEY) === deletedNovelId) {
      window.localStorage.removeItem(STUDIO_LAST_NOVEL_STORAGE_KEY)
    }

    queryClient.setQueryData<UserMePayload>(['community', 'me'], (current) =>
      current
        ? {
            ...current,
            authoredNovels: (current.authoredNovels ?? []).filter((item) => item.id !== deletedNovelId),
            drafts: (current.drafts ?? []).filter((item) => item.novelId !== deletedNovelId),
          }
        : current,
    )
    queryClient.setQueryData<Novel[]>(['studio', 'my-novels'], (current) =>
      Array.isArray(current) ? current.filter((item) => item.id !== deletedNovelId) : current,
    )
    queryClient.removeQueries({ queryKey: ['studio', deletedNovelId] })
    queryClient.removeQueries({ queryKey: ['studio-chapter', deletedNovelId] })
    queryClient.removeQueries({ queryKey: ['novel-detail', deletedNovelId] })
    queryClient.removeQueries({ queryKey: ['reader', deletedNovelId] })

    if (deletedNovelId === activeNovelId) {
      navigate('/studio', { replace: true })
    }

    await queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
  }

  const makeVisit = useCallback((task: AgentTaskWindowState | null, perspective: WorkspaceVisit['perspective']): WorkspaceVisit => {
    return { owner: taskScopeOwner, novelId: activeNovelId, taskId: task?.sessionId ?? task?.id ?? null,
      blankTask: Boolean(task?.temporary && !task.sessionId), perspective }
  }, [taskScopeOwner, activeNovelId])

  function rememberResolvedTaskLink(requestedId: string, task: AgentTaskWindowState) {
    const current = new URLSearchParams(window.location.search)
    const next = consumeSessionDeepLink(current, requestedId)
    if (next === current) return
    const state = window.history.state?.usr
    const visit = readWorkspaceVisit(state, taskScopeOwner, activeNovelId)
    setSearchParams(next, { replace: true, state: { ...state, workspaceVisit: makeVisit(task, visit?.perspective ?? workspacePerspective) },
      preventScrollReset: true })
  }

  function pushWorkspaceVisit(task: AgentTaskWindowState | null, perspective: WorkspaceVisit['perspective'], document?: InkDocument) {
    const prior = makeVisit(activeAgentTaskWindow, workspacePerspective)
    const target = makeVisit(task, perspective)
    if (!document && !ink?.full && target.taskId === prior.taskId && target.perspective === prior.perspective) return
    rememberWorkspaceVisit(prior)
    const params = new URLSearchParams(searchParams)
    params.delete('session')
    params.delete('assistant')
    for (const key of ['chapter', 'plan', 'memory']) params.delete(key)
    if (document) params.set(document.kind, document.id)
    navigate({ pathname: inkHostNovelId ? '/studio/novel/' + activeNovelId : location.pathname, search: params.toString(), hash: location.hash },
      { state: { ...location.state, workspaceVisit: target, studioSurface: undefined }, preventScrollReset: true })
  }

  function openStudioSurface(surface: StudioSurface) {
    const visit = makeVisit(activeAgentTaskWindow, workspacePerspective)
    rememberWorkspaceVisit(visit)
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      state: { ...location.state, workspaceVisit: visit, studioSurface: surface },
      preventScrollReset: true,
    })
  }

  function openStudioSettings(section: StudioSettingsSection = 'general') {
    if (studioSettings?.section === section) return
    openStudioSurface({ kind: 'settings', section, depth: (studioSettings?.depth ?? 0) + 1 })
  }

  const openInspector = useCallback((tab: 'skills' | 'context', mobile: boolean) => {
    if (mobile) setMobileView(tab)
    else if (workspacePerspective === 'work') {
      setWorkInspectorTab(tab)
      setWorkRightOpen(true)
    } else {
      setIdeSidebarTab(tab)
      setIdeTreeOpen(true)
    }
  }, [workspacePerspective, setIdeSidebarTab, setIdeTreeOpen, setWorkInspectorTab, setWorkRightOpen, setMobileView])

  useEffect(() => {
    const destination = studioDestination(searchParams.get('settings'))
    if (!destination || currentNovel?.id !== activeNovelId || !activeAgentTaskWindow || studioQuery.isPlaceholderData ||
      agentStateNovelId !== activeNovelId || agentSessionsResolving || searchParams.has('session')) return
    const params = new URLSearchParams(searchParams)
    params.delete('settings')
    if (destination.surface === 'import-history') {
      if (!importHistoryAvailable || !taskUiUserId || importRequest) return
      setImportRequest({ novelId: activeNovelId, userId: taskUiUserId, view: 'history' })
    }
    if (destination.panel) {
      if (destination.panel === 'work-memory') {
        if (!requestStudioPhoneVerification()) openInspector('context', !desktopLayout)
      } else {
        queryClient.setQueryData(['studio-skills-library-tab'], destination.panel === 'styles')
        openInspector('skills', !desktopLayout)
      }
    }
    setSearchParams(params, { replace: true, state: { ...location.state, workspaceVisit: makeVisit(activeAgentTaskWindow, workspacePerspective),
      studioSurface: destination.section ? { kind: 'settings', ...destination, depth: 1 } :
        destination.surface && destination.surface !== 'import-history' ? { kind: destination.surface } : undefined }, preventScrollReset: true })
  }, [searchParams, setSearchParams, currentNovel, activeAgentTaskWindow, location.state, workspacePerspective, makeVisit,
    activeNovelId, studioQuery.isPlaceholderData, agentStateNovelId, agentSessionsResolving, desktopLayout, queryClient, openInspector, importHistoryAvailable, taskUiUserId, importRequest])

  function allowInspectorTab(tab: string) {
    return (tab !== 'memory' && tab !== 'context') || !requestStudioPhoneVerification()
  }

  function openContextDetails() {
    if (requestStudioPhoneVerification()) return
    if (agentSessionId) openStudioSurface({ kind: 'context', sessionId: agentSessionId })
  }

  useEffect(() => {
    if (studioSettingsOpen || !settingsTrigger.current) return
    settingsTrigger.current.focus({ preventScroll: true })
    settingsTrigger.current = null
  }, [studioSettingsOpen])

  function selectWorkspacePerspective(perspective: WorkspaceVisit['perspective']) {
    pushWorkspaceVisit(activeAgentTaskWindow, perspective)
    setWorkspacePerspective(perspective)
  }

  async function handleSelectAgentTaskWindow(taskWindowId: string, {
    restore = false, blankTask = false, perspective = workspacePerspective, document,
  }: { restore?: boolean; blankTask?: boolean; perspective?: WorkspaceVisit['perspective']; document?: InkDocument } = {}) {
    if (taskWindowId === activeAgentTaskWindowId || taskWindowId === agentSessionId
      || activeAgentTaskWindow?.localDraftId === taskWindowId) {
      if (restore) {
        ++taskSelectionRevision.current
        setSessionResolutionError(null)
      } else pushWorkspaceVisit(activeAgentTaskWindow, perspective, document)
      return
    }

    if (agentRunState.active) {
      setAgentRunState((current) => ({
        ...current,
        statusText: 'AI 生成中，暂时无法切换任务窗口。',
      }))
      return
    }

    setSessionResolutionError(null)
    const revision = ++taskSelectionRevision.current
    const owner = workspaceOwnerRef.current
    const selectionIsCurrent = () => revision === taskSelectionRevision.current && workspaceOwnerRef.current === owner
    pruneTemporaryTaskWindows(taskWindowId)

    // 已归档任务恢复后本地窗口已被回收：按服务端会话现场补建窗口再打开，
    // 否则从归档内容切回来时点击会没有反应
    const existing = agentTaskWindows.find(task => matchesTaskWindow(task, taskWindowId))
    if (!existing) {
      try {
        const session = blankTask ? null : (await listWritingAgentSessions(activeNovelId, taskWindowId)).find(item => item.id === taskWindowId)
        if (!selectionIsCurrent()) return
        if (!blankTask && !session) throw new Error('目标任务暂不可用。')
        const materializedTaskWindow = session ? buildAgentTaskWindowFromSession(session) : createLocalAgentTaskWindow({ id: taskWindowId })
        if (!restore) pushWorkspaceVisit(materializedTaskWindow, perspective, document)
        setAgentTaskWindows((current) => [
          materializedTaskWindow,
          ...current.filter((taskWindow) => taskWindow.id !== materializedTaskWindow.id),
        ])
        await loadAgentTaskWindow(materializedTaskWindow.id, materializedTaskWindow)
      } catch {
        if (selectionIsCurrent()) {
          if (restore) setSessionResolutionError('任务读取失败，请重试。已保存的对话保留，不会自动切换到其它任务。')
          else toast.error('任务读取失败，请重新选择任务。')
        }
      }
      return
    }

    if (!restore) pushWorkspaceVisit(existing, perspective, document)
    await loadAgentTaskWindow(taskWindowId, existing)
  }

  const priorEntry = useRef({ key: location.key, novelId: activeNovelId, visit: historyVisit, surface: studioSurface })
  useEffect(() => {
    const previous = priorEntry.current
    priorEntry.current = { key: location.key, novelId: activeNovelId, visit: historyVisit, surface: studioSurface }
    if (previous.key !== location.key && workspaceDialog && !workspaceDialogBusy) setWorkspaceDialog(null)
    if (navigationType !== 'POP' || !historyVisit) return
    if ((previous.surface || studioSurface) && previous.visit?.novelId === historyVisit.novelId
      && previous.visit.perspective === historyVisit.perspective) {
      const previousId = previous.visit.taskId
      const currentId = historyVisit.taskId
      if (previousId === currentId || (activeAgentTaskWindow && previousId && currentId
        && matchesTaskWindow(activeAgentTaskWindow, previousId) && matchesTaskWindow(activeAgentTaskWindow, currentId))) return
    }
    setWorkspacePerspective(historyVisit.perspective)
    if (!desktopLayout && !accountResume?.fields.studioView) setMobileView(historyVisit.perspective === 'work' ? 'assistant' : 'editor')
    // On mount and cross-work navigation the hydration effect already resolves this entry.
    if (previous.key !== location.key && previous.novelId === activeNovelId) {
      const taskId = readRememberedTask(agentTaskWindows, activeAgentTaskWindowId, historyVisit)
      if (taskId) void handleSelectAgentTaskWindow(taskId, { restore: true, blankTask: historyVisit.blankTask && taskId === historyVisit.taskId })
    }
    // The browser entry drives restoration. Data fetching and read receipts must never replay it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, taskScopeOwner])

  const [checkedDocument, setCheckedDocument] = useState<{ key: string; failed: boolean }>()
  useEffect(() => {
    if (!workPanelReady || agentSessionsResolving || searchParams.has('session') || ink?.full || sessionResolutionError) return
    const link = inkDocument(searchParams)
    if (!link || link.kind === 'memory' ||
        link.kind === 'chapter' && chaptersStateRef.current.some(item => item.id === link.id)) return
    // A newly created chapter or plan can be opened before the write notice
    // reaches this device. Use the regular draft-preserving refresh paths.
    let current = true
    const check = link.kind === 'plan' ? loadPlanLinks() : refreshWorkspaceAfterAgentWrite(true).then(() => true)
    void check.catch(() => false).then(ok => {
      if (current) setCheckedDocument({ key: location.key, failed: ok === false })
    })
    return () => { current = false }
  }, [workPanelReady, agentSessionsResolving, sessionResolutionError, searchParams, ink?.full, location.key, loadPlanLinks, refreshWorkspaceAfterAgentWrite])

  useEffect(() => {
    if (agentStateNovelId !== activeNovelId || agentSessionsResolving || sessionResolutionError || searchParams.has('session')) return
    const linked = inkDocument(searchParams)
    if (linked && !ink?.full) {
      if (!workPanelReady || studioQuery.isPlaceholderData || !taskUiUserId) return
      const checked = checkedDocument?.key === location.key
      const available = checked && checkedDocument.failed ? undefined : resolveInkDocument(linked, chapters, serverPlanFiles)
      if (!checked && (linked.kind === 'plan' || !available)) return
      if (!available && linked.kind === 'chapter' && studioQuery.isFetching) return
      const perspective = available && !desktopLayout && linked.kind !== 'memory' ? 'ide' : workspacePerspective
      const next = new URLSearchParams(searchParams)
      next.delete(linked.kind)
      setSearchParams(next, { replace: true, preventScrollReset: true, state: {
        ...location.state, workspaceVisit: makeVisit(activeAgentTaskWindow, perspective),
      } })
      if (!available) {
        toast.info(linked.kind === 'plan' ? '这份计划暂时打不开，请在计划文件夹里查看。' : '这章暂时打不开，请在作品目录里查看。')
        return
      }
      if (linked.kind === 'memory') {
        if (!requestStudioPhoneVerification()) {
          openInspector('context', !desktopLayout)
          useAgentStore.getState().requestMemorySpotlight('', '', linked.id, { owner: taskUiUserId, novelId: activeNovelId, sessionId: agentSessionId })
        }
        return
      }
      setViewerReceipt(undefined)
      if (available.kind === 'plan') selectPlanFromToolRef.current(available.id)
      else selectChapterFromToolRef.current(available.id, { showInWork: perspective === 'work' })
      if (perspective === 'work') {
        setWorkInspectorTab('work')
        setWorkRightOpen(true)
      } else {
        if (!desktopLayout) setWorkspacePerspective('ide')
        setIdeTreeOpen(true)
        setIdeSidebarTab('work')
      }
      return
    }
    if (!activeAgentTaskWindow) return
    if (searchParams.get('panel') === 'operations') {
      const next = new URLSearchParams(searchParams)
      next.delete('panel')
      setSearchParams(next, { replace: true, preventScrollReset: true, state: {
        ...location.state, workspaceVisit: makeVisit(activeAgentTaskWindow, workspacePerspective),
        studioSurface: { kind: 'settings', section: 'operations', depth: 1 },
      } })
      return
    }
    const stored = readWorkspaceVisit(window.history.state?.usr, taskScopeOwner, activeNovelId)
    if (!stored?.taskId || (activeAgentTaskWindow.sessionId && stored.taskId !== activeAgentTaskWindow.sessionId
      && matchesTaskWindow(activeAgentTaskWindow, readRememberedTask(agentTaskWindows, activeAgentTaskWindowId, stored) ?? stored.taskId))) {
      rememberWorkspaceVisit(makeVisit(activeAgentTaskWindow, workspacePerspective))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, searchParams, activeAgentTaskWindow, activeAgentTaskWindowId, agentTaskWindows, workspacePerspective, activeNovelId, agentStateNovelId, taskScopeOwner, agentSessionsResolving, sessionResolutionError,
    workPanelReady, studioQuery.isPlaceholderData, studioQuery.isFetching, chapters, desktopLayout, ink?.full,
    taskUiUserId, agentSessionId, checkedDocument, serverPlanFiles, openInspector])

  async function handleRenameAgentTaskWindow(taskWindowId: string, nextTitle: string) {
    const normalizedTitle = nextTitle.trim().slice(0, 160)
    if (!normalizedTitle) {
      return
    }

    const targetTaskWindow = agentTaskWindows.find((taskWindow) => taskWindow.id === taskWindowId)
    if (!targetTaskWindow) {
      return
    }

    setAgentTaskWindows((current) =>
      current.map((taskWindow) =>
        taskWindow.id === taskWindowId
          ? {
              ...taskWindow,
              title: normalizedTitle,
              customNamed: true,
              updatedAt: new Date().toISOString(),
            }
          : taskWindow,
      ),
    )

    if (targetTaskWindow.sessionId) {
      try {
        const updatedSession = await updateWritingAgentSession(targetTaskWindow.sessionId, {
          title: normalizedTitle,
        })
        setAgentTaskWindows((current) =>
          current.map((taskWindow) =>
            taskWindow.id === taskWindowId
              ? {
                  ...taskWindow,
                  title: updatedSession.title,
                  customNamed: true,
                  updatedAt: updatedSession.updatedAt,
                }
              : taskWindow,
          ),
        )
      } catch (error) {
        setAgentRunState((current) => ({
          ...current,
          statusText: error instanceof Error ? error.message : '任务名称更新失败，请稍后再试。',
        }))
      }
    }
  }

  function handleSelectCatalogFromTree() {
    browse(agentRunId)
    openWorkDocument(taskUiScope)
    setSelectedTreeItemId('catalog')
    setWorkViewer('document')
    setMobileView('editor')
  }


  function handleRequestCreateVolume() {
    setWorkspaceDialog({
      title: '确认新建卷',
      description: '新卷会追加到作品末尾；后续新建章节将按作品 → 卷 → 章节的层级存放。确定现在新建吗？',
      confirmLabel: '确认新建',
      cancelLabel: '取消',
      tone: 'default',
      onConfirm: handleCreateLocalVolume,
    })
  }



  function handleRequestDeleteChapterFromEditor() {
    if (!chapterDraft) {
      return
    }

    if (chapterDraft.status === 'published') {
      setWorkspaceDialog({
        title: '当前章节暂不可删除',
        description: '请先将章节下架后才可删除。',
        confirmLabel: '知道了',
        cancelLabel: '关闭',
        onConfirm: () => undefined,
      })
      return
    }

    if (!canDeleteChapter(chapterDraft)) return
    setWorkspaceDialog({
      title: '确认删除章节',
      description: '章节删除后内容将会丢失，您真的确定要删除吗？',
      confirmLabel: '确定删除',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: async () => {
        await handleDeleteChapter()
      },
    })
  }

  /** 作品树右键删除任意章节：当前打开的章沿用编辑器删除流程（含待审查拦截），其余直接确认后删除 */
  function handleRequestDeleteChapterById(chapterId: string) {
    const target = chapters.find((chapter) => chapter.id === chapterId)
    if (!target) {
      return
    }

    if (chapterDraft?.id === chapterId) {
      handleRequestDeleteChapterFromEditor()
      return
    }

    if (target.status === 'published') {
      setWorkspaceDialog({
        title: '当前章节暂不可删除',
        description: '请先将章节下架后才可删除。',
        confirmLabel: '知道了',
        cancelLabel: '关闭',
        onConfirm: () => undefined,
      })
      return
    }

    if (!canDeleteChapter(target)) return

    const targetTitle = target.title.trim() || `第 ${target.orderInVolume} 章`
    setWorkspaceDialog({
      title: '确认删除章节',
      description: `「${targetTitle}」删除后内容将会丢失，您真的确定要删除吗？`,
      confirmLabel: '确定删除',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: async () => {
        await handleDeleteChapterById(chapterId)
      },
    })
  }


  const { handleCreateLocalVolume, handleMoveChapterInTree, handleMovePlanInTree, handleDeleteChapterById, handleRenameChapterById } = createCatalogActions({
    canDeleteChapter,
    activeNovelId, volumes, chapters, chapterDirty, chapterDraft, selectedChapterId, savedPlanFiles,
    setVolumes, setChapters, setSelectedChapterId, setServerPlanFiles, setChapterSaveState,
    setChapterSaveMessage, syncStudioPayload, refreshWorkspaceAfterAgentWrite, handleChapterDraftChange, toast,
  })

  const workspaceError = studioQuery.error
  const unavailableWorkspace = workspaceError instanceof ApiClientError && [401, 403, 404].includes(workspaceError.status)
  if (studioQuery.isError && (studioQuery.data?.novel.id !== activeNovelId || unavailableWorkspace)) {
    if (studioQuery.isFetching) return <StudioSkeleton />
    return <StudioOpenError error={studioQuery.error} retry={() => studioQuery.refetch()} />
  }

  if (studioQuery.isLoading || !novelForm || !projectNotes || !coverForm || !currentNovel) {
    // 作品基座/表单数据未就绪：整页骨架；keepPreviousData 下正常切换不会命中（数据保持上一作品），
    // 会话历史由 AgentPanel 用图标流光自行加载，避免骨架与加载态叠加闪烁
    return <StudioSkeleton />
  }

  const novelTitleState = resolveNovelTitleState(
    // 跨作品切换瞬间：新作品载荷未到达前 currentNovel 仍是上一部作品，
    // 从作品列表缓存里取路由指向的作品标题先行展示，侧栏高亮与命令栏标题立即跟上不再跳变
    currentNovel.id === activeNovelId ? currentNovel : novelOptions.find((item) => item.id === activeNovelId) ?? currentNovel,
  )
  const novelTitle = novelTitleState.title
  const novelTitleMissing = novelTitleState.missing
  const wordCountLabel = formatWordCount(currentNovel.wordCount)
  const chapterCountLabel = `第 ${chapters.length} 章`
  const latestWordCountLabel = formatWordCount(latestWordCount)
  const coverLabel = currentNovel.coverAssetId ? '封面已设置' : '等待挑选封面'
  const novelSaveDisplayMessage =
    novelSaveState === 'saved' && novelLastSavedAt
      ? `已自动保存于 ${formatDateTime(novelLastSavedAt)}`
      : novelMessage
  const planRemoteConflict = plansLoadedNovelId === activeNovelId && savedPlanFiles.some(plan => plan.hasRemoteConflict)
  const planSaveErrorMessage = planRemoteConflict ? '计划已在其他任务更新，当前草稿尚未保存。' : planSaveFailure?.scope === `${activeNovelId}:${workspaceOwnerRef.current.epoch}` ? planSaveFailure.message : null
  const saveDisplayMessage = planSaveErrorMessage ?? (
    chapterSaveState === 'saved' && chapterLastSavedAt
      ? `已自动保存于 ${formatDateTime(chapterLastSavedAt)}`
      : chapterSaveMessage)
  const previewTargetChapterId = selectedChapterId && !selectedChapterId.startsWith('local-')
    ? selectedChapterId
    : chapters[0]?.id
  const detailPreviewHref = `/novel/${currentNovel.id}?from=studio&returnTo=${encodeURIComponent(
    `/studio/novel/${currentNovel.id}`,
  )}`
  const previewHref = previewTargetChapterId
    ? `/novel/${currentNovel.id}/read/${previewTargetChapterId}?from=studio&returnTo=${encodeURIComponent(
        `/studio/novel/${currentNovel.id}`,
      )}`
    : undefined

  function handleSelectWorkChapter(chapterId: string) {
    handleSelectChapter(chapterId, { showInWork: true })
  }

  function handleAddViewerSelectionToAgent(range?: ViewerRange) {
    const text = range?.text ?? editorSelection.text
    if (!text.trim()) return
    const referenceKind = selectionDocument?.kind ?? 'chapter'
    const sourceId = selectionDocument?.id ?? selectionChapter?.id
    const selectedChapter = chapters.find(chapter => chapter.id === selectionChapter?.id)
    const volumeTitle = volumes.find(volume => volume.id === selectedChapter?.volumeId)?.title
    const sourceTitle = selectionDocument?.title ?? (selectionChapter
      ? (volumeTitle ? volumeTitle + ' / ' : '') + (selectionChapter.title || '第 ' + selectionChapter.orderIndex + ' 章') : '')
    if (!sourceId || !sourceTitle) return
    const sourceContent = (selectionDocument?.content ?? selectionChapter?.content ?? '').replace(/\r\n/g, '\n')
    const startLine = range?.startLine ?? editorSelection.startLine ?? sourceContent.slice(0, editorSelection.start).split('\n').length
    const endLine = range?.endLine ?? editorSelection.endLine ?? startLine + Math.max(0, text.split('\n').length - 1)
    const name = sourceTitle.trim().replace(/\.md$/i, '') || (referenceKind === 'catalog' ? '目录' : referenceKind === 'plan' ? '创作计划' : '章节正文')
    // A native selection carries live LF-normalized positions; rich Markdown
    // only supplies plain-text positions when it can actually match the source.
    const spans = range?.sourceSpans ?? (!range && (editorSelection.startLine !== undefined
      || sourceContent.slice(editorSelection.start, editorSelection.end) === text)
      ? [{ side: 'current' as const, startLine, endLine, startOffset: editorSelection.start, endOffset: editorSelection.end }]
      : undefined)
    useAgentStore.getState().addComposerReference({
      id: activeNovelId + ':' + referenceKind + ':' + sourceId + ':' + crypto.randomUUID(),
      kind: referenceKind,
      excerpt: true,
      name: range?.removed && !spans?.some(span => span.side === 'current') ? name + '（已删除行）' : name,
      startLine,
      endLine,
      text,
      source: { id: sourceId, spans },
      offset: 0,
    })
    toast.success('已把选中内容添加到对话')
  }

  /** 目标模式可由无会话的本地窗口直接原子创建；先提升草稿作用域，再切换到服务端 session。 */
  function handleGoalSessionCreated(sessionId: string, objective: string) {
    const currentTaskWindow = activeAgentTaskWindow
    const title = Array.from(objective.trim()).slice(0, 60).join('') || '新任务'
    const now = new Date().toISOString()
    void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] })
    if (taskUiScope) {
      const nextScope = `${taskScopeOwner}:${activeNovelId}:${sessionId}`
      promoteComposerDraft(taskUiScope, nextScope)
      writeWorkPanelUi(nextScope, { rightOpen: workRightOpen, viewer: workViewer, inspectorTab: workInspectorTab, selectedTreeItemId, selectedChapterId })
      try {
        const split = localStorage.getItem(`chevoink:work-split-v2:${taskUiScope}`)
        if (split) localStorage.setItem(`chevoink:work-split-v2:${nextScope}`, split)
      } catch { /* Optional layout persistence. */ }
    }
    if (taskLocationRef.current.novelId === activeNovelId && taskLocationRef.current.taskId === (unassigned ? null : currentTaskWindow?.id)) {
      rememberWorkspaceVisit({ ...makeVisit(currentTaskWindow, workspacePerspective), taskId: sessionId, blankTask: false })
      setAgentSessionId(sessionId)
      activateTaskWindowId(sessionId)
    }
    setAgentTaskWindows((current) => {
      const matched = currentTaskWindow?.id
      if(unassigned && taskLocationRef.current.novelId===activeNovelId && !current.some(task=>task.id===sessionId)){
        return [createLocalAgentTaskWindow({id:sessionId,sessionId,title,temporary:false,loaded:true,createdAt:now,updatedAt:now}),...current]
      }
      if (!matched) return current
      return current.map((taskWindow) => taskWindow.id === matched
        ? { ...taskWindow, id: sessionId, sessionId, localDraftId: taskWindow.localDraftId ?? taskWindow.id, title: taskWindow.customNamed ? taskWindow.title : title,
          temporary: false, loaded: true, updatedAt: now, createdAt: now }
        : taskWindow)
    })
  }

  // Agent Loop 新链路：首次发送前懒创建会话，并同步任务窗口状态
  async function ensureAgentLoopSession(): Promise<string> {
    if (agentSessionId) {
      return agentSessionId
    }

    const currentTaskWindow = activeAgentTaskWindow
    const createdSession = await createWritingAgentSession(
      activeNovelId,
      currentTaskWindow?.customNamed ? currentTaskWindow.title : undefined,
    )
    queryClient.setQueryData<{ items: AgentSession[] }>(['agent', 'sessions', 'workspace-navigation'], current => ({
      items: [createdSession, ...(current?.items ?? []).filter((session) => session.id !== createdSession.id)],
    }))
    // 未命名空白作品一旦产生会话就属于用户真实内容；立即刷新全局导航会话，
    // 避免紧接着切换/新建作品时仍按“无会话引导作品”将它过滤掉。
    void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] })
    if (taskUiScope) {
      const nextScope = `${taskUiUserId ?? queryClient.getQueryData<UserMePayload>(['community', 'me'])?.user?.id ?? 'current'}:${activeNovelId}:${createdSession.id}`
      promoteComposerDraft(taskUiScope, nextScope)
      writeWorkPanelUi(nextScope, { rightOpen: workRightOpen, viewer: workViewer, inspectorTab: workInspectorTab, selectedTreeItemId, selectedChapterId })
      try {
        const split = localStorage.getItem(`chevoink:work-split-v2:${taskUiScope}`)
        if (split) localStorage.setItem(`chevoink:work-split-v2:${nextScope}`, split)
      } catch { /* Optional layout persistence. */ }
    }
    if (taskLocationRef.current.novelId === activeNovelId && taskLocationRef.current.taskId === (unassigned ? null : currentTaskWindow?.id)) {
      rememberWorkspaceVisit({ ...makeVisit(currentTaskWindow, workspacePerspective), taskId: createdSession.id, blankTask: false })
      setAgentSessionId(createdSession.id)
      activateTaskWindowId(createdSession.id)
    }
    setAgentTaskWindows((current) =>
      taskLocationRef.current.novelId !== activeNovelId ? current : unassigned ?
        (current.some(task=>task.id===createdSession.id) ? current : [buildAgentTaskWindowFromSession(createdSession),...current])
        : current.map((taskWindow) =>
        taskWindow.id === currentTaskWindow?.id
          ? {
              ...taskWindow,
              id: createdSession.id,
              sessionId: createdSession.id,
              localDraftId: taskWindow.localDraftId ?? taskWindow.id,
              title: taskWindow.customNamed ? taskWindow.title : createdSession.title,
              temporary: false,
              loaded: true,
              updatedAt: createdSession.updatedAt,
              createdAt: createdSession.createdAt,
            }
          : taskWindow,
      ),
    )
    return createdSession.id
  }

  const hasTaskStatus = Boolean(taskUiScope && agentSessionId && loadedAgentSessionId === agentSessionId && agentMessages.length > 0)
    && (hasVisibleWorkspaceChanges || agentTodos.some(item => item.status !== 'cancelled') || pendingChapterReviews.length > 0 || Boolean(pendingPlanReview))

  function renderWritingAgent(
    close?: () => void,
    showCloseAction = true,
    mobileIntegratedHeader = false,
  ) {
    if (sessionResolutionError) return <div role="alert" className="flex h-full flex-col items-center justify-center gap-4 p-6 text-sm text-[var(--text-secondary)]"><p>{sessionResolutionError}</p><button type="button" className="rounded-lg border border-[var(--border-subtle)] px-4 py-2" onClick={() => setSessionResolutionAttempt(value => value + 1)}>重新读取任务</button></div>
    return (
      <AgentPanel
          onCoverModelSelection={handleCoverModelSelection}
          onImportModelSelection={handleImportModelSelection}
          directImport={activeImport?.direct ? activeImport.attachment : undefined}
          voiceScopeKey={taskUiScope}
          mobileScrollbar={!desktopLayout}
          layoutIdentity={desktopLayout ? workspacePerspective : 'mobile'}
          voiceDisabled={studioSettingsOpen || studioQuery.isPlaceholderData}
          sessionId={agentSessionId}
          sessionResolving={agentSessionsResolving}
          taskReadNotice={taskReadNotice?.taskId === activeAgentTaskWindowId ? taskReadNotice : undefined}
          novelId={activeNovelId}
          coverAssets={studioQuery.data?.novel.id === activeNovelId ? studioQuery.data.coverAssets : undefined}
          questionAuthorId={taskUiUserId}
          novelName={currentNovel?.displayTitle?.trim() || currentNovel?.title?.trim() || '未命名作品'}
          initializingNovel={currentNovel ? isBootstrapNovel(currentNovel) : false}
          // 空态推荐只跟作品绑定；重复点击“新对话”不应让四张示例卡片反复换文案。
          emptyStateSeed={activeNovelId}
          chapterId={
            selectedChapterId && !selectedChapterId.startsWith('local-') ? selectedChapterId : null
          }
          activityChapters={activityChapters}
          ensureSession={ensureAgentLoopSession}
          onSessionNamed={(sessionId, title) => {
            setAgentTaskWindows(current => current.map(item => item.sessionId === sessionId && !item.customNamed
              ? { ...item, title } : item))
            void queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] })
          }}
          onGoalSessionCreated={handleGoalSessionCreated}
          onStreamEvent={handleAgentStreamEvent}
          onRemoteTurnCompleted={refreshCompletedRemoteWrites}
          pendingReviewCount={pendingChapterReviews.length + pendingPlanReviews.length}
          reviewBusy={pendingChapterReviewBusy || pendingPlanReviewBusy}
          onApproveAllReviews={handleApproveAllPendingReviews}
          onRejectAllReviews={handleRequestRejectAllPendingReviews}
          onSelectSession={nextSessionId => void handleSelectAgentTaskWindow(nextSessionId)}
          onSessionDeleted={(deletedSessionId) => {
            // 删除会话成功后统一走侧栏同一条善后路径：移除任务窗口（避免僵尸 sessionId 写回快照后反复 404），
            // 删的是当前窗口则回落到最近一个有记录的任务，而不是直接开一个空白对话
            handleAgentTaskDeleted(deletedSessionId)
          }}
          onTaskForked={handleAgentTaskForked}
          onNewSession={handleCreateAgentTaskWindow}
          onWorkspaceRollback={() => void refreshWorkspaceAfterAgentWrite()}
          onClose={showCloseAction ? close : undefined}
          taskStatus={mobileIntegratedHeader ? undefined : {
            available: hasTaskStatus,
            dockId: workspacePerspective === 'work' ? taskDockId : undefined,
            toggle: toggleTaskStatus,
          }}
          mobileIntegratedHeader={mobileIntegratedHeader}
          taskTitle={activeAgentTaskWindow?.title ?? null}
          taskSubtitle={`${novelTitle} · ${workspacePerspective === 'work' ? 'Studio' : 'Editor'}`}
          onPinTask={() => {
            if (!activeAgentTaskWindow?.sessionId) return
            void updateAgentSessionSettings(activeAgentTaskWindow.sessionId, { pinned: true }).then(() => queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] }))
          }}
          onRenameTask={(title) => {
            if (activeAgentTaskWindow) void handleRenameAgentTaskWindow(activeAgentTaskWindow.id, title)
          }}
          onOpenBranches={() => openStudioSettings('operations')}
          showEmptySuggestions={workspacePerspective === 'work'}
          hideHeader={false}
          referenceOptions={composerReferenceOptions}
          onOpenStudioSettings={openStudioSettings}
          onOpenSkills={() => openInspector('skills', mobileIntegratedHeader)}
        />
      )
  }

  function renderCoverToolPanel(modal = false) {
    if (!coverForm || !currentNovel) {
      return null
    }

    const promptForThisWork = coverPromptMutation.variables?.novelId === activeNovelId
    const imageForThisWork = coverImageMutation.variables?.novelId === activeNovelId
    return (
      <CoverPanel
        key={activeNovelId}
        modal={modal}
        coverForm={coverForm}
        coverAssets={coverAssets}
        selectedCover={selectedCover}
        currentCoverId={currentNovel.coverAssetId}
        currentCoverUrl={currentNovel.coverUrl}
        currentCoverPrompt={currentNovel.coverPrompt}
        promptHistoryKey={`chevoink:cover-prompts:${currentNovel.author.id}:${activeNovelId}`}
        lastGeneratedPrompt={promptForThisWork ? coverPromptMutation.data?.prompt : undefined}
        recoveryLabel={recoveryLabel}
        onRecoverImage={recovery ? () => {
          if (!requestStudioPhoneVerification() && currentNovel.id === activeNovelId) {
            coverImageMutation.mutate({ novelId: activeNovelId, draftPrompt: '', recovery })
          }
        } : undefined}
        coverMessage={coverMessage}
        generatingPrompt={promptForThisWork && coverPromptMutation.isPending}
        recoveringImage={imageForThisWork && recoveringImage}
        generatingImage={imageForThisWork && coverImageMutation.isPending && !coverPromptMutation.isPending && !recoveringImage}
        generationStartedAt={coverImageMutation.submittedAt}
        selectingCover={coverSelectMutation.isPending}
        uploadingCover={coverUploadMutation.isPending}
        formatDateTime={formatDateTime}
        onChange={setCoverForm}
        onClearStatus={() => setCoverMessage('')}
        onApplyLocal={async (file) => {
          if (currentNovel.id !== activeNovelId) return false
          try {
            await coverUploadMutation.mutateAsync({ novelId: activeNovelId, file })
            return true
          } catch {
            return false
          }
        }}
        onGenerateImages={async (reference, previousDesign, editOriginal) => {
          if (requestStudioPhoneVerification() || currentNovel.id !== activeNovelId) return false
          try {
            const result = await coverImageMutation.mutateAsync({ novelId: activeNovelId, draftPrompt: coverForm.prompt, reference, previousDesign, editOriginal })
            return result.images.length > 0
          } catch {
            return false
          }
        }}
        onSelectAsset={setSelectedCoverId}
        onApplyAsset={asset => coverSelectMutation.mutate(asset)}
        onDownloadAsset={handleDownloadCoverAsset}
        onClose={modal ? closeToolPanel : pocket.route==='detail'?pocket.back:()=>setMobileView(mobileBackView)}
      />
    )
  }

  // Keep the real chapter mounted under the reveal. A slow refetch must
  // not expose the empty draft between the last ink frame and the editor.
  const awaitingChapter = preview?.chapterId && preview.revision !== undefined && (workDesktop
    ? preview.chapterId === viewerChapterId && workViewerMode === 'chapter' && !workChapterLoadError
      && (chapterViewerLoading || !workChapterDraft || (workChapterDraft.revision ?? 0) < preview.revision)
    : preview.chapterId === selectedChapterId && !chapterQuery.isError
      && (!chapterDraft || chapterDraft.id !== preview.chapterId || (chapterDraft.revision ?? 0) < preview.revision))
  const writing = preview && !savedPlanFiles.some(plan => plan.localDraft && selectedTreeItemId === 'plan:' + plan.id)
    ? <WritePreview key={previewKey} frame={awaitingChapter ? { ...preview, hold: true } : preview} close={closePreview} onDismiss={() => browse(agentRunId)} position={writePosition} layout={workDesktop ? 'work' : desktopLayout ? 'ide' : 'mobile'} /> : null

  // Mobile and IDE use the same editing/review contract; only presentation differs.
  function renderEditor(presentation: Pick<ComponentProps<typeof EditorCanvas>, 'variant' | 'onSelectMobileChapter' | 'mobileScope'> = {}) {
    if (writing) return writing
    return (
    <EditorCanvas
      {...presentation}
      reviewRecoveryScope={taskUiUserId ? JSON.stringify([taskUiUserId, activeNovelId]) : undefined}
      writePosition={writePosition}
      chapterDraft={chapterDraft}
      chapterRecoveryKey={chapterDraftChoice ? undefined : manuscriptKey}
      reviewEvidence={reviewEvidence?.scope === taskUiScope && reviewEvidence?.chapterId === chapterDraft?.id ? reviewEvidence : undefined}
      workspaceDocument={activeWorkspaceDocument}
      chapterLoading={chapterQuery.isLoading}
      chapterErrorMessage={chapterQuery.isError ? chapterSaveMessage : null}
      chapterSaveState={planSaveErrorMessage ? 'error' : chapterSaveState}
      chapterSaveMessage={saveDisplayMessage}
      latestWordCountLabel={latestWordCountLabel}
      selectedCommentCount={activeChapterListItem?.commentCount ?? 0}
      onSelectionChange={handleEditorSelection}
      selection={editorSelection}
      onAddSelection={() => handleAddViewerSelectionToAgent()}
      onAddViewerRange={handleAddViewerSelectionToAgent}
      onSave={() => void persistChapter('manual')}
      onRetryLoad={() => chapterQuery.refetch()}
      onCreateChapter={handleRequestCreateChapter}
      onCreateVolume={handleRequestCreateVolume}
      onOpenChapterSettings={() => setEditorChapterSettingsOpen(true)}
      onOpenPlanSettings={() => {
        if (selectedTreeItemId?.startsWith('plan:')) {
          setPlanSettingsPlanId(selectedTreeItemId.slice('plan:'.length))
        }
      }}
      onPublishNovel={handlePublishNovel}
      novelPublished={novelForm?.status === 'published'}
      onStatusChange={handleEditorStatusChange}
      onChange={handleChapterDraftChange}
      onWorkspaceDocumentChange={handleWorkspaceDocumentChange}
      onEditorBlur={handleEditorBlurFlush}
      pendingChapterReview={activeChapterPendingReview}
      pendingChapterReviewBusy={pendingChapterReviewBusy}
      onKeepPendingReview={() => {
        if (activeChapterPendingReview) {
          handleKeepPendingChapterReview(activeChapterPendingReview)
        }
      }}
      onRevertPendingReview={() => {
        if (activeChapterPendingReview) {
          handleRequestRejectPendingChapterReview(activeChapterPendingReview)
        }
      }}
      onAcceptReviewHunk={(hunkIndex) => {
        if (activeChapterPendingReview) {
          handleAcceptReviewHunk(activeChapterPendingReview, hunkIndex)
        }
      }}
      onRejectReviewHunk={(hunkIndex) => {
        if (activeChapterPendingReview) {
          handleRequestRejectReviewHunk(activeChapterPendingReview, hunkIndex)
        }
      }}
      onAcceptReviewUnit={unit => { if (activeChapterPendingReview) handleAcceptReviewHunk(activeChapterPendingReview, unit, true) }}
      onRejectReviewUnit={unit => { if (activeChapterPendingReview) handleRequestRejectReviewHunk(activeChapterPendingReview, unit, true) }}
      onEditReviewLine={(line, expected, replacement) => activeChapterPendingReview ? handleEditChapterReviewLine(activeChapterPendingReview, line, expected, replacement) : Promise.resolve(false)}
      onEditReviewRange={(expected, content, exact) => activeChapterPendingReview ? handleEditChapterReviewRange(activeChapterPendingReview, expected, content, exact) : Promise.resolve(false)}
      chapterEditHistory={chapterEditHistoryActions}
      reviewFileIndex={activeReviewFileIndex}
      reviewFileCount={reviewFileCount}
      onNavigateReviewFile={handleNavigateReviewFile}
      pendingReviewRemaining={!activeChapterPendingReview && selectedChapterId === reviewHandoffChapterId ? reviewFileCount : 0}
      onGoToNextReviewFile={() => handleNavigateReviewFile(1)}
      pendingPlanReview={activePlanPendingReview}
      streamingContent={activeWorkspaceDocument ? documentStreamingPreview : chapterStreamingPreview}
      writeLocked={activeWorkspaceDocument ? documentStreamingPreview !== undefined : chapterStreamingPreview !== undefined}
      pendingPlanReviewBusy={pendingPlanReviewBusy}
      onKeepPendingPlanReview={handleKeepPendingPlanReview}
      onRevertPendingPlanReview={handleRequestRejectPendingPlanReview}
      onAcceptPlanReviewHunk={handleAcceptPlanReviewHunk}
      onRejectPlanReviewHunk={handleRequestRejectPlanReviewHunk}
      onAcceptPlanReviewUnit={unit => handleAcceptPlanReviewHunk(unit, true)}
      onRejectPlanReviewUnit={unit => handleRequestRejectPlanReviewHunk(unit, true)}
      onEditPlanReviewLine={handleEditPlanReviewLine}
      onEditPlanReviewRange={handleEditPlanReviewRange}
      planEditHistory={planEditHistoryActions}
    />
    )
  }

  function openMobileChapters() {
    setMobileView('chapters')
    selectWorkspacePerspective('ide')
  }

  const memorySessionId = agentStateNovelId === activeNovelId && currentNovel.id === activeNovelId ? agentSessionId : null
  const switchingWork = currentNovel.id !== activeNovelId || studioQuery.isPlaceholderData
  const lockOutgoingContent = (element: HTMLDivElement | null) => { if (element) element.inert = switchingWork }
  const activeImport = importRequest?.novelId === activeNovelId && importRequest.userId === taskUiUserId ? importRequest : null
  const mobileActions: ComponentProps<typeof StudioMobileMenu>['actions'] = [
    { key: 'assistant', sectionLabel: '导航', label: '工作台', icon: MessageSquareText, action: () => { setMobileView('assistant'); selectWorkspacePerspective('work') } },
    { key: 'editor', label: '写作', icon: PenLine, action: () => { setMobileView('editor'); selectWorkspacePerspective('ide') } },
    { key: 'chapters', label: '卷章', icon: BookOpenText, action: () => { setMobileView('chapters'); selectWorkspacePerspective('ide') } },
    { key: 'meta', sectionLabel: '本作品', label: novelTitleMissing ? '去命名作品' : '作品设置', icon: BookOpen, action: () => setMobileView('meta') },
    { key: 'cover', label: '封面工坊', icon: ImagePlus, action: () => setMobileView('cover') },
    ...(featureFlags.memory2
      ? [{ key: 'memory', label: '关系网', icon: Network, action: () => { if (allowInspectorTab('memory')) setMobileView('memory') } }]
      : []),
    { key: 'context', label: '记忆', icon: Brain, action: () => { if (allowInspectorTab('context')) setMobileView('context') } },
    { key: 'skills', label: '作品技能', icon: Wrench, action: () => setMobileView('skills') },
    { key: 'publish', label: novelForm?.status === 'published' ? '更新发布' : '发布作品', icon: Upload, action: () => handlePublishNovel() },
    { key: 'completion', label: novelForm?.status === 'completed' ? '继续连载' : '完结作品', icon: Flag, disabled: !novelForm?.status || novelForm.status === 'archived', action: () => handleToggleNovelCompletion() },
    { key: 'detail', label: '作品页', icon: BookOpenText, action: () => navigate(detailPreviewHref) },
    { key: 'import', label: '一键导入', icon: Upload, action: openNovelImport },
    { key: 'export', label: '一键导出', icon: FolderDown, action: () => openStudioSurface({ kind: 'export' }) },
    { key: 'preview', label: '预览阅读', icon: BookOpen, disabled: !previewHref, action: () => {
      if (previewHref) navigate(previewHref)
      else toast.error('这部作品暂无可预览章节。')
    } },
    { key: 'create-chapter', label: '新建章节', icon: FileText, action: () => handleRequestCreateChapter() },
    // 创作区级（非本作品）入口单独成组：手机没有侧栏账户菜单与 IDE 顶栏「…」菜单，只能落在这里
    { key: 'studio-settings', sectionLabel: '创作区', label: '创作区设置', icon: Settings, action: () => openStudioSettings() },
    { key: 'feedback-suggestion', label: '提交建议', icon: Lightbulb, action: () => setFeedbackKind('suggestion') },
    { key: 'feedback-bug', label: '问题反馈', icon: Bug, action: () => setFeedbackKind('bug') },
    { key: 'exit', label: '退出', icon: LogOut, action: () => navigate('/') },
    // 删除条件与电脑端一致：仅草稿或已下架可删，已发布时仍可点击但只给 toast 提示
    {
      key: 'delete-novel',
      label: '删除作品',
      icon: Trash2,
      action: () => handleRequestDeleteNovel(),
      danger: true,
      disabled: deleteNovelMutation.isPending,
    },
  ]
  const arrivedMobileNovelAction = !switchingWork && pendingMobileNovelAction?.novelId === activeNovelId
    && pendingMobileNovelAction.epoch === workspaceOwnerRef.current.epoch
    ? mobileActions.find(action => action.key === pendingMobileNovelAction.key)
    : undefined
  // Only send offsets from the same saved, visible chapter. A selection
  // may outlive a document switch or belong to an unsaved revision.
  const savedChapter = chapterQuery.data
  const inkChapter = readingChapter && workPanelReady && !switchingWork && !chapterQuery.isError &&
    !studioSettings && !chapterStreamingPreview && savedChapter && savedChapter.novelId === activeNovelId &&
    savedChapter.id === selectedChapterId && selectionChapter?.id === savedChapter.id && !selectionChapter.localOnly &&
    selectionChapter.revision === savedChapter.revision && selectionChapter.content === savedChapter.content &&
    Number.isSafeInteger(Date.parse(savedChapter.updatedAt)) && Date.parse(savedChapter.updatedAt) >= 0
    ? { id: savedChapter.id, savedAt: Date.parse(savedChapter.updatedAt),
        ...(capturedSelection?.source === selectionSource && editorSelection.start >= 0 &&
          editorSelection.end > editorSelection.start && editorSelection.end <= savedChapter.content.length &&
          savedChapter.content.slice(editorSelection.start, editorSelection.end) === editorSelection.text &&
          { start: editorSelection.start, end: editorSelection.end }) } : undefined
  const inkOutlet = <InkWorkspace prewarm={pocket.adjacentEnabled && !desktopLayout} chapter={inkChapter} setting={studioSettings?.section} phone={pocket.phone} sessionId={activeAgentTaskWindow?.sessionId ?? undefined} workspace={{
    owner: taskUiUserId, novelId: activeNovelId, sessionId: agentSessionId, draftScope: taskUiScope,
    ready: workPanelReady && !switchingWork && !agentSessionsResolving && !sessionResolutionError && !workspaceDialogBusy &&
      !studioQuery.isError && activeAgentTaskWindow?.sessionId === agentSessionId,
    dual: featureFlags.dualWorkspace, perspective: workspacePerspective,
    change: value => {
      setWorkspacePerspective(value)
      if (!desktopLayout) setMobileView(value === 'work' ? 'assistant' : 'editor')
      rememberWorkspaceVisit(makeVisit(activeAgentTaskWindow, value))
    },
  }} onOpen={() => {
    if (ink?.full && !studioSettings) return
    const prior = makeVisit(activeAgentTaskWindow, workspacePerspective)
    rememberWorkspaceVisit(prior)
    const params = new URLSearchParams(searchParams)
    params.delete('session')
    params.set('assistant', 'ink')
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, {
      state: { ...location.state, workspaceVisit: prior, studioSurface: undefined }, preventScrollReset: true,
    })
  }} onSettings={() => openStudioSettings('companion')} onFollow={(path, sessionId) => {
    const base = '/studio/novel/' + activeNovelId
    const sameWork = path === base || path.startsWith(base + '?')
    if (agentRunState.active && (!sameWork || (sessionId && sessionId !== agentSessionId))) {
      toast.info('当前任务正在生成，请稍后再切换。')
      return 'blocked'
    }
    const link = inkWorkspaceLink(path, activeNovelId, agentSessionId, agentTaskWindows)
    if (link) {
      if (switchingWork || workspaceDialogBusy || agentStateNovelId !== activeNovelId || sameWork && agentSessionsResolving) {
        toast.info('创作区正在切换，请稍后再试。')
        return 'blocked'
      }
      // Reuse the editor's chapter, plan and settings save barrier even for
      // same-work jumps. A late save must not redirect a newer visit.
      const visit = location
      void switchWorkspaceNovel(link.work, sessionId, undefined, () => {
        if (surfaceLocation.current !== visit) return
        if (link.kind === 'route') navigate(link.path)
        else if (link.sessionId) void selectAgentTaskWindowFromToolRef.current(link.sessionId, { document: link.document })
        else pushWorkspaceVisit(activeAgentTaskWindow, workspacePerspective, link.document)
      })
      return 'selected'
    }
    if (!sameWork || !sessionId) return
    // Session query parameters hydrate a new workspace only. In a mounted
    // work, use the sidebar's draft-safe selector, including its error path.
    if (agentSessionsResolving || switchingWork || workspaceDialogBusy || agentStateNovelId !== activeNovelId) {
      toast.info('创作区正在切换，请稍后再试。')
      return 'blocked'
    }
    if (!desktopLayout) setMobileView('assistant')
    else if (workspacePerspective === 'ide') setIdeAgentOpen(true)
    void handleSelectAgentTaskWindow(sessionId)
    return 'selected'
  }} />
  const renderMobileHeader = (view: MobileView, systemSurface = true) => (
    <StudioMobileHeader
              work={view==='editor'?{
                title:novelForm?.title.trim()||currentNovel.title||'未命名作品',
                busy:switchingWork,open:pocket.openWork,
              }:undefined}
            view={view}
            systemSurface={systemSurface}
            onBack={() => pocket.route==="detail" ? pocket.back() : setMobileView(mobileBackView)}
            backLabel={pocket.route==='detail'?'返回更多':mobileBackView === 'editor' ? '返回写作' : '返回工作台'}
            onExit={() => navigate('/')}
          />
  )
  // Keep the conversation/editor mounted when unfolding changes the swipe
  // backing. Compact web already has its insets on the shared parent.
  const mobilePaneBody = (children: ReactNode) => (
    <div key="body" data-studio-tab-body={mobileMotion || undefined} className={mobileMotion
      ? 'mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col pl-[var(--safe-left,0px)] pr-[var(--safe-right,0px)]'
      : 'contents'}>{children}</div>
  )
  const mobileConversationOwner = workspaceOwnerRef.current
  const chapterCopiesPanel = taskUiUserId && workPanelReady && <ChapterLocalCopies ref={localCopies} key={JSON.stringify([taskUiUserId, activeNovelId])}
    userId={taskUiUserId} novelId={activeNovelId} chapters={chapters} mobile={!desktopLayout}
    showTrigger={!ink?.full && !studioSurface && !studioSettingsOpen && !switchingWork && (desktopLayout ||
      (!mobileMoreOpen && !pocket.visible && (mobileView === 'editor' || mobileView === 'chapters')))}
    keep={persistChapter.keepLocal} openEditor={({ key, copy, chapterId }) => {
      if (novelChapterCopies(taskUiUserId, activeNovelId, chapterId).some(entry => entry.copy.slot === copy.slot && !entry.kept)) {
        reopenChapterCopy(key, copy)
        bumpChapterRecoveryVersion(version => version + 1)
        handleSelectWorkChapter(chapterId)
      }
    }} />
  return (
    <>
      <div
        className={cn('studio-workspace flex h-full min-h-0 flex-col overflow-hidden bg-[var(--app-bg)]', !desktopLayout && (ink?.full || pocket.adjacentEnabled) && 'relative')}
        data-platform={platformCapabilities.native ? 'app' : 'web'}
        data-visual-viewport={platformCapabilities.visualViewport ? 'supported' : 'fallback'}
        data-studio-rail={pocket.rail || undefined}
        ref={mobileSwipe.workspace}
        data-pocket-adjacent={pocket.adjacentEnabled && !desktopLayout || undefined}
        data-pocket-active={pocket.adjacentEnabled && !desktopLayout ? pocket.active : undefined}
        data-pocket-drawer-open={pocket.adjacentEnabled && !desktopLayout ? mobileMoreOpen : undefined}
        {...(!desktopLayout && pocket.adjacentEnabled ? mobileSwipe.handlers : {})}
      >
        <SiteAnnouncements scope="studio" ready={workPanelReady && !switchingWork && !agentSessionsResolving && !studioSettingsOpen} />
        {!desktopLayout && inkOutlet}
        {!desktopLayout && pocket.phone && <>
          {/* Shared across all four tabs, outside their animated and lazy content. */}
          {!studioSurface && (pocket.ink || pocket.route === 'tools' || (!pocket.route && mobilePrimary)) && (
            <button type="button" className="ink-round ink-navigation-trigger" data-studio-mobile-primary-control
              aria-label="打开创作区导航" aria-controls="studio-mobile-navigation" aria-haspopup="dialog"
              aria-expanded={mobileMoreOpen} onClick={() => setMobileMoreOpen(true)}
              {...(mobileMoreOpen ? { inert: '' as const } : {})} />
          )}
          <PocketTools nav={pocket} title={novelForm?.title.trim()||currentNovel.title||'未命名作品'}
            key={activeNovelId} switchingWork={switchingWork} canOpen={allowInspectorTab}
            metadata={<Suspense fallback={<StudioPaneSkeleton label="正在打开作品管理" />}><MetaPanel
                  mobile
                  novelForm={novelForm}
                  coverUrl={currentNovel.coverUrl}
                  message={novelSaveState === 'idle' ? '' : novelSaveDisplayMessage}
                  saving={saveNovelMutation.isPending}
                  onChange={setNovelForm}
                  onRequestVisibilityAction={handleRequestNovelVisibilityAction}
                  onRequestStatusAction={handleRequestNovelStatusAction}
                  detailPreviewHref={detailPreviewHref}
                  onOpenCover={()=>{pocket.enter('cover');setMobileView('cover')}}
                  onCoverFile={handleOpenCoverCropDialog}
                  onSave={handleSaveNovel}
                  onRequestDelete={handleRequestDeleteNovel}
                  deleting={deleteNovelMutation.isPending}
                  onClose={pocket.back}
                /></Suspense>} owner={taskUiUserId??undefined} actions={mobileActions} settings={()=>openStudioSettings()} voiceSettings={()=>openStudioSettings('language-packs')} operations={()=>openStudioSettings('operations')}/>
          <PhoneTabs nav={pocket} />
        </>}
        {!desktopLayout && <div
          ref={mobileSwipe.root}
          data-mobile-page={pocket.phone ? mobileView : undefined}
          data-phone-route={pocket.route||undefined}
          aria-hidden={ink?.full && !pocket.adjacentEnabled || undefined}
          style={ink?.full && !pocket.adjacentEnabled ? { visibility: 'hidden' } : undefined}
          data-studio-content-focus tabIndex={-1}
          className={cn('flex min-h-0 flex-1 flex-col', mobileMotion && 'studio-mobile-motion')}
          data-primary-view={mobileMotion && mobilePrimary ? mobileView : undefined}
          data-native-primary-panes={ownPrimaryHeaders || undefined}
          data-drawer-open={mobileMotion ? mobileMoreOpen : undefined}
          {...(!pocket.adjacentEnabled ? mobileSwipe.handlers : {})}
        >
          <div
            ref={node=>{pocket.content.current=node;node?.toggleAttribute('inert', (mobileMotion||pocket.phone) && (mobileMoreOpen||pocket.visible||!!ink?.full))}}
            className="studio-mobile-motion-main flex min-h-0 flex-1 flex-col"
          >
          {arrivedMobileNovelAction && <MobileNovelActionHandoff key={arrivedMobileNovelAction.key} run={() => {
            setPendingMobileNovelAction(null)
            arrivedMobileNovelAction.action()
          }} />}
          {!ownPrimaryHeaders && mobileView !== 'cover' && renderMobileHeader(mobileView)}
          {!ownPrimaryHeaders && chapterCopiesPanel}
          <div ref={lockOutgoingContent} aria-busy={switchingWork} className={cn('mx-auto flex min-h-0 w-full flex-1 flex-col', ownPrimaryHeaders ? 'max-w-none' : 'max-w-3xl pl-[var(--safe-left,0px)] pr-[var(--safe-right,0px)]', mobileMotion && mobilePrimary && 'studio-mobile-tab-pages')}>
            <Suspense fallback={<StudioPaneSkeleton label="正在打开创作面板" />}>

            {mobileView === 'editor' || (mobileMotion && mobilePrimary && mobileSwipe.showEditor) ? (
              <div
                ref={node => { node?.toggleAttribute('inert', mobileMotion && mobileView !== 'editor') }}
                data-page="editor"
                className={cn('flex min-h-0 flex-1 flex-col', mobileMotion && 'studio-mobile-tab-page')}
              >
                <FoldActions page="editor" enabled={pocket.rail} active={pocket.active === 'editor'}>
                  {ownPrimaryHeaders && renderMobileHeader('editor', pocket.active === 'editor')}
                  {ownPrimaryHeaders && chapterCopiesPanel}
                  {mobilePaneBody(<>{!chapterDraft || activeWorkspaceDocument ? (
                    <div data-studio-region="mobile-writing-navigation" className="flex min-h-11 shrink-0 items-center border-b border-[var(--border-subtle)] px-3">
                      <button type="button" onClick={openMobileChapters} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md px-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-muted)] active:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] motion-reduce:transition-none">
                        <BookOpenText aria-hidden="true" className="h-4 w-4 shrink-0" /><span>选择章节</span>
                      </button>
                      <span className="ml-3 min-w-0 truncate text-xs text-[var(--text-tertiary)]">{activeWorkspaceDocument?.title || activeChapterListItem?.title || '正文与卷章'}</span>
                    </div>
                  ) : null}
                  {renderEditor({ variant: 'mobile', onSelectMobileChapter: openMobileChapters, mobileScope: taskUiScope })}</>)}
                </FoldActions>
              </div>
            ) : null}

            {mobileView === 'chapters' ? (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
                <ChapterSidebar
                  onRefreshTree={refreshTree}
                  taskScope={taskUiScope}
                  embedded
                  chapters={chapters}
                  volumes={volumes}
                  savedPlans={savedPlanFiles}
                  selectedChapterId={selectedChapterId}
                  selectedTreeItemId={selectedTreeItemId}
                  catalogPreview={catalogPreview}
                  novelWordCountLabel={wordCountLabel}
                  chapterCountLabel={chapterCountLabel}
                  novelTitle={novelTitle}
                  activeCoverLabel={coverLabel}
                  onSelectChapter={handleSelectChapter}
                  onPrepareChapter={prepareChapter}
                  onSelectPlan={handleSelectPlanFromTree}
                  onOpenChapterSettings={(chapterId) => handleSelectChapter(chapterId, { openSettings: true })}
                  onOpenVolumeSettings={handleOpenVolumeSettings}
                  onOpenPlanSettings={setPlanSettingsPlanId}
                  onSelectCatalog={handleSelectCatalogFromTree}
                  onCreateChapter={handleRequestCreateChapter}
                  onCreateVolume={handleRequestCreateVolume}
                  onCreatePlan={handleRequestCreatePlan}
                  onCreatePlanKind={(kind, parentPlanId) => { void handleCreatePlanFile(kind, parentPlanId).catch(() => {}) }}
                  onCreateChapterInVolume={handleRequestCreateChapterInVolume}
                  onOpenNovelSettings={() => { setActiveToolPanel('meta'); setMobileView('meta') }}
                  onRequestDeleteChapter={handleRequestDeleteChapterById}
                  onRequestDeletePlan={handleRequestDeletePlan}
                  onRenameChapterTitle={(chapterId, title) => void handleRenameChapterById(chapterId, title)}
                  onRenamePlanTitle={handleRenamePlan}
                  onMoveChapter={handleMoveChapterInTree}
                  onMovePlan={handleMovePlanInTree}
                />
              </div>
            ) : null}

            {/* Keep the one mobile conversation connected while the author edits. */}
            <div
              ref={node => { node?.toggleAttribute('inert', mobileMotion && mobileView !== 'assistant') }}
              data-page="assistant"
              className={cn('z-20 min-h-0 flex-1 flex-col overflow-visible', mobileMotion && mobilePrimary ? 'studio-mobile-tab-page flex' : cn('relative', mobileView === 'assistant' ? 'flex' : 'hidden'))}
            >
              <FoldActions page="assistant" enabled={pocket.rail} active={pocket.active === 'assistant'}>
                {ownPrimaryHeaders && renderMobileHeader('assistant', pocket.active === 'assistant')}
                {mobilePaneBody(renderWritingAgent(undefined, false, true))}
              </FoldActions>
            </div>

            {mobileView === 'memory' && !phoneRequired && featureFlags.memory2 ? (
              <div className="min-h-0 flex-1 overflow-hidden border-t border-[var(--border-subtle)]">
                {pocket.phone?<AgentMemoryCenter pocket withGraph initialGraph sessionId={memorySessionId} novelId={currentNovel.id} active={agentRunState.active} scrollable={false} onOpenDetail={openContextDetails}/>:<MemoryGraph key={currentNovel.id} novelId={currentNovel.id} active={agentRunState.active} />}
              </div>
            ) : null}

            {mobileView === 'context' && !phoneRequired ? (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-[var(--border-subtle)]">
                <AgentMemoryCenter pocket={pocket.phone} withGraph={!!featureFlags.memory2} sessionId={memorySessionId} novelId={currentNovel.id} active={agentRunState.active} scrollable={false} onOpenDetail={openContextDetails} />
              </div>
            ) : null}

            {mobileView === 'skills' ? (
              <div className="min-h-0 flex-1 overflow-hidden border-t border-[var(--border-subtle)]">
                <SkillsPanel novelId={currentNovel.id} key={currentNovel.id} chapters={chapters} model={coverWriter?.scope === coverScope ? coverWriter.selection : undefined} />
              </div>
            ) : null}

            {mobileView === 'cover' ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {renderCoverToolPanel()}
              </div>
            ) : null}

            {mobileView === 'meta' ? (
              <div className="min-h-0 flex-1 overflow-hidden">
                <MetaPanel
                  mobile
                  novelForm={novelForm}
                  coverUrl={currentNovel.coverUrl}
                  message={novelSaveState === 'idle' ? '' : novelSaveDisplayMessage}
                  saving={saveNovelMutation.isPending}
                  onChange={setNovelForm}
                  onRequestVisibilityAction={handleRequestNovelVisibilityAction}
                  onRequestStatusAction={handleRequestNovelStatusAction}
                  detailPreviewHref={detailPreviewHref}
                  onOpenCover={() => setMobileView('cover')}
                  onCoverFile={handleOpenCoverCropDialog}
                  onSave={handleSaveNovel}
                  onRequestDelete={handleRequestDeleteNovel}
                  deleting={deleteNovelMutation.isPending}
                  onClose={() => setMobileView('assistant')}
                />
              </div>
            ) : null}
            </Suspense>
          </div>

          </div>
          <StudioMobileNavigation
            shortcuts={pocket.phone?<PhoneTabs nav={pocket} drawer/>:undefined}
            push={mobileMotion && (pocket.adjacentEnabled || !ink?.full && !pocket.visible)}
            open={mobileMoreOpen}
            onClose={() => setMobileMoreOpen(false)}
            onClosed={openFeedbackAfterNavigation}
            onCreateNovel={handleCreateWorkspaceNovel}
            creatingNovel={createNovelMutation.isPending}
            onOpenSettings={() => pocket.openSettings(()=>openStudioSettings())}
            accountCard={<StudioMobileAccountCard pocket={pocket.phone} onManageUsage={() => {
              setMobileMoreOpen(false)
              openStudioSettings('usage')
            }} onOpenProfile={() => {
              setMobileMoreOpen(false)
              openStudioSettings('profile')
            }} onFeedback={kind => {
              feedbackAfterNavigation.current = kind
              setMobileMoreOpen(false)
            }} />}
          >
            {search => <StudioMobileMenu
              currentNovel={currentNovel}
              novels={novelOptions}
              loading={myNovelsQuery.isLoading}
              busy={createNovelMutation.isPending}
              view={mobileView}
              search={search}
              viewerId={taskUiUserId ?? ''}
              recentSessions={navigationSessionsQuery.data?.items ?? []}
              activeSessionId={agentSessionId ?? activeAgentTaskWindowId}
              onCreateSessionInNovel={handleCreateTaskInNovel}
              onClose={() => setMobileMoreOpen(false)}
              onSelectNovel={id=>{pocket.leave();handleSelectWorkspaceNovel(id)}}
              onSelectNovelAction={(...args)=>{pocket.leave();handleSelectMobileNovelAction(...args)}}
              onSelectSession={session => {
                pocket.leave()
                setMobileView('assistant')
                setWorkspacePerspective('work')
                if (session.novelId === activeNovelId) void handleSelectAgentTaskWindow(session.id, { perspective: 'work' })
                else void switchWorkspaceNovel(session.novelId, session.id)
              }}
              onSessionChange={({ action, session }) => {
                if (useShellStore.getState().sessionUser?.id !== session.userId) return
                const removed = action === 'delete' || action === 'archive'
                queryClient.setQueryData<{ items: AgentSession[] }>(['agent', 'sessions', 'workspace-navigation'], current => current && ({
                  items: removed
                    ? current.items.filter(item => item.id !== session.id)
                    : current.items.map(item => item.id === session.id ? { ...session, novelTitle: session.novelTitle ?? item.novelTitle } : item),
                }))
                if (workspaceOwnerRef.current !== mobileConversationOwner) return
                if (action === 'delete') handleAgentTaskDeleted(session.id)
                else if (action === 'archive') handleAgentTaskArchived(session.id)
                else if (action === 'rename') setAgentTaskWindows(current => current.map(item =>
                  item.sessionId === session.id ? { ...item, title: session.title, customNamed: true, updatedAt: session.updatedAt } : item,
                ))
              }}
              onCreateNovel={handleCreateWorkspaceNovel}
              actions={mobileActions}
            />}
          </StudioMobileNavigation>
        </div>}

        {desktopLayout && <div className="studio-desktop-shell flex min-h-0 flex-1 flex-col" data-native-tablet-landscape={nativeTabletLandscape || undefined}>
          <StudioCommandBar
            onSettings={() => openStudioSettings()}
            onChat={agentRunState.active ? undefined : handleCreateAgentTaskWindow}
            key={activeNovelId}
            switchingWork={switchingWork}
            surfaceOpen={Boolean(studioSurface || workspaceDialog || visibleDeleteNovel)}
            onDismissTransient={visibleDeleteNovel ? () => setDeleteNovelTarget(null) : workspaceDialog ? () => setWorkspaceDialog(null) : undefined}
            historyBlocked={workspaceDialogBusy || deleteNovelMutation.isPending}
            workspaceControls={workspacePerspective === 'ide'}
            workspaceSidebarOpen={sidebarExpanded}
            onWorkspaceSidebarToggle={toggleWorkspaceSidebar}
            sidebarToggleInRail={nativeTabletLandscape}
            perspective={workspacePerspective}
            perspectiveSwitchEnabled={featureFlags.dualWorkspace}
            onPerspectiveChange={selectWorkspacePerspective}
            currentNovelId={currentNovel.id}
            novelTitle={novelTitle}
            novelOptions={activeNovelOptions}
            novelsLoading={myNovelsQuery.isLoading}
            switchingNovel={createNovelMutation.isPending}
            onSelectNovel={handleSelectWorkspaceNovel}
            onCreateNovel={handleCreateWorkspaceNovel}
            onPublish={handlePublishNovel}
            onOpenCover={() => openStudioSurface({ kind: 'cover' })}
            onOpenMeta={() => openStudioSurface({ kind: 'meta' })}
            documents={{ chapters, volumes, plans: agentStateNovelId === activeNovelId ? savedPlanFiles : [], plansLoaded: plansLoadedNovelId === activeNovelId }}
            onOpenChapterSettings={id => handleSelectChapter(id, { openSettings: true })}
            onOpenPlanSettings={setPlanSettingsPlanId}
            onExport={() => openStudioSurface({ kind: 'export' })}
            onImport={openNovelImport}
            onDeleteNovel={handleRequestDeleteNovel}
            onCreateVolume={handleRequestCreateVolume}
            onCreateChapter={handleRequestCreateChapter}
            onCreatePlan={handleRequestCreatePlan}
            previewHref={previewHref}
            detailPreviewHref={detailPreviewHref}
            published={novelForm?.status === 'published'}
            novelStatus={novelForm?.status}
            onToggleNovelCompletion={handleToggleNovelCompletion}
          />
          {chapterCopiesPanel}
          <div className="flex min-h-0 flex-1">
            <StudioDesktopRail sidebarToggle={nativeTabletLandscape ? {
              open: sidebarExpanded, onToggle: toggleWorkspaceSidebar,
              disabled: Boolean(switchingWork || studioSurface || workspaceDialog || visibleDeleteNovel),
            } : undefined} onOpenSettings={(section, trigger) => {
              settingsTrigger.current = trigger
              openStudioSettings(section)
            }} onInvite={() => openStudioSurface({ kind: 'invite' })}
              ide={workspacePerspective === 'ide' ? {
                tab: ideSidebarTab, open: ideTreeOpen,
                onToggle: () => setIdeTreeOpen(value => !value),
                onSelect: tab => { if (!allowInspectorTab(tab)) return; setIdeSidebarTab(tab); setIdeTreeOpen(true) },
              } : undefined}
            />
            <StudioDesktopContent inactive={Boolean(studioSettingsOpen)}>
          {workspacePerspective === 'work' ? <StudioWorkspaceSidebar
            open={workspaceSidebarOpen}
            onOpenChange={setWorkspaceSidebarOpen}
            onWidthChange={setWorkspaceSidebarWidth}
            perspective={workspacePerspective}
            perspectiveSwitchEnabled={featureFlags.dualWorkspace}
            onPerspectiveChange={selectWorkspacePerspective}
            currentNovelId={activeNovelId}
            currentNovelTitle={novelTitle}
            novels={novelOptions}
            novelsLoading={myNovelsQuery.isLoading}
            switchingNovel={createNovelMutation.isPending}
            currentTasks={agentTaskSidebarItems}
            currentTasksNovelId={agentStateNovelId}
            activeTaskId={(routeTaskId || agentStateNovelId === activeNovelId) ? viewedTaskId : null}
            taskSwitchLocked={agentRunState.active}
            onSelectNovel={handleSelectWorkspaceNovel}
            onCreateNovel={handleCreateWorkspaceNovel}
            onCreateTask={handleCreateAgentTaskWindow}
            onSelectTask={(taskId, taskNovelId) => {
              if (taskNovelId === activeNovelId) void handleSelectAgentTaskWindow(taskId)
              else void switchWorkspaceNovel(taskNovelId, taskId)
            }}
            onRenameTask={(taskId, title) => void handleRenameAgentTaskWindow(taskId, title)}
            onCreateTaskInNovel={handleCreateTaskInNovel}
            onTaskDeleted={handleAgentTaskDeleted}
            onTaskForked={handleAgentTaskForked}
            onNovelDeleted={(deletedNovelId) => void handleNovelDeletedFromSidebar(deletedNovelId)}
            onNovelArchived={handleNovelArchivedFromSidebar}
            currentNovelStatus={novelForm?.status}
            onOpenNovelMeta={() => openStudioSurface({ kind: 'meta' })}
            onExportNovel={() => openStudioSurface({ kind: 'export' })}
            onImportNovel={openNovelImport}
            onPublishNovel={handlePublishNovel}
            onToggleNovelCompletion={handleToggleNovelCompletion}
          /> : null}
          <div ref={lockOutgoingContent} aria-busy={switchingWork} className="flex min-w-0 flex-1 flex-col">
          <div className="studio-canvas-frame relative min-h-0 flex-1 overflow-hidden">
            {inkOutlet}
            <div key={workspacePerspective} data-studio-perspective={workspacePerspective} aria-hidden={ink?.full || undefined} style={ink?.full ? { visibility: 'hidden' } : undefined} className="studio-perspective-enter h-full min-h-0">
            {featureFlags.dualWorkspace && workspacePerspective === 'work' ? (
              <WorkPerspective
                sidebarOpen={workspaceSidebarOpen}
                onSidebarChange={setWorkspaceSidebarOpen}
                conversationRail={<AgentConversationRail conversations={agentConversationRailItems} onSelectConversation={(messageId) => window.dispatchEvent(new CustomEvent('chevoink:agent-conversation-navigate', { detail: { messageId } }))} />}
                conversation={<div ref={attachDesktopConversation} className="work-agent-frame h-full min-h-0 w-full pb-2" />}
                onConversationLayout={setWorkConversation}
                activityDockId={taskDockId}
                activityDockExpanded={taskStatusExpanded}
                activityDock={hasTaskStatus ? <div className="flex h-full min-h-0 flex-col"><div className="studio-popover-glass rounded-[20px] p-3"><p className="px-2 pb-1 pt-1 text-sm font-semibold text-[var(--text-secondary)]">任务状态</p><AgentActivityBar
                  activities={workspaceActivities}
                  activitiesVersion={workspaceActivitiesVersion}
                  todos={agentTodos}
                  todosVersion={agentTodosVersion}
                  runActive={activityRunActive}
                  pendingReviewCount={pendingChapterReviews.length + pendingPlanReviews.length}
                  reviewBusy={pendingChapterReviewBusy || pendingPlanReviewBusy}
                  onApproveAllReviews={handleApproveAllPendingReviews}
                  onRejectAllReviews={handleRequestRejectAllPendingReviews}
                  appearance="dock"
                /></div></div> : undefined}
                inspector={<WorkInspector
                  tab={workInspectorTab}
                  onTabChange={tab => { if (allowInspectorTab(tab)) setWorkInspectorTab(tab) }}
                  workTree={<ChapterSidebar
                  onRefreshTree={refreshTree}
                  taskScope={taskUiScope}
                    embedded chapters={chapters} volumes={volumes} savedPlans={savedPlanFiles}
                    selectedChapterId={workPanelReady ? selectedChapterId : null} selectedTreeItemId={workPanelReady ? selectedTreeItemId : null}
                    catalogPreview={catalogPreview} novelWordCountLabel={wordCountLabel}
                    chapterCountLabel={chapterCountLabel} novelTitle={novelTitle} activeCoverLabel={coverLabel}
                    onSelectChapter={handleSelectWorkChapter} onPrepareChapter={prepareChapter} onSelectPlan={handleSelectPlanFromTree}
                    onOpenChapterSettings={(chapterId) => handleSelectChapter(chapterId, { openSettings: true })}
                    onOpenVolumeSettings={handleOpenVolumeSettings}
                    onOpenPlanSettings={setPlanSettingsPlanId} onSelectCatalog={handleSelectCatalogFromTree}
                    onCreateVolume={handleRequestCreateVolume} onCreateChapter={handleRequestCreateChapter} onCreatePlan={handleRequestCreatePlan}
                    onCreatePlanKind={(kind, parentPlanId) => { void handleCreatePlanFile(kind, parentPlanId).catch(() => {}) }}
                    onCreateChapterInVolume={handleRequestCreateChapterInVolume}
                    onOpenNovelSettings={() => { setActiveToolPanel('meta'); setMobileView('meta') }}
                    onRequestDeleteChapter={handleRequestDeleteChapterById} onRequestDeletePlan={handleRequestDeletePlan}
                    onRenameChapterTitle={(chapterId, title) => void handleRenameChapterById(chapterId, title)}
                    onRenamePlanTitle={handleRenamePlan}
                    onMoveChapter={handleMoveChapterInTree} onMovePlan={handleMovePlanInTree}
                  />}
                  novelTitle={novelTitle} volumeTitle={activeVolumeTitle} chapterTitle={chapterTitle} chapterCount={chapters.length}
                  wordCount={latestWordCountLabel}
                  pendingReviewCount={pendingChapterReviews.length + pendingPlanReviews.length}
                  activeArtifactTitle={agentArtifacts.find((artifact) => artifact.id === activeAgentArtifactId)?.title ?? null}
                  selectedTextLength={editorSelection.text.length}
                  activities={workspaceActivities}
                  volumes={volumes}
                  chapters={chapters}
                  plans={savedPlanFiles}
                  projectNotes={projectNotes}
                  activeTaskTitle={activeAgentTaskWindow?.title ?? null}
                  taskCount={agentTaskSidebarItems.length}
                  memoryGraph={!phoneRequired && featureFlags.memory2 ? <MemoryGraph key={currentNovel.id} novelId={currentNovel.id} active={agentRunState.active} /> : null}
                  skillsPanel={<SkillsPanel novelId={currentNovel.id} key={currentNovel.id} chapters={chapters} model={coverWriter?.scope === coverScope ? coverWriter.selection : undefined} />}
                  contextPanel={!phoneRequired && <AgentMemoryCenter sessionId={memorySessionId} novelId={currentNovel.id} active={agentRunState.active} onOpenDetail={openContextDetails} />}
                />}
                viewer={writing || workViewerMode ? <div className="relative h-full min-h-0">
                  {writing && <div className="absolute inset-0 z-10">{writing}</div>}
                  {workViewerMode && <StudioChapterViewer
                  reviewRecoveryScope={taskUiUserId ? JSON.stringify([taskUiUserId, activeNovelId]) : undefined}
                  onRefresh={async () => {
                    const owner = workspaceOwnerRef.current
                    try {
                      if (workViewerMode === 'chapter') {
                        if (bufferedEditor.current() || workChapterDraft?.id.startsWith('local-')) {
                          toast.info('请先保存当前草稿。')
                          return
                        }
                        await chapterQuery.refetch({ throwOnError: true })
                      } else if (activeWorkspaceDocument?.kind === 'plan') {
                        if (!await loadPlanLinks()) return
                      } else {
                        await refreshWorkspaceAfterAgentWrite(true)
                      }
                      if (owner === workspaceOwnerRef.current) toast.success('查看器已刷新')
                    } catch {
                      if (owner === workspaceOwnerRef.current) toast.error('刷新失败，请重试。')
                    }
                  }}
                  lineActions={{
                    onAdd: handleAddViewerSelectionToAgent,
                    history: viewerHistory,
                    editHistory: workViewerMode === 'chapter' ? chapterEditHistoryActions : workViewerMode === 'document' && activeWorkspaceDocument?.kind === 'plan' ? planEditHistoryActions : undefined,
                    review: workViewerMode === 'chapter' && activeChapterPendingReview && workChapterDraft?.id === activeChapterPendingReview.chapterId
                      && workChapterDraft.content === activeChapterPendingReview.after.content && !chapterDirty && !chapterDraftChoice
                      ? {
                        before: activeChapterPendingReview.before?.content ?? '', after: activeChapterPendingReview.after.content,
                        alignment: activeChapterPendingReview.alignment,
                        ...chapterEditHistoryActions,
                        busy: pendingChapterReviewBusy, accept: () => handleKeepPendingChapterReview(activeChapterPendingReview),
                        reject: () => handleRequestRejectPendingChapterReview(activeChapterPendingReview),
                        acceptUnit: unit => handleAcceptReviewHunk(activeChapterPendingReview, unit, true),
                        rejectUnit: unit => handleRequestRejectReviewHunk(activeChapterPendingReview, unit, true),
                        editLine: (line, expected, replacement) => handleEditChapterReviewLine(activeChapterPendingReview, line, expected, replacement),
                        editRange: (expected, content, exact) => handleEditChapterReviewRange(activeChapterPendingReview, expected, content, exact),
                      } : workViewerMode === 'document' && activePlanPendingReview && activeWorkspaceDocument?.content === activePlanPendingReview.after
                        ? {
                          before: activePlanPendingReview.before, after: activePlanPendingReview.after, busy: pendingPlanReviewBusy,
                          alignment: activePlanPendingReview.alignment,
                          ...planEditHistoryActions,
                          accept: handleKeepPendingPlanReview, reject: handleRequestRejectPendingPlanReview,
                          acceptUnit: unit => handleAcceptPlanReviewHunk(unit, true),
                          rejectUnit: unit => handleRequestRejectPlanReviewHunk(unit, true),
                          editLine: handleEditPlanReviewLine, editRange: handleEditPlanReviewRange,
                        } : undefined,
                  }}
                  covered={Boolean(writing)}
                  writePosition={writePosition}
                  positionScope={taskUiScope}
                  chapterRecoveryKey={chapterDraftChoice ? undefined : manuscriptKey}
                  reviewEvidence={reviewEvidence?.scope === taskUiScope && reviewEvidence?.chapterId === workChapterDraft?.id ? reviewEvidence : undefined}
                  draft={workChapterDraft}
                  pendingChapterTitle={workViewerMode === 'chapter' ? chapters.find(chapter => chapter.id === viewerChapterId)?.title : undefined}
                  workspaceDocument={workViewerMode === 'document' ? activeWorkspaceDocument : null}
                  loading={workViewerMode === 'chapter' ? !workChapterDraft && !workChapterLoadError : plansLoadedNovelId !== activeNovelId || agentSessionsResolving}
                  selection={editorSelection}
                  errorMessage={workChapterLoadError}
                  onRetryLoad={() => void chapterQuery.refetch()}
                  onChange={handleChapterDraftChange} onSelectionChange={handleEditorSelection}
                  onWorkspaceDocumentChange={handleWorkspaceDocumentChange}
                  onAddSelection={() => handleAddViewerSelectionToAgent()}
                  onCreateVolume={handleRequestCreateVolume} onCreateChapter={handleRequestCreateChapter}
                  onClose={() => setWorkViewer(null)}
                  onBlur={handleEditorBlurFlush}
                  streamingContent={writing ? undefined : workViewerStreamingPreview}
                  restoredDraft={restoredDraft}
                  writeLocked={workViewerStreamingPreview !== undefined}
                />}
                </div> : undefined}
                rightOpen={workRightOpen}
                scopeKey={workPanelReady ? workPanelScope : undefined}
                inspectorWidth={panelWidths.workInspector}
                viewerWidth={panelWidths.workViewer}
                onToggleRight={() => setWorkRightOpen(value => !value)}
                inspectorTab={workInspectorTab}
                onSelectInspectorTab={tab => { if (allowInspectorTab(tab)) setWorkInspectorTab(tab) }}
              />
            ) : (
            <IdePerspective
              treeWidth={panelWidths.tree}
              treeOpen={ideTreeOpen}
              agentWidth={panelWidths.agent}
              agentOpen={ideAgentOpen}
            >
              <div className="relative min-h-0 min-w-0 border-r border-[var(--border-subtle)]">
                <div aria-hidden={!ideTreeOpen} className={cn('h-full min-w-0 overflow-hidden bg-[var(--studio-sidebar-bg,var(--app-bg))]', !ideTreeOpen && 'invisible')}>
                  {ideSidebarTab === 'work' ? <ChapterSidebar
                  taskScope={taskUiScope}
                    embedded
                    showExtendedMenus={false}
                    chapters={chapters}
                    volumes={volumes}
                    savedPlans={savedPlanFiles}
                    selectedChapterId={selectedChapterId}
                    selectedTreeItemId={selectedTreeItemId}
                    catalogPreview={catalogPreview}
                    novelWordCountLabel={wordCountLabel}
                    chapterCountLabel={chapterCountLabel}
                    novelTitle={novelTitle}
                    activeCoverLabel={coverLabel}
                    onSelectChapter={handleSelectChapter}
                    onPrepareChapter={prepareChapter}
                    onSelectPlan={handleSelectPlanFromTree}
                    onOpenChapterSettings={(chapterId) => handleSelectChapter(chapterId, { openSettings: true })}
                    onOpenVolumeSettings={handleOpenVolumeSettings}
                    onOpenPlanSettings={setPlanSettingsPlanId}
                    onSelectCatalog={handleSelectCatalogFromTree}
                    onCreateChapter={handleRequestCreateChapter}
                    onCreateVolume={handleRequestCreateVolume}
                    onCreatePlan={handleRequestCreatePlan}
                    onRequestDeleteChapter={handleRequestDeleteChapterById} onRequestDeletePlan={handleRequestDeletePlan}
                    onRenameChapterTitle={(chapterId, title) => void handleRenameChapterById(chapterId, title)}
                    onRenamePlanTitle={handleRenamePlan}
                    onMoveChapter={handleMoveChapterInTree}
                    onMovePlan={handleMovePlanInTree}
                  /> : ideSidebarTab === 'memory' && !phoneRequired && featureFlags.memory2 ? <MemoryGraph
                    novelId={currentNovel.id}
                    active={agentRunState.active}
                  /> : <WorkInspector
                    tab={ideSidebarTab}
                    onTabChange={tab => { if (allowInspectorTab(tab)) setIdeSidebarTab(tab) }}
                    showNavigation={false}
                    workTree={null}
                    novelTitle={novelTitle}
                    volumeTitle={activeVolumeTitle}
                    chapterTitle={chapterTitle}
                    chapterCount={chapters.length}
                    wordCount={latestWordCountLabel}
                    pendingReviewCount={pendingChapterReviews.length + pendingPlanReviews.length}
                    activeArtifactTitle={agentArtifacts.find((artifact) => artifact.id === activeAgentArtifactId)?.title ?? null}
                    selectedTextLength={editorSelection.text.length}
                    activities={workspaceActivities}
                    volumes={volumes}
                    chapters={chapters}
                    plans={savedPlanFiles}
                    projectNotes={projectNotes}
                    activeTaskTitle={activeAgentTaskWindow?.title ?? null}
                    taskCount={agentTaskSidebarItems.length}
                    skillsPanel={<SkillsPanel novelId={currentNovel.id} key={currentNovel.id} chapters={chapters} model={coverWriter?.scope === coverScope ? coverWriter.selection : undefined} />}
                    contextPanel={!phoneRequired && <AgentMemoryCenter sessionId={memorySessionId} novelId={currentNovel.id} active={agentRunState.active} onOpenDetail={openContextDetails} />}
                  />}
                </div>
                {ideTreeOpen ? <PanelResizeHandle
                  panel="tree"
                  side="right"
                  label="拖拽调整 Editor 左侧面板宽度"
                  onBegin={beginPanelResize}
                /> : null}
              </div>

              <div data-studio-region="ide-editor" className="min-h-0 min-w-0 border-r border-[var(--border-subtle)] bg-[var(--surface-default)]">
                {renderEditor()}
              </div>

              <div className="relative flex h-full min-h-0 min-w-0 overflow-hidden bg-[var(--app-bg)]">
                {ideAgentOpen ? <PanelResizeHandle
                  panel="agent"
                  side="left"
                  label="拖拽调整 Agent 对话区宽度"
                  onBegin={beginPanelResize}
                /> : null}
                <div
                  aria-hidden={!ideAgentOpen}
                  className={cn(
                    'absolute inset-0 h-full min-h-0 w-full min-w-0 overflow-hidden transition-[opacity,transform] duration-200 ease-out',
                    ideAgentOpen ? 'translate-x-0 opacity-100' : 'pointer-events-none translate-x-2 opacity-0',
                  )}
                >
                  <div ref={attachDesktopConversation} className="h-full min-h-0" />
                </div>
                <button
                  type="button"
                  onClick={() => setIdeAgentOpen(true)}
                  className={cn(
                    'absolute left-1/2 top-2 flex h-8 w-8 -translate-x-1/2 items-center justify-center text-[var(--text-secondary)] transition-opacity duration-200 hover:bg-[var(--surface-muted)]',
                    ideAgentOpen ? 'pointer-events-none opacity-0' : 'opacity-100',
                  )}
                  aria-label="展开 Agent 区"
                >
                  <PanelRightOpen className="h-4 w-4" />
                </button>
              </div>
            </IdePerspective>
            )}
            </div>
          </div>
          </div>
            </StudioDesktopContent>
          </div>
        </div>}
        {desktopLayout && desktopConversationHost && createPortal(
          <WorkConversationContext.Provider value={workDesktop ? workConversation : defaultWorkConversation}>
            {renderWritingAgent(workDesktop ? undefined : () => setIdeAgentOpen(false), !workDesktop)}
          </WorkConversationContext.Provider>, desktopConversationHost,
        )}
        <StudioDesktopInvite open={studioSurface?.kind === 'invite'} autoCopy={navigationType === 'PUSH'} onClose={closeStudioSurface} />
        <StudioSettingsDialog
          directTool={pocket.phone && !pocket.index && studioSettings?.depth===1 &&
            (studioSettings.section==='operations' || pocket.directTool)
            ? (pocket.active==='tools' ? 'more' : 'workspace') : undefined}
          phoneIndex={pocket.phone&&pocket.index}
          setPhoneIndex={pocket.phone?pocket.setIndex:undefined}
          open={studioSettingsOpen}
          section={studioSettings?.section ?? 'general'}
          focus={studioSettings?.focus}
          onSectionChange={openStudioSettings}
          onClose={returnFromSettings}
          onOpenImportHistory={importHistoryAvailable ? () => { openImportHistory(); returnFromSettings() } : undefined}
          perspective={workspacePerspective}
          onPerspectiveChange={setWorkspacePerspective}
          autoFollow={autoFollow}
          onAutoFollowChange={setAutoFollow}
          novelId={activeNovelId}
          novels={novelOptions}
          sessionId={agentSessionId}
          taskTitle={activeAgentTaskWindow?.title ?? null}
          draftScopeKey={taskUiScope}
          chapterId={selectedChapterId}
          runIds={agentArtifacts.map((artifact) => artifact.runId).filter((runId): runId is string => Boolean(runId))}
          onSelectSession={(sessionId) => {
            if (sessionId === agentSessionId) returnFromSettings()
            else void handleSelectAgentTaskWindow(sessionId)
          }}
          onTaskForked={handleAgentTaskForked}
          onTaskArchived={handleAgentTaskArchived}
        />
        <StudioPresence kind="dialog">{desktopLayout && activeToolPanel === 'meta' && novelForm && (
          <div className="studio-tool-overlay fixed inset-0 z-[90]" onClick={event => { if (event.target === event.currentTarget) closeToolPanel() }}>
            <div data-studio-motion-panel className="studio-tool-dialog studio-tool-dialog--wide" role="dialog" aria-modal="true" aria-label="作品设置" ref={metaDialog} tabIndex={-1}>
              <MetaPanel
                novelForm={novelForm}
                coverUrl={currentNovel?.coverUrl}
                message={novelSaveState === 'idle' ? '' : novelSaveDisplayMessage}
                saving={saveNovelMutation.isPending}
                onChange={setNovelForm}
                onRequestVisibilityAction={handleRequestNovelVisibilityAction}
                onRequestStatusAction={handleRequestNovelStatusAction}
                detailPreviewHref={detailPreviewHref}
                onOpenCover={() => openStudioSurface({ kind: 'cover' })}
                onCoverFile={handleOpenCoverCropDialog}
                onSave={handleSaveNovel}
                onRequestDelete={handleRequestDeleteNovel}
                deleting={deleteNovelMutation.isPending}
                onClose={closeToolPanel}
              />
            </div>
          </div>
        )}</StudioPresence>
        <StudioPresence kind="dialog">{activeToolPanel === 'cover' ? renderCoverToolPanel(true) : null}</StudioPresence>
      </div>

      <StudioPresence kind="dialog">{editorChapterSettingsOpen && chapterDraft ? (
        <ChapterSettingsPanel
          chapterDraft={chapterDraft}
          onChange={handleChapterDraftChange}
          onRequestStatusAction={handleRequestChapterStatusAction}
          onRequestVisibilityAction={handleRequestChapterVisibilityAction}
          onRequestDelete={handleRequestDeleteChapterFromEditor}
          onOpenDraftHistory={!chapterDirty && manuscriptKey && archivedChapterCopies(manuscriptKey).length ? () => {
            setEditorChapterSettingsOpen(false)
            setChapterDraftHistory({ key: manuscriptKey, nonce: Date.now() })
          } : undefined}
          onClose={() => setEditorChapterSettingsOpen(false)}
        />
      ) : null}</StudioPresence>
      {visibleDraftChoice && visibleDraftChoice.scope === taskUiScope && visibleDraftChoice.chapterId === selectedChapterId
        && <ChapterDraftChoice {...visibleDraftChoice.choice} open={Boolean(showingChapter && chapterDraftChoice)} />}
      <StudioPresence kind="dialog">{planCreateOwner === workspaceOwnerRef.current ? <CreatePlanDialog onClose={() => setPlanCreateOwner(current => current === planCreateOwner ? null : current)} onCreate={handleCreatePlanFile} /> : null}</StudioPresence>
      <StudioPresence kind="dialog">{planSettingsPlan ? (
        <PlanSettingsPanel
          key={`${activeNovelId}:${planSettingsPlan.id}`}
          plan={planSettingsPlan}
          plans={savedPlanFiles}
          chapters={chapters}
          onSave={(patch) => handleSavePlanSettings(planSettingsPlan.id, patch)}
          onRename={(title) => handleRenamePlan(planSettingsPlan.id, title)}
          onRequestDelete={() => {
            setPlanSettingsPlanId(null)
            handleRequestDeletePlan(planSettingsPlan.id)
          }}
          onClose={() => setPlanSettingsPlanId(null)}
        />
      ) : null}</StudioPresence>
      <NovelDeleteConfirmDialog novelTitle={visibleDeleteNovel?.title ?? null} busy={deleteNovelMutation.isPending}
        onCancel={() => { if (!deleteNovelMutation.isPending) setDeleteNovelTarget(null) }}
        onConfirm={() => {
          if (visibleDeleteNovel && visibleDeleteNovel.owner === workspaceOwnerRef.current && !deletingNovel.current) {
            deletingNovel.current = true
            deleteNovelMutation.mutate(visibleDeleteNovel.owner)
          }
        }} />
      <ConfirmDialog
        open={Boolean(workspaceDialog)}
        title={workspaceDialog?.title ?? ''}
        description={workspaceDialog?.description ?? ''}
        confirmLabel={workspaceDialog?.confirmLabel}
        cancelLabel={workspaceDialog?.cancelLabel}
        tone={workspaceDialog?.tone}
        busy={workspaceDialogBusy}
        onCancel={() => {
          if (workspaceDialogBusy) {
            return
          }
          setWorkspaceDialog(null)
        }}
        onConfirm={() => void handleWorkspaceDialogConfirm()}
      />
      <CreateNovelDialog
        open={createNovelDialogOpen}
        busy={createNovelMutation.isPending}
        onCancel={() => { if (!createNovelMutation.isPending) setCreateNovelDialogOpen(false) }}
        onCreate={(title) => {
          if (!createNovelMutation.isPending) {
            resetWorkspaceDraftState()
            createNovelMutation.mutate(title)
          }
        }}
      />
      <PublishNovelDialog
        open={publishDialogOpen}
        bookVisibility={novelForm?.visibility ?? currentNovel?.visibility ?? 'private'}
        novelTitle={novelForm?.title ?? currentNovel?.title ?? ''}
        chapters={chapters}
        busy={publishNovelMutation.isPending}
        onCancel={() => {
          if (!publishNovelMutation.isPending) {
            setPublishDialogOpen(false)
          }
        }}
        onConfirm={(chapterIds, visibility) => publishNovelMutation.mutate({ chapterIds, visibility })}
      />
      {missingPublishFields.length ? (
        <PublishMetadataDialog
          missing={missingPublishFields}
          onClose={() => setMissingPublishFields([])}
          onOpenPanel={(panel) => {
            setMissingPublishFields([])
            if (panel === 'cover' && window.innerWidth < 1024) {
              setMobileView('cover')
            } else {
              setActiveToolPanel(panel)
              if (panel === 'meta') setMobileView('meta')
            }
          }}
        />
      ) : null}
      <ExportDialog
        open={studioSurface?.kind === 'export'}
        novelId={currentNovel.id}
        novelTitle={novelForm?.title ?? currentNovel?.title ?? ''}
        chapters={chapters}
        onClose={closeStudioSurface}
      />
      <input ref={importPicker} type="file" aria-label="选择一键导入文件" accept={formats.map(format => `.${format}`).join(',')} hidden onChange={event => {
        const picked = event.target.files?.[0]
        event.target.value = ''
        const target = pickerTarget.current
        pickerTarget.current = null
        if (!picked || !target || target.userId !== taskUiUserId || target.owner !== workspaceOwnerRef.current) return
        const start = (novelId: string) => setImportRequest({ novelId, userId: target.userId, selection: target.selection, autoFile: picked })
        if (target.destination === 'new') {
          const caps = importCapabilities.data
          if (!caps?.enabled) return toast.error('一键导入暂不可用。')
          const problem = validateImportFile(picked, caps)
          if (problem) return toast.error(problem)
          let created: Novel
          void switchWorkspaceNovel(async () => {
            created = await createNovelMutation.mutateAsync({ importTitle: importNovelTitle(picked.name) })
            return created.id
          }, undefined, novelId => {
            registerCreatedNovel(created)
            start(novelId)
          })
        } else if (target.novelId === activeNovelId) start(activeNovelId)
        else void switchWorkspaceNovel(target.novelId, undefined, start)
      }} />
      {activeImport && !switchingWork ? (
          <ImportDialog
            open
            novelId={activeNovelId}
            novelTitle={novelForm?.title ?? currentNovel.title}
            currentMetadata={{ title: currentNovel.title, summary: currentNovel.summary, tags: currentNovel.tags }}
            modelSelection={activeImport.selection ?? (importModel?.novelId === activeNovelId && importModel.selection ? importModel.selection : { kind: 'basic' })}
            direct={activeImport.direct || activeImport.autoFile ? importDirectly : undefined}
            agentAttachment={activeImport.attachment}
            autoFile={activeImport.autoFile ?? null}
            fromInk={activeImport.fromInk}
            initialJobId={activeImport.jobId}
            initialView={activeImport.view}
            beforeImport={async () => {
              if (!activeImport.selection && importCapabilities.data?.aiEnabled && (importModel?.novelId !== activeNovelId || !importModel.selection)) throw new Error('当前模型尚未加载完成。')
              if (chapterSaveState === 'saving' || novelSaveState === 'saving') throw new Error('当前修改正在保存，请稍后重试。')
              if (chapterDirty) {
                await persistChapter('manual')
                if (chapterDirtyRef.current) throw new Error('当前章节尚未保存。')
              }
              if (novelDirty) {
                await saveNovelMutation.mutateAsync({ reason: 'manual' })
                if (currentNovelStateRef.current?.id !== activeNovelId) return false
              }
              return true
            }}
            onClose={() => setImportRequest(null)}
            onImported={async (receipt) => {
              await refreshWorkspaceAfterAgentWrite()
              if (currentNovelStateRef.current?.id !== receipt.novelId) return
              if (receipt.planCount) refreshPlanLinks()
              if (activeImport.direct || activeImport.autoFile) toast.success(importReceiptMessage(receipt))
              if (chapterDirtyRef.current) return
              if (receipt.firstChapterId) {
                setSelectedChapterId(receipt.firstChapterId)
                setSelectedTreeItemId(`chapter:${receipt.firstChapterId}`)
                setChapterDraft(null)
                setWorkViewer('chapter')
              }
            }}
            onRestored={() => refreshWorkspaceAfterAgentWrite()}
              onViewChapter={handleSelectWorkChapter}
          />
      ) : null}
      {volumeSettings?.novelId === activeNovelId && volumeSettings.epoch === workspaceOwnerRef.current.epoch ? <VolumeSettingsDialog
        key={`${volumeSettings.novelId}:${volumeSettings.volumeId}:${volumeSettings.epoch}`}
        open
        novelId={activeNovelId}
        volumeId={volumeSettings.volumeId}
        volumes={volumes}
        chapters={chapters}
        beforeChange={beforeVolumeChange}
        onChanged={refreshAfterVolumeChange}
        onClose={() => setVolumeSettings(null)}
      /> : null}
      <NovelCoverCropDialog
        open={pendingCoverUpload?.novelId === activeNovelId}
        file={pendingCoverUpload?.novelId === activeNovelId ? pendingCoverUpload.file : null}
        busy={coverUploadMutation.isPending}
        trapFocus
        onClose={() => {
          if (!coverUploadMutation.isPending) {
            setPendingCoverUpload(null)
          }
        }}
        onConfirm={(crop) => {
          const upload = pendingCoverUpload
          if (upload?.novelId !== activeNovelId) return
          coverUploadMutation.mutate({ ...upload, crop }, {
            onSettled: () => setPendingCoverUpload((current) => current === upload ? null : current),
          })
        }}
      />
      {featureFlags.changeSet ? <ChangeSetDrawer
        changeSetId={activeChangeSetId}
        requestedPatchIds={activeChangeSetSelection}
        novelId={currentNovel.id}
        chapters={chapters}
        onClose={() => setActiveChangeSetId(null)}
        onChanged={refreshWorkspaceAfterAgentWrite}
      /> : null}
      {/* 手机端「更多」面板的反馈入口（桌面端由侧栏账户菜单与 IDE 顶栏「…」菜单各自持有） */}
      <FeedbackDialog open={feedbackKind !== null} kind={feedbackKind ?? 'bug'} source="studio-mobile" onClose={() => setFeedbackKind(null)} />
      {!phoneRequired && studioSurface?.kind === 'context' && studioSurface.sessionId === agentSessionId ? <ContextDetailDialog sessionId={agentSessionId} onClose={closeStudioSurface} /> : null}
    </>
  )
}
