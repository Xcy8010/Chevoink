import { useMemo, useState } from 'react'
import type { ChapterCopy } from '../lib/chapter-recovery'
import { triggerBlobDownload } from '../lib/export-download'
import { buildReviewDiff } from './diff'
import ConfirmDialog from './ConfirmDialog'
import './viewer-lines.css'

type Edits = ChapterCopy['edits']
type Props = {
  open?: boolean
  copies: ChapterCopy[]
  synced: Edits
  updatedAt: string
  conflict: boolean
  choose: (copy: ChapterCopy | null, selected?: ChapterCopy) => void | boolean
  defer?: () => void
  discard: (copy: ChapterCopy) => boolean
}

function compare(saved: Edits, local: Edits) {
  const fields = [['title', '标题'], ['summary', '简介'], ['content', '正文']] as const
  return fields.map(([key, label]) => {
    const { segments, hunkCount } = buildReviewDiff(saved[key], local[key])
    return hunkCount ? <section key={key}>
      <h4 className="px-3 py-1 text-xs text-[var(--text-secondary)]">{label}</h4>
      {segments.map(({ kind, text }, index) => <div key={index} data-kind={kind} className="agent-diff-row whitespace-pre-wrap break-all">
        <div className="flex px-1 py-1"><span className="w-5 shrink-0 select-none" style={{ color: 'var(--number,var(--text-secondary))' }}>{kind === 'added' ? '+' : kind === 'removed' ? '−' : ''}</span>
          <span>{text}</span></div>
      </div>)}
    </section> : null
  })
}

function version(time: number | string, text: string) {
  return new Date(time).toLocaleString() + ' · ' + Array.from(text.replace(/\s/g, '')).length + ' 字'
}

export default function ChapterDraftChoice({ copies, choose, defer, conflict, synced, updatedAt, discard, open = true }: Props) {
  const [slot, setSlot] = useState(copies[0].slot)
  const [selectedVersion, setSelectedVersion] = useState<'synced' | 'local'>('synced')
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
      triggerBlobDownload(new Blob([text], { type: 'text/markdown;charset=utf-8' }), name + '-本地草稿-' + selected.time + '.md')
      setPending({ id, action: 'download' })
    } catch { setPending({ id, action: 'error' }) }
  }
  const confirming = action === 'discard' || action === 'download'
  return <ConfirmDialog open={open} title={conflict ? '章节版本不一致' : '选择章节草稿'}
    overlayClassName="[&>[data-studio-motion-panel]]:max-w-2xl"
    description="这个章节在此设备上有一份不同的草稿。请选择你想继续使用的版本。"
    confirmLabel={confirming ? action === 'discard' ? '确认丢弃' : '已保存，清理草稿' : selectedVersion === 'synced' ? '使用已同步版本' : '恢复本地草稿'}
    showIcon={confirming} tone={confirming ? 'danger' : 'default'} cancelLabel={confirming ? '取消' : '稍后处理'}
    onConfirm={() => {
      if (!confirming) {
        if (choose(selectedVersion === 'local' ? selected : null, selected) === false) setPending({ id, action: 'error' })
        return
      }
      if (discard(selected)) setPending(undefined)
      else setPending({ id, action: 'error' })
    }} onCancel={() => confirming ? setPending(undefined) : defer && copies.some(item => item.unconfirmed) ? defer() : choose(null)}>
    <div className="mt-5 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="选择章节版本">
      {([
        ['synced', '已同步版本', version(updatedAt, synced.content)],
        ['local', '本地草稿', version(selected.time, local.content)],
      ] as const).map(([value, title, detail]) => <button key={value} type="button" role="radio" aria-checked={selectedVersion === value}
        onClick={() => setSelectedVersion(value)}
        className={'flex min-w-0 items-start gap-3 rounded-xl border p-3 text-left ' + (selectedVersion === value
          ? 'border-[var(--text-primary)] bg-[var(--surface-muted)]' : 'border-[var(--border-subtle)]')}>
        <span aria-hidden="true" className={'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border ' + (selectedVersion === value ? 'border-[var(--text-primary)]' : 'border-[var(--border-subtle)]')}>
          {selectedVersion === value && <span className="h-2 w-2 rounded-full bg-[var(--text-primary)]" />}
        </span>
        <span className="min-w-0"><span className="block text-sm font-medium">{title}</span><span className="mt-1 block text-xs text-[var(--text-secondary)]">{detail}</span></span>
      </button>)}
    </div>
    {copies.length > 1 && <select aria-label="本地草稿" value={selected.slot} onChange={event => {
      setPending(undefined)
      setSlot(event.target.value)
      setSelectedVersion('local')
    }} className="mt-3 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-default)] p-2 text-sm">
      {copies.map((copy, index) => <option key={copy.slot} value={copy.slot}>
        {index + 1}. {copy.edits.title} · {version(copy.time, copy.edits.content)}
      </option>)}
    </select>}
    <div className="mt-4 overflow-hidden rounded-xl border border-[var(--border-subtle)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]">
        <span>版本差异</span><span><span className="text-red-600 dark:text-red-300">− 已同步</span>  <span className="text-emerald-600 dark:text-emerald-300">+ 本地</span></span>
      </div>
      <div key={id} className="max-h-[32dvh] overflow-y-auto text-sm leading-6">{diff}</div>
    </div>
    <details className="mt-3 text-sm"><summary className="cursor-pointer text-[var(--text-secondary)]">查看本地全文</summary>
      <textarea aria-label="所选草稿正文" readOnly value={local.content}
        className="mt-2 h-40 w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-default)] p-3 text-sm" />
    </details>
    {selectedVersion === 'local' && conflict && <p className="mt-3 text-xs text-[var(--text-secondary)]">恢复本地草稿会替换标题、简介和正文，保留服务器当前发布状态及可见范围。</p>}
    {!confirming && <p className="mt-3 text-xs text-[var(--text-secondary)]">{copies.some(item => item.unconfirmed)
      ? '保存结果尚未确认。稍后处理会保留待核对草稿，选择已同步版本只会将所选草稿留在本地。'
      : '选择稍后处理或使用已同步版本，本地草稿仍可在章节设置的「本地草稿记录」中找到。'}</p>}
    {confirming ? <p role="alert" className="mt-4 text-sm">{action === 'download'
      ? '请先确认 Markdown 文件已下载并能打开。确认后只清理所选本地草稿。'
      : '仅清除所选本地草稿，其他版本不变。此操作无法撤销。'}</p>
      : <div className="mt-4 flex flex-wrap gap-4 text-sm">
        <button type="button" className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={download}>下载本地草稿 (.md)</button>
        <button type="button" className="text-[var(--text-secondary)] hover:text-red-500" onClick={() => setPending({ id, action: 'discard' })}>丢弃旧草稿</button>
      </div>}
    {action === 'error' && <p role="alert">操作未完成，请保留草稿并重试。</p>}
  </ConfirmDialog>
}
