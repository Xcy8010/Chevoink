import { ApiClientError } from '@/app/api-client'
import Button from '@/components/ui/Button'
import { AdminPanelState } from '../AdminLayout'
import { useInkRead } from './useInkRead'
import type { ReactNode } from 'react'
import './ink-admin.css'

export function InkFailure({ error, refresh }: { error: unknown; refresh: () => void }) {
  const status = error instanceof ApiClientError ? error.status : null
  const label = status === 403 ? '当前账号或版本无权查看此数据。'
    : status === 401 ? '管理会话已失效。' : status === 404 ? '记录不存在或已超出可见期。'
      : status === 400 ? '请检查查询条件。' : '小墨数据暂不可用。'
  return <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-[var(--color-error)]">
    {label}<Button onClick={refresh}>重试</Button>
  </div>
}

export function InkRead<T>({ path, children }: { path: string; children: (data: T) => ReactNode }) {
  const { data, loading, refresh, error } = useInkRead<T>(path)
  if (error) return <InkFailure error={error} refresh={refresh} />
  return <>
    <div className="flex justify-end"><Button disabled={loading} onClick={refresh}>刷新</Button></div>
    {data ? children(data) : <AdminPanelState state="loading" />}
  </>
}

export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="admin-ink-facts">
    {entries.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
  </dl>
}
