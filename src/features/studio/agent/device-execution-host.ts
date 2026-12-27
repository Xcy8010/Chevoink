import {
  createDeviceExecutor, DEVICE_PROTOCOL, DISCOVERY_MS, DISCOVERY_TIMEOUT,
  type DeviceCommand, type DeviceEndpoint, type DeviceReport, type DeviceStart,
} from './device-executor'
import { deviceRuntimeSupported } from './device-runtime-support'
import type { DeviceRunGrant } from './device-execution-driver'
import type { DeviceStopIntent } from './device-execution-client'

export type DeviceHealth = 'starting' | 'ready' | 'recovering' | 'offline' | 'session' | 'unavailable'
type WorkerFault = 'construction' | 'script' | 'message' | 'version' | 'silent' | 'runtime' | 'discovery'
export type DeviceObservation = { mode: 'worker' | 'page'; event: WorkerFault | 'boot' | 'ready' | 'acquired' | 'released' | 'claim' | 'advance' | 'session' | 'network' | 'response' | 'busy' }

type DeviceHostOptions = Pick<DeviceStart, 'base' | 'headers'> & {
  pending: ReadonlySet<string>
  status: (value: DeviceHealth) => void
  observe: (value: DeviceObservation) => void
  makeWorker: () => Worker
}

// Exactly one scheduler per authenticated host. The server remains the sole
// authority across tabs/devices, including claims that never reached this page.
export function createDeviceHost({ base, headers, pending, status, observe, makeWorker }: DeviceHostOptions) {
  const held = new Map<string, DeviceRunGrant>()
  const waiting = new Set<(ok: boolean) => void>()
  let endpoint: DeviceEndpoint | undefined
  let generation = 0
  let credentialVersion = 0
  let disposed = false
  let booted = false
  let health: DeviceHealth = 'starting'
  let mode: DeviceObservation['mode'] = 'worker'
  let timeout: ReturnType<typeof setTimeout> | undefined
  let lastFailure: DeviceObservation['event'] | undefined
  let verifiedAt: number | undefined

  function transition(next: DeviceHealth) {
    health = next
    status(next)
    if (next === 'starting' || next === 'recovering') return
    for (const resolve of waiting) resolve(next === 'ready')
    waiting.clear()
  }
  function log(event: DeviceObservation['event']) {
    if (event !== lastFailure) observe({ mode, event })
    lastFailure = event
  }
  function tearDown(release = true) {
    ++generation
    clearTimeout(timeout)
    endpoint?.terminate()
    endpoint = undefined
    verifiedAt = undefined
    if (release) for (const { runId, ...grant } of held.values()) {
      void fetch(base + '/' + encodeURIComponent(runId) + '/lease', {
        method: 'POST', credentials: 'include', keepalive: true,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...grant, action: 'release' }),
      }).catch(() => { /* A lost release yields by expiry. */ })
    }
    held.clear()
  }
  function initial(): DeviceStart {
    return { type: 'start', protocol: DEVICE_PROTOCOL, credentialVersion, base, headers, pending: [...pending] }
  }
  function runOnPage(reason?: WorkerFault) {
    if (disposed) return
    if (reason) log(reason)
    // A failed scheduler may still have an in-flight response. A replacement
    // must wait for normal expiry or completion, never revoke a live owner.
    tearDown(false)
    if (!deviceRuntimeSupported() || mode === 'page') {
      transition('unavailable')
      return
    }
    mode = 'page'
    transition('recovering')
    const current = generation
    endpoint = createDeviceExecutor(initial(), message => receive(current, message))
  }
  function watch(current: number, ms: number) {
    clearTimeout(timeout)
    timeout = setTimeout(() => {
      if (generation !== current || disposed) return
      if (held.size && ms < 30_000) {
        // A busy/frozen document may deliver the timer before queued renewals.
        // Probe once and allow a full lease for the incumbent to answer.
        send({ type: 'wake' })
        if (generation === current) watch(current, 30_000)
        return
      }
      runOnPage('silent')
    }, ms)
  }
  function receive(current: number, message: DeviceReport) {
    if (disposed || generation !== current) return
    // A response from an earlier login can already be queued in the port.
    // Continue tracking its lease, but it cannot attest to the new credentials.
    if ((message?.type === 'discovery' || message?.type === 'rejected') && message.credentialVersion !== credentialVersion) return
    if (message?.type === 'boot') {
      if (message.protocol !== DEVICE_PROTOCOL) return runOnPage('version')
      log('boot')
      watch(current, DISCOVERY_TIMEOUT + DISCOVERY_MS)
    } else if (message?.type === 'renewed') {
      if (mode === 'worker' && held.size) watch(current, 30_000)
    } else if (message?.type === 'grant') {
      const grant = message.grant
      if (message.active) held.set(grant.runId, grant)
      else if (held.get(grant.runId)?.claimId === grant.claimId) held.delete(grant.runId)
      log(message.active ? 'acquired' : 'released')
    } else if (message?.type === 'rejected') {
      log(message.reason === 'unavailable' ? message.stage : message.reason)
      if (message.reason === 'session') transition('session')
    } else if (message?.type === 'discovery') {
      if (message.failure) {
        log(message.failure)
        if (mode === 'worker' && !held.size && navigator.onLine !== false) return runOnPage('discovery')
        if (mode === 'worker') watch(current, 30_000 + DISCOVERY_TIMEOUT + DISCOVERY_MS)
        transition(message.failure === 'session' ? 'session' : 'offline')
      } else {
        if (health !== 'ready') log('ready')
        verifiedAt = performance.now()
        if (mode === 'worker') watch(current, DISCOVERY_TIMEOUT + 2 * DISCOVERY_MS)
        transition('ready')
      }
    } else runOnPage('runtime')
  }
  function connect() {
    transition('starting')
    if (typeof Worker !== 'function') return runOnPage()
    const current = generation
    const fail = (reason: WorkerFault) => { if (current === generation) runOnPage(reason) }
    try {
      const worker = makeWorker()
      endpoint = worker
      worker.onmessage = ({ data }: MessageEvent<DeviceReport>) => {
        if (disposed || generation !== current) return
        if (booted) return receive(current, data)
        if (data?.type !== 'boot' || data.protocol !== DEVICE_PROTOCOL) return fail('version')
        booted = true
        receive(current, data)
        try { worker.postMessage(initial()) } catch { fail('message') }
      }
      worker.onerror = event => { event.preventDefault(); fail('script') }
      worker.onmessageerror = () => fail('message')
      watch(current, DISCOVERY_MS)
    } catch { fail('construction') }
  }
  function send(message: DeviceCommand) {
    // start() delivers the latest credentials and pending stop set after
    // the module identifies itself. Never post secrets to an old chunk.
    if (!endpoint || disposed || (mode === 'worker' && !booted)) return
    try { endpoint.postMessage(message) } catch { runOnPage('message') }
  }
  connect()
  return {
    ready() {
      if (!endpoint || disposed) return Promise.resolve(false)
      if (health === 'ready' && verifiedAt !== undefined && performance.now() - verifiedAt < DISCOVERY_TIMEOUT + DISCOVERY_MS) {
        return Promise.resolve(true)
      }
      const pending = new Promise<boolean>(resolve => waiting.add(resolve))
      if (health !== 'starting' && health !== 'recovering') {
        transition('recovering')
        send({ type: 'wake' })
      }
      return pending
    },
    authenticate(next: Record<string, string>) {
      if (disposed || !endpoint) return
      headers = next
      ++credentialVersion
      verifiedAt = undefined
      transition('recovering')
      send({ type: 'credentials', headers, credentialVersion })
    },
    wake(urgent = true) { send({ type: urgent ? 'wake' : 'tick' }) },
    intent(value: DeviceStopIntent) { send({ type: 'stop-intent', ...value }) },
    close() {
      disposed = true
      tearDown()
      for (const resolve of waiting) resolve(false)
      waiting.clear()
    },
  }
}
