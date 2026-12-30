import { useEffect, useState } from 'react'
import { Cable, WifiOff } from 'lucide-react'
import { isNativeApp } from '@/lib/native-app'
import './tablet-studio-status.css'

type TabletStatus = {
  active: boolean
  statusBarHidden: boolean
  batteryLevel: number | null
  charging: boolean | null
  transport: 'wifi' | 'cellular' | 'ethernet' | 'offline' | 'other' | 'unknown'
}
type Listener = { remove: () => Promise<void> }
type StatusPlugin = {
  setTabletStudioStatus?: (options: {enabled: boolean}) => Promise<TabletStatus>
  addListener?: (event: 'tabletStudioStatusChanged', listener: (status: TabletStatus) => void) => Listener | Promise<Listener>
}

function getPlugin(): StatusPlugin | undefined {
  if (!isNativeApp()) return
  return (window as unknown as { Capacitor?: { Plugins?: { ImmersiveMode?: StatusPlugin } } }).Capacitor?.Plugins?.ImmersiveMode
}

function clock() {
  const now = new Date()
  return [now.getHours(), now.getMinutes()].map(value => String(value).padStart(2, '0')).join(':')
}

// The native layer is the authority: it checks real tablet/window dimensions and
// publishes confirmation after status insets change. Old APKs and transiently
// revealed system bars must not display a second, simulated status bar.
export function TabletStudioStatus({ onActiveChange }: { onActiveChange?: (active: boolean) => void } = {}) {
  const [status, setStatus] = useState<TabletStatus | null>(null)
  const [time, setTime] = useState(clock)
  useEffect(() => {
    const plugin = getPlugin()
    if (!plugin?.setTabletStudioStatus || !plugin.addListener) {
      onActiveChange?.(false)
      return
    }
    let disposed = false
    let listener: Listener | undefined
    let eventReceived = false
    const publish = (value: TabletStatus) => {
      if (disposed) return
      // Layout follows native tablet/window eligibility, not temporary status
      // bar visibility (e.g. a swipe that briefly reveals Android's own bar).
      onActiveChange?.(value?.active === true)
      setStatus(value?.active && value.statusBarHidden ? value : null)
    }
    void Promise.resolve(plugin.addListener('tabletStudioStatusChanged', value => {
      eventReceived = true
      publish(value)
    })).then(handle => {
      if (disposed) void handle.remove()
      else listener = handle
    }).catch(() => {})
    void plugin.setTabletStudioStatus({enabled: true}).then(value => {
      if (!eventReceived) publish(value)
    }).catch(() => {})
    return () => {
      disposed = true
      void listener?.remove().catch(() => {})
      void plugin.setTabletStudioStatus?.({enabled: false}).catch(() => {})
    }
  }, [onActiveChange])

  const visible = Boolean(status)
  useEffect(() => {
    if (!visible) return
    setTime(clock())
    let timer: number
    const tick = () => {
      setTime(clock())
      timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000)
    }
    tick()
    document.addEventListener('visibilitychange', tickOnVisible)
    function tickOnVisible() {
      if (!document.hidden) {
        clearTimeout(timer)
        tick()
      }
    }
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tickOnVisible)
    }
  }, [visible])
  if (!status) return null
  const battery = typeof status.batteryLevel === 'number' && Number.isFinite(status.batteryLevel) && status.batteryLevel >= 0 && status.batteryLevel <= 100
    ? Math.round(status.batteryLevel) : null
  const Network = status.transport === 'ethernet' ? Cable : status.transport === 'offline' ? WifiOff : null
  const networkLabel = {wifi:'Wi-Fi', cellular:'移动数据', ethernet:'有线网络', offline:'无网络', other:'网络', unknown:'网络'}[status.transport]
  return <div className="studio-tablet-status" aria-label="设备状态">
    <time>{time}</time>
    {status.transport === 'wifi' && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-label={networkLabel} role="img">
      <path d="M3 9a14 14 0 0 1 18 0M6.5 12.5a9 9 0 0 1 11 0M10 16a3.5 3.5 0 0 1 4 0"/>
      <circle cx="12" cy="19" r=".8" fill="currentColor" stroke="none"/>
    </svg>}
    {status.transport === 'cellular' && <svg viewBox="0 0 24 24" fill="currentColor" role="img" aria-label={networkLabel}>
      {/* The bridge reports only cellular transport, not measured strength or 4G/5G. */}
      <rect x="3" y="16" width="3" height="5" rx=".7"/><rect x="8" y="12" width="3" height="9" rx=".7"/>
      <rect x="13" y="8" width="3" height="13" rx=".7"/><rect x="18" y="4" width="3" height="17" rx=".7"/>
    </svg>}
    {Network && <Network aria-label={networkLabel} role="img" strokeWidth={1.7}/>}
    {battery !== null && <span className="studio-tablet-battery" aria-label={`电量 ${battery}%${status.charging ? '，充电中' : ''}`}>
      <svg viewBox="0 0 31 18" fill="none" aria-hidden="true">
        <rect x="1.5" y="3" width="25.5" height="12" rx="3" stroke="currentColor" strokeWidth="1.3"/>
        <rect className="studio-tablet-battery-fill" x="4" y="5.5" width={22.2 * battery / 100} height="7" rx="1.4" fill="currentColor"/>
        <path d="M29 7v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
        {status.charging && <path className="studio-tablet-charge" d="M15 5.5l-3.4 4.1h2.8l-1.1 3.1 4.6-4.8h-2.8z"/>}
      </svg>
      <span>{battery}%</span>
    </span>}
  </div>
}
