import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, X } from 'lucide-react'
import { ApiClientError, requestJson } from '@/app/api-client'
import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast-context'
import type { AdminInkAdjustment, AdminInkAdopter, InkAllowance } from '../../../../shared/contracts/admin-ink'
import { useAdminDialog } from '../admin-dialog'
import TextInput from '../components/AdminTextInput'
import { InkRead } from './InkRead'
import { metric, time } from './display'

export type AdjustmentMode = AdminInkAdjustment['mode'] | 'history'
type Log = { items: (AdminInkAdjustment & { at: string; reason: string })[] }
const titles = { add: '增加额度', reset: '重置额度', history: '额度记录' }
const available = (a: InkAllowance) => metric(a.cap > 0 ? a.remaining * 100 / a.cap : null, '%')

// Keep only the unresolved operation identity across a reload. Never save
// a conversation, reason, balance or draft in browser storage.
function pendingKey(key: string, next?: string | null) {
  try {
    if (next === null) sessionStorage.removeItem(key)
    else if (next) sessionStorage.setItem(key, next)
    return sessionStorage.getItem(key)
  } catch { return null }
}

export function InkAdjustment({ row, mode, close, refresh, adminId }: {
  row: AdminInkAdopter; mode: AdjustmentMode; close: () => void; refresh: () => void; adminId: string
}) {
  const { user, allowance } = row
  const path = 'users/' + encodeURIComponent(user.id) + '/adjustments'
  const storage = 'ink-adjustment:' + adminId + ':' + user.id
  const [unknown, setUnknown] = useState(() => pendingKey(storage))
  const [percent, setPercent] = useState('')
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<AdminInkAdjustment>()
  const [stale, setStale] = useState(false)
  const sending = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const toast = useToast()
  const dialog = useAdminDialog<HTMLElement>(true, () => { if (!sending.current) close() })
  const limit = allowance ? Math.max(0, 100 - allowance.bonusPercent) : 0
  const valid = mode === 'reset' || (/^[1-9]\d{0,2}$/u.test(percent) && Number(percent) <= limit)
  const after = allowance && valid ? available({ ...allowance, remaining: mode === 'reset'
    ? allowance.cap + allowance.bonus : allowance.remaining + Math.floor(allowance.cap * Number(percent) / 100) }) : '—'

  async function submit() {
    if (!allowance || sending.current || receipt || stale || mode === 'history' && !unknown) return
    if (!unknown && (!valid || !reason.trim() || allowance.pending || !confirmed)) return
    const requestKey = unknown ?? crypto.randomUUID()
    sending.current = true
    setBusy(true)
    if (!unknown) pendingKey(storage, requestKey)
    try {
      const result = unknown
        ? (await requestJson<Log>('/api/admin/ink/' + path + '?requestKey=' + encodeURIComponent(requestKey),
          { cache: 'no-store' })).items.find(item => item.requestKey === requestKey && item.userId === user.id)
        : await requestJson<AdminInkAdjustment>('/api/admin/ink/' + path, { method: 'POST', body: JSON.stringify({
          requestKey, expectedVersion: allowance.version, mode, reason: reason.trim(),
          ...(mode === 'add' && { percent: Number(percent) }),
        }) })
      if (!result || result.requestKey !== requestKey || result.userId !== user.id ||
          (!unknown && (result.mode !== mode || result.before.version !== allowance.version))) throw Error('missing receipt')
      if (pendingKey(storage) === requestKey) pendingKey(storage, null)
      if (!active.current) return
      setReceipt(result)
      setUnknown(null)
      toast.success('小墨额度已更新')
      refresh()
    } catch (error) {
      if (!active.current) return
      const status = error instanceof ApiClientError ? error.status : 0
      if (status === 401 || status === 403) {
        if (!unknown) pendingKey(storage, null)
        close(); refresh(); toast.error('无权调整小墨额度。')
        return
      }
      if (!unknown && [400, 404, 409, 422].includes(status)) {
        pendingKey(storage, null)
        setConfirmed(false)
        setStale(status === 409 || status === 404)
        toast.error(status === 409 ? '额度已变化，请刷新后重新核对。' : '本次未调整，请检查请求。')
      } else {
        setUnknown(requestKey)
        if (unknown) toast.error('尚未查到匹配的回执，请稍后再查。')
      }
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  return createPortal(<div className="admin-portal ink-dialog-layer fixed inset-0 z-[160] flex items-center justify-center bg-black/35">
    <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="ink-adjust-title"
      className="admin-dialog-sheet ink-adjust">
      <header><h2 id="ink-adjust-title">{unknown ? '核对调整结果' : titles[receipt?.mode ?? mode]}</h2>
        <button type="button" aria-label="关闭" disabled={busy} onClick={close}><X size={18} /></button></header>
      <p><strong>{user.nickname}</strong> · {row.identifier} · {row.planLabel}</p>
      <p className="admin-ink-caption">用户 ID {user.id} · 小墨 {row.profile?.name ?? '未领养'}</p>
      {mode === 'history' && !unknown && !receipt ? <InkRead<Log> path={path}>{log =>
        log.items.some(item => item.userId !== user.id) ? <p role="alert">额度记录不匹配。</p> :
          log.items.length ? <ol>{log.items.map(item => <li key={item.requestKey}>
            <strong>{titles[item.mode]} {item.percent ? item.percent + '%' : ''}</strong>
            <span>{available(item.before)} → {available(item.after)}</span>
            <p>{item.reason}</p><small>{time(item.at)} · {item.requestKey}</small>
          </li>)}</ol> : <p>暂无额度调整记录</p>
      }</InkRead> : receipt ? <div role="status" className="ink-adjust-result">
        <strong>已完成 · {available(receipt.before)} → {available(receipt.after)}</strong>
        {receipt.after.bonusExpiresAt && <p>赠送到期 {time(receipt.after.bonusExpiresAt)}（北京）</p>}
        <small>回执 {receipt.requestKey}</small><Button onClick={close}>完成</Button>
      </div> : unknown ? <div className="ink-adjust-result">
        <p role="status">上次调整结果待核对，请先查询原回执。</p><small>{unknown}</small>
        <Button variant="primary" disabled={busy} onClick={submit}>查询回执</Button>
      </div> : allowance && <form onSubmit={event => {
        event.preventDefault()
        if (confirmed) void submit()
        else setConfirmed(true)
      }}>
        {mode === 'add' && <label>增加比例（%）
          <TextInput type="number" min={1} max={limit} required step={1} inputMode="numeric" autoComplete="off"
            value={percent} readOnly={confirmed} onChange={e => setPercent(e.target.value)} placeholder={'本期还可赠送 ' + limit + '%'} />
        </label>}
        <div className="ink-preview">
          <div>当前可用<strong>{available(allowance)}</strong></div>
          <ArrowRight size={18} aria-hidden />
          <div>调整后可用<strong>{after}</strong></div>
        </div>
        <p className="admin-ink-caption">{mode === 'reset' ? '基础额度恢复至 100%，保留已有赠送额度。' :
          '每期累计最多赠送 100%，优先消耗赠送额度。'}
          {allowance.bonusExpiresAt ? '赠送额度于 ' + time(allowance.bonusExpiresAt) + '（北京）到期。'
            : mode === 'add' ? '首次赠送后 24 小时到期。' : ''}</p>
        <label>调整理由<textarea required maxLength={500} rows={3} readOnly={confirmed} value={reason}
          onChange={e => setReason(e.target.value)} /></label>
        {stale && <p role="alert">用户或额度已变化，请重新核对。</p>}
        <div className="justify-end gap-2">
          <Button disabled={busy} onClick={() => confirmed ? setConfirmed(false) : close()}>{confirmed ? '返回修改' : '取消'}</Button>
          {stale ? <Button onClick={() => { close(); refresh() }}>刷新额度</Button> :
            <Button type="submit" variant="primary" disabled={busy || !valid || !reason.trim() || allowance.pending}>
              {busy ? '提交中…' : confirmed ? '确认' + titles[mode] : '核对调整'}
            </Button>}
        </div>
      </form>}
    </section>
  </div>, document.body)
}
