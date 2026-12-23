import { StudioPresence } from './StudioPresence'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, RotateCcw, X } from 'lucide-react'
import Button from '@/components/ui/Button'
import { ApiClientError } from '@/app/api-client'
import type { ChangeSetPatch, StudioPayload } from '../../../../shared/contracts/index.js'
import { applyChangeSet, getChangeSet, rollbackChangeSet } from '../api'
import { useDialogFocusTrap } from './use-dialog-focus-trap'
import { buildDisplayDiff } from './diff'
import './viewer-lines.css'
import './changeset-dialog.css'

type ChangeSetDrawerProps = {
  changeSetId: string | null
  novelId: string
  requestedPatchIds?: string[]
  chapters: StudioPayload['chapters']
  onClose: () => void
  onChanged: () => void | Promise<void>
}

const statusLabel = {
  draft: '等待确认', approved: '等待确认', applying: '正在修改', applied: '已修改',
  conflicted: '内容有变化', failed: '修改失败', rolled_back: '已撤销',
} as const
const fieldLabels: Record<string, string> = { title: '标题', summary: '简介', content: '正文' }

function fullText(value: string | null) { return value || '（无内容）' }

type InlinePart = { before: string; after: string; same: boolean }

// A bounded character alignment keeps repeated replacements separated by
// unchanged words. Very large edits retain their full before/after disclosure.
function inlineChange(before: string, after: string): InlinePart[] {
  const a = Array.from(before), b = Array.from(after)
  let start = 0, end = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end)
  const parts: InlinePart[] = []
  const add = (oldText: string, newText: string, same: boolean) => {
    if (!oldText && !newText) return
    const previous = parts[parts.length - 1]
    if (previous?.same === same) { previous.before += oldText; previous.after += newText }
    else parts.push({ before: oldText, after: newText, same })
  }
  add(a.slice(0, start).join(''), '', true)
  if (!left.length || !right.length || left.length * right.length > 120000) add(left.join(''), right.join(''), false)
  else {
    const lcs = Array.from({ length: left.length + 1 }, () => new Uint32Array(right.length + 1))
    for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--)
      lcs[i][j] = left[i] === right[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    let i = 0, j = 0
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && left[i] === right[j]) { add(left[i++], '', true); j++ }
      else if (i < left.length && (j === right.length || lcs[i + 1][j] >= lcs[i][j + 1])) add(left[i++], '', false)
      else add('', right[j++], false)
    }
  }
  add(a.slice(a.length - end).join(''), '', true)
  return parts
}
const chars = (text: string) => Array.from(text)
function partText(text: string, max: number) {
  const units = chars(text)
  return units.length > max ? units.slice(0,max).join('') + '…' : text
}

function PatchComparison({ patch }: { patch: ChangeSetPatch }) {
  const { changes, truncated } = useMemo(() => {
    const segments = buildDisplayDiff(patch.before ?? '', patch.after ?? '')
    const hunks = new Map<number, { before: string; after: string }>()
    for (const segment of segments) {
      if (segment.kind === 'unchanged' || segment.hunkIndex === null) continue
      const hunk = hunks.get(segment.hunkIndex) ?? { before: '', after: '' }
      hunk[segment.kind === 'removed' ? 'before' : 'after'] += segment.text
      hunks.set(segment.hunkIndex, hunk)
    }
    const changes = [...hunks.values()].map(hunk => inlineChange(hunk.before, hunk.after))
    return { changes, truncated: changes.length > 2 || changes.some(parts => parts.length > 12 || parts.some(part =>
      chars(part.before).length > (part.same ? 70 : 120) || chars(part.after).length > 120)) || segments.some(segment => segment.kind === 'unchanged') }
  }, [patch.before, patch.after])
  const render = (parts: InlinePart[], limit: boolean) => (limit ? parts.slice(0,12) : parts).map((part,index) => part.same
    ? <span key={index}>{limit ? partText(part.before,70) : part.before}</span>
    : <span key={index}>
        {part.before && <span className="agent-diff-row changeset-inline-diff" data-kind="removed" aria-label="移除">{limit ? partText(part.before,120) : part.before}</span>}
        {part.before && part.after && <span className="changeset-arrow" aria-hidden="true"> → </span>}
        {part.after && <span className="agent-diff-row changeset-inline-diff" data-kind="added" aria-label="新增">{limit ? partText(part.after,120) : part.after}</span>}
      </span>)
  return (
    <div className="changeset-patch-comparison">
      {changes.slice(0, 2).map((parts,index) => <p key={index} className="changeset-excerpt">{render(parts,true)}{parts.length > 12 ? '…' : ''}</p>)}
      {(truncated || !changes.length) && <details className="changeset-full">
        <summary tabIndex={0}><ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> 查看完整内容</summary>
        {changes.map((parts,index) => <p key={index} className="changeset-excerpt">{render(parts,false)}</p>)}
        <div className="grid gap-3 sm:grid-cols-2">
          {([{ label: '修改前', text: patch.before }, { label: '修改后', text: patch.after }] as const).map(item => (
            <div key={item.label} className="min-w-0 rounded-lg bg-[var(--studio-inset-bg,var(--surface-muted))] p-3">
              <p className="mb-2 text-xs text-[var(--text-secondary)]">{item.label}</p>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-sm leading-6">{fullText(item.text)}</pre>
            </div>
          ))}
        </div>
      </details>}
    </div>
  )
}

function changeError(code: string | undefined) {
  if (code === 'CHANGESET_NOT_FOUND' || code === 'CHANGESET_TARGET_MISSING') return '找不到要修改的章节，请重新生成修改预览。'
  if (code === 'CHANGESET_SELECTION_CONFLICT' || code === 'EMPTY_CHANGESET') return '修改项目已变化，请重新查看并选择。'
  if (code?.includes('ROLLBACK')) return '章节已发生其他修改，无法直接撤销。请先查看最新内容。'
  if (code === 'IMPORT_SCOPE_CHANGED' || code?.startsWith('CHANGESET_')) return '章节内容已变化，本次无法继续。请重新生成修改预览。'
  return '操作暂未完成，请刷新后检查修改结果。'
}

export default function ChangeSetDrawer({ changeSetId, novelId, requestedPatchIds, chapters, onClose, onChanged }: ChangeSetDrawerProps) {
  const panel = useRef<HTMLElement>(null)
  const queryClient = useQueryClient()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const query = useQuery({
    queryKey: ['changeset', changeSetId],
    queryFn: () => getChangeSet(changeSetId as string),
    enabled: Boolean(changeSetId),
  })
  const changeSet = query.data?.novelId === novelId ? query.data : null
  const mismatched = !!query.data && !changeSet
  const selectionSource = useRef<string>()
  const allSelection = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!changeSet) { selectionSource.current = undefined; return }
    const signature = JSON.stringify([changeSet.id, changeSet.status, requestedPatchIds, changeSet.patches.map(patch => [patch.id,patch.selected])])
    if (selectionSource.current === signature) return
    selectionSource.current = signature
    const pending = ['draft', 'approved', 'conflicted', 'failed'].includes(changeSet.status)
    setSelectedIds(new Set(pending && requestedPatchIds ? requestedPatchIds : changeSet.patches.filter(patch => patch.selected).map(patch => patch.id)))
  }, [changeSet, requestedPatchIds])

  const chapterNames = useMemo(() => new Map(chapters.map(chapter => [chapter.id, chapter.title])), [chapters])
  const applyMutation = useMutation({
    mutationFn: (input: {id: string; patchIds: string[]}) => applyChangeSet(input.id, { selectedPatchIds: input.patchIds }),
    onSuccess: async (next, input) => {
      queryClient.setQueryData(['changeset', input.id], next)
      await queryClient.invalidateQueries({ queryKey: ['studio', novelId] })
      await onChanged()
    },
  })
  const rollbackMutation = useMutation({
    mutationFn: (id: string) => rollbackChangeSet(id, '作者在全书修改窗口中确认撤销'),
    onSuccess: async (next, id) => {
      queryClient.setQueryData(['changeset', id], next)
      await queryClient.invalidateQueries({ queryKey: ['studio', novelId] })
      await onChanged()
    },
  })

  const busy = query.isLoading || applyMutation.isPending || rollbackMutation.isPending
  const close = () => { if (!applyMutation.isPending && !rollbackMutation.isPending) onClose() }
  useDialogFocusTrap({ panel, open: Boolean(changeSetId), onClose: close })
  const canSelect = changeSet && ['draft', 'approved', 'conflicted', 'failed'].includes(changeSet.status)
  const fixedSelection = Boolean(canSelect && requestedPatchIds)
  const invalidSelection = Boolean(fixedSelection && requestedPatchIds?.some(id => !changeSet?.patches.some(patch => patch.id === id)))
  const visibleSelectedIds = fixedSelection ? new Set(requestedPatchIds) : selectedIds
  const selectedPatches = changeSet?.patches.filter(patch => visibleSelectedIds.has(patch.id)) ?? []
  const chapterCount = new Set(changeSet?.patches.map(patch => patch.targetId)).size
  const selectedChapterCount = new Set(selectedPatches.map(patch => patch.targetId)).size
  const allSelected = !!changeSet?.patches.length && selectedPatches.length === changeSet.patches.length
  useEffect(() => { if (allSelection.current) allSelection.current.indeterminate = !allSelected && selectedPatches.length > 0 }, [allSelected, selectedPatches.length])
  const error = applyMutation.error ?? rollbackMutation.error ?? query.error

  return (
    <StudioPresence kind="dialog">{changeSetId && (
      <div className="studio-tool-overlay fixed inset-0 z-[150] bg-black/30 md:left-auto md:w-[36rem] lg:left-0 lg:w-full" onClick={close}>
        <section ref={panel} role="dialog" aria-modal="true" data-studio-motion-panel tabIndex={-1}
          className="studio-tool-dialog studio-tool-dialog--wide changeset-dialog flex h-full min-h-0 w-full flex-col bg-[var(--surface-default)] shadow-2xl md:border-l md:border-[var(--border-subtle)]"
          onClick={event => event.stopPropagation()} aria-label="全书修改">
          <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold text-[var(--text-primary)]">{canSelect || !changeSet ? '确认全书修改' : '全书修改'}</h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">{canSelect || !changeSet ? '查看并选择要执行的修改。' : '查看本次修改的内容。'}</p>
            </div>
            {changeSet && <span className="shrink-0 rounded-full bg-[var(--surface-muted)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">{statusLabel[changeSet.status]}</span>}
            <button type="button" disabled={applyMutation.isPending || rollbackMutation.isPending} onClick={close}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]" aria-label="关闭全书修改">
              <X className="h-5 w-5" />
            </button>
          </header>
          <div className="studio-tool-body min-h-0 flex-auto overflow-y-auto px-4 py-4 sm:px-6">
            {query.isLoading && <p role="status" className="text-sm text-[var(--text-secondary)]">正在读取修改内容…</p>}
            {changeSet && <>
              <div className="changeset-summary mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="font-medium text-[var(--text-primary)]">涉及 {chapterCount} 个章节 · {changeSet.patches.length} 项修改</p>
                  <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">{fixedSelection ? '仅执行本次请求中的修改，其他内容不会改变。' : '确认后仅修改所选内容，其他内容不会改变。'}</p>
                </div>
                {canSelect && <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-[var(--text-primary)]">
                  <input ref={allSelection} type="checkbox" checked={allSelected} disabled={busy || fixedSelection}
                    className="h-4 w-4 accent-[var(--text-primary)]" onChange={event => setSelectedIds(new Set(event.target.checked ? changeSet.patches.map(patch => patch.id) : []))} /> 全选
                </label>}
              </div>
              {changeSet.validations.filter(validation => validation.status === 'warning' || validation.status === 'failed').map(validation =>
                <p key={validation.code} role={validation.status === 'failed' ? 'alert' : undefined} className="mb-3 text-sm leading-5 text-[var(--text-secondary)]">{validation.status === 'failed' ? changeError(validation.code) : validation.code === 'QUOTED_OCCURRENCES_EXCLUDED' ? '引号中的旧文字已保留，不会替换。' : '部分内容已保留，请核对修改预览。'}</p>)}
              <div className="changeset-legend"><span className="agent-diff-row" data-kind="removed">修改前</span><span className="agent-diff-row" data-kind="added">修改后</span></div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {changeSet.patches.map(patch => (
                  <article key={patch.id} className="py-3 first:pt-0">
                    <label className="flex min-h-9 items-center gap-3">
                      <input type="checkbox" checked={visibleSelectedIds.has(patch.id)} disabled={!canSelect || busy || fixedSelection}
                        className="h-4 w-4 shrink-0 accent-[var(--text-primary)]"
                        onChange={event => setSelectedIds(current => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(patch.id)
                          else next.delete(patch.id)
                          return next
                        })} />
                      <span className="min-w-0 flex-1 break-words text-sm font-medium text-[var(--text-primary)]">{chapterNames.get(patch.targetId) ?? '章节'} <span className="ml-1 font-normal text-[var(--text-secondary)]">· {fieldLabels[patch.field] ?? '内容'}</span></span>
                    </label>
                    <PatchComparison patch={patch} />
                  </article>
                ))}
              </div>
            </>}
          </div>
          <footer className="shrink-0 border-t border-[var(--border-subtle)] p-4 lg:flex lg:items-center lg:gap-3">
            <div className="min-w-0 flex-1 text-xs leading-5 text-[var(--text-secondary)]">
              {mismatched ? <p role="alert" className="text-sm text-[var(--text-primary)]">这份修改不属于当前作品。</p> : invalidSelection ? <p role="alert">修改项目已变化，请重新预览。</p> : error ? <p role="alert" className="text-sm text-[var(--text-primary)]">{changeError(error instanceof ApiClientError ? error.code : undefined)}</p>
                : canSelect ? <p>已选择 {selectedChapterCount} 个章节 · {selectedPatches.length} 项修改</p> : null}
            </div>
            <div className="mt-2 flex shrink-0 justify-end gap-2 lg:mt-0">
              {canSelect && <>
                <Button variant="ghost" disabled={busy} onClick={close}>取消</Button>
                <Button variant="secondary" disabled={busy || invalidSelection || selectedPatches.length === 0} onClick={() => changeSet && applyMutation.mutate({id: changeSet.id, patchIds: selectedPatches.map(patch => patch.id)})}>
                  {applyMutation.isPending ? '正在修改…' : `确认修改 ${selectedPatches.length} 项`}
                </Button>
              </>}
              {changeSet?.status === 'applied' && <Button variant="secondary" disabled={busy} onClick={() => changeSet && rollbackMutation.mutate(changeSet.id)}>
                <RotateCcw className="h-4 w-4" /> 撤销本次修改
              </Button>}
              {!canSelect && <Button variant="ghost" disabled={busy} onClick={close}>关闭</Button>}
            </div>
          </footer>
        </section>
      </div>
    )}</StudioPresence>
  )
}
