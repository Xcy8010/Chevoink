import { useState } from 'react'
import type { NovelImportPreviewSummary, NovelImportReportDto } from '../../../../shared/contracts/novel-import-preview.js'
import type { ImportSelectionEdit } from '../import-preview-api'
import { ImportCoverPicker } from './import-cover-picker'

import { defaultImportSelection, hasImportSelection } from '../lib/import-selection'

export function ImportContentSelection({ novelId, jobId, summary, report, value, disabled, onChange, onRead, aiEnabled, overwrite }: {
  novelId: string; jobId: string; summary: NovelImportPreviewSummary; report: NovelImportReportDto | null
  aiEnabled?: boolean; overwrite?: boolean
  onRead?: (volumeIndex: number, chapterIndex: number) => void
  value: ImportSelectionEdit; disabled: boolean; onChange: (next: ImportSelectionEdit) => void
}) {
  const [open, setOpen] = useState<number | null>(summary.volumes.length === 1 ? 0 : null)
  const all = defaultImportSelection(summary)
  const chosen = new Set(value.chapters.map(entry => entry.volumeIndex + '/' + entry.chapterIndex))
  const toggle = (volume: number, chapter: number | undefined, checked: boolean) => {
    const chapters = all.chapters.filter(item => item.volumeIndex === volume && (chapter === undefined || chapter === item.chapterIndex)
      ? checked : chosen.has(item.volumeIndex + '/' + item.chapterIndex))
    onChange({ ...value, chapters })
  }
  const metadata = value.metadataSelection ?? {}
  const infoKeys = (['title', 'summary', 'tags'] as const).filter(key => !!summary.metadata[key]?.length)
  const infoChecked = infoKeys.length > 0 && infoKeys.every(key => Object.prototype.hasOwnProperty.call(metadata, key))
  const row = 'flex min-h-12 items-center gap-3 rounded-xl px-3 py-2 hover:bg-[var(--surface-muted)]'
  return <fieldset disabled={disabled} className="min-w-0 space-y-2 accent-[var(--text-primary)]" aria-label="选择导入内容">
    <legend className="mb-3 text-sm font-medium">选择要导入的内容</legend>
    {!!all.chapters.length && <>
      <label className={row}>
        <input type="checkbox" className="size-4" ref={node => { if (node) node.indeterminate = value.chapters.length > 0 && value.chapters.length < all.chapters.length }}
          checked={value.chapters.length === all.chapters.length} onChange={event => onChange({ ...value, chapters: event.target.checked ? all.chapters : [] })} />
        <span className="text-sm">章节正文<span className="ml-2 text-xs text-[var(--text-tertiary)]">已选 {value.chapters.length} / {all.chapters.length} 章</span></span>
      </label>
      <div className="max-h-[38dvh] overflow-y-auto overscroll-contain text-sm">
        {summary.volumes.map((volume, vi) => {
          const count = volume.chapters.reduce((n, _, ci) => n + Number(chosen.has(vi + '/' + ci)), 0)
          if (!volume.chapters.length) return null
          return <div key={vi} className="border-t border-[var(--border-subtle)]">
            <div className="flex items-center gap-3 px-3">
              <input type="checkbox" className="size-4 shrink-0" aria-label={'整卷选择 ' + volume.title}
                ref={node => { if (node) node.indeterminate = count > 0 && count < volume.chapters.length }}
                checked={count === volume.chapters.length} onChange={e => toggle(vi, undefined, e.target.checked)} />
              <button type="button" aria-expanded={open === vi} className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 text-left" onClick={() => setOpen(open === vi ? null : vi)}>
                <span className="break-all font-medium">{volume.title}</span>
                <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">{count} / {volume.chapters.length} 章 {open === vi ? '⌃' : '⌄'}</span>
              </button>
            </div>
            {open === vi && volume.chapters.map((chapter, ci) => <div key={ci} className="flex items-center pl-6 pr-3 hover:bg-[var(--surface-muted)]">
              <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3">
                <input type="checkbox" className="size-4 shrink-0" checked={chosen.has(vi + '/' + ci)} onChange={e => toggle(vi, ci, e.target.checked)} />
                <span className="min-w-0 break-words">{chapter.title}</span>
              </label>
              {onRead && <button type="button" className="shrink-0 py-2 text-xs text-[var(--text-secondary)] hover:underline" onClick={() => onRead(vi, ci)}>{aiEnabled && all.chapters.length === 1 ? '预览与分章' : '预览'}</button>}
            </div>)}
          </div>
        })}
      </div>
    </>}
    {(['plans', 'memories'] as const).map(key => !!all[key].length && <div key={key}>
      <label className={row}><input type="checkbox" className="size-4" disabled={disabled || !all[key].length} ref={node => { if (node) node.indeterminate = value[key].length > 0 && value[key].length < all[key].length }} checked={!!all[key].length && value[key].length === all[key].length}
        onChange={event => onChange({ ...value, [key]: event.target.checked ? all[key] : [] })} /><span className="text-sm">{key === 'plans' ? '创作计划' : '创作记忆'}<span className="ml-2 text-xs text-[var(--text-tertiary)]">已选 {value[key].length} / {all[key].length} 项</span></span></label>
      {!!all[key].length && <details className="ml-11 text-sm"><summary className="cursor-pointer py-2 text-[var(--text-secondary)]">选择具体{key === 'plans' ? '计划' : '记忆'}</summary><div className="max-h-56 overflow-y-auto">
        {summary[key]?.map((item, index) => <label key={index} className={row}><input type="checkbox" className="h-4 w-4 shrink-0" checked={value[key].includes(index)}
          onChange={event => onChange({ ...value, [key]: event.target.checked ? [...value[key], index] : value[key].filter(i => i !== index) })} /><span className="min-w-0 break-words">{item.title}</span></label>)}
      </div></details>}
    </div>)}
    {!!infoKeys.length && <label className={row}><input type="checkbox" className="size-4" disabled={disabled} checked={infoChecked} onChange={event => {
      const next = { ...metadata }; for (const key of infoKeys) { if (event.target.checked) Object.assign(next, { [key]: summary.metadata[key] }); else delete next[key] }
      onChange({ ...value, metadataSelection: next })
    }} /><span className="min-w-0 text-sm">作品信息<span className="block text-xs text-[var(--text-tertiary)]">{summary.metadata.title ?? '书名、简介和标签'}</span></span></label>}
    {!!summary.artifacts?.some(item => item.coverCandidate) && <details className="rounded-xl px-3 text-sm"><summary className="cursor-pointer py-3">封面 · {metadata.coverArtifactId ? '已选择' : '保留现有封面'}</summary>
      <ImportCoverPicker novelId={novelId} jobId={jobId} summary={summary} report={report ?? undefined} selectedId={metadata.coverArtifactId} disabled={disabled} onSelect={id => {
        const next = { ...metadata }; if (id) next.coverArtifactId = id; else delete next.coverArtifactId; onChange({ ...value, metadataSelection: next })
      }} /></details>}
    {!hasImportSelection(value) && <p role="status" className="px-3 text-sm">请至少选择一项要导入的内容。</p>}
    {overwrite && <p className="px-3 pt-2 text-xs text-[var(--text-tertiary)]">同名内容可能会更新，请确认已选范围。</p>}
  </fieldset>
}
