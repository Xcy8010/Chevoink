import { useEffect } from 'react'
import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader, DEVICE_SELECTION_KEY, readDeviceSelection, SESSION_TOKEN_EVENT, SESSION_TOKEN_KEY } from '@/lib/auth-token'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { appReleaseSupports } from '../../app-releases/bootstrap'
import { createDeviceHost, type DeviceObservation } from './device-execution-host'
import { deviceRuntimeSupported, withDeviceDeadline } from './device-runtime-support'
import { DISCOVERY_TIMEOUT, readDeviceReceipt } from './device-executor'
import { DEVICE_EXECUTION_STOP_EVENT, DEVICE_EXECUTION_WAKE_EVENT, registerDeviceChannel, type DeviceStopIntent } from './device-execution-client'

const desktopTick = 'chevoink:desktop-device-agent-tick'
const desktopStop = 'chevoink:desktop-device-agent-stop'
let desktopCommands = Promise.resolve()
type AndroidAgentBridge = {
  onmessage: ((event: MessageEvent<string>) => void) | null
  postMessage(data: 'start' | 'ack' | 'stop'): void
}

export function useDeviceAgentExecution(viewerId: string | null, sessionId: string | null) {
  useEffect(() => {
    if (!viewerId || !sessionId) return
    const enableNewDeviceTasks = Boolean(document.documentElement.dataset.appRelease && appReleaseSupports('agentDeviceRuntime'))
    const base = buildApiUrl('/api/agent/device-runs')
    const pending = new Set<string>()
    let host: ReturnType<typeof createDeviceHost> | undefined
    // Always bind discovery to the last verified device, even when the
    // cookie is available but the WebView disallows localStorage.
    const sessionHeaders = () => ({ ...buildAuthHeader(), 'X-Chevoink-Device': sessionId })
    let headers: Record<string, string> = sessionHeaders()
    let probe: AbortController | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let probeRequested = false
    let visibleSession = false
    let disposed = false
    let hostExited = false
    let pageUsable = true
    const status = registerDeviceChannel({ userId: viewerId, sessionId, ready: () => {
      startIfAvailable(false)
      return host?.ready() ?? Promise.resolve(false)
    } })

    const desktop = isWindowsDesktopApp() ? import('@tauri-apps/api/core').then(async ({ invoke }) => {
      const info = await invoke<{ deviceAgentBackground?: number }>('desktop_get_info')
      if (info.deviceAgentBackground === 1) return invoke
    }).catch(() => undefined) : undefined

    function syncDesktopSession() {
      if (!desktop) return
      desktopCommands = desktopCommands.then(async () => {
        const invoke = await desktop
        if (invoke) await invoke('desktop_set_device_agent_session', { deviceId: visibleSession && !disposed ? sessionId : null })
      }).catch(() => { /* Older/offline hosts keep the same Worker scheduler. */ })
    }

    const android = isNativeApp() ? (window as Window & { ChevoinkDeviceAgent?: AndroidAgentBridge }).ChevoinkDeviceAgent : undefined
    function sendAndroid(event: 'start' | 'ack' | 'stop') {
      try { android?.postMessage(event) } catch { /* The Capacitor document may have detached. */ }
    }
    function observe(detail: DeviceObservation) {
      // Local class-only diagnostics. No identifiers, grant, document or provider data.
      window.dispatchEvent(new CustomEvent('chevoink:device-execution-status', { detail }))
    }
    const wake = () => host?.wake(false)
    const onStopIntent = (event: Event) => {
      const value = (event as CustomEvent<DeviceStopIntent>).detail
      if (value.state === 'pending') pending.add(value.runId)
      else pending.delete(value.runId)
      host?.intent(value)
    }
    const onAndroidMessage = ({ data }: MessageEvent<string>) => {
      if (data === 'tick') {
        sendAndroid('ack')
        wake()
      } else if (data === 'stop') stopHost()
    }
    function stopHost() {
      hostExited = true
      close()
    }

    function start() {
      if (host || hostExited || disposed || !pageUsable) return
      headers = sessionHeaders()
      host = createDeviceHost({
        base, headers, pending, status, observe,
        makeWorker: () => new Worker(new URL('./device-execution.worker.ts', import.meta.url), { type: 'module' }),
      })
      visibleSession = true
      syncDesktopSession()
      if (android) {
        android.onmessage = onAndroidMessage
        sendAndroid('start')
      }
    }

    function close() {
      visibleSession = false
      syncDesktopSession()
      if (android && android.onmessage === onAndroidMessage) {
        android.onmessage = null
        sendAndroid('stop')
      }
      host?.close()
      host = undefined
      if (!disposed) status(hostExited ? 'unavailable' : 'recovering')
      probe?.abort()
      probe = undefined
      probeRequested = false
      clearTimeout(retry)
    }

    function startIfAvailable(urgent = true) {
      if (disposed || hostExited || !pageUsable) return
      const selected = readDeviceSelection()
      if (selected && (selected.id !== sessionId || selected.userId && selected.userId !== viewerId)) {
        close()
        status('session')
        return
      }
      if (host) {
        const auth: Record<string, string> = sessionHeaders()
        if (auth.Authorization !== headers.Authorization || auth['X-Chevoink-Device'] !== headers['X-Chevoink-Device']) {
          headers = auth
          host.authenticate(auth)
        } else if (urgent) host.wake()
        return
      }
      if (enableNewDeviceTasks) { start(); return }
      if (!deviceRuntimeSupported()) { status('unavailable'); return }
      if (probe) { probeRequested = true; return }
      clearTimeout(retry)
      const current = new AbortController()
      probe = current
      void withDeviceDeadline(current.signal, DISCOVERY_TIMEOUT, signal =>
        readDeviceReceipt<{ alreadyAdmitted?: boolean }>(base + '?resume=1', sessionHeaders(), signal))
        .then(result => {
          if (probe === current && result.alreadyAdmitted) start()
        }).catch(() => {
          if (probe !== current) return
          status('offline')
          retry = setTimeout(startIfAvailable, 30_000)
        }).finally(() => {
          if (probe !== current) return
          probe = undefined
          if (probeRequested && !host) {
            probeRequested = false
            startIfAvailable()
          }
        })
    }

    function refresh() { startIfAvailable() }
    function onCredentialChange() { queueMicrotask(refresh) }
    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key === DEVICE_SELECTION_KEY || event.key === SESSION_TOKEN_KEY) refresh()
    }
    function disconnected() { if (host) status('offline') }
    function onVisibility() {
      if (!document.hidden) startIfAvailable()
    }

    function onPageHide() {
      pageUsable = false
      close()
    }

    function onPageShow() {
      pageUsable = true
      startIfAvailable()
    }

    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', disconnected)
    window.addEventListener('storage', onStorage)
    window.addEventListener(SESSION_TOKEN_EVENT, onCredentialChange)
    document.addEventListener('resume', refresh)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener(DEVICE_EXECUTION_STOP_EVENT, onStopIntent)
    window.addEventListener(DEVICE_EXECUTION_WAKE_EVENT, refresh)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener(desktopTick, wake)
    window.addEventListener(desktopStop, stopHost)
    startIfAvailable()
    return () => {
      disposed = true
      window.removeEventListener(desktopTick, wake)
      window.removeEventListener(desktopStop, stopHost)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', disconnected)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(SESSION_TOKEN_EVENT, onCredentialChange)
      document.removeEventListener('resume', refresh)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener(DEVICE_EXECUTION_STOP_EVENT, onStopIntent)
      window.removeEventListener(DEVICE_EXECUTION_WAKE_EVENT, refresh)
      document.removeEventListener('visibilitychange', onVisibility)
      close()
      status(null)
    }
  }, [viewerId, sessionId])
}
