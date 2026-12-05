/// <reference lib="webworker" />

import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'
import { isDeltaEvent, openAgentEventSource, type AgentStreamMessage } from './agent-stream-event-source'

const scope = self as unknown as DedicatedWorkerGlobalScope
let pending: AgentStreamEvent[] = []
let timer: number | undefined
const frameInterval = 16
let lastDeltaBatch = -Infinity

function flush() {
  scope.clearTimeout(timer)
  timer = undefined
  if (pending.length === 0) return
  scope.postMessage({ type: 'events', events: pending } satisfies AgentStreamMessage)
  lastDeltaBatch = performance.now()
  pending = []
}

scope.addEventListener('message', ({ data: url }: MessageEvent<string>) => {
  if (typeof EventSource !== 'function') {
    scope.postMessage({ type: 'unsupported' } satisfies AgentStreamMessage)
    return
  }

  openAgentEventSource(url, message => {
    if (message.type !== 'events') {
      flush()
      scope.postMessage(message)
      return
    }

    const [event] = message.events
    const delta = isDeltaEvent(event)
    pending.push(event)
    if (!delta) {
      flush()
      lastDeltaBatch = -Infinity
      return
    }
    // The first delta after idle is ready now. Only close bursts share a frame.
    const remaining = frameInterval - (performance.now() - lastDeltaBatch)
    if (remaining <= 0 || pending.length >= 32) flush()
    else timer ??= scope.setTimeout(flush, remaining)
  })
}, { once: true })
