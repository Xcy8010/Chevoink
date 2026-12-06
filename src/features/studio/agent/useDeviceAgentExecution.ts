import { useEffect } from 'react'
import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { appReleaseSupports } from '../../app-releases/bootstrap'
import type { DeviceRunGrant } from './device-execution-driver'
import { DEVICE_EXECUTION_STOP_EVENT, DEVICE_EXECUTION_WAKE_EVENT, type DeviceStopIntent } from './device-execution-client'

const desktopTick = 'chevoink:desktop-device-agent-tick'
const desktopStop = 'chevoink:desktop-device-agent-stop'
let desktopCommands = Promise.resolve()
type AndroidAgentBridge = {
  onmessage: ((event: MessageEvent<string>) => void) | null
  postMessage(data: 'start' | 'ack' | 'stop'): void
}

export function useDeviceAgentExecution(viewerId: string | null, sessionId: string | null) {
  useEffect(() => {
    if (!viewerId || !sessionId || typeof Worker !== 'function') return
    const enableNewDeviceTasks = Boolean(document.documentElement.dataset.appRelease && appReleaseSupports('agentDeviceRuntime'))
    const base = buildApiUrl('/api/agent/device-runs')
    const held = new Map<string, DeviceRunGrant>()
    let worker: Worker | undefined
    let visibleSession = false
    let disposed = false
    let hostExited = false
    let pageUsable = true
    let probing = false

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
    const wake = () => worker?.postMessage({ type: 'tick' })
    const wakeForAdmission = () => worker?.postMessage({ type: 'wake' })
    const onStopIntent = (event: Event) => worker?.postMessage({ type: 'stop-intent', ...(event as CustomEvent<DeviceStopIntent>).detail })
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
      if (worker || hostExited || disposed || !pageUsable) return
      try {
        worker = new Worker(new URL('./device-execution.worker.ts', import.meta.url), { type: 'module' })
      } catch {
        return
      }
      worker.onmessage = ({ data }: MessageEvent<{ grant: DeviceRunGrant; active: boolean }>) => {
        if (data.active) held.set(data.grant.runId, data.grant)
        else held.delete(data.grant.runId)
      }
      worker.postMessage({ type: 'start', base, headers: buildAuthHeader() })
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
      worker?.terminate()
      worker = undefined
      const headers = { ...buildAuthHeader(), 'Content-Type': 'application/json' }
      for (const { runId, ...grant } of held.values()) {
        void fetch(base + '/' + encodeURIComponent(runId) + '/lease', {
          method: 'POST', credentials: 'include', keepalive: true, headers,
          body: JSON.stringify({ ...grant, action: 'release' }),
        }).catch(() => { /* A lost connection yields by expiry. */ })
      }
      held.clear()
    }

    function startIfAvailable() {
      if (worker) { wakeForAdmission(); return }
      if (disposed || hostExited || !pageUsable || probing) return
      if (enableNewDeviceTasks) { start(); return }
      probing = true
      void fetch(base + '?resume=1', { credentials: 'include', headers: buildAuthHeader(), signal: AbortSignal.timeout(10_000) })
        .then(async response => {
          if (!response.ok) return
          const pending = await response.json() as { success?: boolean; data?: { alreadyAdmitted?: boolean } }
          if (pending.success && pending.data?.alreadyAdmitted) start()
        }).catch(() => { /* The next return to the workspace can rediscover the original run. */ })
        .finally(() => { probing = false })
    }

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
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener(DEVICE_EXECUTION_STOP_EVENT, onStopIntent)
    window.addEventListener(DEVICE_EXECUTION_WAKE_EVENT, startIfAvailable)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener(desktopTick, wake)
    window.addEventListener(desktopStop, stopHost)
    startIfAvailable()
    return () => {
      disposed = true
      window.removeEventListener(desktopTick, wake)
      window.removeEventListener(desktopStop, stopHost)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener(DEVICE_EXECUTION_STOP_EVENT, onStopIntent)
      window.removeEventListener(DEVICE_EXECUTION_WAKE_EVENT, startIfAvailable)
      document.removeEventListener('visibilitychange', onVisibility)
      close()
    }
  }, [viewerId, sessionId])
}
