/// <reference lib="webworker" />

import {
  driveDeviceRun, waitForDeviceWork, type DeviceEffectRequest, type DeviceExecutionPort, type DeviceRunGrant,
} from './device-execution-driver'

const scope = self as unknown as DedicatedWorkerGlobalScope

type Start = { type: 'start'; base: string; headers: Record<string, string> }
type WorkerMessage = Start | { type: 'tick' }
let wakeDiscovery: (() => void) | undefined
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
    advance: (grant, effect, signal) => send(grant, 'advance', signal, { ...effect, streamReceipt: true }),
    readChapter: ({ runId, claimId, epoch }, operationId, signal) => request('/' + encodeURIComponent(runId) + '/lease',
      signal, { claimId, epoch, action: 'read-chapter', operationId }),
    readModelWork: ({ runId, claimId, epoch }, cursor, signal) => request('/' + encodeURIComponent(runId) + '/lease',
      signal, { claimId, epoch, action: 'read-model-work', cursor }),
    renew: async (grant, signal) => { await send(grant, 'renew', signal) },
    release: async grant => { await send(grant, 'release') },
  }

  while (!shutdown.signal.aborted) {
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
    const wake = new AbortController()
    wakeDiscovery = () => {
      if (performance.now() - started >= 3_000) wake.abort()
    }
    await waitForDeviceWork(3_000, AbortSignal.any([shutdown.signal, wake.signal])).catch(() => {})
    wakeDiscovery = undefined
  }
}

let started = false
scope.addEventListener('message', ({ data }: MessageEvent<WorkerMessage>) => {
  if (data.type === 'tick') {
    wakeDiscovery?.()
  } else if (!started) {
    started = true
    void run(data)
  }
})
