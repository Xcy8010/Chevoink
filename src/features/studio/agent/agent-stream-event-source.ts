import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'

const eventTypes = {
  'goal.snapshot': true,
  'run.started': true,
  'run.configuration': true,
  'skill.route': true,
  'message.start': true,
  'execution.progress': true,
  'activity.title': true,
  'context.compaction': true,
  'context.usage': true,
  'review.reconciled': true,
  'text.delta': true,
  'text.final': true,
  'reasoning.delta': true,
  'tool.call': true,
  'subagent.progress': true,
  'tool.delta': true,
  'tool.preparation.end': true,
  'tool.deferred': true,
  'tool.result': true,
  'permission.ask': true,
  'permission.resolved': true,
  'step.finish': true,
  'run.paused': true,
  'run.question_wait': true,
  'run.finished': true,
  'task.spawned': true,
  error: true,
} satisfies Record<AgentStreamEvent['type'], true>

export type AgentWaitReason = 'model' | 'server'
export type AgentStreamMessage =
  | { type: 'agent_wait'; runId: string; reason: AgentWaitReason | null }
  | { type: 'connected' | 'disconnected' | 'unsupported' }
  | { type: 'events'; events: AgentStreamEvent[] }
  | { type: 'history'; runId: string; events: AgentStreamEvent[] }

export function isDeltaEvent(event: AgentStreamEvent): boolean {
  return event.type === 'text.delta' || event.type === 'reasoning.delta' || event.type === 'tool.delta'
}

export function openAgentEventSource(url: string, announce: (message: AgentStreamMessage) => void): EventSource {
  const source = new EventSource(url, { withCredentials: true })
  source.onopen = () => announce({ type: 'connected' })
  source.onerror = (error) => {
    // A named SSE error is a business event. Native EventSource errors have no data.
    if (error && 'data' in error) return
    announce({ type: 'disconnected' })
  }

  let pending: AgentStreamEvent[] = []
  // This is current transport state, not a message or a replay cursor.
  source.addEventListener('agent_wait', raw => {
    let snapshot: unknown
    try { snapshot = JSON.parse((raw as MessageEvent<string>).data) } catch { return }
    if (!snapshot || typeof snapshot !== 'object' || !('runId' in snapshot) || !('reason' in snapshot)) return
    const { runId, reason } = snapshot
    if (typeof runId === 'string' && (reason === null || reason === 'model' || reason === 'server')) announce({ type: 'agent_wait', runId, reason })
  })
  source.addEventListener('stream.sync', raw => {
    let page: { runId: string; events: AgentStreamEvent[]; done: boolean }
    try {
      page = JSON.parse((raw as MessageEvent<string>).data)
    } catch {
      return announce({ type: 'disconnected' })
    }
    if (!Array.isArray(page?.events) || typeof page.done !== 'boolean' || typeof page.runId !== 'string') {
      return announce({ type: 'disconnected' })
    }
    pending.push(...page.events)
    if (!page.done) return
    const events = pending
    pending = []
    announce({ type: 'history', runId: page.runId, events })
  })
  const receive = (raw: MessageEvent<string>) => {
    if (!raw.data) return
    let event: AgentStreamEvent
    try {
      event = JSON.parse(raw.data) as AgentStreamEvent
    } catch {
      return
    }
    if (!event || event.type !== raw.type) return
    announce({ type: 'events', events: [event] })
  }
  for (const type of Object.keys(eventTypes)) source.addEventListener(type, receive)
  return source
}
