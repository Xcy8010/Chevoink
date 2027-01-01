import { useLayoutEffect, useRef, useState } from 'react'
import DangerConfirmDialog from '@/features/studio/components/DangerConfirmDialog'
import type { InkView } from '../../../shared/contracts/ink-assistant'
import { useInk } from './ink-context'
import { command, inkApi } from './ink-client'
import { repeatLabels } from './thread/use-activity-panel'

function dueAt(due: number, zone?: string) {
  const when = new Date(due)
  if (!Number.isFinite(when.getTime())) return ''
  try {
    return when.toLocaleString('zh-CN', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }) +
      (zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? ' (' + zone + ')' : '')
  } catch { return when.toLocaleString('zh-CN') }
}

export function InkResetDialog({ snapshot, changed, close }: { snapshot: InkView; changed: boolean; close: () => void }) {
  const ink = useInk()!
  const { epoch, version, agreements = [] } = snapshot
  const [keep, setKeep] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitted = useRef<ReturnType<typeof command>>()
  const sending = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const ids = agreements.map(item => item.id).filter(id => keep.includes(id))
  const all = ids.length > 0 && ids.length === agreements.length
  async function reset() {
    if (sending.current) return
    if (version !== ink.identity?.version || epoch !== ink.identity.epoch) {
      setError('设置刚有变化，请重新打开重置对话框。')
      ink.refresh()
      return
    }
    sending.current = true
    setBusy(true)
    setError('')
    try {
      const request = submitted.current ??= command(epoch, {
        kind: 'reset', version, agreements: all ? 'keep' : 'cancel', confirm: '确认重置',
        ...(!all && ids.length > 0 && { keepIds: ids }),
      })
      const reply = await inkApi.execute(request)
      if (reply.resetEpoch === epoch + 1 && ink.resetComplete) {
        ink.resetComplete()
        if (mounted.current) close()
        return
      }
      if (!mounted.current) return
      const view = await inkApi.view()
      if (!mounted.current) return
      ink.updated(view)
      ink.refresh(true)
      if (view.epoch > epoch) close()
      else { submitted.current = undefined; setError(reply.text) }
    } catch { setError('还没确认重置结果，重新连接后再试。') }
    finally { sending.current = false; setBusy(false) }
  }
  return <DangerConfirmDialog open title="重置对话？" requiredText="确认重置" confirmLabel="重置对话"
    description="所有形象共享同一份对话和记忆。重置会永久删除全部对话、长期记忆、附件记录和未发送的草稿，无法恢复。作品、伙伴设置和已交给创作区的任务不受影响。"
    busy={busy} onConfirm={reset} onCancel={close}>
    {changed && <p className="mt-3 text-sm" role="status">设置有变化，请重新核对后再确认。</p>}
    {agreements.length > 0 && <fieldset className="mt-4 min-w-0 text-sm" disabled={busy || !!submitted.current}>
      <legend className="font-medium">提醒和持续关注</legend>
      <p className="my-2 text-[var(--text-secondary)]">勾选要保留的事项。未勾选的将在重置时取消。</p>
      <div className="max-h-[min(28dvh,200px)] overflow-y-auto overscroll-contain rounded-xl bg-[var(--surface-muted)] px-3">
        {agreements.map(item => <label key={item.id} className="flex cursor-pointer items-start gap-3 border-b border-[var(--border-subtle)] py-2.5 last:border-b-0">
          <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={ids.includes(item.id)}
            onChange={event => setKeep(event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))}/>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block text-xs leading-5 text-[var(--text-secondary)]">
              {item.kind === 'watch' ? '持续关注' : item.repeat ? repeatLabels[item.repeat] : '提醒'}
              {item.due != null && (item.repeat ? ' · 下次 ' : ' · ') + dueAt(item.due, item.zone)}
            </span>{item.text}
          </span>
        </label>)}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span role="status">保留 {ids.length} 项，取消 {agreements.length - ids.length} 项</span>
        <button type="button" className="rounded-md px-1 py-1 text-sm hover:bg-[var(--surface-muted)]"
          onClick={() => setKeep(all ? [] : agreements.map(item => item.id))}>{all ? '取消全选' : '全部保留'}</button>
      </div>
    </fieldset>}
    {error && <p className="mt-2 text-sm" role="alert">{error}</p>}
  </DangerConfirmDialog>
}
