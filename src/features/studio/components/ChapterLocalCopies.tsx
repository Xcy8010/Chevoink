import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { chapterCopyWriting, novelChapterCopies, type LocalChapterEntry } from '../lib/chapter-recovery'
import { triggerBlobDownload } from '../lib/export-download'
import ConfirmDialog from './ConfirmDialog'
import StudioMobileSheet from './StudioMobileSheet'

export type ChapterLocalCopiesHandle = { open: (chapterId?: string) => void }
type Props = {
  userId: string
  novelId: string
  mobile: boolean
  showTrigger?: boolean
  keep: (entry: LocalChapterEntry) => boolean
  openEditor: (entry: LocalChapterEntry) => void
  chapters: readonly { id: string }[]
}

function reviewable(userId: string, novelId: string, chapterId?: string) {
  return novelChapterCopies(userId, novelId, chapterId).filter(item => !chapterCopyWriting(item.copy.slot))
}

/** This list remains available even if no corresponding chapter can be opened. */
export default forwardRef<ChapterLocalCopiesHandle, Props>(function ChapterLocalCopies(
  { userId, novelId, mobile, keep, openEditor, chapters, showTrigger = true }, ref,
) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [entries, setEntries] = useState(() => reviewable(userId, novelId))
  const [slot, setSlot] = useState<string>()
  const [confirming, setConfirming] = useState<LocalChapterEntry>()
  const [message, setMessage] = useState('')
  const refresh = useCallback(() => {
    setEntries(reviewable(userId, novelId))
  }, [userId, novelId])
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (!event.key || (event.key.startsWith('chevoink:chapter-draft:') &&
        (event.key.endsWith(':writing') || event.key.endsWith(':review') || (event.key.endsWith(':unconfirmed') && !event.newValue)
          || event.key.endsWith(':acknowledged') || event.key.endsWith(':local-only')))) refresh()
    }
    window.addEventListener('storage', changed)
    window.addEventListener('chevoink:chapter-recovery', refresh)
    window.addEventListener('pageshow', refresh)
    refresh()
    return () => {
      window.removeEventListener('storage', changed)
      window.removeEventListener('chevoink:chapter-recovery', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [refresh])
  function select(next?: string) {
    setMessage('')
    setConfirming(undefined)
    setSlot(next)
  }
  function open(id?: string) {
    const copies = reviewable(userId, novelId, id)
    if (!copies.length) return
    setEntries(copies)
    select(copies[0].copy.slot)
  }
  useImperativeHandle(ref, () => ({ open }))
  const entry = entries.find(item => item.copy.slot === slot)
  const selected = entry?.copy
  const confirmingCopy = confirming && confirming.copy.slot === slot && !entry?.kept
  const close = () => { select(); refresh() }
  function confirm() {
    if (!entry || entry.kept) return close()
    if (!confirmingCopy || !confirming) {
      setMessage('')
      setConfirming(entry)
      return
    }
    if (!keep(confirming)) {
      setConfirming(undefined)
      setMessage('草稿正在保存、已有变化或本地存储不可写。请先导出，核对后再试。')
      return
    }
    refresh()
    setConfirming(undefined)
    setMessage('已保留本地副本。')
  }
  const label = entry?.kept ? '完成' : confirmingCopy ? '确认仅保留本地' : '仅保留本地副本'
  const cancel = () => confirmingCopy ? setConfirming(undefined) : close()
  const description = entry?.kept ? '这是保留在本设备上的副本，云端结果未确认。'
    : confirmingCopy ? '停止同步所选副本并保留在此设备。已发出的请求仍可能生效，云端结果未确认。'
      : '请核对本地内容。可以先导出，或返回章节查看最新版本。'
  const content = selected && entry && <div className="grid min-w-0 gap-3 py-3 text-sm text-[var(--text-primary)]">
    <select aria-label="本机章节副本" className="w-full min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-default)] p-2"
      value={selected.slot} onChange={event => select(event.target.value)}>
      {entries.map(({ copy, kept }, index) => <option key={copy.slot} value={copy.slot}>
        {index + 1}. {copy.edits.title || '未命名章节'} · {kept ? '已留存' : '待核对'} · {new Date(copy.time).toLocaleString()}
      </option>)}
    </select>
    <textarea aria-label="本地副本全文" readOnly value={[selected.edits.title, selected.edits.summary, selected.edits.content].join('\n\n')}
      className="h-48 w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-default)] p-3 leading-relaxed"/>
    <div className="flex flex-wrap gap-4">
      <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(selected.edits.content); setMessage('已复制正文。') }
        catch { setMessage('请在上方文本框内选择并复制。') }
      }}>复制正文</button>
      <button type="button" onClick={() => {
        try {
          const text = ['# ' + selected.edits.title, selected.edits.summary, selected.edits.content].join('\n\n')
          triggerBlobDownload(new Blob([text], { type: 'text/markdown;charset=utf-8' }), '本地草稿-' + selected.time + '.md')
        } catch { setMessage('导出失败，请先复制正文。') }
      }}>导出 Markdown</button>
      {!entry.kept && chapters.some(chapter => chapter.id === entry.chapterId) &&
        <button type="button" onClick={() => { close(); openEditor(entry) }}>返回章节核对</button>}
    </div>
    {message && <p role="status">{message}</p>}
  </div>
  if (!entries.length) return null
  const title = '本机章节草稿'
  return <>
    {showTrigger && <button ref={trigger} type="button" onClick={() => open()}
      className="mx-3 my-0.5 min-h-10 shrink-0 self-end rounded-full border border-[var(--border-subtle)] bg-[var(--surface-default)] px-3 py-2 text-xs text-[var(--text-primary)] lg:min-h-8">
      {entries.some(item => !item.kept) ? '核对本机草稿' : '本机章节草稿'}
    </button>}
    {entry && (mobile && typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function'
      ? <StudioMobileSheet trigger={trigger.current ?? document.body} title={title} closeLabel="关闭本地草稿" onClose={close}>
        {() => <div className="min-w-0 px-1 py-3 text-sm"><p>{description}</p>{content}
          <div className="flex flex-wrap justify-end gap-4 py-3 [&>button]:min-h-11">
            <button type="button" onClick={cancel}>{confirmingCopy ? '取消' : '关闭'}</button>
            <button type="button" className="font-semibold" onClick={confirm}>{label}</button>
          </div>
        </div>}
      </StudioMobileSheet>
      : <ConfirmDialog open title={title} description={description} confirmLabel={label} cancelLabel={confirmingCopy ? '取消' : '关闭'}
        showIcon={false} onCancel={cancel} onConfirm={confirm}>{content}</ConfirmDialog>)}
  </>
})
