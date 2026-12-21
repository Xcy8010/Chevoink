import type { AgentWaitReason } from '../agent-stream-event-source'

const waitingLabels = {
  model: '当前模型太受欢迎了，正在排队中',
  server: '服务器当前负载较高，正在排队中',
} satisfies Record<AgentWaitReason, string>

export function AgentWaitNotice({ reason }: { reason: AgentWaitReason }) {
  return <p role="status" data-agent-wait={reason} className="agent-opening-thinking text-sm font-medium leading-7">
    <span className="agent-processing-shimmer">{waitingLabels[reason]}</span>
    <span className="agent-wait-detail text-[var(--text-secondary)]"><span aria-hidden>·</span>您可能需要等待一些时间</span>
  </p>
}

export function AuthorThinking() {
  return <p role="status" className="agent-opening-thinking agent-processing-shimmer w-fit text-sm font-medium leading-7">正在思考</p>
}
