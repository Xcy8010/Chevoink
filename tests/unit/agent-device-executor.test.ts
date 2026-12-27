import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDeviceHost, type DeviceHealth, type DeviceObservation } from '../../src/features/studio/agent/device-execution-host'
import { createDeviceExecutor, DEVICE_PROTOCOL, DISCOVERY_TIMEOUT, type DeviceReport } from '../../src/features/studio/agent/device-executor'
import { deviceRequestId, withDeviceDeadline } from '../../src/features/studio/agent/device-runtime-support'
import { executionWaitLabel } from '../../src/features/studio/agent/execution-wait'

const base = '/api/agent/device-runs'
const initial = { type: 'start' as const, protocol: DEVICE_PROTOCOL, credentialVersion: 0, base, headers: {}, pending: [] }
const receipt = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
const none = () => receipt({ runs: [] })
const grant = { runId: 'original', claimId: 'original-grant', epoch: '2' }
const cursor = { revision: 1, snapshotHash: 'frame', turn: { phase: 'idle', pendingOperationId: null, tailRole: 'other', proposalIds: [], answeredIds: [] } }
const flush = () => vi.advanceTimersByTimeAsync(0)

function runtime(reason = '') {
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker
  const events: DeviceObservation[] = []
  const statuses: DeviceHealth[] = []
  const host = createDeviceHost({ base, headers: {}, pending: new Set(), status: value => statuses.push(value),
    observe: value => events.push(value), makeWorker: () => {
      if (reason === 'construction') throw new TypeError('no Worker')
      return worker
    } })
  const receive = (data: DeviceReport) => worker.onmessage!({ data } as MessageEvent<DeviceReport>)
  const boot = () => receive({ type: 'boot', protocol: DEVICE_PROTOCOL })
  return { host, worker, statuses, events, receive, boot }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', class {})
  vi.stubGlobal('fetch', vi.fn(async () => none()))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each(['missing', 'construction', 'script', 'serialization', 'version', 'silent', 'rejection', 'fault after ready', 'lost heartbeat', 'no discovery'])(
  'replaces a broken worker with one scheduler on %s', async reason => {
    if (reason === 'missing') vi.stubGlobal('Worker', undefined)
    const { host, worker, statuses, events, receive, boot } = runtime(reason)
    if (reason === 'script') worker.onerror!({ preventDefault: vi.fn() } as unknown as ErrorEvent)
    if (reason === 'serialization') worker.onmessageerror!({} as MessageEvent)
    if (reason === 'version') receive({ type: 'boot', protocol: DEVICE_PROTOCOL - 1 })
    if (reason === 'silent') await vi.advanceTimersByTimeAsync(3_000)
    if (['rejection', 'fault after ready', 'lost heartbeat', 'no discovery'].includes(reason)) {
      boot()
      if (reason !== 'no discovery') receive({ type: 'discovery', credentialVersion: 0 })
      if (reason === 'lost heartbeat') await vi.advanceTimersByTimeAsync(16_000)
      else if (reason === 'no discovery') await vi.advanceTimersByTimeAsync(13_000)
      else receive({ type: 'fault' })
    }
    await flush()
    expect(await host.ready()).toBe(true)
    expect(statuses.at(-1)).toBe('ready')
    expect(events.at(-1)).toEqual({ mode: 'page', event: 'ready' })
    expect(fetch).toHaveBeenCalledOnce()
    if (reason !== 'missing' && reason !== 'construction') {
      expect(worker.terminate).toHaveBeenCalledOnce()
      receive({ type: 'grant', grant, active: true })
      receive({ type: 'fault' })
      receive({ type: 'discovery', credentialVersion: 0, failure: 'session' })
      expect(statuses.at(-1)).toBe('ready')
    }
    host.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

it('never sends credentials to an unverified resource and invalidates readiness on token rotation', async () => {
  const { host, worker, receive, boot } = runtime()
  const ready = host.ready()
  host.authenticate({ Authorization: 'temporary-test-token' })
  expect(worker.postMessage).not.toHaveBeenCalled()
  boot()
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ ...initial, credentialVersion: 1, headers: { Authorization: 'temporary-test-token' } })
  receive({ type: 'discovery', credentialVersion: 1 })
  expect(await ready).toBe(true)
  host.authenticate({ Authorization: 'new-test-token' })
  const changed = host.ready()
  // Success for the first token can already be queued in the worker port.
  receive({ type: 'discovery', credentialVersion: 1 })
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }))
  receive({ type: 'discovery', credentialVersion: 2, failure: 'session' })
  await flush()
  expect(await changed).toBe(false)
  host.close()
})

it('does not revoke an active model stream on a discovery silence or automatically release on takeover', async () => {
  const { host, worker, receive, boot } = runtime()
  boot()
  receive({ type: 'discovery', credentialVersion: 0 })
  receive({ type: 'grant', grant, active: true })
  await vi.advanceTimersByTimeAsync(17_000)
  expect(worker.terminate).not.toHaveBeenCalled()
  receive({ type: 'renewed' })
  await vi.advanceTimersByTimeAsync(29_000)
  expect(worker.terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe(base)
  host.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('abandons a non-cancellable advance body on lease loss without accepting its late result', async () => {
  let claims = 0
  let resolve!: (value: unknown) => void
  const actions: string[] = []
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === base) return receipt({ runs: ['id'] })
    if (url === base + '/id/claim') return receipt({ epoch: String(++claims), cursor })
    const { action, epoch } = JSON.parse(String(init?.body))
    actions.push(action + epoch)
    if (action === 'advance' && epoch === '1') {
      const response = receipt({})
      response.json = () => new Promise(done => { resolve = done })
      return response
    }
    if (action === 'renew') throw new Error('lease lost')
    return receipt({ state: 'stopped', cursor })
  })
  const port = createDeviceExecutor(initial, () => {})
  await vi.advanceTimersByTimeAsync(12_500)
  expect(claims).toBe(2)
  resolve({ success: true, data: { state: 'progress', cursor } })
  await flush()
  expect(actions).toEqual(['advance1', 'renew1', 'release1', 'advance2'])
  port.terminate()
  expect(vi.getTimerCount()).toBe(0)
})

it('releases only the current grant on exit and never includes credentials or task ids in diagnostics', async () => {
  const { host, receive, boot, events } = runtime()
  boot()
  receive({ type: 'discovery', credentialVersion: 0 })
  receive({ type: 'grant', grant, active: true })
  receive({ type: 'grant', grant: { ...grant, claimId: 'older' }, active: false })
  host.close()
  host.close()
  await flush()
  expect(fetch).toHaveBeenCalledExactlyOnceWith(base + '/original/lease', expect.objectContaining({ keepalive: true,
    body: JSON.stringify({ claimId: grant.claimId, epoch: grant.epoch, action: 'release' }) }))
  for (const event of events) expect(Object.keys(event)).toEqual(['mode', 'event'])
  expect(JSON.stringify(events)).not.toContain('original')
  expect(await host.ready()).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('fences discovery responses started under expired credentials and coalesces wake bursts', async () => {
  vi.stubGlobal('Worker', undefined)
  let resolve!: (value: Response) => void
  vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>(done => { resolve = done }))
  const { host } = runtime()
  const result = host.ready()
  for (let i = 0; i < 100; i++) host.wake()
  host.authenticate({ Authorization: 'replacement' })
  resolve(receipt({ runs: ['old-session'] }))
  await vi.advanceTimersByTimeAsync(2)
  expect(await result).toBe(true)
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([base, base])
  expect(vi.mocked(fetch).mock.calls[1][1]?.headers).toMatchObject({ Authorization: 'replacement' })
  host.close()
})

it('does not wait forever for a transport that ignores abort during body decoding', async () => {
  const parent = new AbortController()
  const remove = vi.spyOn(parent.signal, 'removeEventListener')
  const error = vi.fn()
  const result = withDeviceDeadline(parent.signal, 50, () => new Promise<never>(() => {})).catch(error)
  await vi.advanceTimersByTimeAsync(50)
  expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }))
  await result
  expect(remove).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels the discovery request on exit, including before the first receipt', async () => {
  vi.stubGlobal('Worker', undefined)
  vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => {
    vi.mocked(fetch).mock.calls[0][1]?.signal?.addEventListener('abort', () => reject(new Error('stopped')))
  }))
  const { host } = runtime()
  const pending = host.ready()
  host.close()
  expect(await pending).toBe(false)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(fetch).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers after timeout, malformed discovery and a long offline interval with no request storm', async () => {
  vi.stubGlobal('Worker', undefined)
  vi.mocked(fetch).mockImplementationOnce(async (_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('offline')))
  })).mockResolvedValueOnce(receipt({ runs: 'bad' })).mockRejectedValue(new Error('offline'))
  const { host, statuses } = runtime()
  const ready = host.ready()
  await vi.advanceTimersByTimeAsync(DISCOVERY_TIMEOUT)
  expect(await ready).toBe(false)
  expect(statuses.at(-1)).toBe('offline')
  await vi.advanceTimersByTimeAsync(120_000)
  expect(fetch).toHaveBeenCalledTimes(6)
  vi.mocked(fetch).mockResolvedValueOnce(none())
  const online = host.ready()
  await flush()
  expect(await online).toBe(true)
  expect(statuses.at(-1)).toBe('ready')
  host.close()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['missing', 'throwing'])('discovers, claims and drives work with %s recent Web APIs', async state => {
  const forbidden = vi.fn(() => { throw new Error('unsupported') })
  const optional = state === 'missing' ? undefined : forbidden
  vi.stubGlobal('AbortSignal', { any: optional, timeout: optional })
  const random = crypto.getRandomValues.bind(crypto)
  vi.stubGlobal('crypto', { randomUUID: optional, getRandomValues: random })
  const id = deviceRequestId()
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  const calls: string[] = []
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === base) return receipt({ runs: ['id', 'id'] })
    if (url === base + '/id/claim') { calls.push('claim'); return receipt({ epoch: '1', cursor }) }
    calls.push(JSON.parse(String(init?.body)).action)
    return receipt({ state: 'stopped', cursor })
  })
  const events: DeviceReport[] = []
  const port = createDeviceExecutor(initial, event => events.push(event))
  await flush()
  expect(calls).toEqual(['claim', 'advance'])
  expect(events.map(event => event.type)).toEqual(['discovery', 'grant', 'grant'])
  port.terminate()
  expect(vi.getTimerCount()).toBe(0)
  expect(forbidden).not.toHaveBeenCalled()
})

it('waits on a stop decision and suppresses claims until the stop is released', async () => {
  vi.mocked(fetch).mockImplementation(async url => url === base ? receipt({ runs: ['id'] }) :
    url === base + '/id/claim' ? receipt({ epoch: '1', cursor }) : receipt({ state: 'stopped', cursor }))
  const events: DeviceReport[] = []
  const port = createDeviceExecutor({ ...initial, pending: ['id'] }, event => events.push(event))
  await flush()
  expect(fetch).toHaveBeenCalledOnce()
  port.postMessage({ type: 'stop-intent', runId: 'id', state: 'released' })
  await flush()
  expect(events.filter(event => event.type === 'grant')).toHaveLength(2)
  port.terminate()
})

it('distinguishes an unstarted device from a server dispatch or active response', () => {
  const queued = { awaitingExecution: 'device' as const, elapsedMs: 0, status: 'unknown' as const, activeSince: null, lastSeq: 0 }
  expect(executionWaitLabel(queued, 'ready', true)).toBe('正在等待设备接手')
  expect(executionWaitLabel(queued, 'session', false)).toContain('登录')
  expect(executionWaitLabel(queued, 'recovering', false)).toContain('恢复')
  expect(executionWaitLabel({ ...queued, awaitingExecution: 'server' }, 'offline', false)).toContain('服务端')
  expect(executionWaitLabel({ ...queued, status: 'running', activeSince: '2026-01-01T12:00:00Z' }, 'offline', true)).toBeUndefined()
  expect(executionWaitLabel({ ...queued, status: 'finished' }, 'session', true)).toBeUndefined()
  expect(executionWaitLabel(undefined, 'starting', false)).toBeUndefined()
})
