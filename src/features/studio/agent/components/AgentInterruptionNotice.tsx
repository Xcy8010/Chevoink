import { useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { interruptionMessage } from '../../../../../shared/agent-interruption'

type RetryRecord = { attempts: number; lastClick: number }
const empty: RetryRecord = { attempts: 0, lastClick: 0 }
const recent = new Map<string, RetryRecord>()

function readRetry(key: string): RetryRecord {
  const cached = recent.get(key) ?? empty
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as RetryRecord | null
    if (value && Number.isInteger(value.attempts) && value.attempts >= 0 && Number.isFinite(value.lastClick) && value.lastClick >= cached.lastClick) return value
  } catch { /* An in-memory record also works in private browsing. */ }
  return cached
}

function retryAvailableAt(failedAt: number, record: RetryRecord) {
  return Math.max(failedAt, record.lastClick) + Math.min(20, record.attempts + 1) * 15_000
}

export function AgentInterruptionNotice({ code, message, at, identity, retry }: {
  code: string | null; message: string; at: string | null; identity: string; retry?: () => Promise<void>
}) {
  const key = 'chevoink:agent:retry:' + identity
  const [clock, setClock] = useState(() => ({ now: Date.now() }))
  const [pending, setPending] = useState(false)
  const failedAt = Date.parse(at ?? '') || 0
  const canRetry = Boolean(retry)
  const availableAt = retryAvailableAt(failedAt, readRetry(key))
  const remaining = Math.max(0, Math.ceil((availableAt - clock.now) / 1000))
  useEffect(() => {
    if (!canRetry || availableAt <= Date.now()) { setClock({ now: Date.now() }); return }
    const timer = window.setInterval(() => {
      const now = Date.now()
      setClock({ now })
      if (now >= availableAt) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [availableAt, canRetry])
  useEffect(() => {
    const refresh = (event: StorageEvent) => { if (event.key === key) setClock({ now: Date.now() }) }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [key])
  const onRetry = async () => {
    const current = readRetry(key), now = Date.now()
    if (!retry || pending || now < retryAvailableAt(failedAt, current)) return
    const next = { attempts: Math.min(20, current.attempts + 1), lastClick: now }
    recent.set(key, next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep the in-memory deadline. */ }
    setClock({ now })
    setPending(true)
    try { await retry() } finally { setPending(false) }
  }
  return <div role="status" className="agent-reading-column flex items-center gap-2.5 rounded-[14px] border border-[var(--border-subtle)] px-4 py-2.5 text-[13px] leading-5 text-[var(--text-primary)]">
    <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
    <span className="min-w-0 flex-1 break-words">{interruptionMessage(code, message)}</span>
    {retry && <button type="button" disabled={pending || remaining > 0} onClick={() => void onRetry()}
      className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] disabled:text-[var(--text-tertiary)]">
      {pending ? '正在重试' : remaining ? `重试（${remaining}秒）` : '重试'}
    </button>}
  </div>
}
