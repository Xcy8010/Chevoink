import { newTabTarget } from '@/lib/web-client'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookOpenText,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Download,
  Eye,
  FileText,
  FolderDown,
  GitBranch,
  Library,
  LoaderCircle,
  Search,
  ShieldX,
  SquareStack,
  Wrench,
} from 'lucide-react'

import { buildApiUrl } from '@/app/api-base'
import { cn } from '@/lib/utils'
import { ProcessDuration } from './ProcessDuration'
import { ResearchCard } from './ResearchCard'
import { projectAnalysisGroups, type MessageAnalysisGroups } from '../lib/process-groups'
import { projectResearchGroups, type MessageResearchGroups } from '../lib/research-groups'
import type { AgentRunTiming } from '../../../../../shared/contracts/agent-events.js'
import ImageLightbox from '../../components/ImageLightbox'
import { formatTaskRelativeTime } from '../../lib/relative-time'
import type {
  AgentMessagePart,
  AgentToolDisplayPayload,
} from '../../../../../shared/contracts/index.js'
import { AgentMarkdownText } from './AgentMarkdownText'
import { AgentProcessRegion } from './AgentProcessRegion'
import { ActivityScrollArea } from './ActivityScrollArea'
import { ChapterReviewCard, type OpenReviewedChapter } from './ChapterReviewCard'
import { useStreamingTextState } from '../../components/use-streaming-text'
import { useAgentStore } from '../agentStore'
import { projectAgentAuthorParts, projectAgentAuthorText } from '../../../../../shared/agent-author-view.js'
import { describeToolArguments, getMemorySpotlight, getToolTargetTitle } from '../tool-argument-view'
import { getAgentToolPresentation } from '../../../../../shared/agent-tool-presentation'
import { projectedReviewAction, type ReviewOutcome } from '../../../../../shared/review-lifecycle.js'
import { normalizeAgentProgressText } from '../../../../../shared/agent-progress.js'
import { presentStoryCompilerDetails } from '../../../../../shared/agent-story-tool-details.js'

/**
 * 消息 Parts 渲染器（plan/13 §5.3 + plan/20 §3.3）：
 * - text / reasoning / tool-call 三类 part 按 type 分发
 * - tool-call 的 display 负载再按 kind 渲染 diff / plan / 封面等结构化卡片
 * - part 级组件全部 memo：store 保证未变更 part 引用稳定，流式期间只有正在输出的最后一个 part 重渲染
 */

type DiffLine = {
  type: 'same' | 'add' | 'del'
  text: string
}

const DIFF_LINE_LIMIT = 300

function ToolTargetLink({
  title,
  onNavigate,
}: {
  title: string
  onNavigate?: () => void
}) {
  if (!onNavigate) return <>{title}</>
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        onNavigate()
      }}
      title={`打开《${title}》`}
      className="inline cursor-pointer font-medium text-[var(--text-primary)] underline-offset-[3px] hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {title}
    </button>
  )
}

/** 轻量行级 diff（LCS）；超长内容直接降级为仅展示新内容 */
function computeLineDiff(before: string, after: string): DiffLine[] | null {
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')

  if (beforeLines.length > DIFF_LINE_LIMIT || afterLines.length > DIFF_LINE_LIMIT) {
    return null
  }

  const m = beforeLines.length
  const n = afterLines.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] =
        beforeLines[i] === afterLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      lines.push({ type: 'same', text: beforeLines[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', text: beforeLines[i] })
      i += 1
    } else {
      lines.push({ type: 'add', text: afterLines[j] })
      j += 1
    }
  }
  while (i < m) {
    lines.push({ type: 'del', text: beforeLines[i] })
    i += 1
  }
  while (j < n) {
    lines.push({ type: 'add', text: afterLines[j] })
    j += 1
  }

  return lines
}

function ToolResultDetails({ open, id, authorActivity, children }: { open: boolean; id: string; authorActivity: boolean; children: ReactNode }) {
  return <AgentProcessRegion open={open} id={id}>
    {authorActivity ? <ActivityScrollArea detail>{children}</ActivityScrollArea> : children}
  </AgentProcessRegion>
}

type ToolDetailCardProps<Kind extends AgentToolDisplayPayload['kind']> = {
  display: Extract<AgentToolDisplayPayload, { kind: Kind }>
  authorActivity: boolean
}

function ChapterDiffBody({ display }: { display: Extract<AgentToolDisplayPayload, { kind: 'chapterDiff' }> }) {
  const diffLines = useMemo(() => computeLineDiff(display.before, display.after), [display.before, display.after])
  if (!diffLines) return <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-6 text-[var(--text-primary)]">{display.after}</pre>
  return <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-6">
    {diffLines.map((line, index) => <span key={index} className={cn('block', {
      same: 'text-[var(--text-secondary)]', add: 'bg-emerald-50 text-emerald-700', del: 'bg-rose-50 text-rose-600 line-through',
    }[line.type])}>{line.text || ' '}</span>)}
  </pre>
}

function DiffCard({
  display,
  onNavigateTarget,
  authorActivity = false,
}: {
  display: Extract<AgentToolDisplayPayload, { kind: 'chapterDiff' }>
  onNavigateTarget?: () => void
  authorActivity?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  const addedChars = display.after.length - display.before.length

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <div className="group relative flex w-full items-center justify-between gap-2 py-1.5 text-left">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-label={expanded ? '收起章节变更' : authorActivity ? '查看修改' : '展开章节变更'}
          aria-controls={detailsId}
          aria-expanded={expanded}
          className="absolute inset-0 z-0"
        />
        {onNavigateTarget ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onNavigateTarget()
            }}
            title={`打开《${display.chapterTitle}》`}
            className="relative z-10 min-w-0 truncate text-xs font-medium text-[var(--text-primary)] underline-offset-[3px] hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {display.chapterTitle}
          </button>
        ) : (
          <span className="pointer-events-none relative z-10 min-w-0 truncate text-xs font-medium text-[var(--text-primary)]">
            {display.chapterTitle}
          </span>
        )}
        <span className="pointer-events-none relative z-10 flex shrink-0 items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <span className={cn(addedChars >= 0 ? 'text-emerald-600' : 'text-rose-500')}>
            {addedChars === 0 ? display.before === display.after ? '正文未变化' : '等长修改' : `${addedChars >= 0 ? '+' : ''}${addedChars} 字`}
          </span>
          {authorActivity ? <span>{expanded ? '收起修改' : '查看修改'}</span>
            : display.appliedDirectly && display.before !== display.after ? <span>已写入</span> : null}
          <span className="relative inline-flex h-4 w-4 items-center justify-center">
            <FileText className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} />
            <ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} />
          </span>
        </span>
      </div>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className={cn('border-t border-[var(--border-subtle)] py-2 pl-5', !authorActivity && 'max-h-72 overflow-y-auto')}>
          <ChapterDiffBody display={display} />
        </div>
      </ToolResultDetails>
    </div>
  )
}

function PlanCard({ display }: { display: Extract<AgentToolDisplayPayload, { kind: 'plan' }> }) {
  return (
    <div className="border-t border-[var(--border-subtle)] py-2 pl-5">
      <p className="text-[11px] font-medium tracking-[0.08em] text-[var(--text-secondary)]">方案</p>
      {display.summary ? (
        <p className="mt-1 text-xs leading-6 text-[var(--text-primary)]">{display.summary}</p>
      ) : null}
      {display.steps.length > 0 ? (
        <ol className="mt-1.5 space-y-1">
          {display.steps.map((step, index) => (
            <li key={index} className="flex items-start gap-2 text-xs leading-6">
              <span className="mt-0.5 shrink-0 text-[var(--text-secondary)]">{index + 1}.</span>
              <span className="min-w-0">
                <span className="text-[var(--text-primary)]">{step.title}</span>
                {step.detail ? (
                  <span className="text-[var(--text-secondary)]"> — {step.detail}</span>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}

const storyCompilerPhaseLabel = {
  charter: '创作宪章', prepare: '准备', beat: '场景', write: '写作', check: '检查', repair: '修补', commit: '提交',
} as const

function StoryCompilerCard({ display: original, authorActivity = false }: { display: Extract<AgentToolDisplayPayload, { kind: 'storyCompiler' }>; authorActivity?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const display = useMemo(() => presentStoryCompilerDetails(original), [original])
  const hasProblems = (display.errorCount ?? 0) > 0 || (display.warningCount ?? 0) > 0
  const activityLabel = display.title === '章节桥' ? '章节进展'
    : display.title === '章节已提交' || display.phase === 'commit' ? '保存详情'
    : display.phase === 'prepare' ? '章节准备详情' : display.phase === 'beat' ? '场景安排'
    : display.phase === 'charter' ? '创作设定详情' : '章节检查详情'
  const disclosureLabel = activityLabel === '章节检查详情' ? '检查详情' : activityLabel
  if (!hasProblems && display.items.length === 0) return null
  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} aria-controls={detailsId} aria-label={`${expanded ? '收起' : '展开'}${disclosureLabel}`} disabled={display.items.length === 0} className="group flex min-h-7 w-full items-center gap-1.5 py-1.5 text-left">
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]">
          <Brain className={cn('h-3.5 w-3.5 transition-opacity', display.items.length > 0 && !expanded && 'group-hover:opacity-0')} />
          {display.items.length > 0 ? <ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /> : null}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-secondary)]">{authorActivity ? `查看${activityLabel}` : `${storyCompilerPhaseLabel[display.phase]} · ${projectAgentAuthorText(display.detail)}`}</span>
        {hasProblems && !authorActivity ? (
          <span className={cn('shrink-0 text-[11px]', (display.errorCount ?? 0) > 0 ? 'text-rose-500' : 'text-amber-500')}>
            {(display.errorCount ?? 0) > 0 ? `${display.errorCount} 错误` : `${display.warningCount} 警告`}
          </span>
        ) : null}
      </button>
      <ToolResultDetails open={expanded && display.items.length > 0} id={detailsId} authorActivity={authorActivity}>
        <ul className="space-y-1 pb-1.5 pl-[22px]">
          {display.items.map((item, index) => <li key={index} className="break-words text-xs leading-5 text-[var(--text-secondary)]">{projectAgentAuthorText(item)}</li>)}
        </ul>
      </ToolResultDetails>
    </div>
  )
}

function QualityReportCard({ display, authorActivity = false }: { display: Extract<AgentToolDisplayPayload, { kind: 'qualityReport' }>; authorActivity?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const repaired = display.findings.filter((finding) => finding.disposition === 'repaired').length
  const warnings = display.findings.filter((finding) => (finding.severity === 'warning' || finding.severity === 'error') && finding.disposition !== 'repaired').length
  const suggestions = display.findings.filter(finding => finding.severity === 'advisory' && finding.disposition !== 'repaired' && finding.authorFeedback !== 'rejected').length
  const status = display.status === 'failed' || display.status === 'analyzing' ? '检查未完成' : display.status === 'stale' ? '旧版报告' : null
  const badge = status ?? (authorActivity ? null
    : warnings > 0 ? `${warnings} 条需关注` : suggestions > 0 ? `检查完成 · ${suggestions} 条建议` : repaired > 0 ? `已应用 ${repaired} 处` : '检查完成')

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} aria-controls={detailsId} aria-label={expanded ? '收起质量报告' : '展开质量报告'} className="group flex min-h-7 w-full items-center gap-1.5 py-1.5 text-left">
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]">
          <Wrench className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} />
          <ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-secondary)]">{authorActivity ? '查看复查报告' : `质量报告 · r${display.chapterRevision} · ${display.findings.length} 条证据`}</span>
        {badge ? <span className={cn('shrink-0 text-[11px]', status || warnings > 0 ? 'text-amber-500' : 'text-emerald-600')}>{badge}</span> : null}
      </button>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className="pl-[22px]">
          {display.findings.length === 0 ? <p className="text-[11px] text-[var(--text-secondary)]">没有发现可定位的问题。</p> : null}
          {display.findings.map((finding) => {
            return (
              <div key={finding.id} className="border-b border-[var(--border-subtle)] py-2 last:border-b-0">
                <div className="flex items-center justify-between gap-2">
                  <span className={cn('text-[11px] font-medium', finding.severity === 'warning' || finding.severity === 'error' ? 'text-amber-600' : 'text-[var(--text-secondary)]')}>{finding.label}</span>
                  <span className="text-[10px] text-[var(--text-secondary)]">{finding.disposition === 'repaired' ? '已修复' : finding.severity === 'advisory' ? '建议' : '待核对'}</span>
                </div>
                <blockquote className="mt-1 border-l-2 border-[var(--border-subtle)] pl-2 text-[11px] leading-5 text-[var(--text-primary)]">{finding.evidence}</blockquote>
                <p className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">{finding.explanation}</p>
                <p className="mt-1 text-[11px] leading-5 text-[var(--text-primary)]">最小修法：{finding.suggestion}</p>
              </div>
            )
          })}
        </div>
      </ToolResultDetails>
    </div>
  )
}

function CoverImagesCard({
  display,
}: {
  display: Extract<AgentToolDisplayPayload, { kind: 'coverImages' }>
}) {
  // 点击缩略图放大查看，并支持下载
  const [previewImage, setPreviewImage] = useState<{ id: string; url: string } | null>(null)

  return (
    <div className="flex flex-wrap gap-2">
      {display.images.map((image) => (
        <button
          key={image.id}
          type="button"
          onClick={() => setPreviewImage(image)}
          className="cursor-zoom-in overflow-hidden rounded-[10px] border border-[var(--border-subtle)] transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
          aria-label="放大查看封面候选"
        >
          <img
            src={image.url}
            alt="封面候选"
            className="h-32 w-24 object-cover"
            loading="lazy"
          />
        </button>
      ))}
      {previewImage ? (
        <ImageLightbox
          src={previewImage.url}
          alt="封面候选"
          downloadName={`封面候选-${previewImage.id}.png`}
          onClose={() => setPreviewImage(null)}
        />
      ) : null}
    </div>
  )
}

/** 联网搜索结果卡片：折叠行 = 已检索网络「query」· n 个结果，展开为标题+来源域名列表 */
function WebSearchCard({ display, authorActivity }: ToolDetailCardProps<'webSearch'>) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const unavailable = display.provider === 'unavailable'

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
          {unavailable ? '联网搜索不可用 · ' : '已检索网络 '}
          「{display.query}」
          {!unavailable && display.results.length > 0 ? ` · ${display.results.length} 个结果` : ''}
        </span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><Search className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded && display.results.length > 0} id={detailsId} authorActivity={authorActivity}>
        <ul className={cn('border-t border-[var(--border-subtle)] py-1 pl-5', !authorActivity && 'max-h-72 overflow-y-auto')}>
          {display.results.map((result, index) => (
            <li key={result.url || index}>
              <a
                href={result.url}
                target={newTabTarget()}
                rel="noopener noreferrer"
                className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 transition hover:bg-[var(--surface-muted)]"
              >
                <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
                  {result.title}
                </span>
                <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                  {result.source}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </ToolResultDetails>
    </div>
  )
}

/** 站内作品搜索结果卡片：折叠行 = 已搜索作品「query」· n 个结果，展开为书名+作者+状态徽标列表 */
function PlatformNovelSearchCard({ display, authorActivity }: ToolDetailCardProps<'platformNovelSearch'>) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <Library className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
          已搜索作品 「{display.query}」
          {display.results.length > 0 ? ` · ${display.results.length} 个结果` : ''}
        </span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><Library className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded && display.results.length > 0} id={detailsId} authorActivity={authorActivity}>
        <ul className={cn('border-t border-[var(--border-subtle)] py-1 pl-5', !authorActivity && 'max-h-72 overflow-y-auto')}>
          {display.results.map((result, index) => (
            <li
              key={result.id || index}
              className="flex items-center gap-2 rounded-[8px] px-2 py-1.5"
            >
              <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
                《{result.title}》 · {result.authorName}
              </span>
              <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                {result.published ? '已上架' : result.isOwn ? '我的·未公开' : '已下架'}
              </span>
              <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
                {result.wordCount} 字
              </span>
            </li>
          ))}
        </ul>
      </ToolResultDetails>
    </div>
  )
}

/** 站内作品查看卡片：折叠行 = 已查看作品《title》· 作者 · n 章，展开为状态/标签/简介元信息 */
function PlatformNovelCard({ display, authorActivity }: ToolDetailCardProps<'platformNovel'>) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <BookOpenText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
          已查看作品 《{display.title}》 · {display.authorName} · {display.chapterCount} 章
        </span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><BookOpenText className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className="border-t border-[var(--border-subtle)] py-2 pl-5">
          <p className="text-[11px] text-[var(--text-secondary)]">
            {display.published ? '已上架' : display.isOwn ? '我的·未公开' : '已下架'}
            {display.chapterTitle ? ` · 章节：《${display.chapterTitle}》` : ''}
          </p>
          {display.tags.length > 0 ? (
            <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
              标签：{display.tags.join('、')}
            </p>
          ) : null}
          {display.summary.trim() ? (
            <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-6 text-[var(--text-primary)]">
              {display.summary}
            </p>
          ) : null}
        </div>
      </ToolResultDetails>
    </div>
  )
}

/** 视觉旁路查看图片卡片：折叠行「已查看图片 · n 张」，展开为缩略图行（点击放大）+ 视觉模型描述 */
function ViewedImageCard({ display, authorActivity }: ToolDetailCardProps<'viewedImage'>) {
  const [expanded, setExpanded] = useState(false)
  const [previewImage, setPreviewImage] = useState<{ id: string; url: string } | null>(null)
  const detailsId = useId()

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
          已查看图片 · {display.images.length} 张
        </span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><Eye className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className="border-t border-[var(--border-subtle)] py-2 pl-5">
          <div className="flex flex-wrap gap-2">
            {display.images.map((image) => (
              <button
                key={image.id}
                type="button"
                onClick={() => setPreviewImage(image)}
                className="cursor-zoom-in overflow-hidden rounded-[10px] border border-[var(--border-subtle)] transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                aria-label="放大查看图片"
              >
                <img
                  src={image.url}
                  alt="查看过的图片"
                  className="h-24 w-24 object-cover"
                  loading="lazy"
                />
              </button>
            ))}
          </div>
          {display.description ? (
            <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-6 text-[var(--text-secondary)]">
              {display.description}
            </p>
          ) : null}
        </div>
      </ToolResultDetails>
      {previewImage ? (
        <ImageLightbox
          src={previewImage.url}
          alt="查看过的图片"
          downloadName={`图片-${previewImage.id}.webp`}
          onClose={() => setPreviewImage(null)}
        />
      ) : null}
    </div>
  )
}

/** markdown 内容卡片：长内容（读文件/读网页）默认折叠、点击展开收起；短内容（如封面提示词）直接展示 */
function MarkdownCard({ display, authorActivity }: ToolDetailCardProps<'markdown'>) {
  const collapsible = display.markdown.length > 300
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  if (!collapsible) {
    return (
      <div className="border-t border-[var(--border-subtle)] py-2 pl-5">
        <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-6 text-[var(--text-primary)]">
          {display.markdown}
        </pre>
      </div>
    )
  }

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
          内容 · {display.markdown.length} 字
        </span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><FileText className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className="border-t border-[var(--border-subtle)] py-2 pl-5">
          <pre className={cn('whitespace-pre-wrap break-words font-sans text-xs leading-6 text-[var(--text-primary)]', !authorActivity && 'max-h-96 overflow-y-auto')}>
            {display.markdown}
          </pre>
        </div>
      </ToolResultDetails>
    </div>
  )
}

/** 跨任务上下文卡片：折叠行 = 已读取任务「标题」，展开为任务归属与对话片段，作者可核对 Agent 到底读了哪个任务 */
function TaskContextCard({ display, authorActivity }: ToolDetailCardProps<'taskContext'>) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const primary = display.tasks[0]
  const headline = display.mode === 'list'
    ? `已列出历史任务 · ${display.tasks.length} 个`
    : primary
      ? `已读取任务「${primary.title}」${display.excerpts.length > 0 ? ` · ${display.excerpts.length} 条对话` : ''}`
      : '未找到对应任务'

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">{headline}</span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><GitBranch className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className={cn('border-t border-[var(--border-subtle)] py-1.5 pl-5', !authorActivity && 'max-h-72 overflow-y-auto')}>
          <ul>
            {display.tasks.map((task) => (
              <li key={task.sessionId} className="flex items-center gap-2 py-1">
                <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
                  {task.title}
                  {task.isBranch ? ' · 分支' : ''}
                </span>
                <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">{task.novelTitle}</span>
                <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {formatTaskRelativeTime(task.lastActiveAt)}
                </span>
              </li>
            ))}
          </ul>
          {display.excerpts.length > 0 ? (
            <ul className="mt-1 border-t border-[var(--border-subtle)] pt-1.5">
              {display.excerpts.map((excerpt, index) => (
                <li key={`${excerpt.createdAt}:${index}`} className="py-1">
                  <p className="text-[10px] text-[var(--text-tertiary)]">
                    {excerpt.role === 'user' ? '作者' : 'Agent'} · {formatTaskRelativeTime(excerpt.createdAt)}
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--text-secondary)]">
                    {excerpt.text}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </ToolResultDetails>
    </div>
  )
}

const ORCHESTRATION_STATUS_LABEL: Record<
  Extract<AgentToolDisplayPayload, { kind: 'taskOrchestration' }>['windows'][number]['status'],
  string
> = {
  running: '执行中',
  succeeded: '已完成',
  failed: '执行失败',
  cancelled: '已取消',
  awaiting: '待作者处理',
  timeout: '仍在执行',
}

const ORCHESTRATION_MODE_LABEL: Record<'spawn' | 'wait' | 'send', string> = {
  spawn: '并行任务窗口',
  wait: '等待任务窗口',
  send: '投递提示词',
}

/** 跨任务编排卡片：折叠行 = 并行窗口概况，展开列出每个窗口的状态与交付摘要，点标题直接切到那个任务窗口 */
function TaskOrchestrationCard({ display, authorActivity, readOnly }: ToolDetailCardProps<'taskOrchestration'> & { readOnly: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const requestToolNavigation = useAgentStore((state) => state.requestToolNavigation)
  const headline = display.detail.trim()
    || `${ORCHESTRATION_MODE_LABEL[display.mode]} · ${display.windows.length} 个`

  return (
    <div className="border-t border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-controls={detailsId}
        aria-expanded={expanded}
        className="group flex w-full items-center gap-1.5 py-1.5 text-left"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">{headline}</span>
        <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-tertiary)]"><GitBranch className={cn('h-3.5 w-3.5 transition-opacity', !expanded && 'group-hover:opacity-0')} /><ChevronDown className={cn('absolute h-3.5 w-3.5 transition-[opacity,transform]', expanded ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100')} /></span>
      </button>
      <ToolResultDetails open={expanded} id={detailsId} authorActivity={authorActivity}>
        <div className={cn('border-t border-[var(--border-subtle)] py-1.5 pl-5', !authorActivity && 'max-h-72 overflow-y-auto')}>
          <ul>
            {display.windows.map((taskWindow) => (
              <li key={taskWindow.sessionId} className="py-1">
                <div className="flex items-center gap-2">
                  {readOnly ? <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">{taskWindow.title}</span> : <button
                    type="button"
                    onClick={() => requestToolNavigation('task_open', { sessionId: taskWindow.sessionId }, display)}
                    className="min-w-0 flex-1 truncate text-left text-xs text-[var(--text-primary)] hover:underline"
                  >
                    {taskWindow.title}
                  </button>}
                  <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                    {ORCHESTRATION_STATUS_LABEL[taskWindow.status]}
                    {taskWindow.inherit === 'transcript' ? ' · 分支副本' : ''}
                  </span>
                </div>
                {taskWindow.summary ? (
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--text-secondary)]">
                    {taskWindow.summary}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </ToolResultDetails>
    </div>
  )
}

export function ToolDisplayRenderer({
  display,
  onNavigateTarget,
  onOpenReviewedChapter,
  authorActivity = false,
  readOnly = false,
}: {
  display: AgentToolDisplayPayload
  onNavigateTarget?: () => void
  onOpenReviewedChapter?: OpenReviewedChapter
  authorActivity?: boolean
  readOnly?: boolean
}) {
  switch (display.kind) {
    case 'chapterDiff':
      return <DiffCard display={display} onNavigateTarget={onNavigateTarget} authorActivity={authorActivity} />
    case 'plan':
      return <PlanCard display={display} />
    case 'storyCompiler':
      return display.chapterReview ? <ChapterReviewCard chapters={[display.chapterReview]} onOpenChapter={onOpenReviewedChapter} />
        : <StoryCompilerCard display={display} authorActivity={authorActivity} />
    case 'qualityReport':
      return <QualityReportCard display={display} authorActivity={authorActivity} />
    case 'reviewBatch':
      return <ChapterReviewCard chapters={display.chapters} onOpenChapter={onOpenReviewedChapter} />
    case 'coverImages':
      return <CoverImagesCard display={display} />
    case 'webSearch':
      return <WebSearchCard display={display} authorActivity={authorActivity} />
    case 'platformNovelSearch':
      return <PlatformNovelSearchCard display={display} authorActivity={authorActivity} />
    case 'platformNovel':
      return <PlatformNovelCard display={display} authorActivity={authorActivity} />
    case 'viewedImage':
      return <ViewedImageCard display={display} authorActivity={authorActivity} />
    case 'markdown':
      return <MarkdownCard display={display} authorActivity={authorActivity} />
    case 'taskContext':
      return <TaskContextCard display={display} authorActivity={authorActivity} />
    case 'taskOrchestration':
      return <TaskOrchestrationCard display={display} authorActivity={authorActivity} readOnly={readOnly} />
    case 'chapterRef':
      return (
        <p className="text-[11px] text-[var(--text-secondary)]">
          章节「<ToolTargetLink title={display.title} onNavigate={onNavigateTarget} />」 · {display.range
            ? display.range.end > display.range.start ? `正文第 ${display.range.start + 1}–${display.range.end} 字` : '本次未读到正文'
            : `${display.wordCount} 字`}
        </p>
      )
    case 'planFile':
      return (
        <p className="text-[11px] text-[var(--text-secondary)]">
          计划「<ToolTargetLink title={display.title} onNavigate={onNavigateTarget} />」{authorActivity
            ? ` · ${display.content.length} 字`
            : `已写入计划文件夹 · ${display.content.length} 字，可在左侧作品树直接编辑`}
        </p>
      )
    case 'planDiff':
      return (
        <p className="border-t border-[var(--border-subtle)] py-1.5 text-[11px] text-[var(--text-secondary)]">
          计划「<ToolTargetLink title={display.title} onNavigate={onNavigateTarget} />」 · {display.after.length - display.before.length >= 0 ? '+' : ''}{display.after.length - display.before.length} 字
        </p>
      )
    case 'planRename':
      return (
        <p className="text-[11px] text-[var(--text-secondary)]">
          计划「{display.beforeTitle}」已重命名为「<ToolTargetLink title={display.title} onNavigate={onNavigateTarget} />」
        </p>
      )
    case 'planDelete':
      return (
        <p className="text-[11px] text-[var(--text-secondary)]">
          计划「{display.title}」已从计划文件夹移除
        </p>
      )
    case 'uiIntent':
      return (
        <p className="text-[11px] text-[var(--text-secondary)]">
          {display.intent === 'open_meta' ? '已请求打开作品信息面板' : '已请求打开封面面板'}
        </p>
      )
    case 'exportReady':
      return (
        <div className="border-t border-[var(--border-subtle)] py-2.5 pl-5">
          <div className="flex items-center gap-2">
            <FolderDown className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-[var(--text-primary)]">{display.fileName}</p>
              <p className="mt-0.5 text-[11px] leading-4 text-[var(--text-secondary)]">
                含{projectAgentAuthorText(display.detail)} · 链接 15 分钟内有效
              </p>
            </div>
          </div>
          {!readOnly ? <a
            href={buildApiUrl(display.downloadUrl)}
            download={display.fileName}
            className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--surface-contrast)] px-3 text-xs font-medium text-[var(--text-contrast)] transition hover:bg-[var(--surface-contrast-hover)]"
          >
            <Download className="h-3.5 w-3.5" />
            下载导出包
          </a> : null}
        </div>
      )
    case 'question': {
      const questions = display.questions ?? [display]
      return (
        <div className="border-t border-[var(--border-subtle)] py-2 pl-5">
          <div className="space-y-2">
            {questions.map((question, index) => {
              const answer = display.answers?.[index] ?? (index === 0 ? display.answer : undefined)
              return <div key={index}>
                <p className="break-words text-xs leading-6 text-[var(--text-primary)]">{question.question}</p>
                {authorActivity && question.options?.length > 0 ? <ul className="mt-1 space-y-1 text-[11px] leading-5 text-[var(--text-secondary)]">
                  {question.options.map((option, optionIndex) => <li key={optionIndex}>
                    <span className="font-medium text-[var(--text-primary)]">{option.label}</span>
                    {option.detail ? <span> · {option.detail}</span> : null}
                  </li>)}
                </ul> : null}
                {answer ? <p className="mt-1 break-words text-[11px] leading-5 text-[var(--text-secondary)]">你的回答：{answer}</p> : null}
              </div>
            })}
          </div>
          {display.cancelled || !display.answer && !display.answers?.length
            ? <p className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">{display.cancelled ? '作者已取消提问' : '尚未收到回答'}</p> : null}
          {display.scopeResolution && (
            <p className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">
              {display.scopeResolution === 'accepted' ? '章节目标已确认' : '章节目标仍待确认，尚未开始写入'}
            </p>
          )}
        </div>
      )
    }
    case 'todoList': {
      const completed = display.items.filter((item) => item.status === 'completed').length
      return (
        <p className="text-[11px] text-[var(--text-secondary)]">
          待办清单已更新 · {completed}/{display.items.length} 已完成
        </p>
      )
    }
    case 'changeSet':
      return (
        <div className="border-l-2 border-[var(--border-strong)] pl-3 text-[11px] leading-5 text-[var(--text-secondary)]">
          <p className="font-medium text-[var(--text-primary)]">
            全书变更 · {display.selectedCount}/{display.patchCount} 项{authorActivity ? '' : ` · ${display.status}`}
          </p>
          <p>作品变更已同步到审查抽屉。</p>
        </div>
      )
    default:
      return null
  }
}

const toolStatusIcon = {
  running: <LoaderCircle className="h-3.5 w-3.5 animate-spin text-[var(--text-secondary)]" />,
  success: <Check className="h-3.5 w-3.5 text-emerald-600" />,
  failed: <CircleAlert className="h-3.5 w-3.5 text-rose-500" />,
  denied: <ShieldX className="h-3.5 w-3.5 text-amber-500" />,
} as const

const reviewOutcomeLabels: Record<Exclude<ReviewOutcome, 'complete'>, string> = {
  decision_required: '待处理',
  evidence_repair_required: '证据待修复',
  provider_unresolved: '调用待核',
  provider_failed: '调用失败',
  stale: '版本失效',
}

const WRITE_TOOL_NAMES = new Set([
  'chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range', 'chapter_rename',
  'chapter_move', 'chapter_move_to_volume', 'chapter_split', 'chapter_merge',
  'volume_create', 'volume_update', 'volume_move', 'volume_delete',
  'changeset_apply', 'changeset_rollback', 'directive_save', 'directive_supersede',
  'memory_save', 'memory_relation_save', 'memory_event_save',
  'plan_save', 'plan_rename', 'plan_delete',
  'novel_create', 'novel_rename', 'novel_update_meta', 'cover_prompt_set', 'cover_apply',
  'novel_publish', 'novel_archive', 'novel_delete',
])
const NAVIGABLE_TOOL_NAMES = new Set(['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range', 'plan_save', 'plan_rename'])

/** 工具真实执行耗时：不足 1 秒的瞬时操作不展示，避免满屏无意义的 0.0s */
function formatToolDuration(durationMs: number | undefined): string | null {
  if (typeof durationMs !== 'number' || durationMs < 1000) {
    return null
  }
  if (durationMs < 60_000) {
    return `${(durationMs / 1000).toFixed(1)}s`
  }
  return `${Math.floor(durationMs / 60_000)}m${Math.round((durationMs % 60_000) / 1000)}s`
}

const ToolCallCard = memo(function ToolCallCard({
  part, animate = false,
}: {
  part: Extract<AgentMessagePart, { type: 'tool-call' }>; animate?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const requestToolNavigation = useAgentStore((state) => state.requestToolNavigation)
  const requestMemorySpotlight = useAgentStore((state) => state.requestMemorySpotlight)
  const argumentRows = useMemo(() => describeToolArguments(part.args), [part.args])
  const durationLabel = formatToolDuration(part.durationMs)
  const preparing = part.status === 'running' && part.preparing
  const running = part.status === 'running' && !preparing
  // Presentation preserves the original execution status and never certifies delivery.
  const reviewLabel = part.status !== 'running' && part.status !== 'denied' && part.reviewOutcome && part.reviewOutcome !== 'complete'
    ? reviewOutcomeLabels[part.reviewOutcome] : null
  const reviewDecision = Boolean(reviewLabel && part.reviewOutcome && projectedReviewAction(part.reviewOutcome) === 'decision')
  const importWaiting = running && part.toolName === 'novel_import' && part.importWaiting
    && /^\/studio\/novel\/[^/?#]+\?/.test(part.importWaiting.url) ? part.importWaiting : null
  const writeTool = WRITE_TOOL_NAMES.has(part.toolName)
  const workflowDisplay = part.display?.kind === 'storyCompiler' || part.display?.kind === 'qualityReport' || part.display?.kind === 'reviewBatch'
  const workflowDisplayHasBody = part.display?.kind !== 'storyCompiler'
    || Boolean(part.display.chapterReview) || part.display.items.length > 0 || (part.display.errorCount ?? 0) > 0 || (part.display.warningCount ?? 0) > 0
  // 深读卡：执行结束后默认折叠、点击头部展开回看；按 toolName 精确门控（cover_prompt_set 同样产出 markdown，不能误折）
  const collapsible = part.toolName === 'web_read' && !!part.display
  const expandable = !workflowDisplay && argumentRows.length > 0
  const navigable = NAVIGABLE_TOOL_NAMES.has(part.toolName)
  const targetTitle = navigable ? getToolTargetTitle(part.display, part.args) : null
  // 联网搜索过程态：复用 tool.call args 里的 query，免新增事件类型
  const argsRecord = typeof part.args === 'object' && part.args !== null ? (part.args as Record<string, unknown>) : null
  // 记忆沉淀卡：去掉参数展开，点击整行去记忆中心看对应卡片
  const spotlight = part.status === 'success' ? getMemorySpotlight(part.toolName, part.args, part.display) : null
  const spotlightType = spotlight?.type ?? null
  const spotlightTitle = spotlight?.title ?? ''
  const rowExpandable = spotlightType === null && (expandable || collapsible)
  const toolResult = part.display && workflowDisplayHasBody ? (
    <div className={cn(workflowDisplay ? 'pb-2' : 'pb-3 pt-1 pl-[22px]')}>
      <ToolDisplayRenderer display={part.display}
        onNavigateTarget={targetTitle ? () => requestToolNavigation(part.toolName, part.args, part.display) : undefined}
        onOpenReviewedChapter={(chapterId, evidence) => requestToolNavigation(part.toolName, { chapterId, evidence })} />
    </div>
  ) : null
  const webSearchQuery =
    part.toolName === 'web_search' && typeof argsRecord?.query === 'string' ? argsRecord.query : ''
  const platformSearchQuery =
    part.toolName === 'platform_novel_search' && typeof argsRecord?.query === 'string'
      ? argsRecord.query
      : ''
  const runningLabel =
    importWaiting ? '等待作者确认' : running && webSearchQuery
      ? `正在搜索「${webSearchQuery}」…`
      : running && platformSearchQuery
        ? `正在搜索作品「${platformSearchQuery}」…`
        : running && part.toolName === 'platform_novel_read'
          ? '查看作品中…'
          : running
            ? '执行中…'
            : ''
  const headerContent = <>
    {writeTool ? <FileText className="h-3.5 w-3.5 shrink-0 text-sky-500" /> : <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />}
    <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">{getAgentToolPresentation(part.toolName).label}</span>
    {preparing ? <span className="agent-tool-running-label shrink-0 text-[10px] text-[var(--text-secondary)]">准备中…</span> : null}
    {running ? <span className="agent-tool-running-label shrink-0 text-[10px] font-medium text-[var(--text-secondary)]">{runningLabel}</span> : null}
    {reviewLabel ? <span className={cn('shrink-0 text-[10px] font-medium', reviewDecision ? 'text-amber-600' : 'text-rose-500')}>{reviewLabel}</span> : null}
    {durationLabel ? <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">{durationLabel}</span> : null}
    {writeTool && !running && !preparing ? <span className={cn(
      'shrink-0 text-[10px] font-medium',
      part.status === 'success' ? 'text-emerald-600' : part.status === 'denied' ? 'text-amber-500' : 'text-rose-500',
    )}>{part.status === 'success' ? (part.accepted ? '已接受' : '已完成') : part.status === 'denied' ? '已拒绝' : '失败'}</span> : null}
    <span key={preparing ? 'preparing' : part.status} className={cn('shrink-0', animate && 'agent-tool-phase')}>{reviewDecision ? <CircleAlert className="h-3.5 w-3.5 text-amber-600" /> : toolStatusIcon[part.status]}</span>
    {spotlightType !== null ? (
      <SquareStack className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text-primary)]" />
    ) : rowExpandable ? <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform', expanded && 'rotate-180')} /> : null}
  </>

  return (
    <div
      data-agent-call-id={part.callId}
      data-agent-tool-phase={preparing ? 'preparing' : part.status}
      className={cn(
        'relative overflow-hidden border-b border-[var(--border-subtle)] bg-transparent transition-colors',
        animate && 'agent-tool-enter',
        (running || preparing) && 'agent-tool-running',
      )}
    >
      {running || preparing ? (
        <span aria-hidden className="agent-tool-progress pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[var(--text-secondary)]/55" />
      ) : null}
      {workflowDisplay
        ? <div className="relative flex w-full items-center gap-2 py-2 text-left">{headerContent}</div>
        : <div className="group relative flex w-full items-center gap-2 py-2 text-left">
            {spotlightType !== null ? (
              <button
                type="button"
                onClick={() => requestMemorySpotlight(spotlightType, spotlightTitle, spotlight?.memoryId)}
                aria-label="在记忆中心查看这张卡片"
                title="在记忆中心查看这张卡片"
                className="absolute inset-0 z-0"
              />
            ) : rowExpandable ? <button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} aria-label={expanded ? '收起工具详情' : '展开工具详情'} className="absolute inset-0 z-0" /> : null}
            {headerContent}
          </div>}
      {importWaiting ? <p className="pb-2 pl-[22px] text-xs leading-5">
        <a className="underline" href={importWaiting.url}>核对原文并确认导入</a>
        <span className="ml-2 text-[var(--text-secondary)]">尚未导入；已有章节需要两次覆盖确认。</span>
      </p> : null}
      <AgentProcessRegion open={Boolean(part.summary)}>
        <p
          className={cn(
            'pb-2 text-[11px] leading-5',
            'pl-[22px]',
            reviewDecision ? 'text-amber-600' : part.status === 'failed' || part.status === 'denied'
              ? 'text-rose-500'
              : 'text-[var(--text-secondary)]',
          )}
        >
          {part.summary}
        </p>
      </AgentProcessRegion>
      {argumentRows.length > 0 && <AgentProcessRegion open={expanded}>
        <dl className="max-h-44 space-y-1.5 overflow-y-auto border-t border-[var(--border-subtle)] py-2 pl-[22px] pr-2 text-[10px] leading-5">
          {argumentRows.map((row, index) => <div key={`${row.label}-${index}`} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2"><dt className="text-[var(--text-tertiary)]">{row.label}</dt><dd className="min-w-0 break-words text-[var(--text-secondary)]">{row.value}</dd></div>)}
        </dl>
      </AgentProcessRegion>}
      {collapsible ? <AgentProcessRegion open={expanded}>{toolResult}</AgentProcessRegion> : toolResult}
    </div>
  )
})

const SUBAGENT_ROLE_LABELS: Record<string, string> = {
  research: '调研',
  continuity: '一致性',
  quality: '质量',
  lore: '设定',
}

const EMPTY_SUBAGENT_CHILDREN: Array<Extract<AgentMessagePart, { type: 'tool-call' }>> = []

/**
 * 子 Agent 内嵌调用容器卡片（codex/Zcode 模式）：
 * 主 Agent 用 subagent_run 像调工具一样调用子 Agent，子 Agent 的内部工具调用与最终报告
 * 全部嵌套在这张卡片内展示，不再新开任务窗口。
 */
const SubAgentCallCard = memo(function SubAgentCallCard({
  part,
  children,
  runActive,
  researchGroups,
  animateLive = false,
  liveToolCallIds,
}: {
  runActive: boolean
  researchGroups?: MessageResearchGroups
  analysisGroups?: MessageAnalysisGroups
  activeAnalysisGroupId?: string
  animateLive?: boolean
  liveToolCallIds?: ReadonlySet<string>
  part: Extract<AgentMessagePart, { type: 'tool-call' }>
  children: Array<Extract<AgentMessagePart, { type: 'tool-call' }>>
}) {
  const [expanded, setExpanded] = useState(true)
  const childGroups = useMemo(() => researchGroups ?? projectResearchGroups([{ id: '', role: 'assistant', runId: '', parts: children }]).get(''), [researchGroups, children])
  const report = part.display?.kind === 'subagentReport' ? part.display : null
  const running = part.status === 'running'
  const durationLabel = formatToolDuration(report?.durationMs ?? part.durationMs)
  const roleLabel = report?.role ? SUBAGENT_ROLE_LABELS[report.role] ?? '协作助手' : null
  const subagentName = report?.subagentName ?? '子 Agent'
  const progress = part.subagentProgress

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)]/40',
        running && 'agent-tool-running',
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 px-2 py-2 text-left"
        aria-label={expanded ? '收起子 Agent 详情' : '展开子 Agent 详情'}
        aria-expanded={expanded}
      >
        <Bot className={cn('h-3.5 w-3.5 shrink-0', running ? 'animate-pulse text-sky-500' : 'text-[var(--text-secondary)]')} />
        <span className="min-w-0 shrink-0 text-xs font-medium text-[var(--text-primary)]">{subagentName}</span>
        {roleLabel ? <span className="shrink-0 rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[9px] font-medium text-[var(--text-secondary)]">{roleLabel}</span> : null}
        <span className="min-w-0 flex-1 truncate text-[10px] text-[var(--text-tertiary)]">
          {running ? (progress?.message ? projectAgentAuthorText(progress.message) : '准备中…') : report?.triggerCondition ? projectAgentAuthorText(report.triggerCondition) : ''}
        </span>
        {durationLabel ? <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">{durationLabel}</span> : null}
        {report && report.steps > 0 ? <span className="shrink-0 text-[10px] text-[var(--text-tertiary)]">{report.steps} 次调用</span> : null}
        <span className="shrink-0">{toolStatusIcon[part.status]}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform', expanded && 'rotate-180')} />
      </button>
      {running ? <span aria-hidden className="agent-tool-progress pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[var(--text-secondary)]/55" /> : null}
      <AgentProcessRegion open={expanded}>
        <div className="border-t border-[var(--border-subtle)]">
          {children.length > 0 ? (
            <div className="pl-2">
              {children.map((child) => {
                const group = childGroups?.get(child.callId)
                if (group) return group.firstCallId === child.callId
                  ? <ResearchCard key={group.id} group={group} runActive={runActive} animate={animateLive && group.calls.some(call => liveToolCallIds?.has(call.callId))} /> : null
                return <ToolCallCard key={child.callId} part={child} />
              })}
            </div>
          ) : null}
          {report?.report ? (
            <div className="border-t border-[var(--border-subtle)] px-2 py-2">
              <p className="mb-1 text-[10px] font-medium text-[var(--text-secondary)]">工作报告 · 待主 Agent 审查</p>
              <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-[var(--text-secondary)]">{projectAgentAuthorText(report.report)}</p>
            </div>
          ) : null}
          {part.status !== 'running' && !report?.report && part.summary ? (
            <p className="border-t border-[var(--border-subtle)] px-2 py-2 text-[11px] leading-5 text-[var(--text-secondary)]">{part.summary}</p>
          ) : null}
        </div>
      </AgentProcessRegion>
    </div>
  )
})

const ReasoningPart = memo(function ReasoningPart({ text, streaming, count, title: receiptTitle }: { text: string; streaming: boolean; count: number; title: string }) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  const pinnedToBottom = useRef(true)
  const lastScrollTop = useRef(0)
  useLayoutEffect(() => {
    const node = contentRef.current
    if (!expanded || !node || !pinnedToBottom.current) return
    node.scrollTop = node.scrollHeight
    lastScrollTop.current = node.scrollTop
  }, [expanded, text])
  const title = receiptTitle || (streaming ? '正在梳理当前任务' : '进度记录')
  return <div className="text-[11px] text-[var(--text-secondary)]" data-agent-analysis="true" data-reasoning-running={streaming || undefined}>
    <button type="button" aria-label="任务进度" aria-expanded={expanded} aria-controls={contentId} disabled={!text}
      onClick={() => {
        if (!expanded) { pinnedToBottom.current = true; lastScrollTop.current = 0 }
        setExpanded(value => !value)
      }} className="flex min-h-8 w-full min-w-0 items-center gap-2 text-left">
      <Brain className={cn('h-3.5 w-3.5 shrink-0', streaming && 'motion-safe:animate-pulse')} />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="ml-auto flex shrink-0 items-center gap-2" data-analysis-controls>
        {count > 1 ? <span className="shrink-0 tabular-nums text-[var(--text-tertiary)]">{count} 段</span> : null}
        <span className="inline-flex h-3 w-3 shrink-0">{text ? expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" /> : null}</span>
      </span>
    </button>
    <AgentProcessRegion open={expanded && Boolean(text)} id={contentId}><div ref={contentRef} onScroll={() => {
      const node = contentRef.current
      if (!node || node.clientHeight === 0) return
      const previousTop = lastScrollTop.current
      lastScrollTop.current = node.scrollTop
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight
      // Match the chat viewport: any deliberate upward movement detaches;
      // browser clamping at the actual bottom does not. Reaching bottom resumes.
      if (node.scrollTop < previousTop - 2 && distance > 1) pinnedToBottom.current = false
      else if (distance <= 1) pinnedToBottom.current = true
    }} className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words border-l border-[var(--border-subtle)] py-1 pl-5 leading-6">{text}</div></AgentProcessRegion>
  </div>
})

export const AgentMessageParts = memo(function AgentMessageParts({
  parts,
  researchGroups,
  analysisGroups,
  activeAnalysisGroupId,
  streaming,
  runActive,
  messageId,
  revealText,
  onTextRevealed,
  settling = false,
  animateLive = false,
  liveToolCallIds,
  blockId,
  summaryCount,
  summaryTiming,
  summaryExpanded = false,
  onToggleSummary,
  textCollapsible = false,
}: {
  parts: AgentMessagePart[]
  researchGroups?: MessageResearchGroups
  analysisGroups?: MessageAnalysisGroups
  activeAnalysisGroupId?: string
  messageId?: string
  revealText?: string
  onTextRevealed?: (messageId: string, text: string) => void
  settling?: boolean
  animateLive?: boolean
  liveToolCallIds?: ReadonlySet<string>
  streaming: boolean
  /** 所属 run 是否仍活跃：活跃时平铺输出 */
  runActive: boolean
  /** 所属对话块（连续助手消息）的首条消息 id */
  blockId?: string
  /** 整个对话块的操作总数，仅块内首条助手消息显示摘要和展开入口。 */
  summaryCount?: number
  summaryTiming?: AgentRunTiming
  /** 摘要是否已展开（回看全部思考/动作） */
  summaryExpanded?: boolean
  onToggleSummary?: (blockId: string) => void
  /** 折叠态下本消息正文是否可收起（块内非最后一条）：run 结束后过程进展正文折进摘要行 */
  textCollapsible?: boolean
}) {
  const authorParts = useMemo(() => parts.flatMap(part => part.type === 'reasoning' ? [part] : projectAgentAuthorParts([part], streaming, { includePreparing: runActive })), [parts, streaming, runActive])
  const localAnalysisGroups = useMemo(() => analysisGroups ?? projectAnalysisGroups([{ id: messageId ?? blockId ?? '', role: 'assistant', runId: '', parts }], streaming ? messageId ?? blockId ?? '' : undefined).get(messageId ?? blockId ?? ''), [analysisGroups, messageId, blockId, parts, streaming])
  const localResearchGroups = useMemo(() => researchGroups ?? projectResearchGroups([{ id: messageId ?? blockId ?? '', role: 'assistant', runId: '', parts }]).get(messageId ?? blockId ?? ''), [researchGroups, messageId, blockId, parts])
  const receivedText = useMemo(() => authorParts.flatMap(part => part.type === 'text' ? [part.text] : []).join(''), [authorParts])
  const revealed = useStreamingTextState(receivedText, revealText !== undefined, messageId ?? blockId ?? '', true)
  useEffect(() => {
    if (revealText !== undefined && !revealed.pending && messageId) onTextRevealed?.(messageId, receivedText)
  }, [revealText, revealed.pending, messageId, receivedText, onTextRevealed])
  let textOffset = 0
  let textOrdinal = 0
  const showSummary = summaryCount !== undefined && (summaryTiming !== undefined || !runActive && summaryCount > 0)
  const collapsed = !runActive && !summaryExpanded && !settling
  // 子 Agent 内部工具卡片归组：嵌套渲染进所属的 subagent_run 容器（codex/Zcode 模式）
  const subagentChildren = useMemo(() => {
    const grouped = new Map<string, Array<Extract<AgentMessagePart, { type: 'tool-call' }>>>()
    for (const part of authorParts) {
      if (part.type === 'tool-call' && part.subagentCallId) {
        const list = grouped.get(part.subagentCallId)
        if (list) list.push(part)
        else grouped.set(part.subagentCallId, [part])
      }
    }
    return grouped
  }, [authorParts])

  return (
    <div className="space-y-2">
      {showSummary ? (
        <button
          type="button"
          aria-label={`查看 ${summaryCount} 项操作`}
          aria-expanded={!collapsed}
          onClick={() => {
            if (blockId) {
              onToggleSummary?.(blockId)
            }
          }}
          className="flex w-full animate-fade-in items-center gap-1 text-left"
        >
          {summaryTiming ? <ProcessDuration timing={summaryTiming} active={runActive} /> : <span className="text-[11px] text-[var(--text-secondary)]">查看 {summaryCount} 项操作</span>}
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          )}
          {summaryTiming ? <span aria-hidden="true" className="ml-1 min-w-4 flex-1 border-t border-[var(--border-subtle)]" /> : null}
        </button>
      ) : null}
      {authorParts.map((part, index) => {
        if (part.type === 'text') {
          const identity = `${messageId ?? blockId ?? ''}:text:${textOrdinal++}`
          const content = part.text.slice(0, Math.max(0, revealed.text.length - textOffset))
          textOffset += part.text.length
          const text = <AgentMarkdownText text={content} identity={identity} />
          return textCollapsible ? <AgentProcessRegion key={identity} open={!collapsed}>{text}</AgentProcessRegion>
            : <div key={identity}>{text}</div>
        }
        const failed = part.type === 'tool-call' && (part.status === 'failed' || part.status === 'denied')
        if (part.type === 'reasoning') {
          const originalIndex = parts.indexOf(part)
          const group = localAnalysisGroups?.get(originalIndex)
          if (group && (group.messageId !== (messageId ?? blockId ?? '') || group.firstIndex !== originalIndex)) return null
          return <AgentProcessRegion key={group?.id ?? `analysis:${index}`} open={!collapsed}>
            <ReasoningPart text={group?.text ?? normalizeAgentProgressText(part.text)} count={group?.count ?? 1} title={group?.title ?? ''} streaming={group && activeAnalysisGroupId ? group.id === activeAnalysisGroupId : streaming && (group ? group.lastMessageId === (messageId ?? blockId ?? '') && group.lastIndex === parts.length - 1 : index === authorParts.length - 1)} />
          </AgentProcessRegion>
        }
        if (part.type === 'tool-call') {
          if (part.subagentCallId) return null
          const researchGroup = localResearchGroups?.get(part.callId)
          if (researchGroup) {
            if (researchGroup.firstCallId !== part.callId || researchGroup.messageId !== (messageId ?? blockId ?? '')) return null
            return <AgentProcessRegion key={researchGroup.id} open={!collapsed}>
              <ResearchCard group={researchGroup} runActive={runActive} animate={animateLive && researchGroup.calls.some(call => liveToolCallIds?.has(call.callId))} />
            </AgentProcessRegion>
          }
          return <AgentProcessRegion key={part.callId} open={!collapsed || failed}>
            {part.toolName === 'subagent_run' || part.toolName === 'subagent_delegate'
              ? <SubAgentCallCard part={part} children={subagentChildren.get(part.callId) ?? EMPTY_SUBAGENT_CHILDREN} runActive={runActive} researchGroups={localResearchGroups} animateLive={animateLive} liveToolCallIds={liveToolCallIds} />
              : <ToolCallCard part={part} animate={animateLive && Boolean(liveToolCallIds?.has(part.callId))} />}
          </AgentProcessRegion>
        }
        return null
      })}
    </div>
  )
})
