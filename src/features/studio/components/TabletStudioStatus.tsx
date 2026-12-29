import { useEffect, useState } from 'react'
import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium, Cable, Smartphone, Wifi, WifiOff } from 'lucide-react'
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
export function TabletStudioStatus() {
  const [status, setStatus] = useState<TabletStatus | null>(null)
  const [time, setTime] = useState(clock)
  useEffect(() => {
    const plugin = getPlugin()
    if (!plugin?.setTabletStudioStatus || !plugin.addListener) return
    let disposed = false
    let listener: Listener | undefined
    let eventReceived = false
    const publish = (value: TabletStatus) => {
      if (!disposed) setStatus(value?.active && value.statusBarHidden ? value : null)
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
  }, [])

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
  const Network = status.transport === 'wifi' ? Wifi : status.transport === 'cellular' ? Smartphone : status.transport === 'ethernet' ? Cable : status.transport === 'offline' ? WifiOff : null
  const networkLabel = {wifi:'Wi-Fi', cellular:'移动数据', ethernet:'有线网络', offline:'无网络', other:'网络', unknown:'网络'}[status.transport]
  const Battery = status.charging ? BatteryCharging : battery !== null && battery <= 20 ? BatteryLow : battery !== null && battery >= 80 ? BatteryFull : BatteryMedium
  return <div className="studio-tablet-status" aria-label="设备状态">
    <time>{time}</time>
    {Network && <Network aria-label={networkLabel} role="img" />}
    {battery !== null && <span className="studio-tablet-battery" aria-label={`电量 ${battery}%${status.charging ? '，充电中' : ''}`}>
      <span>{battery}%</span><Battery aria-hidden="true" />
    </span>}
  </div>
}
