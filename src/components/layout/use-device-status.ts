import { useEffect, useState } from 'react'
import { isNativeApp } from '@/lib/native-app'

export type DeviceStatus = {
  active: boolean
  statusBarHidden: boolean
  batteryLevel: number | null
  charging: boolean | null
  transport: 'wifi' | 'cellular' | 'ethernet' | 'offline' | 'other' | 'unknown'
  fold?: boolean
  cellularLevel?: number | null
  wifiLevel?: number | null
}
type Listener = { remove: () => Promise<void> }
type Toggle = (options: {enabled: boolean}) => Promise<DeviceStatus>
type StatusPlugin = {
  setTabletStudioStatus?: Toggle
  setFoldStatus?: Toggle
  addListener?: (event: 'tabletStudioStatusChanged', listener: (status: DeviceStatus) => void) => Listener | Promise<Listener>
}

function getPlugin(): StatusPlugin | undefined {
  if (!isNativeApp()) return
  return (window as unknown as { Capacitor?: { Plugins?: { ImmersiveMode?: StatusPlugin } } }).Capacitor?.Plugins?.ImmersiveMode
}

// Both layouts use the native inset acknowledgement. Never synthesize a
// second status indicator on web, older shells or during a system-bar reveal.
export function useDeviceStatus(mode: 'tablet' | 'fold', onActiveChange?: (active: boolean) => void) {
  const [status, setStatus] = useState<DeviceStatus | null>(null)
  useEffect(() => {
    const plugin = getPlugin()
    const toggle = mode === 'fold' ? plugin?.setFoldStatus : plugin?.setTabletStudioStatus
    if (!toggle || !plugin?.addListener) {
      onActiveChange?.(false)
      return
    }
    let disposed = false
    let listener: Listener | undefined
    let revision = 0
    let frame: number | undefined
    let requested = false
    const publish = (value: DeviceStatus) => {
      if (disposed) return
      const active = value?.active === true && (value.fold === true) === (mode === 'fold')
      onActiveChange?.(active)
      setStatus(active && value.statusBarHidden ? value : null)
    }
    const enable = async () => {
      const ticket = ++revision
      const value = await toggle({enabled: true})
      if (ticket === revision && requested) publish(value)
    }
    // Android may deliver the pause event and drop the matching resume while
    // the WebView is suspended. Reconcile once after re-entry, on the existing
    // subscription. A newer native event always wins over a delayed reply.
    const resume = () => {
      if (disposed || !requested || document.hidden || frame !== undefined) return
      frame = window.requestAnimationFrame(() => {
        frame = undefined
        if (!disposed && requested && !document.hidden) void enable().catch(() => {})
      })
    }
    const stop = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
      if (listener) void listener.remove().catch(() => {})
      if (requested) void toggle({enabled: false}).catch(() => {})
      requested = false
      listener = undefined
    }
    // On a failed subscription keep Android's own status bar.
    const subscribe = plugin.addListener
    const start = async () => {
      listener = await subscribe.call(plugin, 'tabletStudioStatusChanged', value => {
        if (!requested) return
        revision++
        publish(value)
      })
      if (disposed) { stop(); return }
      requested = true
      if (mode === 'fold') {
        document.addEventListener('visibilitychange', resume)
        window.addEventListener('pageshow', resume)
        window.addEventListener('focus', resume)
      }
      await enable()
    }
    void start().catch(() => {
      stop()
      if (!disposed) {
        onActiveChange?.(false)
        setStatus(null)
      }
    })
    return () => { disposed = true; stop() }
  }, [mode, onActiveChange])
  return status
}

function clock() {
  const now = new Date()
  return [now.getHours(), now.getMinutes()].map(value => String(value).padStart(2, '0')).join(':')
}

export function useStatusClock(visible: boolean) {
  const [time, setTime] = useState(clock)
  useEffect(() => {
    if (!visible) return
    let timer: number
    function tick() {
      window.clearTimeout(timer)
      if (document.hidden) return
      setTime(clock())
      timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [visible])
  return time
}
