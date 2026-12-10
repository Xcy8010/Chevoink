import { Wifi } from 'lucide-react'
import { AGENT_RECONNECT_LIMIT } from '../../../../../shared/agent-reconnect.js'
import type { AgentReconnectStatus } from '../useAgentStream'
import './agent-interruption-notice.css'

export function AgentConnectionNotice({ attempt = 1, status = 'retrying' }: { attempt?: number; status?: AgentReconnectStatus }) {
  const detail = status === 'stop_pending' ? '仍连不上，正在等服务器确认停止原任务。'
    : status === 'observer' ? '此设备已停止重连。请在发起任务的设备查看进度。'
    : status === 'changed' ? '原执行已切换，本次停止请求已取消。'
    : '正在重新连接'
  return <p role="status" aria-live="polite" aria-atomic="true" className="agent-reading-column agent-mobile-status flex items-center gap-2 py-2 text-sm text-[var(--text-tertiary)]">
    <Wifi size={16} aria-hidden="true" className="shrink-0" />
    <span>{detail}</span>
    <span aria-hidden="true" className="inline-flex shrink-0 items-center tabular-nums">
      <span key={attempt} className="agent-connection-counter">{attempt > 1 && <span className="agent-connection-counter-old">{attempt - 1}</span>}<span className={attempt > 1 ? "agent-connection-counter-new" : undefined}>{attempt}</span></span>/{AGENT_RECONNECT_LIMIT}
    </span>
    <span className="sr-only">第 {attempt} 次重连，共 {AGENT_RECONNECT_LIMIT} 次。</span>
  </p>
}
