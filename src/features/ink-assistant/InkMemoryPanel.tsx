import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ToastContext } from '@/components/ui/toast-context'
import { PencilLine, Trash2, X } from 'lucide-react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import type { InkAction, InkMemory } from '../../../shared/contracts/ink-assistant'
import { command, inkApi } from './ink-client'
import { useInk } from './ink-context'
import { useAppliedReceipt } from './use-ink-receipts'
import { accessLost } from './thread/history-checks'
import type { InkThread } from './use-ink-thread'

type Mutation = 'correct' | 'forget'
type Scope = { owner: string | null; epoch: number; version: number }
type Change = Scope & ({ id: string; mode: Mutation } | { mode: 'disable' })
type Panel = { thread: InkThread; jump: (id: string) => void }
type RecordProps = {
  item: InkMemory; disabled: boolean; memoryEnabled: boolean
  edit: (mode: Mutation) => void; jump: Panel['jump']
}
const day = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

function MemoryRecord({ item, disabled, memoryEnabled, edit, jump }: RecordProps) {
  const source = item.scope.kind === 'personal' ? '个人偏好' : item.workTitle ? '仅限《' + item.workTitle + '》' : '仅限对应作品'
  return <section className="ink-memory">
    <div className="memory-heading">
      <div className="memory-heading-copy">
        <h4>{item.label}</h4>
        <div className="memory-meta">
          <span>{source}</span><time dateTime={new Date(item.updated).toISOString()}>{day.format(item.updated)}</time>
          {memoryEnabled && item.preference === 'communication' && item.preferenceActive === false &&
            <span className="memory-inactive" title="长期设定已达容量，请合并或删除后重试">暂未生效</span>}
          {item.stale && <span className="memory-inactive" title="原文有改动，确认后再参考。">待核对</span>}
          {item.origin && <button type="button" onClick={() => jump(item.origin!)}>查看原对话</button>}
        </div>
      </div>
      <div className="memory-row-actions">
        <button type="button" disabled={disabled} aria-label={item.stale ? '核对并更正' : '更正'}
          title={item.stale ? '核对并更正' : '更正'} onClick={() => edit('correct')}>
          <PencilLine aria-hidden="true"/><span className="memory-action-label">{item.stale ? '核对并更正' : '更正'}</span>
        </button>
        <button type="button" disabled={disabled} aria-label="忘记" title="忘记" onClick={() => edit('forget')}>
          <Trash2 aria-hidden="true"/><span className="memory-action-label">忘记</span>
        </button>
      </div>
    </div>
    <p>{item.value}</p>
  </section>
}

function MemoryDialog({ mode, item, busy, disabled, close, confirm }: {
  mode: Change['mode']; item?: InkMemory; busy: boolean; disabled: boolean
  close: () => void; confirm: (value?: string) => void
}) {
  const toast = useContext(ToastContext)
  const [value, setValue] = useState(item?.value ?? '')
  const modal = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const text = value.trim()
  const invalid = mode === 'correct' && (!text || text.includes(String.fromCharCode(0)) || text.length > 640 || (!item?.stale && text === item?.value))
  const title = mode === 'disable' ? '关闭长期记忆？' : mode === 'forget' ? '忘记这条记忆？' : '更正记忆'
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    const unregister = toast?.registerDialog?.(dialog)
    const focus = editor.current ?? cancel.current
    focus?.focus({ preventScroll: true })
    return () => { unregister?.(); dialog.close() }
  }, [toast])
  return <dialog className={'ink-instructions memory-dialog' + (mode === 'correct' ? '' : ' memory-confirm-dialog')}
    aria-labelledby="memory-dialog-title" ref={modal} onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="instructions-heading">
      <h2 id="memory-dialog-title">{title}</h2>
      <button type="button" className="instructions-close" aria-label="关闭窗口" disabled={busy} onClick={close}><X aria-hidden="true"/></button>
    </div>
    <form onSubmit={event => { event.preventDefault(); if (!disabled && !invalid) confirm(mode === 'correct' ? text : undefined) }}>
      {mode === 'correct' && item ? <div className="instructions-field">
        <div className="instructions-label"><label htmlFor="memory-editor">{item.label}</label><span>{value.length} / 640</span></div>
        <textarea id="memory-editor" ref={editor} aria-label={'更正' + item.label} value={value} disabled={busy}
          rows={8} maxLength={640} onChange={event => setValue(event.target.value)}/>
      </div> : <p className="memory-confirm-copy">{mode === 'disable'
        ? '关闭后，小墨将不再保存或使用长期记忆。已有记忆不会被删除；说明仍然生效。'
        : '忘记「' + item?.label + '」后，原对话仍会保留。'}</p>}
      {mode === 'correct' && item?.stale && <p className="instructions-help">原文有改动，确认后再参考。</p>}

      <div className="instructions-actions">
        <button type="button" ref={cancel} disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="instructions-save" disabled={disabled || invalid}>
          {busy ? '处理中…' : mode === 'disable' ? '确认关闭' : mode === 'forget' ? '确认忘记' : item?.stale && text === item.value ? '确认参考' : '保存更正'}
        </button>
      </div>
    </form>
  </dialog>
}

type ListProps = Panel & { epoch: number; version: number; denied: () => void }
function MemoryList({ thread, jump, epoch, version, denied }: ListProps) {
  const { owner, refresh } = useInk()!
  const [change, setChange] = useState<Change>()
  const [committed, setCommitted] = useState<Scope>()
  const toast = useContext(ToastContext)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const query = useInfiniteQuery({
    queryKey: ['ink', owner, 'memories', epoch, version],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => inkApi.memories(signal, pageParam),
    getNextPageParam: (page, _, __, cursors) => page.before && !cursors.includes(page.before) ? page.before : undefined,
    placeholderData: (previous, source) => source && source.queryKey[1] === owner && source.queryKey[3] === epoch ? previous : undefined,
    retry: false, gcTime: 0,
  })
  const sameScope = (scope?: Scope) => !!scope && scope.owner === owner && scope.epoch === epoch && scope.version === version
  const activeChange = change && sameScope(change) ? change : undefined
  useLayoutEffect(() => { if (change && !activeChange) setChange(undefined) }, [change, activeChange])
  const pages = query.data?.pages
  const outdated = pages?.some(page => page.epoch !== epoch || page.version !== version)
  const refreshing = query.isPlaceholderData && !!pages && pages.every(page => page.epoch === epoch)
  useAppliedReceipt(owner, 'memory', !outdated && !query.isError && !refreshing ? pages?.[0] : undefined, pages?.[0]?.memoryTicket)
  useEffect(() => { if (outdated && !refreshing) refresh() }, [outdated, refreshing, refresh])
  useEffect(() => {
    if (query.isError && !accessLost(query.error)) toast?.error('暂时无法读取记忆，请稍后再试。')
  }, [query.errorUpdatedAt, query.isError, query.error, toast])
  // Keep the last same-account, same-epoch list visibly stable during a
  // committed revision change, but never allow actions against old data.
  const disabled = busy || query.isFetching || query.isError || !!outdated || refreshing || sameScope(committed) ||
    thread.sending || !!thread.pending || !!thread.retry || thread.reconnect || thread.view?.version !== version
  async function manage(action: InkAction, message: string) {
    if (disabled || sending.current) return
    sending.current = true
    setBusy(true)

    try {
      const response = await inkApi.execute(command(epoch, action))
      if (response.memoryChanged) toast?.success(message)
      else toast?.error(response.text || '未能修改记忆，请稍后再试。')
      if (response.memoryChanged) {
        setCommitted({ owner, epoch, version })
        setChange(undefined)
      }
    } catch (error) {
      if (accessLost(error)) denied()
      else toast?.error('还没确认修改结果，请重新核对。')
    } finally {
      sending.current = false
      setBusy(false)
      refresh(true)
    }
  }
  function save(item: InkMemory, value?: string) {
    if (!activeChange || activeChange.mode === 'disable' || activeChange.id !== item.id) return
    return value === undefined
      ? manage({ kind: 'forget', manage: true, noteId: item.id, version }, '已忘记这条记忆。')
      : manage({ kind: 'remember', noteId: item.id, scope: item.scope, label: item.label, value, version }, '已更新这条记忆。')
  }
  if (accessLost(query.error) || outdated && !refreshing || !pages) return <div className="memory-loading"
    role="status" aria-label={query.isError ? '记忆暂时不可用' : '正在读取记忆'} aria-busy={query.isFetching}/>
  const items = pages.flatMap(page => page.items)
  const enabled = !thread.view?.assistantMemoryDisabled
  const selected = activeChange && activeChange.mode !== 'disable' ? items.find(item => item.id === activeChange.id) : undefined
  const groups = [
    { title: '长期设定', items: items.filter(item => item.preference === 'communication') },
    { title: '记忆', items: items.filter(item => item.preference !== 'communication') },
  ]
  function close() { setChange(undefined) }
  function disable() { return manage({ kind: 'assistantMemory', enabled: false, version }, '已关闭长期记忆。') }
  return <div className="ink-memories">
    <div className="memory-preference" aria-busy={busy || refreshing || sameScope(committed)}>
      <h3>长期记忆 <span>{enabled ? '已开启' : '已关闭'}</span></h3>
      <button type="button" className="memory-switch" role="switch" aria-label="长期记忆" aria-checked={enabled}
        disabled={disabled || !!activeChange}
        onClick={() => {
          if (enabled) setChange({ mode: 'disable', owner, epoch, version })
          else void manage({ kind: 'assistantMemory', enabled: true, version }, '已开启长期记忆。')
        }}>
        <span className="memory-switch-track" aria-hidden="true"/>
      </button>
    </div>

    {items.length === 0 && <p className="memory-status">还没有记忆。</p>}
    {groups.map(group => group.items.length > 0 && <section className="memory-group" key={group.title} aria-label={group.title}>
      <h3 className="memory-group-title">{group.title}</h3>
      {group.items.map(item => <MemoryRecord key={item.id} item={item} disabled={disabled || !!activeChange} memoryEnabled={enabled}
        jump={jump} edit={mode => setChange({ id: item.id, mode, owner, epoch, version })}/>)}
    </section>)}
    {query.hasNextPage && <button type="button" className="link muted" disabled={disabled || !!activeChange}
      onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? '正在读取…' : '查看更早的记忆'}</button>}
    {activeChange && (activeChange.mode === 'disable' || selected) &&
      <MemoryDialog key={activeChange.mode + ':' + (selected?.id ?? '')} mode={activeChange.mode} item={selected}
        busy={busy} disabled={disabled} close={close}
        confirm={value => { if (activeChange.mode === 'disable') void disable(); else if (selected) void save(selected, value) }}/>}
  </div>
}

// Do not retain a private list or an editor when an account, conversation,
// or referenced work becomes unavailable. Reopening always reads it afresh.
export function InkMemoryPanel(props: Panel) {
  const { owner, identity } = useInk()!
  const { view } = props.thread
  const client = useQueryClient()
  const [denied, deny] = useState(false)
  const toast = useContext(ToastContext)
  useEffect(() => { if (denied) toast?.error('暂时无法查看记忆。') }, [denied, toast])
  useLayoutEffect(() => client.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'error' || !accessLost(event.action.error)) return
    const [group, target, section] = event.query.queryKey
    if (group === 'studio' || group === 'novel-detail' || group === 'studio-chapter' ||
      group === 'ink' && target === owner && (section === 'memories' || section === 'thread')) deny(true)
  }), [client, owner])
  if (denied || !view?.profile || !identity || identity.epoch !== view.epoch) {
    return <div role="status" className="memory-loading" aria-label="暂时无法查看记忆"/>
  }
  return <MemoryList {...props} epoch={view.epoch} version={Math.max(identity.version, view.version)} denied={() => deny(true)}/>
}
