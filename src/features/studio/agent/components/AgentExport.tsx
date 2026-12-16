import { useEffect, useState } from 'react'
import { FileArchive } from 'lucide-react'
import { useShellStore } from '@/store/useShellStore'
import { ActionLink } from '@/components/ui/ActionLink'
import { ExportFileLink } from '../../components/ExportFileLink'
import { fetchAgentExport, type SavedExport } from '../../lib/export-delivery'
import type { Delivery } from '../lib/export-replies'

// A tool row can move to a new final message as text streams. Its transfer
// belongs to the authenticated receipt, never to a particular React mount.
const transfers = new Map<string, Promise<SavedExport>>()
const attempted = new Set<string>()
const completed = new Set<string>()
function watchTransfers(owner: string) {
  const unsubscribe = useShellStore.subscribe(state => {
    if (owner === state.sessionUser?.id) return
    transfers.clear()
    attempted.clear()
    completed.clear()
    unsubscribe()
  })
}

export function AgentExport({ item, owner }: { item: Delivery; owner?: string }) {
  const [file, setFile] = useState<SavedExport>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [request, setRequest] = useState(0)
  const { url, name, live } = item
  useEffect(() => {
    let current = true
    const owned = () => Boolean(owner && useShellStore.getState().sessionUser?.id === owner)
    if (!owned()) return
    let transfer = transfers.get(url)
    if (!transfer && (request || (live && !attempted.has(url)))) {
      if (!attempted.size && owner) watchTransfers(owner)
      attempted.add(url)
      transfer = fetchAgentExport(url, name, owned)
      transfers.set(url, transfer)
      void transfer.then(() => {
        // Don't keep every past manuscript alive for the lifetime of the app.
        if (!owned() || transfers.get(url) !== transfer) return
        completed.add(url)
        if (completed.size > 12) {
          const oldest = completed.keys().next().value!
          completed.delete(oldest)
          transfers.delete(oldest)
        }
      }, () => { if (transfers.get(url) === transfer) transfers.delete(url) })
    }
    if (!transfer) return
    setBusy(true)
    setError('')
    void transfer.then(result => {
      if (current && owned()) setFile(result)
    }, reason => {
      if (current && owned()) setError(reason instanceof Error && reason.message === '导出文件已过期' ? '文件已过期，请重新导出' : '下载未完成')
    }).finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [url, name, owner, live, request])
  return <div className="my-2 flex min-w-0 items-start gap-2 text-sm leading-6">
    <FileArchive aria-hidden className="mt-1 h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
    <div className="min-w-0 [overflow-wrap:anywhere]">
      {file ? <>
        {file.saveFailed && <span>未能自动保存，打开后可另存。 </span>}
        <ExportFileLink file={file} openOnReady={request > 0} />
      </> : busy ? <span role="status">{name} · 正在接收</span>
        : error.startsWith('文件已过期') ? <span>{name} · {error}</span> : <>
          <ActionLink title={name} detail={item.detail} onOpen={() => setRequest(n => n + 1)}>{name}</ActionLink>
          {error && <span role="status"> · {error}，点击文件名重试</span>}
        </>}
    </div>
  </div>
}
