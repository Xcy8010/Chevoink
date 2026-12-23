import { useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import { projectAgentToolSummary } from '../../../../../shared/agent-author-view'
import { interruptionMessage, isCustomModelInterruption, pauseExplanation } from '../../../../../shared/agent-interruption'
import './agent-interruption-notice.css'

export function isRoutineResumeNotice(code: string | null, message: string) {
  const shownMessage = interruptionMessage(code, message)
  const reason = code?.toLowerCase() ?? ''
  const genericResume = ['', 'run_paused', 'needs_input'].includes(reason)
    && shownMessage === pauseExplanation('needs_input')
  return genericResume || ['save_conflict', 'server_timeout'].includes(reason)
    || ((!code || code === 'run_paused') && /^(保存进度时发生冲突|服务器处理任务超时)/u.test(message))
}

export function AgentInterruptionNotice({ code, message, at, runId, retry }: {
  code: string | null; message: string; at: string | null; identity: string; runId?: string | null
  retry?: () => Promise<void>
}) {
  const failedAt = Date.parse(at ?? '') || 0
  const submitting = useRef(false)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const canRetry = Boolean(retry)
  const routineResume = canRetry && isRoutineResumeNotice(code, message)
  const shownMessage = routineResume ? message.trim() : interruptionMessage(code, message)
  const correctingModel = isCustomModelInterruption(code)
  const reason = code?.toLowerCase() ?? ''
  const onRetry = async () => {
    if (!retry || submitting.current) return
    submitting.current = true
    setPending(true)
    try { await retry() } finally {
      submitting.current = false
      setPending(false)
    }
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

  // A persisted interruption can still have useful explanatory text. Routine
  // continuation belongs in the composer, not a standalone retry-only strip.
  if (!shownMessage.trim()) return null
  return <><div role="status"
    className="agent-reading-column agent-mobile-status-box flex items-center gap-2.5 rounded-[14px] border border-[var(--border-subtle)] px-4 py-2.5 text-[13px] leading-5 text-[var(--text-primary)]">
    <span className="agent-interruption-copy flex min-w-0 flex-1 items-center gap-2.5">
      <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className="agent-interruption-text min-w-0 break-words">{shownMessage}</span>
    </span>
    <div className="flex shrink-0 items-center gap-1">
      <button type="button" onClick={openFeedback}
        className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]">反馈</button>
      {canRetry && !routineResume && <button type="button" disabled={pending} onClick={() => void onRetry()}
        className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] disabled:text-[var(--text-tertiary)]">
        {reason === 'model_receipt_pending' ? (pending ? '正在核对' : '核对并继续')
          : correctingModel ? (pending ? '正在继续' : '继续') : pending ? '正在重试' : '重试'}
      </button>}
    </div>
  </div>
  {feedback !== null && <FeedbackDialog open kind="bug" source="studio-agent-interruption"
    initialContent={feedback} captureOnOpen={false} onClose={() => setFeedback(null)} />}
  </>
}
