import { createRoot } from 'react-dom/client'
import type { InkFileLink } from '../../../../shared/contracts/ink-assistant'
import type { InkSessionState } from '../ink-context'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { useShellStore } from '@/store/useShellStore'
import { stageInkImport, takeInkImport } from '../ink-import'
import { formats } from '@/features/studio/lib/import-file'
import type { SavedExport } from '@/features/studio/lib/export-delivery'

type ExportLink = Extract<InkFileLink, { operation: 'export' }>
export function exportSelection(link: ExportLink) {
  const chapterIds = link.chapterId !== undefined ? [link.chapterId] : link.chapterIds
  const includeChapters = link.includeChapters !== false
  if (chapterIds !== undefined && (!includeChapters || !Array.isArray(chapterIds) || !chapterIds.length ||
      link.chapterId !== undefined && link.chapterIds !== undefined || chapterIds.some(id => typeof id !== 'string' || !/^[\w-]{1,64}$/u.test(id)) ||
      new Set(chapterIds).size !== chapterIds.length) || link.chapterTitle && !chapterIds ||
      !includeChapters && !link.includePlans && !link.includeMemories) throw Error('导出范围已失效。')
  return { includeChapters, includeCatalog: false, includeInfo: false,
    includePlans: !chapterIds && link.includePlans === true, includeMemories: !chapterIds && link.includeMemories === true,
    ...(chapterIds && { chapterIds }) }
}

const exportsByDraft = new WeakMap<InkSessionState['draft'], Map<string, Promise<SavedExport>>>()

export function renderWorkFile(node: HTMLElement, link: InkFileLink, ink: Pick<InkSessionState, 'owner' | 'draft'>, current: () => boolean,
  navigate: (path: string) => boolean | void) {
  const { owner, draft } = ink
  const { novelId, turnId, title } = link
  if (!/^[\w-]{1,64}$/u.test(novelId) || !/^[\w-]{1,64}$/u.test(turnId) || !title ||
      !['import', 'export'].includes(link.operation)) return () => {}
  const scope = getSessionQueryScope()
  const owned = () => current() && getSessionQueryScope() === scope &&
    useShellStore.getState().sessionUser?.id === owner && useShellStore.getState().authStatus === 'authenticated'
  const host = node.ownerDocument.createElement('div')
  host.className = 'jump'
  const button = node.ownerDocument.createElement('button')
  button.type = 'button'
  const label = link.operation === 'import' ? '核对原件并导入到《' + title + '》'
    : '导出《' + title + '》' + [link.includeChapters !== false && (link.chapterTitle ?? '正文'),
      link.includePlans && '计划', link.includeMemories && '记忆'].filter(Boolean).join('、')
  button.textContent = label
  host.append(button)
  node.append(host)
  let disposed = false
  let root: ReturnType<typeof createRoot> | undefined
  const key = JSON.stringify(link)
  const files = exportsByDraft.get(draft) ?? new Map<string, Promise<SavedExport>>()
  exportsByDraft.set(draft, files)

  async function showFile(transfer: Promise<SavedExport>) {
    button.disabled = true
    try {
      const [file, { ExportFileLink }] = await Promise.all([transfer, import('@/features/studio/components/ExportFileLink')])
      if (disposed || !owned()) return
      host.replaceChildren()
      root = createRoot(host)
      root.render(<ExportFileLink file={file} />)
    } catch {
      if (files.get(key) === transfer) files.delete(key)
      button.disabled = false
      button.textContent = '导出未完成，重新导出《' + title + '》'
    }
  }
  button.onclick = () => {
    if (!owned() || disposed || button.disabled) return
    if (link.operation === 'import') {
      const batch = draft.offers.get(turnId)
      const file = batch?.files[0]
      if (!file || batch?.files.length !== 1 || batch.generation !== scope.generation ||
          !formats.includes(file.name.split('.').pop()?.toLowerCase() ?? '')) {
        button.textContent = '请重新选择原文件'
        button.disabled = true
        return
      }
      const token = stageInkImport(owner, novelId, title, file)
      if (navigate('/studio/novel/' + novelId + '?inkImport=' + token) === false) {
        takeInkImport(token, owner, novelId)
        return
      }
      draft.forgetOriginals(turnId)
      button.disabled = true
      return
    }
    const save = async () => {
      const [{ downloadNovelExportZip }, { saveExport }] = await Promise.all([
        import('@/features/studio/lib/export-download'), import('@/features/studio/lib/export-delivery')])
      if (!owned()) throw Error('账号或会话已变化。')
      const { blob, fileName } = await downloadNovelExportZip(novelId, exportSelection(link))
      return saveExport(blob, fileName, owned)
    }
    const transfer = files.get(key) ?? save()
    if (files.size >= 3 && !files.has(key)) files.delete(files.keys().next().value!)
    files.set(key, transfer)
    void showFile(transfer)
  }
  const previous = files.get(key)
  if (previous) void showFile(previous)
  return () => {
    disposed = true
    button.onclick = null
    if (root) queueMicrotask(() => root?.unmount())
  }
}
