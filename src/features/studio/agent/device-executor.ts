import {
  driveDeviceRun, type DeviceEffectRequest, type DeviceExecutionPort, type DeviceRunGrant,
} from './device-execution-driver'

import type { DeviceStopIntent } from './device-execution-client'
import { checkDeviceAbort, deviceRequestId, withDeviceDeadline } from './device-runtime-support'

export const DEVICE_PROTOCOL = 3
export const DISCOVERY_MS = 3_000
export const DISCOVERY_TIMEOUT = 10_000
export type DeviceStart = {
  type: 'start'; protocol: number; credentialVersion: number; base: string; headers: Record<string, string>; pending: string[]
}
export type DeviceCommand = { type: 'wake' | 'tick' } | { type: 'credentials'; credentialVersion: number; headers: Record<string, string> } | ({ type: 'stop-intent' } & DeviceStopIntent)
export type DiscoveryFailure = 'session' | 'network' | 'response'
export type DeviceReport =
  | { type: 'boot'; protocol: number }
  | { type: 'discovery'; credentialVersion: number; failure?: DiscoveryFailure }
  | { type: 'grant'; grant: DeviceRunGrant; active: boolean }
  | { type: 'renewed' }
  | { type: 'fault' }
  | { type: 'rejected'; credentialVersion: number; stage: 'claim' | 'advance'; reason: 'busy' | 'session' | 'unavailable' }
export type DeviceEndpoint = { postMessage(message: DeviceCommand): void; terminate(): void }

type Receipt<T> = { success: true; data: T } | { success: false; error?: { code?: string } }
class DeviceRequestError extends Error {
  constructor(readonly category: DiscoveryFailure, code?: string) { super(code) }
}

export async function readDeviceReceipt<T>(url: string, headers: Record<string, string>, signal: AbortSignal, body?: unknown): Promise<T> {
  checkDeviceAbort(signal)
  const response = await fetch(url, {
    ...(body === undefined ? { cache: 'no-store' } : { method: 'POST', body: JSON.stringify(body) }),
    credentials: 'include', headers: { ...headers, 'Content-Type': 'application/json' }, signal,
  })
  if (response.status === 401 || response.status === 403) throw new DeviceRequestError('session')
  const reply = await response.json() as Receipt<T>
  checkDeviceAbort(signal)
  if (!reply || !response.ok || reply.success !== true) {
    throw new DeviceRequestError('response', reply && !reply.success ? reply.error?.code : undefined)
  }
  return reply.data
}

// Both hosts use the same discovery, lease, cursor and effect protocol. A fresh
// claim never replays a client-side effect or reuses the previous owner's ID.
export function createDeviceExecutor({ base, headers, pending, credentialVersion }: DeviceStart, report: (event: DeviceReport) => void): DeviceEndpoint {
  const shutdown = new AbortController()
  const active = new Set<string>()
  const stops = new Map<string, { result: Promise<boolean>; resolve: (stopped: boolean) => void }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let busy = false
  let requested = false
  let lastDiscovery = -Infinity
  let delay = DISCOVERY_MS

  function intent({ runId, state }: DeviceStopIntent) {
    if (state === 'pending') {
      if (stops.has(runId)) return
      let resolve!: (stopped: boolean) => void
      const result = new Promise<boolean>(settle => { resolve = settle })
      stops.set(runId, { result, resolve })
      return
    }
    stops.get(runId)?.resolve(state === 'stopped')
    stops.delete(runId)
  }
  for (const runId of pending) intent({ runId, state: 'pending' })

  async function waitForStopDecision(runId: string, signal: AbortSignal) {
    checkDeviceAbort(signal)
    const stop = stops.get(runId)
    if (!stop) return
    let abort!: () => void
    const aborted = new Promise<boolean>(resolve => { abort = () => resolve(true) })
    signal.addEventListener('abort', abort, { once: true })
    try {
      if (await Promise.race([stop.result, aborted])) throw new DOMException('Device run stopped', 'AbortError')
    } finally { signal.removeEventListener('abort', abort) }
  }

  function request<T>(path: string, signal: AbortSignal, body?: unknown, timeoutMs: number | null = DISCOVERY_TIMEOUT) {
    const read = (current: AbortSignal) => readDeviceReceipt<T>(base + path, headers, current, body)
    // Advance streams receipts for the entire effect. Lease renewal owns cancellation.
    return withDeviceDeadline(signal, timeoutMs, read)
  }

  function send<T>(grant: DeviceRunGrant, action: string, signal: AbortSignal, effect?: DeviceEffectRequest & { streamReceipt?: true }) {
    const { runId, ...credentials } = grant
    return request<T>('/' + encodeURIComponent(runId) + '/lease', signal, { ...credentials, action, ...effect }, effect ? null : 10_000)
  }

  const port: DeviceExecutionPort = {
    claim: (runId, claimId, signal) => request('/' + encodeURIComponent(runId) + '/claim', signal, { claimId }, 120_000),
    advance: async (grant, effect, signal) => {
      await waitForStopDecision(grant.runId, signal)
      checkDeviceAbort(signal)
      return send(grant, 'advance', signal, { ...effect, streamReceipt: true })
    },
    readChapter: ({ runId, claimId, epoch }, operationId, signal) => request('/' + encodeURIComponent(runId) + '/lease',
      signal, { claimId, epoch, action: 'read-chapter', operationId }),
    readModelWork: ({ runId, claimId, epoch }, cursor, signal) => request('/' + encodeURIComponent(runId) + '/lease',
      signal, { claimId, epoch, action: 'read-model-work', cursor }),
    renew: async (grant, signal) => {
      await send(grant, 'renew', signal)
      if (!shutdown.signal.aborted) report({ type: 'renewed' })
    },
    release: async grant => {
      if (!shutdown.signal.aborted) await send(grant, 'release', shutdown.signal)
    },
  }

  function claim(runId: string) {
    if (active.has(runId) || stops.has(runId)) return
    const claimId = deviceRequestId()
    const startedWith = credentialVersion
    let acquired = false
    active.add(runId)
    void driveDeviceRun(port, runId, claimId, shutdown.signal, (grant, held) => {
      if (held) acquired = true
      if (!shutdown.signal.aborted) report({ type: 'grant', grant, active: held })
    }).catch(error => {
      if (shutdown.signal.aborted || error?.name === 'AbortError') return
      report({ type: 'rejected', credentialVersion: startedWith, stage: acquired ? 'advance' : 'claim',
        reason: error instanceof DeviceRequestError && error.category === 'session' ? 'session'
          : error?.message === 'RUNTIME_LEASE_BUSY' ? 'busy' : 'unavailable' })
    }).finally(() => active.delete(runId))
  }

  async function discover() {
    clearTimeout(timer)
    if (shutdown.signal.aborted) return
    if (busy) { requested = true; return }
    busy = true
    lastDiscovery = performance.now()
    const session = credentialVersion
    let runs: string[] = []
    try {
      const data = await request<{ runs: string[] }>('', shutdown.signal)
      if (!Array.isArray(data?.runs) || !data.runs.every(id => typeof id === 'string' && id)) throw new DeviceRequestError('response')
      if (session === credentialVersion) {
        runs = data.runs
        delay = DISCOVERY_MS
        report({ type: 'discovery', credentialVersion })
      }
    } catch (error) {
      if (shutdown.signal.aborted) return
      if (session === credentialVersion) {
        const failure = error instanceof DeviceRequestError ? error.category : 'network'
        report({ type: 'discovery', credentialVersion, failure })
        // Cap passive retries at the existing lease lifetime. A reconnect or
        // accepted submission wakes this timer without starting a parallel GET.
        delay = Math.min(30_000, delay * 2)
      }
    } finally { busy = false }
    for (const id of runs) {
      if (shutdown.signal.aborted) return
      claim(id)
    }
    if (!shutdown.signal.aborted) {
      timer = setTimeout(wake, requested ? 0 : delay)
      requested = false
    }
  }
  function wake() {
    void discover().catch(() => { if (!shutdown.signal.aborted) report({ type: 'fault' }) })
  }
  wake()
  return {
    postMessage(message) {
      if (shutdown.signal.aborted) return
      if (message.type === 'credentials') {
        headers = message.headers
        credentialVersion = message.credentialVersion
        wake()
      } else if (message.type === 'stop-intent') {
        intent(message)
        if (message.state === 'released') wake()
      } else if (message.type === 'wake' || !busy && performance.now() - lastDiscovery >= delay) wake()
    },
    terminate() {
      clearTimeout(timer)
      shutdown.abort()
      stops.clear()
    },
  }
}
