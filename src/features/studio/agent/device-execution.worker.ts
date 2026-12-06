/// <reference lib="webworker" />

import {
  driveDeviceRun, waitForDeviceWork, type DeviceEffectRequest, type DeviceExecutionPort, type DeviceRunGrant,
} from './device-execution-driver'

import type { DeviceStopIntent } from './device-execution-client'

const scope = self as unknown as DedicatedWorkerGlobalScope

type Start = { type: 'start'; base: string; headers: Record<string, string> }
type WorkerMessage = Start | { type: 'tick' | 'wake' } | ({ type: 'stop-intent' } & DeviceStopIntent)
let wakeDiscovery: ((urgent: boolean) => void) | undefined
let discoveryRequested = false
const stopIntents = new Map<string, { result: Promise<boolean>; resolve: (stopped: boolean) => void }>()

async function waitForStopDecision(runId: string, signal: AbortSignal) {
  const intent = stopIntents.get(runId)
  if (!intent) return
  signal.throwIfAborted()
  let onAbort!: () => void
  const aborted = new Promise<boolean>(resolve => { onAbort = () => resolve(true) })
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (await Promise.race([intent.result, aborted])) throw new DOMException('Device run stopped', 'AbortError')
  } finally { signal.removeEventListener('abort', onAbort) }
}
type RequestEnvelope<T> = { success: true; data: T } | { success: false; error: { code: string } }

async function run({ base, headers }: Start) {
  const shutdown = new AbortController()
  const active = new Map<string, Promise<unknown>>()

  async function request<T>(path: string, signal?: AbortSignal, body?: unknown, timeoutMs: number | null = 10_000): Promise<T> {
    const deadline = timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs)
    const response = await fetch(base + path, {
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      credentials: 'include',
      headers: { ...headers, 'Content-Type': 'application/json' },
      signal: signal && deadline ? AbortSignal.any([signal, deadline]) : signal ?? deadline,
    })
    const envelope = await response.json() as RequestEnvelope<T>
    if (!envelope.success) throw new Error(envelope.error.code)
    if (!response.ok) throw new Error('DEVICE_EXECUTION_UNAVAILABLE')
    return envelope.data
  }

  function send<T>(grant: DeviceRunGrant, action: string, signal?: AbortSignal, effect?: DeviceEffectRequest & { streamReceipt?: true }) {
    const { runId, ...credentials } = grant
    return request<T>('/' + encodeURIComponent(runId) + '/lease', signal, { ...credentials, action, ...effect }, effect ? null : 10_000)
  }

  const port: DeviceExecutionPort = {
    claim: (runId, claimId, signal) => request('/' + encodeURIComponent(runId) + '/claim', signal, { claimId }, 120_000),
    advance: async (grant, effect, signal) => {
      await waitForStopDecision(grant.runId, signal)
      return send(grant, 'advance', signal, { ...effect, streamReceipt: true })
    },
    readChapter: ({ runId, claimId, epoch }, operationId, signal) => request('/' + encodeURIComponent(runId) + '/lease',
      signal, { claimId, epoch, action: 'read-chapter', operationId }),
    readModelWork: ({ runId, claimId, epoch }, cursor, signal) => request('/' + encodeURIComponent(runId) + '/lease',
      signal, { claimId, epoch, action: 'read-model-work', cursor }),
    renew: async (grant, signal) => { await send(grant, 'renew', signal) },
    release: async grant => { await send(grant, 'release') },
  }

  while (!shutdown.signal.aborted) {
    discoveryRequested = false
    const started = performance.now()
    try {
      const { runs } = await request<{ runs: string[] }>('', shutdown.signal)
      for (const runId of runs) {
        if (active.has(runId)) continue
        const work = driveDeviceRun(port, runId, crypto.randomUUID(), shutdown.signal, (grant, active) => {
          scope.postMessage({ grant, active })
        }).catch(() => { /* The current grant is fenced; discovery resumes from saved facts. */ })
          .finally(() => { active.delete(runId) })
        active.set(runId, work)
      }
    } catch {
      // Offline discovery has no effect on the journal or admitted provider requests.
    }
    if (discoveryRequested) continue
    const wake = new AbortController()
    wakeDiscovery = urgent => {
      if (urgent || performance.now() - started >= 3_000) wake.abort()
    }
    await waitForDeviceWork(3_000, AbortSignal.any([shutdown.signal, wake.signal])).catch(() => {})
    wakeDiscovery = undefined
  }
}

let started = false
scope.addEventListener('message', ({ data }: MessageEvent<WorkerMessage>) => {
  if (data.type === 'stop-intent') {
    if (data.state === 'pending') {
      if (!stopIntents.has(data.runId)) {
        let resolve!: (stopped: boolean) => void
        const result = new Promise<boolean>(settle => { resolve = settle })
        stopIntents.set(data.runId, { result, resolve })
      }
    } else {
      stopIntents.get(data.runId)?.resolve(data.state === 'stopped')
      stopIntents.delete(data.runId)
    }
  } else if (data.type === 'wake') {
    discoveryRequested = true
    wakeDiscovery?.(true)
  } else if (data.type === 'tick') {
    wakeDiscovery?.(false)
  } else if (data.type === 'start' && !started) {
    started = true
    void run(data)
  }
})
