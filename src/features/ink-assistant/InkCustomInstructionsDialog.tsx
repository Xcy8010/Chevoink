import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { ToastContext } from '@/components/ui/toast-context'
import { INK_CUSTOM_INSTRUCTIONS_MAX } from '../../../shared/contracts/ink-assistant'
import { useInk } from './ink-context'
import { command, inkApi } from './ink-client'
import { accessLost } from './thread/history-checks'
import type { InkThread } from './use-ink-thread'

export function InkCustomInstructionsDialog({ thread, close }: { thread: InkThread; close: () => void }) {
  const ink = useInk()!
  const { refresh } = ink
  const toast = useContext(ToastContext)
  const [scope] = useState(() => ({ owner: ink.owner, epoch: thread.view!.epoch }))
  const [baseline, setBaseline] = useState<{ version: number; text: string }>()
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [restoreVersion, setRestoreVersion] = useState<number>()
  const sending = useRef(false)
  const mounted = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const exit = useRef<HTMLButtonElement>(null)
  const sameOwner = scope.owner === ink.owner && scope.epoch === ink.identity?.epoch
  const version = Math.max(ink.identity?.version ?? 0, thread.view?.version ?? 0)
  const admitted = sameOwner && version === ink.identity?.version && version === thread.view?.version
  const query = useQuery({
    queryKey: ['ink', scope.owner, 'custom-instructions', scope.epoch, version],
    queryFn: ({ signal }) => inkApi.memories(signal),
    placeholderData: (previous, source) => source && source.queryKey[1] === scope.owner && source.queryKey[3] === scope.epoch ? previous : undefined,
    enabled: sameOwner,
    retry: false,
    gcTime: 0,
  })
  const page = query.data
  const current = admitted && !query.isPlaceholderData && page?.epoch === scope.epoch && page.version === version
  const remote = page?.customInstructions ?? ''
  const conflict = !!(current && baseline && baseline.text !== remote && draft !== baseline.text && draft?.trim() !== remote)
  const awaitingRestore = restoreVersion !== undefined && (!current || version === restoreVersion || baseline?.version !== version)
  const ready = !!(current && baseline?.version === version && baseline.text === remote && !query.isError && !awaitingRestore)
  const value = draft ?? ''
  const changed = !!baseline && value.trim() !== baseline.text
  const dirty = !!baseline && draft !== baseline.text
  const restoreAvailable = current && page.customInstructionsUndo?.available === true
  const valid = draft !== undefined && value.length <= INK_CUSTOM_INSTRUCTIONS_MAX && !value.includes(String.fromCharCode(0))
  const canEdit = sameOwner && !!baseline && !accessLost(query.error) && !awaitingRestore
  useLayoutEffect(() => {
    const modal = dialog.current!
    mounted.current = true
    modal.showModal()
    const unregister = toast?.registerDialog?.(modal)
    exit.current?.focus({ preventScroll: true })
    return () => { mounted.current = false; unregister?.(); modal.close() }
  }, [toast])
  useLayoutEffect(() => {
    if (!sameOwner || accessLost(query.error)) close()
  }, [sameOwner, query.error, close])
  useLayoutEffect(() => {
    if (!current || conflict || baseline?.version === version && baseline.text === remote) return
    // A settings-only revision may advance while the same document is open.
    // Keep the author's draft; only renew the CAS version when its base text
    // is provably unchanged (or already matches the persisted draft).
    if (!baseline || draft === baseline.text) setDraft(remote)
    setBaseline({ version, text: remote })
  }, [current, conflict, version, remote, baseline, draft])
  useEffect(() => {
    if (page && !current && !query.isPlaceholderData && !query.isError && sameOwner) refresh()
  }, [page, current, query.isPlaceholderData, query.isError, sameOwner, refresh])
  useEffect(() => {
    if (query.isError && !accessLost(query.error)) toast?.error('暂时无法读取说明，请稍后再试。')
  }, [query.errorUpdatedAt, query.isError, query.error, toast])
  useEffect(() => {
    if (conflict) toast?.error('说明已在其他地方更改，当前草稿已保留。请重新核对。')
  }, [conflict, toast])
  useEffect(() => {
    if (restoreVersion !== undefined && !awaitingRestore) setRestoreVersion(undefined)
  }, [restoreVersion, awaitingRestore])
  async function restore() {
    if (!restoreAvailable || dirty || !ready || sending.current || thread.reconnect) return
    sending.current = true
    setBusy(true)
    try {
      const reply = await inkApi.execute(command(scope.epoch, { kind: 'customInstructionsRestore', version }))
      if (!mounted.current) return
      if (reply.memoryChanged) {
        setRestoreVersion(version)
        toast?.success('已恢复上次说明。')
      } else toast?.error(reply.text || '暂时无法恢复说明，请稍后再试。')
      ink.refresh(true)
    } catch {
      if (mounted.current) toast?.error('还没确认恢复结果，请稍后核对。')
    } finally {
      sending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function save() {
    if (!changed || !valid || !ready || sending.current || thread.reconnect) return
    sending.current = true
    setBusy(true)
    try {
      const reply = await inkApi.execute(command(scope.epoch, { kind: 'customInstructions', text: value, version }))
      if (!mounted.current) return
      if (reply.memoryChanged) { toast?.success('已保存说明。'); close() }
      else toast?.error(reply.text || '暂时无法保存说明，请稍后再试。')
      ink.refresh(true)
    } catch {
      if (mounted.current) toast?.error('还没确认保存结果，编辑内容已保留。')
    } finally {
      sending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return <dialog className="ink-instructions" ref={dialog} aria-labelledby="ink-instructions-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="instructions-heading">
      <h2 id="ink-instructions-title">说明</h2>
      <button type="button" className="instructions-close" ref={exit} aria-label="关闭说明" disabled={busy} onClick={close}><X aria-hidden="true"/></button>
    </div>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="instructions-field" aria-busy={query.isFetching || !ready && !query.isError && !conflict}>
        <div className="instructions-label">
          <label htmlFor="ink-instructions-content">希望小墨如何协助你？</label>
          <span>{value.length} / {INK_CUSTOM_INSTRUCTIONS_MAX}</span>
        </div>
        <textarea id="ink-instructions-content" rows={10} value={value} disabled={busy || !canEdit}
          maxLength={INK_CUSTOM_INSTRUCTIONS_MAX} placeholder={!baseline && query.isFetching ? '正在读取说明…' : '例如：回答时简洁自然，写作建议具体一些。'}
          onChange={event => setDraft(event.target.value)}/>
      </div>
      <p className="instructions-help">这些说明是小墨默认设定的补充。即使关闭长期记忆，小墨也会继续参考已保存的说明。</p>
      <div className="instructions-actions">
        {restoreAvailable && <button type="button" className="instructions-restore" disabled={busy || dirty || !ready || thread.reconnect}
          onClick={() => void restore()}>恢复上次</button>}
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="instructions-save" disabled={busy || !changed || !valid || !ready || thread.reconnect}>
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
    </form>
  </dialog>
}
