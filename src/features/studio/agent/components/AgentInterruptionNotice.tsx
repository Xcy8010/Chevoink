import { useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import { projectAgentToolSummary } from '../../../../../shared/agent-author-view'
import { interruptionMessage, isCustomModelInterruption, pauseExplanation } from '../../../../../shared/agent-interruption'
import './agent-interruption-notice.css'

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

export function AgentInterruptionNotice({ code, message, at, identity, runId, retry }: {
  code: string | null; message: string; at: string | null; identity: string; runId?: string | null
  retry?: () => Promise<void>
}) {
  const key = 'chevoink:agent:retry:' + identity
  const [clock, setClock] = useState(() => ({ now: Date.now() }))
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const shownMessage = interruptionMessage(code, message)
  const failedAt = Date.parse(at ?? '') || 0
  // A pending receipt can be checked immediately. Throttle subsequent clicks as usual.
  const retryFrom = code?.toLowerCase() === 'model_receipt_pending' ? 0 : failedAt
  const canRetry = Boolean(retry)
  const correctingModel = isCustomModelInterruption(code)
  const reason = code?.toLowerCase() ?? ''
  const genericResume = canRetry && ['', 'run_paused', 'needs_input'].includes(reason)
    && shownMessage === pauseExplanation('needs_input')
  const progressPause = genericResume || ['save_conflict', 'server_timeout'].includes(reason)
    || ((!code || code === 'run_paused') && /^(保存进度时发生冲突|服务器处理任务超时)/u.test(message))
  const availableAt = correctingModel || progressPause ? 0 : retryAvailableAt(retryFrom, readRetry(key))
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
    if (!retry || pending) return
    if (!correctingModel && !progressPause) {
      if (now < retryAvailableAt(retryFrom, current)) return
      const next = { attempts: Math.min(20, current.attempts + 1), lastClick: now }
      recent.set(key, next)
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep the in-memory deadline. */ }
    }
    setClock({ now })
    setPending(true)
    try { await retry() } finally { setPending(false) }
  }
  const openFeedback = () => {
    // Use the author-facing diagnostic instead of attaching raw provider responses or task contents.
    const summary = projectAgentToolSummary(shownMessage, 'failed')
      .replace(/https?:\/\/[^\s<>]+/gi, '[链接已省略]')
      .replace(/\bBearer\s+\S+/gi, '[授权信息已省略]')
      .replace(/\b(?:api[_ -]?key|access[_ -]?token|secret|password)\s*[:=]\s*\S+/gi, '[凭据已省略]')
      .slice(0, 600)
    setFeedback([
      '问题：' + summary,
      code && /^[a-z][a-z0-9_]{0,79}$/i.test(code) ? '错误代码：' + code : '',
      failedAt ? '发生时间：' + new Date(failedAt).toISOString() : '',
      runId ? '运行 ID：' + runId : '',
    ].filter(Boolean).join('\n'))
  }

  // Existing paused runs still need the real resume action. The task timeline
  // already shows their status. A fresh prompt remains an independent action.
  if (progressPause) return canRetry ? <button type="button" disabled={pending} onClick={() => void onRetry()}
    className="self-start rounded-lg px-3 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] disabled:text-[var(--text-tertiary)]">
    {pending ? '正在重试' : '重试'}
  </button> : null
  return <><div role="status"
    className="agent-reading-column agent-mobile-status-box flex items-center gap-2.5 rounded-[14px] border border-[var(--border-subtle)] px-4 py-2.5 text-[13px] leading-5 text-[var(--text-primary)]">
    <span className="agent-interruption-copy flex min-w-0 flex-1 items-center gap-2.5">
      <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className="agent-interruption-text min-w-0 break-words">{shownMessage}</span>
    </span>
    <div className="flex shrink-0 items-center gap-1">
      <button type="button" onClick={openFeedback}
        className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]">反馈</button>
      {canRetry && <button type="button" disabled={pending || remaining > 0} onClick={() => void onRetry()}
        className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] disabled:text-[var(--text-tertiary)]">
        {correctingModel ? (pending ? '正在继续' : '继续') : pending ? '正在重试' : remaining ? `重试（${remaining}秒）` : '重试'}
      </button>}
    </div>
  </div>
  {feedback !== null && <FeedbackDialog open kind="bug" source="studio-agent-interruption"
    initialContent={feedback} captureOnOpen={false} onClose={() => setFeedback(null)} />}
  </>
}
