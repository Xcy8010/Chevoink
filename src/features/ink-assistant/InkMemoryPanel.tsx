import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import type { InkAction, InkMemory } from '../../../shared/contracts/ink-assistant'
import { command, inkApi } from './ink-client'
import { useInk } from './ink-context'
import { useAppliedReceipt } from './use-ink-receipts'
import { accessLost } from './thread/history-checks'
import type { InkThread } from './use-ink-thread'

type Mutation = 'correct' | 'forget'
type Change = { id: string; mode: Mutation; version: number }
type Panel = { thread: InkThread; jump: (id: string) => void }
type RecordProps = {
  item: InkMemory; mode?: Mutation; busy: boolean; disabled: boolean
  edit: (mode?: Mutation) => void; save: (value?: string) => void; jump: Panel['jump']
}
const day = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

function MemoryRecord({ item, mode, busy, disabled, edit, save, jump }: RecordProps) {
  const [value, setValue] = useState(item.value)
  const editor = useRef<HTMLTextAreaElement>(null)
  const text = value.trim()
  const invalid = !text || text.includes('\0') || (!item.stale && text === item.value)
  useLayoutEffect(() => { editor.current?.focus({ preventScroll: true }) }, [mode])
  const source = item.scope.kind === 'personal' ? '个人偏好' : item.workTitle ? '仅限《' + item.workTitle + '》' : '仅限对应作品'
  return <section className="ink-memory" onKeyDown={event => {
    if (!mode || busy || event.nativeEvent.isComposing || event.key !== 'Escape') return
    event.stopPropagation()
    edit()
  }}>
    <h4>{item.label}</h4>
    <div className="memory-meta">
      <span>{source}</span><time>{day.format(item.updated)}</time>
      {item.origin && <button type="button" onClick={() => jump(item.origin!)}>查看原对话</button>}
    </div>
    {mode === 'correct'
      ? <textarea ref={editor} aria-label={'更正' + item.label} value={value} disabled={busy} rows={4} maxLength={640}
          onChange={event => setValue(event.target.value)}/>
      : <p>{item.value}</p>}
    {item.stale && mode !== 'forget' && <small>原文有改动，确认后再参考。</small>}
    {mode === 'forget' && <small>忘记这条内容后，原对话仍会保留。</small>}
    <div className="memory-controls">
      {mode ? <>
        <button type="button" disabled={busy} onClick={() => edit()}>取消</button>
        <button type="button" className="memory-confirm" disabled={disabled || mode === 'correct' && invalid}
          onClick={() => save(mode === 'correct' ? text : undefined)}>
          {busy ? '处理中…' : mode === 'forget' ? '确认忘记' : item.stale && text === item.value ? '确认参考' : '保存更正'}
        </button>
      </> : <>
        <button type="button" disabled={disabled} onClick={() => edit('correct')}>{item.stale ? '核对并更正' : '更正'}</button>
        <button type="button" disabled={disabled} onClick={() => edit('forget')}>忘记</button>
      </>}
    </div>
  </section>
}

type ListProps = Panel & { epoch: number; version: number; denied: () => void }
function MemoryList({ thread, jump, epoch, version, denied }: ListProps) {
  const { owner, refresh } = useInk()!
  const [change, setChange] = useState<Change>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const query = useInfiniteQuery({
    queryKey: ['ink', owner, 'memories', epoch, version],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => inkApi.memories(signal, pageParam),
    getNextPageParam: (page, _, __, cursors) => page.before && !cursors.includes(page.before) ? page.before : undefined,
    retry: false, gcTime: 0,
  })
  const pages = query.data?.pages
  const outdated = pages?.some(page => page.epoch !== epoch || page.version !== version)
  useAppliedReceipt(owner, 'memory', !outdated && !query.isError ? pages?.[0] : undefined, pages?.[0]?.memoryTicket)
  useEffect(() => { if (outdated) refresh() }, [outdated, refresh])
  const disabled = busy || query.isFetching || thread.sending || !!thread.pending || !!thread.retry || thread.reconnect
  async function manage(action: InkAction, message: string) {
    if (disabled || sending.current) return
    sending.current = true
    setBusy(true)
    setNotice('')
    try {
      // Management commands are independent of the composer. They do not
      // create a provisional chat turn or replace a pending message.
      const response = await inkApi.execute(command(epoch, action))
      setNotice(response.memoryChanged ? message : response.text || '记忆有变化，请重新核对。')
    } catch (error) {
      if (accessLost(error)) denied()
      else setNotice('还没确认修改结果，请核对最新记录。')
    } finally {
      setChange(undefined)
      sending.current = false
      setBusy(false)
      refresh(true)
    }
  }
  function save(item: InkMemory, value?: string) {
    if (change?.id !== item.id || change.version !== version) return
    return value === undefined
      ? manage({ kind: 'forget', manage: true, noteId: item.id, version }, '已忘记这条记忆。')
      : manage({ kind: 'remember', noteId: item.id, scope: item.scope, label: item.label, value, version }, '已更新这条记忆。')
  }
  if (query.isError || outdated) return <div role="status" className="memory-status">
    {outdated ? '记忆有变化，正在核对。' : '暂时读不到记忆。'}
    <button type="button" disabled={query.isFetching} onClick={() => refresh()}>重新读取</button>
  </div>
  if (!pages) return <p role="status" className="memory-status">正在读取记忆…</p>
  const items = pages.flatMap(page => page.items)
  const enabled = !thread.view?.assistantMemoryDisabled
  return <div className="ink-memories">
    <div className="memory-controls">
      <button type="button" role="switch" aria-label="长期记忆" aria-checked={enabled}
        disabled={disabled || !!change || thread.view?.version !== version}
        onClick={() => void manage({ kind: 'assistantMemory', enabled: !enabled, version }, enabled ? '已关闭长期记忆。' : '已开启长期记忆。')}>
        长期记忆 · {enabled ? '已开启' : '已关闭'}
      </button>
    </div>
    {notice && <p role="status" className="memory-status">{notice}</p>}
    {items.length === 0 && <p className="memory-status">还没有记忆。</p>}
    {items.map(item => {
      const mode = item.id === change?.id && change.version === version ? change.mode : undefined
      return <MemoryRecord key={item.id + ':' + (mode ?? '')} item={item} mode={mode} disabled={disabled}
        busy={busy} jump={jump} edit={next => { setNotice(''); setChange(next && { id: item.id, mode: next, version }) }}
        save={value => void save(item, value)}/>
    })}
    {query.hasNextPage && <button type="button" className="link muted" disabled={query.isFetching || busy}
      onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? '正在读取…' : '查看更早的记忆'}</button>}
  </div>
}

// Do not retain a private list or an editor when an account, conversation,
// or referenced work becomes unavailable. Reopening always reads it afresh.
export function InkMemoryPanel(props: Panel) {
  const { owner, identity, refresh } = useInk()!
  const { view } = props.thread
  const client = useQueryClient()
  const [denied, deny] = useState(false)
  useLayoutEffect(() => client.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'error' || !accessLost(event.action.error)) return
    const [group, target, section] = event.query.queryKey
    if (group === 'studio' || group === 'novel-detail' || group === 'studio-chapter' ||
      group === 'ink' && target === owner && (section === 'memories' || section === 'thread')) deny(true)
  }), [client, owner])
  if (denied || !view?.profile || !identity || identity.epoch !== view.epoch) {
    return <div role="status" className="memory-status">暂时无法查看记忆。
      <button type="button" onClick={() => { deny(false); refresh() }}>重新读取</button>
    </div>
  }
  return <MemoryList {...props} epoch={view.epoch} version={Math.max(identity.version, view.version)} denied={() => deny(true)}/>
}
