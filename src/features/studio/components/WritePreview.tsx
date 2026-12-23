import ViewerControls from './ViewerControls'
import { useViewerAppearance } from './viewer-appearance'
import './viewer-lines.css'
import { chapterBodyClass, type WritePosition } from './chapter-viewer-layout'
import { X } from 'lucide-react'
import { useEffect } from 'react'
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
  const scroll = useStreamingAutoFollow<HTMLDivElement>(true, text, viewKey, visible.motion, work ? appearance.settings : undefined)
  useEffect(() => {
    if (frame.hold || !frame.saved || visible.pending || from !== null) return
    const node = scroll.nodeRef.current
    if (position && node && frame.chapterId) {
      position.current = { chapterId: frame.chapterId, top: node.scrollTop,
        atBottom: node.scrollHeight - node.clientHeight - node.scrollTop <= 2 }
    }
    close(frame.key)
  }, [frame.key, frame.hold, frame.saved, frame.chapterId, visible.pending, from, close, position, scroll.nodeRef])
  const body = work
    ? 'vl-writing ' + (frame.chapter ? chapterBodyClass : 'vl-writing-plan font-mono text-[13px] leading-7')
    : !frame.chapter ? 'px-6 py-5 text-sm leading-8'
    : layout === 'mobile' ? 'px-4 pt-3 pb-8 studio-editor-content'
    : 'studio-editor-content py-5'

  const inkStart = from === null ? text.length : frame.prefix.length + from
  let offset = 0
  const manuscript = <div ref={scroll.ref} onScroll={scroll.onScroll} className={'min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words [overflow-anchor:none] ' + body}>
      {work ? text.split('\n').map((line, index) => {
        const start = offset
        offset += line.length + 1
        return <span className="vl-written-line" key={index} data-number={index + 1}>
          {start + line.length <= inkStart ? line : <ReplyInk text={line} from={Math.max(0, inkStart - start)} />}
          {offset <= text.length && '\n'}
        </span>
      }) : <>{frame.prefix}{from === null ? visible.text : <ReplyInk text={visible.text} from={from} />}</>}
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
