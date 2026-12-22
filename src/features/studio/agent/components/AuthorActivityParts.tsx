import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BookOpenText, Bot, ChevronDown, CircleHelp, ClipboardCheck, Download, FilePenLine, FileText, Globe, ListCollapse, Search } from 'lucide-react'
import './activity-tool-motion.css'

import { cn } from '@/lib/utils'
import { ReplyInk } from '../../components/ReplyInk'
import { useStreamingTextState } from '../../components/use-streaming-text'
import { useAgentStore } from '../agentStore'
import { getMemorySpotlight } from '../tool-argument-view'
import type { ActivityMotion } from '../lib/use-activity-presentation'
import { activityChapterId, activityReviewProblem, isActivityDetailReport, presentWriteBatches, projectActivityGroups, type ActivityCall, type ActivityGroup, type ActivityReportVisibility, type MessageActivityGroups } from '../lib/activity-groups'
import { projectAgentAuthorParts, projectAgentAuthorText } from '../../../../../shared/agent-author-view.js'
import { getAgentToolPresentation } from '../../../../../shared/agent-tool-presentation.js'
import { agentRunningToolLabel } from '../../../../../shared/agent-progress.js'
import type { AgentRunTiming } from '../../../../../shared/contracts/agent-events.js'
import type { AgentMessagePart, AgentToolDisplayPayload, ChapterListItem } from '../../../../../shared/contracts/index.js'
import { plainChapterTitle } from '../../../../../shared/structure/chapter-title.js'
import { AgentMarkdownText, REPLY_INK_SETTLE_MS } from './AgentMarkdownText'
import { ToolDisplayRenderer } from './AgentMessageParts'
import { AgentProcessRegion } from './AgentProcessRegion'
import { ActivityScrollArea } from './ActivityScrollArea'
import { AuthorThinking } from './AuthorThinking'
import { ProcessDuration } from './ProcessDuration'
import { ChapterReviewCard, ContinuityReviewDetails } from './ChapterReviewCard'
import { reviewBatchHeadline } from '../lib/chapter-review-presentation'

const actionNames: Record<string, string> = {
  chapter_read: '查看章节', chapter_list_summaries: '查看章节摘要', project_search: '搜索前文',
  novel_get_context: '读取作品上下文', chapter_bridge_get: '查看前章承接', plan_read: '查看创作计划',
  research_report_read: '查看调研报告', research_dossier_get: '查看调研档案', first_three_prototype_get: '查看前三章方案',
  craft_search: '查找写作技法', retrieval_trace_read: '查看检索记录', skill_catalog: '查看技能目录',
  skill_load: '加载创作技能', skill_run_explain: '查看技能执行说明', skill_shared_invites: '查看技能邀请',
  volume_list: '查看卷目录', structure_outline: '查看卷章结构',
  memory_search: '查找作品设定', web_search: '搜索网页', web_read: '查看网页', web_fetch: '查看网页',
  chapter_write: '写入正文', chapter_append: '续写正文', chapter_edit_range: '修改正文',
  directive_list: '查看写作要求', memory_review_list: '核对记忆冲突', story_charter_get: '查看故事宪章',
  character_voice_get: '查看人物声口', experience_anchor_get: '查看经历锚点', style_profile_get: '查看文风画像',
  cover_prompt_set: '保存封面提示词', cover_generate: '生成封面候选图', cover_apply: '应用封面',
}

function toolIcon(part: ActivityCall) {
  const { phase } = getAgentToolPresentation(part.toolName)
  if (['web_search', 'web_read', 'web_fetch'].includes(part.toolName)) return Globe
  if (['project_search', 'memory_search', 'platform_novel_search'].includes(part.toolName)) return Search
  if (part.toolName === 'novel_export') return Download
  if (part.toolName === 'ask_user') return CircleHelp
  if (['subagent_run', 'subagent_delegate'].includes(part.toolName)) return Bot
  if (phase === 'review' || part.display?.kind === 'reviewBatch') return ClipboardCheck
  if (phase === 'write' || phase === 'revise') return FilePenLine
  if (phase === 'read') return BookOpenText
  return FileText
}

function ActivityToolIcon({ part, moving, className }: { part: ActivityCall; moving: boolean; className: string }) {
  const Icon = toolIcon(part)
  return <Icon aria-hidden className={className} data-agent-tool-motion={moving || undefined}>
    {moving && Icon === BookOpenText && <path className="agent-turning-page" d="M12 7q3-4 9-4v14q-6 0-9 4z" />}
  </Icon>
}

export type ActivityChapters = ReadonlyMap<string, Pick<ChapterListItem, 'title' | 'orderIndex'> & Partial<Pick<ChapterListItem, 'revision'>>>

function chapterTitle(part: ActivityCall, chapters?: ActivityChapters) {
  const display = part.display
  if (display?.kind === 'chapterDiff') return display.chapterTitle
  if (display?.kind === 'chapterRef') return display.title
  const id = activityChapterId(part)
  return id ? chapters?.get(id)?.title : undefined
}

function observedReviewDisplay(display: AgentToolDisplayPayload | undefined, revisions?: ReadonlyMap<string, number>, chapters?: ActivityChapters) {
  const forChapter = <T extends { chapterId: string; revision: number; status: string },>(chapter: T): T =>
    chapter.status === 'complete' && Math.max(revisions?.get(chapter.chapterId) ?? 0, chapters?.get(chapter.chapterId)?.revision ?? 0) > chapter.revision
      ? { ...chapter, status: 'stale' }
      : chapter
  if (display?.kind === 'reviewBatch') return { ...display, chapters: display.chapters.map(forChapter) }
  if (display?.kind === 'storyCompiler' && display.chapterReview) return { ...display, chapterReview: forChapter(display.chapterReview) }
  return display
}

function planSaveTarget(part: ActivityCall) {
  if (part.toolName !== 'plan_save') return undefined
  const target = part.display?.kind === 'planFile' || part.display?.kind === 'planDiff'
    ? part.display.title : (part.args as { title?: unknown } | null)?.title
  return typeof target === 'string' && /^[^\r\n]{1,160}$/u.test(target.trim()) ? target.trim() : undefined
}

// Presentation only: a provisional failure is not a terminal result.
// A stale report still describes a successful check of an older revision.
function interruptedCall(part: ActivityCall) {
  return part.status === 'running' || part.status === 'failed' || part.partialWrite || part.preparing
    || activityReviewProblem(part) === 'incomplete'
}

function activitySummary(part: ActivityCall, runActive: boolean, chapters?: ActivityChapters, detail = false, grouped = false, stale = false, serial = false, paused = false): string {
  const presentation = getAgentToolPresentation(part.toolName)
  const action = actionNames[part.toolName] ?? presentation.label
  const title = grouped ? undefined : chapterTitle(part, chapters)
  const display = part.display
  const named = title ? `《${title}》` : ''
  const planTarget = serial ? planSaveTarget(part) : undefined
  const isWrite = part.toolName === 'chapter_write' || part.toolName === 'chapter_append'
  const review = presentation.phase === 'review'
  const step = planTarget ? `保存《${planTarget}》` : detail ? action : presentation.label
  if (part.partialWrite) return paused ? `已暂停${action} · 已保留部分内容` : '已保留部分内容'
  if (paused && interruptedCall(part)) return `已暂停${step}`
  if (part.importWaiting && part.status === 'running' && runActive) return '等待你确认导入'
  if (part.toolName === 'ask_user' && part.status === 'running' && runActive) return '等待你回答'
  if (display?.kind === 'question') {
    if (display.cancelled) return '作者已取消提问'
    if (display.unanswered) return '提问未获回答'
    if (display.answer) return '已收到作者回答'
  }
  if (planTarget && !part.preparing) {
    if (part.status === 'running') return runActive ? `正在${step}` : step
    if (part.status === 'success') return `已保存《${planTarget}》`
    return step
  }
  if (part.status === 'running') {
    if (!runActive) return step
    if (part.preparing && isWrite && part.progressChars) return agentRunningToolLabel(part.toolName, title)
    if (part.preparing) return `正在准备 · ${detail ? action : presentation.label}`
    if (part.toolName === 'chapter_read' && title) return `正在查看${named}`
    return agentRunningToolLabel(part.toolName, title, detail ? action : undefined)
  }
  if (part.status !== 'success') return step
  if (display?.kind === 'chapterDiff') {
    if (display.before === display.after) return `${named}正文未改动`
    if (!display.appliedDirectly && !part.accepted) return `已生成${named}的修改建议`
    if (isWrite) return grouped ? '已写入正文' : `已写入${named}正文 · ${display.after.length.toLocaleString('zh-CN')} 字`
    return named ? `已完成${named}的修改` : '已完成修改'
  }
  if (display?.kind === 'memoryCard') return `已保存记忆「${display.title}」`
  if (isWrite) return '写入正文'
  if (review) {
    const problem = stale ? 'stale' : activityReviewProblem(part)
    if (problem === 'stale' && display?.kind === 'qualityReport' && display.findings?.length) {
      return `${presentation.label} · 旧稿 ${display.findings.length} 条意见`
    }
    if (problem === 'stale') return `${presentation.label} · 正文有新改动`
    if (problem === 'incomplete') return step
    return part.toolName === 'quality_report_get' ? '已查看复查报告' : `${presentation.label}完成`
  }
  if (detail && display?.kind === 'projectSearch') return `搜索「${display.query}」 · ${display.total ? `${display.total} 处` : '无匹配'}`
  if (display?.kind === 'webSearch') {
    if (display.provider === 'unavailable') return '未取得网页资料'
    if (detail) return `搜索网页 · ${display.results.length} 条结果`
  }
  if (part.toolName === 'chapter_read' && title) return `已查看${named}`
  if (part.toolName === 'plan_rename') return '已完成计划重命名'
  if (part.toolName === 'plan_delete') return '已完成计划删除'
  if (presentation.phase === 'save') return `已完成${presentation.label.replace(/^保存/, '')}`
  return `已${detail ? action : presentation.label}`
}

function isOpenImport(part: ActivityCall, runActive: boolean) {
  return runActive && part.toolName === 'novel_import' && part.status === 'running'
    && /^\/studio\/novel\/[^/?#]+\?/.test(part.importWaiting?.url ?? '')
}

const readDetails: Record<string, RegExp> = {
  project_search: /^全书检索[“"](.+)[”"] · (\d+) 处$/u,
  chapter_read: /^读取《(.+)》 (\d+)-(\d+) 字$/u,
  chapter_list_summaries: /^读取 \d+ 章摘要$/u,
  novel_get_context: /^读取《.+》上下文 · \d+ 章$/u,
  plan_read: /^读取计划《.+》$/u,
  memory_search: /^检索["“].+["”] · 命中 \d+ 条$/u,
  directive_list: /^有效指令 · \d+ 条$/u,
  memory_review_list: /^记忆审核箱 · \d+ 项$/u,
  story_charter_get: /^当前尚未建立创作宪章$/u,
  character_voice_get: /^人物声口 · \d+ 项$/u,
  experience_anchor_get: /^经历锚点 · \d+ 项$/u,
  style_profile_get: /^(?:未找到 Style DNA|读取 Style DNA「[^\n]+」)$/u,
}

function savedReadDetail(part: ActivityCall) {
  if (part.status !== 'success' || part.display || !part.summary) return undefined
  const match = readDetails[part.toolName]?.exec(part.summary)
  if (!match) return undefined
  if (part.toolName === 'project_search') return `搜索「${match[1]}」 · ${match[2] === '0' ? '无匹配' : `${match[2]} 处`}`
  if (part.toolName === 'chapter_read') return `《${match[1]}》 · ${match[2] === match[3] ? '本次未读到正文' : `正文第 ${Number(match[2]) + 1}–${match[3]} 字`}`
  return part.summary
}

function ProjectSearchLocations({ display, onOpen }: {
  display: Extract<AgentToolDisplayPayload, { kind: 'projectSearch' }>; onOpen?: (chapterId: string) => void
}) {
  if (!display.matches.length) return null
  const byChapter = new Map<string, typeof display.matches>()
  for (const hit of display.matches) {
    const matches = byChapter.get(hit.chapterId)
    if (matches) matches.push(hit)
    else byChapter.set(hit.chapterId, [hit])
  }
  return <ActivityScrollArea detail><ul className="space-y-0.5 text-xs leading-5 text-[var(--text-secondary)]">
    {[...byChapter.values()].map(([hit, ...others]) => <li key={hit.chapterId} className="min-w-0 break-words">
      {hit.volumeTitle ? <span>{hit.volumeTitle} · </span> : null}
      {onOpen ? <button type="button" onClick={() => onOpen(hit.chapterId)} className="text-[var(--text-primary)] underline-offset-2 hover:underline focus-visible:underline">《{hit.chapterTitle}》</button>
        : <span className="text-[var(--text-primary)]">《{hit.chapterTitle}》</span>}
      <span> · {hit.field === 'content' ? `正文第 ${hit.offset + 1} 字` : hit.field === 'summary' ? '章节摘要' : '章节标题'}{others.length ? '等' : ''}</span>
    </li>)}
  </ul></ActivityScrollArea>
}

type ReadSource = Extract<AgentToolDisplayPayload, { kind: 'readSources' }>['items'][number]

function memorySearchSourceTitle({ title, preview, memoryType }: ReadSource, requestedType: unknown, chapters?: ActivityChapters): string {
  const type = memoryType ?? (typeof requestedType === 'string' ? requestedType : undefined)
  if (type !== undefined && type !== 'chapterSummary') return title
  // Automatically generated chapter summaries use their source ID as the stored title.
  const reference = /^(?:章节|chapter)[:：]\s*(\S+)$/iu.exec(title.trim())?.[1]
  if (!reference) return title
  const chapter = chapters?.get(reference)
  const isChapterId = /^(?:c[a-z0-9]{24}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu.test(reference)
  if (!chapter && !isChapterId) return title
  // Old mixed results lack a card type. The automatic summary also stored the chapter title at the start of its preview.
  if (type === undefined && (!chapter?.title.trim() || !preview?.startsWith(`${chapter.title}：`))) return '历史设定（名称暂不可用）'
  if (!chapter) return '章节摘要（无法定位章节）'
  const name = plainChapterTitle(chapter.title)
  return name ? `第 ${chapter.orderIndex} 章 · ${name}` : `第 ${chapter.orderIndex} 章`
}

const ActivityDetail = memo(function ActivityDetail({ part, runActive, paused, chapters, readOnly, stale, reviewChapterRevisions }: {
  part: ActivityCall; runActive: boolean; paused: boolean; chapters?: ActivityChapters; readOnly?: boolean; stale?: boolean
  reviewChapterRevisions?: ReadonlyMap<string, number>
}) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const navigate = useAgentStore(state => state.requestToolNavigation)
  const spotlight = useAgentStore(state => state.requestMemorySpotlight)
  const display = observedReviewDisplay(part.display, reviewChapterRevisions, chapters)
  const qualityChapter = display?.kind === 'qualityReport' ? chapters?.get(display.chapterId) : undefined
  const qualityStatus = part.status !== 'success' || activityReviewProblem(part) === 'incomplete' ? 'incomplete'
    : stale || activityReviewProblem(part) === 'stale' || display?.kind === 'qualityReport' && (qualityChapter?.revision ?? 0) > display.chapterRevision
      ? 'stale' : 'complete'
  const legacyContinuity = part.toolName === 'continuity_validate' && display?.kind === 'storyCompiler' && !display.chapterReview
  const structuredReview = display?.kind === 'reviewBatch' || display?.kind === 'qualityReport' || display?.kind === 'storyCompiler' && (display.chapterReview || legacyContinuity)
  const requestedMemoryType = (part.args as { memoryType?: unknown } | null)?.memoryType
  const chapterId = activityChapterId(part)
  const planId = part.toolName === 'plan_read' && !display ? (part.args as { planId?: unknown } | null)?.planId : undefined
  const navigable = Boolean(chapterId) || typeof planId === 'string' || display?.kind === 'planFile' || display?.kind === 'planDiff' || display?.kind === 'planRename'
  const openTarget = !readOnly && navigable ? () => navigate(part.toolName, chapterId ? { chapterId } : part.args, display) : undefined
  const label = savedReadDetail(part) ?? activitySummary(part, runActive, chapters, true, false, stale, false, paused)
  const memory = !readOnly && part.status === 'success' ? getMemorySpotlight(part.toolName, part.args, display) : null
  const hasResultTarget = display?.kind === 'chapterDiff' || display?.kind === 'chapterRef' || display?.kind === 'planFile' || display?.kind === 'planDiff' || display?.kind === 'planRename'
  const collapsible = display?.kind === 'projectSearch' && new Set(display.matches.map(hit => hit.chapterId)).size > 4
    || display?.kind === 'readSources' && display.items.length > 4
    || display?.kind === 'subagentReport' && (display.report.length > 180 || display.report.split('\n').length > 4)
  const onOpenReviewedChapter = readOnly ? undefined : (chapterId: string, evidence?: string) => navigate(part.toolName, { chapterId, evidence })
  const singleReview = legacyContinuity || display?.kind === 'qualityReport'
  const reviewTitle = singleReview ? chapterTitle(part, chapters) ?? qualityChapter?.title : undefined
  const result = display ? <div className="agent-activity-detail min-w-0">
    {display.kind === 'reviewBatch' || display.kind === 'storyCompiler' && display.chapterReview
      ? <ChapterReviewCard chapters={display.kind === 'reviewBatch' ? display.chapters : [display.chapterReview!]}
          onOpenChapter={onOpenReviewedChapter} activityPendingLabel={paused ? '已暂停复查' : ''} />
      : display.kind === 'qualityReport' ? <ChapterReviewCard activityPendingLabel="" showChapter={false} onOpenChapter={onOpenReviewedChapter} chapters={[{
      chapterId: display.chapterId,
      title: qualityChapter?.title ?? display.appliedBodyChange?.chapterTitle ?? '',
      orderIndex: qualityChapter?.orderIndex,
      revision: display.chapterRevision,
      status: qualityStatus,
      findings: display.findings.map(finding => ({
        ...finding,
        disposition: finding.disposition === 'repaired' ? 'repaired' : finding.authorFeedback === 'rejected' ? 'retained' : undefined,
      })),
    }]} />
      : legacyContinuity && display.kind === 'storyCompiler'
        ? <ContinuityReviewDetails display={display} status={qualityStatus} />
        : display.kind === 'projectSearch' ? <ProjectSearchLocations display={display} onOpen={readOnly ? undefined : chapterId => navigate(part.toolName, { chapterId })} />
      : display.kind === 'readSources' ? <ActivityScrollArea detail><ul className="space-y-0.5 text-xs leading-5 text-[var(--text-secondary)]">
        {display.items.map((item, index) => {
          const { target } = item
          const title = part.toolName === 'memory_search' ? memorySearchSourceTitle(item, requestedMemoryType, chapters) : item.title
          return <li key={target?.id ?? index} className="min-w-0 break-words">
            {target && !readOnly ? <button type="button" className="text-[var(--text-primary)] underline-offset-2 hover:underline focus-visible:underline"
              onClick={() => navigate(part.toolName, target.kind === 'chapter' ? { chapterId: target.id } : { planId: target.id })}>《{title}》</button>
              : <p className="text-[var(--text-primary)]">{title}</p>}
          </li>
        })}
      </ul></ActivityScrollArea>
        : display.kind === 'subagentReport'
          ? <ActivityScrollArea detail><p className="whitespace-pre-wrap break-words text-xs leading-5 text-[var(--text-secondary)]">{projectAgentAuthorText(display.report)}</p></ActivityScrollArea>
          : <ToolDisplayRenderer display={display} onNavigateTarget={openTarget}
            onOpenReviewedChapter={onOpenReviewedChapter}
            authorActivity readOnly={readOnly} />}
  </div> : null
  return <li className="min-w-0 font-normal" data-activity-tool={part.toolName}>
    {display?.kind !== 'reviewBatch' && <div className="agent-activity-line min-h-7 items-start py-1 text-xs leading-5 text-[var(--text-secondary)]">
      <ActivityToolIcon part={part} moving={false} className="mt-0.5 h-4 w-4 text-[var(--text-tertiary)]" />
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        {collapsible ? <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}
          data-activity-detail-toggle className="min-w-0 break-words text-left underline-offset-2 hover:underline focus-visible:underline">
          {label}<ChevronDown aria-hidden className={cn('ml-1 inline-block h-3.5 w-3.5 align-text-bottom motion-safe:transition-transform', !open && '-rotate-90')} />
        </button> : <span className="min-w-0 break-words">{structuredReview && !(paused && interruptedCall(part)) ? getAgentToolPresentation(part.toolName).label : label}</span>}
        {openTarget && !hasResultTarget && (!structuredReview || singleReview) ? <button type="button" onClick={openTarget}
          className={cn('underline-offset-2 hover:underline focus-visible:underline', reviewTitle ? 'min-w-0 max-w-full break-words text-left' : 'shrink-0')}>
          {reviewTitle ? `《${plainChapterTitle(reviewTitle)}》` : typeof planId === 'string' ? '打开计划' : '打开章节'}
        </button> : reviewTitle ? <span className="min-w-0 break-words">《{plainChapterTitle(reviewTitle)}》</span> : null}
        {memory ? <button type="button" onClick={() => spotlight(memory.type, memory.title, memory.memoryId)} className="shrink-0 underline-offset-2 hover:underline focus-visible:underline">查看设定</button> : null}
      </div>
    </div>}
    {collapsible ? <AgentProcessRegion open={open} id={detailsId}>{result}</AgentProcessRegion> : result}
  </li>
})

function ActivityStatusText({ text, live: streamLive, completing, groupId, ticket, settle }: {
  text: string; live: boolean; completing: boolean; groupId: string; ticket?: string; settle?: ActivityMotion['settle']
}) {
  // The reply owns the stream as soon as its first glyph appears. The outgoing
  // label can finish its own ink without holding a presentation ticket.
  const [completionInk] = useState(completing)
  const live = streamLive || completionInk
  const [revealing, setRevealing] = useState(() => live && document.visibilityState !== 'hidden'
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  // Reserve the line once and reveal the same glyphs at the writing cadence.
  const stagger = Math.min(22, 520 / Math.max(1, text.length - 1))
  const duration = REPLY_INK_SETTLE_MS + stagger * (text.length - 1)
  useEffect(() => {
    if (!live || !revealing) {
      if (!live && revealing) setRevealing(false)
      if (ticket) settle?.(groupId, ticket)
      return
    }
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const finish = () => setRevealing(false)
    const skip = () => { if (document.visibilityState === 'hidden' || media?.matches) finish() }
    skip()
    document.addEventListener('visibilitychange', skip)
    media?.addEventListener('change', skip)
    // Browsers can discard animationend when an author collapses the process.
    const timer = window.setTimeout(finish, duration + 50)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', skip)
      media?.removeEventListener('change', skip)
    }
  }, [duration, live, revealing, groupId, ticket, settle])
  if (!live || !revealing) {
    return <span>{text}</span>
  }
  return <span data-activity-ink onAnimationEnd={event => {
    if (event.target === event.currentTarget || event.target === event.currentTarget.lastElementChild) setRevealing(false)
  }}>
    <ReplyInk text={text} from={0} stagger={stagger} />
  </span>
}

const ActivityRow = memo(function ActivityRow({ group: rawGroup, runActive, active, continuing, chapters, readOnly, awaitingApprovalCallId, animateLive, activityMotion }: {
  group: ActivityGroup; runActive: boolean; active: boolean; chapters?: ActivityChapters; readOnly?: boolean
  continuing: boolean
  awaitingApprovalCallId?: string
  animateLive?: boolean
  activityMotion?: ActivityMotion
}) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const group = useMemo(() => presentWriteBatches(rawGroup, runActive), [rawGroup, runActive])
  const calls = group.calls
  // Old stopped transcripts may have no timing record. A finished task's
  // prior failed attempt, however, must not turn into a new pause.
  const paused = !runActive && (group.paused ?? (!group.completed && (!group.closed
    || calls.some(call => call.status === 'running' || call.partialWrite))))
  const grouped = calls.length - group.stageStart > 1
  const unresolved = group.unsettled
  const running = runActive ? [...calls].reverse().find(part => part.status === 'running') : undefined
  const part = running ?? unresolved ?? group.retriedBy ?? calls.at(-1)
  const iconPart = running ?? (group.title ? calls[group.stageStart] : part)
  const importWaiting = calls.find(call => isOpenImport(call, runActive))
  const waitingForAnswer = runActive && calls.some(call => call.toolName === 'ask_user' && call.status === 'running')
  const waitingForApproval = runActive && awaitingApprovalCallId !== undefined
    && calls.some(call => !call.preparing && call.status === 'running' && call.callId === awaitingApprovalCallId)
  const settledBatch = !running && part?.display?.kind === 'reviewBatch'
  const settledQuestion = part?.status === 'success' && part.display?.kind === 'question'
  const namedInProgress = Boolean(group.title && runActive && !settledQuestion && !settledBatch && (running || active && !group.closed && !group.completed))
  const waiting = Boolean(importWaiting || waitingForAnswer || waitingForApproval)
  const stageCalls = calls.slice(group.stageStart)
  const readChapterIds = grouped && stageCalls.every(call => call.toolName === 'chapter_read' && activityChapterId(call))
    ? new Set(stageCalls.map(activityChapterId)) : undefined
  const readLabel = group.readLabel
  const latestDisplay = observedReviewDisplay(part?.display, group.reviewChapterRevisions, chapters)
  const written = latestDisplay?.kind === 'planFile' || latestDisplay?.kind === 'planDiff'
    || group.writeSegments && latestDisplay?.kind === 'chapterDiff'
  const chapterSettled = part?.status === 'success' && !part.partialWrite && !part.preparing
    && (latestDisplay?.kind === 'chapterDiff' || latestDisplay?.kind === 'chapterRef'
      || latestDisplay?.kind === 'qualityReport' || latestDisplay?.kind === 'reviewBatch'
      || latestDisplay?.kind === 'storyCompiler' && latestDisplay.phase === 'check')
  const continuingStatus = continuing && !chapterSettled && (group.serial || !(part?.status === 'success' && written))
  const currentBatch = !running && !waiting && latestDisplay?.kind === 'reviewBatch' && latestDisplay.chapters.length ? latestDisplay : undefined
  let label: string | undefined
  if (runActive && !group.closed && !group.completed && part?.argumentRejected && part === calls.at(-1)) {
    label = agentRunningToolLabel(part.toolName, chapterTitle(part, chapters), actionNames[part.toolName])
  } else if (settledQuestion) {
    label = activitySummary(part, runActive, chapters)
  } else if (currentBatch) {
    label = reviewBatchHeadline(currentBatch, paused)
  } else if (runActive && continuingStatus && !running && !namedInProgress && !waiting && part) {
    label = group.serial ? agentRunningToolLabel(part.toolName, chapterTitle(part, chapters), actionNames[part.toolName])
      : group.readLabel === '查看创作资料' ? '核对创作资料' : getAgentToolPresentation(part.toolName).label
  } else if (group.title) {
    const title = group.title
    if (waitingForAnswer) label = `等待你回答 · ${title}`
    else if (importWaiting || waitingForApproval) label = `等待你确认 · ${title}`
    else if (namedInProgress) label = `正在${title}`
    else if ((group.closed || group.completed) && !group.unfinished) label = `已${title}`
    else label = paused && (!unresolved || interruptedCall(unresolved)) ? `已暂停${title}` : title
  } else if (part) {
    const specificAction = group.serial && (grouped || getAgentToolPresentation(part.toolName).label === '查看创作资料')
    if (running && (readLabel || specificAction)) label = activitySummary(running, runActive, chapters, true, false, false, group.serial)
    else if (readChapterIds && readChapterIds.size > 1 && stageCalls.every(call => call.status === 'success' && !call.preparing)) label = `已查看 ${readChapterIds.size} 章正文`
    else if (grouped && !group.unfinished && stageCalls.every(call => call.status === 'success' && call.display?.kind === 'memoryCard' && call.toolName === 'memory_save')) {
      label = `已保存 ${stageCalls.length} 条记忆`
    } else if (group.serial && grouped && !group.unfinished && stageCalls.every(call => getAgentToolPresentation(call.toolName).phase === 'read')) {
      const actions = new Set(stageCalls.map(call => actionNames[call.toolName] ?? getAgentToolPresentation(call.toolName).label))
      label = `已${[...actions].join('、')}`
    } else if (readLabel) label = !group.unfinished ? `已${readLabel}`
      : paused && interruptedCall(part) ? `已暂停${readLabel}` : readLabel
    else if (grouped && !running && unresolved && group.staleReviewCalls?.has(unresolved)
      && stageCalls.every(call => call.status === 'success' && !interruptedCall(call))) {
      label = `${getAgentToolPresentation(unresolved.toolName).label}完成 · 修改前的记录`
    } else label = activitySummary(part, runActive, chapters, false, grouped && !readChapterIds, group.staleReviewCalls?.has(part), group.serial, paused)
  }
  if (label && group.authoredTitle && !label.includes(group.authoredTitle)) label = `${label} · ${group.authoredTitle}`
  // Terminal history may omit a live activity title or some tool arguments.
  // Preserve only a settled success for exactly the same calls, never the running caption.
  const settled = useRef<{ key: string; text: string }>()
  const successful = !waiting && !group.unfinished && !paused && !currentBatch && !group.staleReviewCalls?.size
    && part?.status === 'success' && !part.partialWrite && !namedInProgress && !running
    && !(runActive && continuingStatus)
  const settledKey = successful ? JSON.stringify([group.runId, group.id, group.stageStart,
    stageCalls.map(call => [call.callId, call.toolName, call.status])]) : undefined
  if (!runActive && group.completed && settledKey && settled.current?.key === settledKey) label = settled.current.text
  useLayoutEffect(() => {
    if (runActive) settled.current = settledKey && label ? { key: settledKey, text: label } : undefined
  }, [runActive, settledKey, label])
  const showingActivity = Boolean(running && !waiting)
  // A static label still settles its ticket so the next reply can appear.
  const ownsMotion = !activityMotion?.groupId || activityMotion.groupId === group.id
  const motionAllowed = ownsMotion && !activityMotion?.suspended
  const shimmer = motionAllowed && runActive && Boolean(showingActivity || namedInProgress || continuingStatus) && !waiting && !settledBatch
  // The presentation ticket may be gone by the time a title changes, e.g.
  // a pause or a final receipt. Only animate transitions of a painted live row.
  const paintedProgress = useRef<{ id: string; label: string; succeeded: boolean }>()
  const previous = paintedProgress.current
  const completing = previous?.id === group.id && previous.label !== label
    && !readOnly && !activityMotion?.suspended
    // A parallel tool returning late must not restart an older row.
    && (ownsMotion || !activityMotion?.groupId || (previous.succeeded && !group.unfinished && part?.status === 'success'))
  const wasLive = useRef(false)
  useLayoutEffect(() => {
    if (!activityMotion?.suspended) {
      // A paragraph may own motion between the last tool and its closing title.
      const keep = paintedProgress.current?.id === group.id && paintedProgress.current.label === label
      paintedProgress.current = label && runActive && (keep || shimmer || waiting || (motionAllowed && animateLive))
        ? { id: group.id, label, succeeded: part?.status === 'success' } : undefined
    }
    wasLive.current = Boolean(animateLive)
  }, [activityMotion?.suspended, animateLive, group.id, label, motionAllowed, part?.status, runActive, shimmer, waiting])

  return <div className="min-w-0" data-author-activity data-author-step>
    <button type="button" aria-expanded={open} aria-controls={detailsId} aria-label={label}
      onClick={() => setOpen(value => !value)}
      className="agent-activity-step min-h-7 w-fit max-w-full text-left text-sm font-medium leading-7 text-[var(--text-secondary)] focus-visible:underline focus-visible:outline-none">
      <span className="agent-activity-line items-center">
        {iconPart && <ActivityToolIcon part={iconPart} moving={motionAllowed && showingActivity} className="h-4 w-4" />}
        <span className="flex min-w-0 items-center">
          <span className="min-w-0 truncate" title={label}>
            <span aria-live={group.title || active || running ? 'polite' : undefined}
              data-activity-continuing={runActive && continuingStatus && !waiting && !settledBatch || undefined}
              data-activity-preparing={showingActivity && running?.preparing || undefined}
              data-activity-running={showingActivity && !running?.preparing || undefined}
              className={cn('agent-activity-label', shimmer && 'agent-processing-shimmer')}>
              {label && <ActivityStatusText
                text={label} groupId={group.id} completing={completing}
                live={motionAllowed && !readOnly && Boolean(activityMotion?.ticket || animateLive || wasLive.current)}
                ticket={ownsMotion ? activityMotion?.ticket : undefined} settle={activityMotion?.settle}
                key={label}
              />}
            </span>
          </span>
          <ChevronDown aria-hidden className={cn('agent-activity-chevron ml-1 h-3.5 w-3.5 shrink-0 motion-safe:transition-[opacity,transform]', open ? 'rotate-0' : '-rotate-90')} />
        </span>
      </span>
    </button>
    {!readOnly && importWaiting?.importWaiting ? <a className="ml-6 text-xs underline" href={importWaiting.importWaiting.url}>核对原文并确认导入</a> : null}
    <AgentProcessRegion open={open} id={detailsId}>
      <ActivityScrollArea><ul>
        {calls.flatMap((call, index) => {
          const key = group.callKeys[index]
          // A settled stage has already matched its failed attempts against
          // later receipts. Show the confirmed result once, retaining reports
          // and child calls in their original positions.
          const recovered = index >= group.stageStart && !group.unfinished && call.status === 'failed'
          // A pending append doesn't change the label or target of the saved file.
          const receipt = call.status === 'running' && call.display && group.writeSegments?.has(key)
            ? { ...call, status: 'success' as const } : call
          const visible = !recovered ? [receipt] : index === calls.length - 1 && group.retriedBy ? [group.retriedBy] : []
          const receipts = [...visible, ...(group.childrenByCall.get(key) ?? [])].map(detail =>
            <ActivityDetail key={JSON.stringify([key, detail.subagentCallId ?? null, detail.callId])} part={detail} runActive={runActive} paused={paused && (group.unfinished || detail.status === 'running')} chapters={chapters} readOnly={readOnly}
              stale={group.staleReviewCalls?.has(detail)} reviewChapterRevisions={group.reviewChapterRevisions} />)
          const reports = group.reportsAfterCall.get(key)?.filter(report => isActivityDetailReport(report, runActive, awaitingApprovalCallId))
          return [...receipts, ...reports?.map(report => <li key={report.id} data-activity-report className="ml-6 text-[var(--text-secondary)]">
            <AgentMarkdownText text={report.text} identity={report.id} />
          </li>) ?? []]
        })}
      </ul></ActivityScrollArea>
    </AgentProcessRegion>
  </div>
})

export function AuthorActivitySummary({ timing, active, open, openingPending = false, waiting, onToggle }: {
  timing: AgentRunTiming; active: boolean; open: boolean; openingPending?: boolean; waiting?: boolean; onToggle?: () => void
}) {
  const label = waiting && active && timing.elapsedMs === null && !timing.activeSince
    ? <span className="text-sm leading-6 text-[var(--text-secondary)]">处理过程</span>
    : active || timing.elapsedMs !== null
    ? <ProcessDuration timing={timing} active={active} />
    : <span className="text-sm leading-6 text-[var(--text-secondary)]">查看处理过程</span>
  return <><div className="mb-1 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5" data-author-timer>
    {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle}
      className="inline-flex min-h-7 shrink-0 items-center gap-1 text-left text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:underline focus-visible:outline-none">
      {label}
      <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 shrink-0 motion-safe:transition-transform', !open && '-rotate-90')} />
    </button> : <div className="flex min-h-7 shrink-0 items-center">{label}</div>}
  </div>
    {active && openingPending && <AuthorThinking />}
  </>
}

export function AuthorProgressText({ text, className }: { text: string; className?: string }) {
  return <p className={cn('break-words text-pretty text-sm font-medium leading-7 text-[var(--text-primary)]', className)} data-author-progress>{text}</p>
}

export const AuthorActivityParts = memo(function AuthorActivityParts({
  parts, messageId, groups, activeGroupId, continuingGroupId, runActive, processOpen, collapseText = false, revealText, onTextRevealed, onVisibleTextSettled, activityChapters, readOnly, awaitingApprovalCallId, reportVisibility, liveToolReceiptIds, activityMotion,
}: {
  parts: AgentMessagePart[]
  messageId: string
  groups?: MessageActivityGroups
  activeGroupId?: string
  continuingGroupId?: string
  runActive: boolean
  processOpen?: boolean
  collapseText?: boolean
  revealText?: string
  onVisibleTextSettled?: (messageId: string, text: string) => void
  onTextRevealed?: (messageId: string, text: string) => void
  activityChapters?: ActivityChapters
  readOnly?: boolean
  awaitingApprovalCallId?: string
  reportVisibility?: ActivityReportVisibility
  liveToolReceiptIds?: ReadonlySet<string>
  activityMotion?: ActivityMotion
}) {
  const authorParts = useMemo(() => {
    const projected = projectAgentAuthorParts(parts.filter(part => part.type !== 'reasoning'), false, { includePreparing: runActive })
    if (!reportVisibility) return projected
    let textIndex = 0
    // Preserve the text position across the hold so released reports do not
    // remount an existing opening or displace the focused activity control.
    return projected.map(part => part.type === 'text' && reportVisibility.hidden.has(textIndex++) ? { ...part, text: '' } : part)
  }, [parts, runActive, reportVisibility])
  const localGroups = useMemo(() => groups ?? projectActivityGroups([{ id: messageId, runId: '', role: 'assistant', parts }]).byMessage.get(messageId), [groups, messageId, parts])
  const receivedText = useMemo(() => authorParts.flatMap(part => part.type === 'text' ? [part.text] : []).join(''), [authorParts])
  const revealed = useStreamingTextState(receivedText, revealText !== undefined, messageId, true)
  const fullText = useMemo(() => parts.flatMap(part => part.type === 'text' ? [part.text] : []).join(''), [parts])
  const deferred = reportVisibility?.deferred ?? false
  useEffect(() => {
    if (revealText === undefined || revealed.pending) return
    const finish = () => {
      onVisibleTextSettled?.(messageId, receivedText)
      if (!deferred) onTextRevealed?.(messageId, fullText)
    }
    if (!receivedText || document.visibilityState === 'hidden' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finish()
      return
    }
    const timer = window.setTimeout(finish, REPLY_INK_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [revealText, deferred, revealed.pending, messageId, fullText, onTextRevealed, onVisibleTextSettled, receivedText])
  const lastToolIndex = authorParts.reduce((last, part, index) => part.type === 'tool-call' ? index : last, -1)
  let textOffset = 0
  let textOrdinal = 0
  const rendered = new Set<string>()

  const stepKey = `${messageId}:step`
  const entries = authorParts.map<ReactNode>((part, index) => {
      if (part.type === 'context-compaction') return <div key={`${messageId}:compaction`} role="status" title="模型请求的上下文包含当轮工具输入、输出和模型指令，并预留回答空间。" className="flex items-center gap-2 text-sm font-normal text-muted-foreground">
        <ListCollapse aria-hidden="true" className="size-4" />
        {part.state === 'running' ? '正在自动压缩上下文' : '上下文已自动压缩'}
      </div>
      if (part.type === 'text') {
        const identity = `${messageId}:text:${textOrdinal++}`
        if (!part.text) return null
        // A progress row can settle in the same paint that public text arrives.
        // Show the beginning immediately and keep revealing the rest in place.
        const opening = /^\s*.{1,3}/su.exec(part.text)?.[0].length ?? 0
        const text = part.text.slice(0, Math.max(opening, revealed.text.length - textOffset))
        textOffset += part.text.length
        const inProcess = collapseText || index < lastToolIndex
        return <AgentProcessRegion key={identity} open={!inProcess || processOpen !== false}>
          <AgentMarkdownText text={text} identity={identity} replyInk={!readOnly && revealText !== undefined} />
        </AgentProcessRegion>
      }
      if (part.type !== 'tool-call' || part.subagentCallId) return null
      const group = localGroups?.get(part.callId)
      if (!group || group.messageId !== messageId || group.firstCallId !== part.callId || rendered.has(group.id)) return null
      const key = rendered.size ? group.id : stepKey
      rendered.add(group.id)
      return <AgentProcessRegion key={key} open={processOpen ?? true}>
        <ActivityRow key="activity" group={group} runActive={runActive} active={activeGroupId === group.id} continuing={continuingGroupId === group.id} chapters={activityChapters} readOnly={readOnly}
          awaitingApprovalCallId={awaitingApprovalCallId}
          activityMotion={activityMotion}
          animateLive={!readOnly && group.receiptKeys.some(key => liveToolReceiptIds?.has(key))} />
      </AgentProcessRegion>
  })
  return entries.some(Boolean) ? <div className="agent-process-stack flex flex-col font-medium">{entries}</div> : null
})
