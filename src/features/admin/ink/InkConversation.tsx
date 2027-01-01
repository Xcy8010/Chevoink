import { useLayoutEffect, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ArrowLeft, Paperclip } from 'lucide-react'
import { Link } from 'react-router-dom'
import { requestJson } from '@/app/api-client'
import Button from '@/components/ui/Button'
import { InkPortrait } from '@/features/ink-assistant/InkPortrait'
import { adminInkOwner, type AdminInkAdopter, type AdminInkAdopters, type AdminInkConversation } from '../../../../shared/contracts/admin-ink'
import { useAdminSession } from '../admin-shared'
import { AdminCard, AdminPanelState } from '../AdminLayout'
import { InkFailure } from './InkRead'
import { useInkRead } from './useInkRead'
import { profileLink, runsLink, time } from './display'

function Messages({ adminId, row, date }: { adminId: string; row: AdminInkAdopter; date: string }) {
  const { profile, user } = row
  const viewport = useRef<HTMLDivElement>(null)
  const anchor = useRef<number | null>(null)
  const query = useInfiniteQuery({
    queryKey: ['admin', 'ink', adminId, 'conversations', user.id, date],
    initialPageParam: '', gcTime: 0, retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always',
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams()
      if (date) params.set('date', date)
      if (pageParam) params.set('before', pageParam)
      return requestJson<AdminInkConversation>('/api/admin/ink/users/' + encodeURIComponent(user.id) +
        '/conversations' + (params.size ? '?' + params : ''), { signal, cache: 'no-store' })
    },
    getNextPageParam: (last, _pages, _previous, cursors) =>
      last.before && !cursors.includes(last.before) ? last.before : undefined,
  })
  useLayoutEffect(() => {
    const panel = viewport.current
    if (!panel || query.isFetching) return
    panel.scrollTop = panel.scrollHeight - (anchor.current ?? 0)
    anchor.current = null
  }, [query.data, query.isFetching])
  if (query.isError) return <InkFailure error={query.error} refresh={() => void query.refetch()} />
  if (!query.data || (query.isFetching && !query.isFetchingNextPage)) return <AdminPanelState state="loading" />
  const items = [...query.data.pages].reverse().flatMap(page => page.items)
  if (!items.length && !query.hasNextPage) return <p role="status" className="py-12 text-center">{date ? '当天没有对话记录' : '暂无对话记录'}</p>
  return <div className="ink-transcript" ref={viewport} role="region" aria-label="对话内容" tabIndex={0}>
    {query.hasNextPage && <Button className="mx-auto flex" size="sm" disabled={query.isFetchingNextPage} onClick={() => {
      const panel = viewport.current!
      anchor.current = panel.scrollHeight - panel.scrollTop
      void query.fetchNextPage({ cancelRefetch: false })
    }}>{query.isFetchingNextPage ? '正在加载…' : '查看更早的记录'}</Button>}
    <ol>{items.map((message, index) => {
      const author = message.role === 'user'
      const name = author ? user.nickname : profile?.name ?? '小墨'
      const stamp = time(message.at)
      const day = stamp.slice(0, 10)
      return <li key={message.id + '/' + message.role}>
        {(!index || day !== time(items[index - 1].at).slice(0, 10)) && <p className="ink-date">{day}</p>}
        <div className="ink-bubble" data-side={message.role}>
          <span className="ink-speaker" aria-hidden>{!author && profile
            ? <InkPortrait look={profile.look} size={36} still /> : Array.from(name)[0]}</span>
          <div>
            <div className="ink-byline">{name}<time dateTime={message.at}>{stamp.slice(11)}</time></div>
            <div className="ink-text">{message.text}{message.attachments.map((file, i) =>
              <span key={i}><Paperclip size={14} aria-hidden />{file}</span>)}</div>
          </div>
        </div>
      </li>
    })}</ol>
  </div>
}

export function InkConversation({ userId, back }: { userId: string; back: string }) {
  const { admin } = useAdminSession()
  const [date, setDate] = useState('')
  const [latest, setLatest] = useState(0)
  const valid = adminInkOwner.safeParse(userId).success
  const { data, error, refresh } = useInkRead<AdminInkAdopters>(valid && admin?.isSuperAdmin
    ? 'adopters?userId=' + encodeURIComponent(userId) : null)
  const row = data?.items.find(x => x.user.id === userId)
  return <AdminCard className="ink-conversation">
    <Link className="admin-ink-action gap-2" to={back}><ArrowLeft size={16} />返回用户列表</Link>
    {!valid ? <p role="alert">用户链接无效。</p> :
      !admin?.isSuperAdmin || data && !data.canManage ? <p role="alert">当前账号无权查看对话记录。</p> :
        error ? <InkFailure error={error} refresh={refresh} /> :
          !data ? <AdminPanelState state="loading" /> : !row?.adopted ? <p role="alert">找不到该用户的领养记录。</p> : <>
            <header>
              <h2><Link to={profileLink(userId)}>{row.user.nickname}</Link> 与 {row.profile?.name ?? '小墨'}
                <small>{row.identifier}</small></h2>
              <label>日期（北京）<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
              <Button onClick={() => { setDate(''); setLatest(value => value + 1) }}>回到最新</Button>
              <Link className="admin-ink-action" to={runsLink(userId)}>运行记录</Link>
            </header>
            <Messages key={admin.id + '/' + date + '/' + latest} row={row} adminId={admin.id} date={date} />
          </>}
  </AdminCard>
}
