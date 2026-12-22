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
  | { type: 'chapter.preview'; event: Extract<AgentStreamEvent, { type: 'tool.delta' }> }
  | { type: 'agent_wait'; runId: string; reason: AgentWaitReason | null }
  | { type: 'connected' | 'disconnected' | 'unsupported' | 'stalled' }
  | { type: 'events'; events: AgentStreamEvent[] }
  | { type: 'history'; runId: string; events: AgentStreamEvent[] }

export function isDeltaEvent(event: AgentStreamEvent): boolean {
  return event.type === 'text.delta' || event.type === 'reasoning.delta' || event.type === 'tool.delta'
}

export function openAgentEventSource(url: string, announce: (message: AgentStreamMessage) => void): { close(): void } {
  const source = new EventSource(url, { withCredentials: true })
  source.onopen = () => announce({ type: 'connected' })
  source.onerror = (error) => {
    // A named SSE error is a business event. Native EventSource errors have no data.
    if (error && 'data' in error) return
    announce({ type: 'disconnected' })
  }

  // A proxy can keep a dead upstream open. Only arm this timer on streams
  // that actually advertise the 20s pulse. Older servers send comments.
  let pulse: ReturnType<typeof setTimeout> | undefined
  source.addEventListener('agent_ping', () => {
    clearTimeout(pulse)
    pulse = setTimeout(() => announce({ type: 'stalled' }), 65_000)
  })

  let pending: AgentStreamEvent[] = []
  let previous: { runId: string; messageId: string; callId: string; key: string; content: string } | undefined
  source.addEventListener('chapter.preview', raw => {
    let frame: { runId: string; messageId: string; callId: string; draft: import('../../../../shared/contracts/agent-events').AgentToolDraft; offset: number; restored: boolean; preface?: string }
    try { frame = JSON.parse((raw as MessageEvent<string>).data) } catch { return }
    if (!frame || typeof frame.runId !== 'string' || typeof frame.callId !== 'string' || typeof frame.messageId !== 'string'
      || frame.draft?.kind !== 'chapter' || typeof frame.draft.content !== 'string') return
    const { runId, messageId, callId, offset, draft } = frame
    const key = JSON.stringify([runId, messageId, callId, draft.toolName, draft.targetId])
    if (offset !== 0 && (previous?.key !== key || previous.content.length !== offset)) return
    const content = (offset ? previous?.content ?? '' : '') + draft.content
    previous = { runId, messageId, callId, key, content }
    announce({ type: 'chapter.preview', event: { type: 'tool.delta', seq: 0, ts: '', runId, messageId, callId,
      ...(!offset && typeof frame.preface === 'string' && frame.preface ? { preface: frame.preface } : {}),
      previewOnly: frame.restored ? 'restored' : 'live', argsChars: content.length, draft: { ...draft, content } } })
  })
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
    if (previous?.runId === event.runId && (event.type === 'run.finished' || event.type === 'run.paused'
      || (event.type === 'tool.result' || event.type === 'tool.deferred')
        && !('subagentCallId' in event && event.subagentCallId)
        && previous.messageId === event.messageId && previous.callId === event.callId)) previous = undefined
    announce({ type: 'events', events: [event] })
  }
  for (const type of Object.keys(eventTypes)) source.addEventListener(type, receive)
  return { close() { clearTimeout(pulse); source.close() } }
}
