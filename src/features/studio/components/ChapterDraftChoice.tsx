import { useMemo, useState } from 'react'
import type { ChapterCopy } from '../lib/chapter-recovery'
import { triggerBlobDownload } from '../lib/export-download'
import { buildReviewDiff } from './diff'
import ConfirmDialog from './ConfirmDialog'

type Edits = ChapterCopy['edits']
type Props = {
  open?: boolean
  copies: ChapterCopy[]
  synced: Edits
  updatedAt: string
  conflict: boolean
  choose: (copy: ChapterCopy | null) => void
  discard: (copy: ChapterCopy) => boolean
}

function compare(saved: Edits, local: Edits) {
  const fields = [['title', '标题'], ['summary', '简介'], ['content', '正文'],
    ['status', '发布状态'], ['visibility', '可见范围']] as const
  return fields.map(([key, label]) => {
    const { segments, hunkCount } = buildReviewDiff(saved[key], local[key])
    return hunkCount ? <section key={key}>
      <h4 className="px-3 py-1 text-xs text-[var(--text-secondary)]">{label}</h4>
      {segments.map(({ kind, text }, index) => <div key={index}
        className={'flex whitespace-pre-wrap break-all px-3 py-1 ' + (kind === 'added' ? 'bg-emerald-500/20'
          : kind === 'removed' ? 'bg-red-500/20' : '')}>
        <span className="w-5 shrink-0 select-none">{kind === 'added' ? '+' : kind === 'removed' ? '−' : ''}</span>
        <span>{text}</span>
      </div>)}
    </section> : null
  })
}

function version(time: number | string, text: string) {
  return new Date(time).toLocaleString() + ' · ' + Array.from(text.replace(/\s/g, '')).length + ' 字'
}

export default function ChapterDraftChoice({ copies, choose, conflict, synced, updatedAt, discard, open = true }: Props) {
  const [slot, setSlot] = useState(copies[0].slot)
  const selected = copies.find(copy => copy.slot === slot) ?? copies[0]
  const local = selected.edits
  const diff = useMemo(() => compare(synced, local), [synced, local])
  const [pending, setPending] = useState<{ id: string; action: 'download' | 'discard' | 'error' }>()
  const id = selected.slot + ':' + synced.revision
  const action = pending?.id === id ? pending.action : undefined
  function download() {
    try {
      const text = ['# ' + local.title, local.summary, local.content].join('\n\n')
      const name = local.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
      triggerBlobDownload(new Blob([text], { type: 'text/markdown;charset=utf-8' }), name + '-本地副本-' + selected.time + '.md')
      setPending({ id, action: 'download' })
    } catch { setPending({ id, action: 'error' }) }
  }
  const confirming = action === 'discard' || action === 'download'
  return <ConfirmDialog open={open} title="选择要恢复的章节草稿"
    overlayClassName="[&>[data-studio-motion-panel]]:max-w-2xl"
    description={conflict ? '此章已有新版本。恢复旧稿会替换标题、简介和正文，保留服务器当前的发布状态和可见范围。' : '此章有多份未同步的修改，请先核对差异。'}
    confirmLabel={confirming ? action === 'discard' ? '确认丢弃' : '已保存，清除这份草稿' : '恢复所选草稿'}
    tone={confirming ? 'danger' : 'default'} cancelLabel={confirming ? '取消' : '查看已同步正文'}
    onConfirm={() => {
      if (!confirming) return choose(selected)
      if (discard(selected)) setPending(undefined)
      else setPending({ id, action: 'error' })
    }} onCancel={() => confirming ? setPending(undefined) : choose(null)}>
    {copies.length > 1 && <select aria-label="本地草稿" value={selected.slot} onChange={event => {
      setPending(undefined)
      setSlot(event.target.value)
    }} className="mt-4 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-default)] p-2 text-sm">
      {copies.map((copy, index) => <option key={copy.slot} value={copy.slot}>
        {index + 1}. {copy.edits.title} · {version(copy.time, copy.edits.content)}
      </option>)}
    </select>}
    <div className="my-3 flex flex-wrap justify-between gap-2 text-xs">
      <span>🔴 服务器 · {version(updatedAt, synced.content)}</span>
      <span>🟢 本地 · {version(selected.time, local.content)}</span>
    </div>
    <div key={id} className="max-h-[35dvh] overflow-y-auto rounded-xl bg-[var(--surface-muted)] text-sm leading-6">{diff}</div>
    <details className="mt-3 text-sm"><summary className="cursor-pointer">查看本地全文</summary>
      <textarea aria-label="所选草稿正文" readOnly value={local.content}
        className="mt-2 h-40 w-full resize-y rounded-md bg-[var(--surface-muted)] p-3 text-sm" />
    </details>
    {confirming ? <p role="alert" className="mt-4 text-sm">{action === 'download'
      ? '请先确认 Markdown 副本已下载并能打开。确认后只清除所选本地草稿。'
      : '只丢弃所选本地草稿，服务器版本不变。此操作无法撤销。'}</p>
      : <div className="mt-4 flex flex-wrap gap-4 text-sm">
        <button type="button" onClick={download}>保留为独立副本 (.md)</button>
        <button type="button" className="text-red-500" onClick={() => setPending({ id, action: 'discard' })}>丢弃旧草稿</button>
      </div>}
    {action === 'error' && <p role="alert">操作未完成，请保留草稿并重试。</p>}
  </ConfirmDialog>
}
