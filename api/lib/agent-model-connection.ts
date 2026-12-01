import { AsyncLocalStorage } from 'node:async_hooks'
import { channel } from 'node:diagnostics_channel'
import { setTimeout as delay } from 'node:timers/promises'
import { LocalModelTransportError } from './local-model-broker.js'
import { DataAccessError } from './prisma.js'
import { AGENT_RECONNECT_INTERVAL_MS, AGENT_RECONNECT_LIMIT } from '../../shared/agent-reconnect.js'

type Dial = { requests: number; headersSent: boolean; failedToConnect: boolean }
const activeDial = new AsyncLocalStorage<Dial>()
const requests = new WeakMap<object, Dial>()
const connectionErrors = new Set(['ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH'])

// Follow the actual HTTP request, including after it leaves the caller's async
// context to wait in a pool. A redirect can already have delivered the POST.
channel('undici:request:create').subscribe(value => {
  const dial = activeDial.getStore()
  if (!dial) return
  const { request } = value as { request: object }
  dial.requests++
  requests.set(request, dial)
})
channel('undici:client:sendHeaders').subscribe(value => {
  const dial = requests.get((value as { request: object }).request)
  if (dial) dial.headersSent = true
})
channel('undici:request:error').subscribe(value => {
  const { request, error } = value as { request: object; error: { code?: string } }
  const dial = requests.get(request)
  if (dial && error.code && connectionErrors.has(error.code)) dial.failedToConnect = true
})

/** Only repeat an original connection attempt whose request never left here. */
export async function withAgentModelConnection<T>(operation: () => Promise<T>, signal: AbortSignal, beforeRetry?: () => Promise<void>, onUndelivered?: () => void): Promise<T> {
  for (let retries = 0; ; retries++) {
    signal.throwIfAborted()
    const dial: Dial = { requests: 0, headersSent: false, failedToConnect: false }
    try {
      return await activeDial.run(dial, operation)
    } catch (error) {
      const unsent = error instanceof LocalModelTransportError
        ? !error.dispatched && error.temporary
        : dial.requests === 1 && !dial.headersSent && dial.failedToConnect
      if (!unsent) throw error
      onUndelivered?.()
      if (retries >= AGENT_RECONNECT_LIMIT) throw new DataAccessError(503, 'AGENT_CONNECTION_RETRIES_EXHAUSTED', '已重连 5 次，仍然连不上模型。任务已停止，已保存的内容会保留。')
      try { await delay(AGENT_RECONNECT_INTERVAL_MS, undefined, { signal }) }
      catch (waitError) { signal.throwIfAborted(); throw waitError }
      signal.throwIfAborted()
      await beforeRetry?.()
    }
  }
}
