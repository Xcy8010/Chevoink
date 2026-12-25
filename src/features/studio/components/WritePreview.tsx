import ViewerControls from './ViewerControls'
import { useViewerAppearance } from './viewer-appearance'
import './viewer-lines.css'
import { applyChapterPosition, captureChapterPosition, chapterBodyClass, type ChapterPosition, type WritePosition } from './chapter-viewer-layout'
import { X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { ReplyInk } from './ReplyInk'
import { useReplyInkStart } from './use-reply-ink'
import type { Preview } from './use-write-preview'
import { useStreamingAutoFollow } from './useStreamingAutoFollow'
import { useWritingText } from './use-streaming-text'

export function WritePreview({ frame, close, onDismiss, position, layout = 'work' }: { frame: Preview; onDismiss?: () => void; position?: WritePosition; layout?: 'work' | 'ide' | 'mobile'; close: (key: string) => void }) {
  const appearance = useViewerAppearance()
  const work = layout === 'work'
  const viewKey = frame.viewKey ?? frame.key
  const visible = useWritingText(frame.content, viewKey, frame.restored)
  const from = useReplyInkStart(visible.text, visible.motion)
  const text = frame.prefix + visible.text
  const { ref: scrollRef, nodeRef, onScroll, following, seed } = useStreamingAutoFollow<HTMLDivElement>(true, text, viewKey, visible.motion, work ? appearance.settings : undefined)
  const seeded = useRef<string>()
  const entryPosition = useRef<ChapterPosition>()
  const published = useRef(false)
  useLayoutEffect(() => {
    if (seeded.current === viewKey) return
    seeded.current = viewKey
    const saved = position?.current
    entryPosition.current = frame.chapterId && saved?.chapterId === frame.chapterId ? saved : undefined
    published.current = false
    const matching = frame.prefix ? entryPosition.current : undefined
    if (position && saved) position.current = null
    // Set the initial scroll before the new scrollport can paint its top.
    const follow = matching?.follow ?? matching?.atBottom ?? true
    seed(follow, node => {
      if (matching) applyChapterPosition(node, matching)
      else node.scrollTop = node.scrollHeight
    })
  }, [viewKey, frame.chapterId, frame.prefix, position, seed])
  // If an unacknowledged preview is dismissed or interrupted, return to the
  // committed position it borrowed, not to a location in unsaved draft text.
  useLayoutEffect(() => () => {
    if (position && entryPosition.current && !published.current && !position.current) {
      position.current = { ...entryPosition.current, source: 'preview' }
    }
  }, [position, viewKey])
  useEffect(() => {
    if (frame.hold || !frame.saved || visible.pending || from !== null) return
    const node = nodeRef.current
    if (position && node && frame.chapterId) {
      published.current = true
      position.current = captureChapterPosition(node, frame.chapterId, following(), 'preview', frame.revision)
    }
    close(frame.key)
  }, [frame.key, frame.hold, frame.saved, frame.chapterId, visible.pending, from, close, position, nodeRef, following, frame.revision])
  const body = work
    ? 'vl-writing ' + (frame.chapter ? chapterBodyClass : 'vl-writing-plan font-mono text-[13px] leading-7')
    : !frame.chapter ? 'px-6 py-5 text-sm leading-8'
    : layout === 'mobile' ? 'px-4 pt-3 pb-8 studio-editor-content'
    : 'studio-editor-content py-5'

  const inkStart = from === null ? text.length : frame.prefix.length + from
  // Keep already settled Work lines as stable React nodes. During each ink
  // frame only the short active tail should reconcile, even for long chapters.
  const settledEnd = work && inkStart > 0 ? text.lastIndexOf('\n', inkStart - 1) + 1 : 0
  const settledText = text.slice(0, settledEnd)
  const settledRows = useMemo(() => settledText ? settledText.slice(0, -1).split('\n').map((line, index) =>
    <span className="vl-written-line" key={index} data-write-line={index + 1} data-number={index + 1}>{line}{'\n'}</span>) : [], [settledText])
  let offset = settledEnd
  const manuscript = <div ref={scrollRef} onScroll={onScroll} className={'min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words [overflow-anchor:none] ' + body}>
      {work ? <>{settledRows}{text.slice(settledEnd).split('\n').map((line, index) => {
        const start = offset
        offset += line.length + 1
        const number = settledRows.length + index + 1
        return <span className="vl-written-line" key={number} data-write-line={number} data-number={number}>
          {start + line.length <= inkStart ? line : <ReplyInk text={line} from={Math.max(0, inkStart - start)} />}
          {offset <= text.length && '\n'}
        </span>
      })}</> : <>{frame.prefix}{from === null ? visible.text : <ReplyInk text={visible.text} from={from} />}</>}
    </div>
  return <section style={work ? appearance.style : undefined} data-hide-numbers={work && appearance.settings.hideNumbers} className="studio-chapter-viewer flex h-full min-h-0 min-w-0 flex-col bg-[var(--surface-default)]" aria-label="写入预览">
    <div className={(work ? 'studio-viewer-toolbar ' : '') + 'flex shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] px-3 text-xs ' + (layout === 'ide' ? 'h-12' : 'h-11')}>
      <span className="min-w-0 flex-1 truncate font-medium">{frame.title}</span>
      <span className="text-[var(--text-secondary)]">{frame.interruptedRun ? '预览中断，未保存' : frame.saved ? '正在写入' : '写入预览'}</span>
      {work ? <ViewerControls appearance={appearance} writing disabled onClose={onDismiss ?? (() => close(frame.key))} /> :
      <button type="button" aria-label="关闭写入预览" onClick={onDismiss ?? (() => close(frame.key))}><X className="h-4 w-4" /></button>}
    </div>
    {frame.chapter && layout === 'ide' ? <div className="flex min-h-0 flex-1 flex-col px-4 xl:px-6">{manuscript}</div> : manuscript}
  </section>
}
