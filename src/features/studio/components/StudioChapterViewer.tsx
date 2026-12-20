import { useLayoutEffect, useRef } from 'react'
import { chapterBodyClass, useWritePosition, type WritePosition } from './chapter-viewer-layout'
import StudioPaneSkeleton from './StudioPaneSkeleton'
import { FilePlus2, FolderPlus, LoaderCircle, MessageSquarePlus, X } from 'lucide-react'

import type { ChapterDraftState, EditorSelectionState, WorkspaceDocumentView } from '../types'
import LocalFirstTextarea from './LocalFirstTextarea'
import PlanMarkdownEditor from './PlanMarkdownEditor'
import { useStreamingAutoFollow } from './useStreamingAutoFollow'
import { useStreamingTextState } from './use-streaming-text'

const chapterCountFormatter = new Intl.NumberFormat('zh-CN')

type Props = {
  draft: ChapterDraftState | null
  pendingChapterTitle?: string
  workspaceDocument?: WorkspaceDocumentView | null
  loading?: boolean
  errorMessage?: string | null
  onRetryLoad?: () => void
  positionScope?: string
  chapterRecoveryKey?: string
  reviewEvidence?: { text: string }
  selection: EditorSelectionState
  onChange: (draft: ChapterDraftState) => void
  onWorkspaceDocumentChange?: (next: { title: string; content: string }) => void
  onSelectionChange: (selection: EditorSelectionState) => void
  onAddSelection: () => void
  onCreateVolume?: () => void
  onCreateChapter?: () => void
  onClose: () => void
  onBlur: () => void
  covered?: boolean
  writePosition?: WritePosition
  streamingContent?: string
  restoredDraft?: boolean
  writeLocked?: boolean
}

const emptySelection = { start: 0, end: 0, text: '' }
const ignoreSelection = () => {}

export default function StudioChapterViewer(props: Props) {
  const lastDisplayed = useRef<Props>()
  const hasBody = Boolean(props.draft || props.workspaceDocument)
  const waiting = Boolean(props.loading && !hasBody && !props.errorMessage)
  const previous = lastDisplayed.current
  useLayoutEffect(() => {
    if (props.errorMessage || !props.positionScope) lastDisplayed.current = undefined
    else if (hasBody) lastDisplayed.current = props
    else if (!waiting || lastDisplayed.current?.positionScope !== props.positionScope) lastDisplayed.current = undefined
  })
  if (waiting && previous && props.positionScope && previous.positionScope === props.positionScope) {
    // Keep the mounted editor, scroll position and its original commit callback until the new body is ready.
    return <ViewerContent {...previous} covered={props.covered} retained={true} pendingChapterTitle={props.pendingChapterTitle} selection={emptySelection}
      onSelectionChange={ignoreSelection} onCreateVolume={undefined} onCreateChapter={undefined} onClose={props.onClose} />
  }
  return <ViewerContent {...props} />
}

function ViewerContent({ covered, writePosition, draft, pendingChapterTitle, workspaceDocument = null, loading, errorMessage, onRetryLoad, positionScope, chapterRecoveryKey, reviewEvidence, selection, onChange, onWorkspaceDocumentChange, onSelectionChange, onAddSelection, onCreateVolume, onCreateChapter, onClose, onBlur, streamingContent: receivedContent, restoredDraft, writeLocked = false, retained = false }: Props & { retained?: boolean }) {
  const readOnly = retained || writeLocked
  const streaming = receivedContent !== undefined
  const { text: visibleContent } = useStreamingTextState(receivedContent ?? '', streaming && !restoredDraft, `${positionScope ?? ''}:${workspaceDocument?.id ?? draft?.id ?? ''}`, !draft?.content)
  const streamingContent = streaming ? visibleContent : undefined
  const streamingScroll = useStreamingAutoFollow<HTMLTextAreaElement>(streaming, streamingContent, `${positionScope ?? ''}:${workspaceDocument?.id ?? draft?.id ?? ''}`)
  useWritePosition(writePosition, covered || workspaceDocument || retained ? undefined : draft?.id, streamingScroll.nodeRef)
  const hasDocument = Boolean(workspaceDocument)
  const chapterContent = streamingContent ?? draft?.content ?? ''
  return <section style={covered ? { visibility: 'hidden' } : undefined} aria-busy={retained || undefined} className="studio-chapter-viewer flex h-full min-h-0 min-w-0 flex-col bg-[var(--surface-default)]">
    <div className="studio-viewer-toolbar flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3">
      {workspaceDocument?.editableTitle ? <input value={workspaceDocument.title} disabled={readOnly} onChange={(event) => onWorkspaceDocumentChange?.({ title: event.target.value, content: workspaceDocument.content })} className="min-w-0 flex-1 bg-transparent text-xs font-medium text-[var(--text-primary)] outline-none disabled:opacity-65" aria-label="文档标题" /> : <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-[var(--text-primary)]">{workspaceDocument?.title || draft?.title || pendingChapterTitle || '查看器'}</span>
        {!hasDocument && draft ? <span className="shrink-0 whitespace-nowrap text-[10px] tabular-nums text-[var(--text-secondary)]">{chapterCountFormatter.format(chapterContent.length)} 字</span> : null}
      </div>}
      {retained ? <span role="status" className="sr-only">{pendingChapterTitle ? `正在打开《${pendingChapterTitle}》` : '正在打开文档'}</span> : writeLocked ? <span title="Agent 写入中 · 暂停编辑" aria-label="Agent 写入中 · 暂停编辑" className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-[var(--text-tertiary)]"><LoaderCircle className="h-3 w-3 shrink-0 animate-spin" /><span className="studio-viewer-action-label">Agent 写入中 · 暂停编辑</span></span> : null}
      {workspaceDocument?.kind === 'catalog' && onCreateVolume ? <button type="button" title="新建卷" aria-label="新建卷" onClick={onCreateVolume} className="studio-viewer-action inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"><FolderPlus className="h-3.5 w-3.5 shrink-0" /><span className="studio-viewer-action-label">新建卷</span></button> : null}
      {workspaceDocument?.kind === 'catalog' && onCreateChapter ? <button type="button" title="新建章节" aria-label="新建章节" onClick={onCreateChapter} className="studio-viewer-action inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"><FilePlus2 className="h-3.5 w-3.5 shrink-0" /><span className="studio-viewer-action-label">新建章节</span></button> : null}
      <button type="button" title="添加到输入框" aria-label="添加到输入框" disabled={!selection.text.trim()} onClick={onAddSelection} className="studio-viewer-action inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] disabled:opacity-35"><MessageSquarePlus className="h-3.5 w-3.5 shrink-0" /><span className="studio-viewer-action-label">添加到输入框</span></button>
      <button type="button" title="关闭查看器" onClick={onClose} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]" aria-label="关闭查看器"><X className="h-4 w-4" /></button>
    </div>
    {loading && !errorMessage && !draft && !hasDocument ? <StudioPaneSkeleton label="正在载入章节内容" shape="document" bodyOnly /> : workspaceDocument ? <div key={`${positionScope ?? ''}:${workspaceDocument.kind}:${workspaceDocument.id}`} className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-4">
      {workspaceDocument.kind === 'plan' ? <PlanMarkdownEditor positionScope={positionScope} documentId={workspaceDocument.id} markdown={streamingContent ?? workspaceDocument.content} editable={workspaceDocument.editableContent && !readOnly} streaming={streaming} onChange={(content) => onWorkspaceDocumentChange?.({ title: workspaceDocument.title, content })} onSelectionChange={onSelectionChange} onBlur={onBlur} /> : <LocalFirstTextarea ref={streamingScroll.ref} onScroll={streamingScroll.onScroll} value={streamingContent ?? workspaceDocument.content} readOnly={!workspaceDocument.editableContent || readOnly} resetKey={`${positionScope ?? ''}:${workspaceDocument.id}`} onCommit={(content) => onWorkspaceDocumentChange?.({ title: workspaceDocument.title, content })} onSelectionChange={onSelectionChange} onBlur={onBlur} className="h-full w-full resize-none bg-transparent text-[14px] leading-8 text-[var(--text-primary)] outline-none" placeholder="在这里维护目录内容。" />}
    </div> : draft ? <div key={`${positionScope ?? ''}:chapter:${draft.id}`} className="min-h-0 flex-1 overflow-hidden px-5 py-4">
      <LocalFirstTextarea ref={streamingScroll.ref} onScroll={streamingScroll.onScroll} value={chapterContent} readOnly={readOnly} recoveryKey={chapterRecoveryKey} reviewEvidence={retained ? undefined : reviewEvidence} resetKey={`${positionScope ?? ''}:${draft.id}`} onCommit={(content) => onChange({ ...draft, content })} onSelectionChange={onSelectionChange} onBlur={onBlur} className={'h-full w-full resize-none bg-transparent outline-none read-only:cursor-default ' + chapterBodyClass} placeholder="继续写这一章的正文。" />
    </div> : errorMessage ? <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center text-xs text-[var(--text-secondary)]">
      <p>{errorMessage}</p>
      {onRetryLoad ? <button type="button" onClick={onRetryLoad} className="rounded-md px-3 py-1.5 hover:bg-[var(--surface-muted)]">重试</button> : null}
    </div> : <div className="flex flex-1 items-center justify-center px-8 text-center text-xs leading-6 text-[var(--text-secondary)]">从右侧作品树选择章节、计划或目录，在查看器中查看和修改。</div>}
  </section>
}
