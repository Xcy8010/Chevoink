import { ArrowDownUp, Cable, Globe, Wifi, WifiOff } from 'lucide-react'
import { useDeviceStatus, useStatusClock, type DeviceStatus } from './use-device-status'

const networkLabels = { wifi: 'Wi-Fi', cellular: '移动数据', ethernet: '有线网络', offline: '无网络', other: '网络', unknown: '网络状态未知' }
// Geometry adapted from ovoowovo1/iPhone-Duo-New-Status-Icon (Unlicense).
// https://github.com/ovoowovo1/iPhone-Duo-New-Status-Icon/blob/main/index.html
// Project the 1em × 1.04em design into SVG units so older WebViews also get
// rounded battery endpoints without CSS mask-composite or trigonometry.
const arc = 'M9.73 75.25A46.5 46.5 0 1 1 90.27 75.25'
const cellularDots = [[26, 92], [42, 97.5], [58, 97.5], [74, 92]]

function level(value: number | null | undefined, max: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null
}

function NetworkMark({ transport, wifiLevel }: DeviceStatus) {
  const wifi = level(wifiLevel, 3)
  if (transport === 'wifi' && wifi !== null) return <g transform="translate(50 48.5) scale(1.2)" fill="none" stroke="currentColor" strokeWidth="5.2" strokeLinecap="round">
    <path d="M-16.03 -5.71A25.4 25.4 0 0 1 16.03 -5.71" opacity={wifi >= 3 ? 1 : .25} />
    <path d="M-8.54 1.79A14.9 14.9 0 0 1 8.54 1.79" opacity={wifi >= 2 ? 1 : .25} />
    <path d="M-5.3 7.5Q0 3.3 5.3 7.5Q6 8.1 5.3 8.9L1.2 13Q0 14.2 -1.2 13L-5.3 8.9Q-6 8.1 -5.3 7.5" stroke="none" fill="currentColor" />
  </g>
  const Icon = transport === 'offline' ? WifiOff : transport === 'ethernet' ? Cable
    : transport === 'cellular' ? ArrowDownUp : transport === 'wifi' ? Wifi : Globe
  return <Icon x={28} y={28} width={44} height={44} strokeWidth={2.5} />
}

export function FoldStatus() {
  const status = useDeviceStatus('fold')
  const time = useStatusClock(Boolean(status))
  if (!status) return null
  const { transport, charging } = status
  const battery = level(status.batteryLevel, 100)
  const signal = level(status.cellularLevel, 4)
  const label = [
    networkLabels[transport] ?? networkLabels.unknown,
    signal === null ? '' : '蜂窝信号 ' + signal + ' 格',
    battery === null ? '电量未知' : '电量 ' + battery + '%',
    charging ? '充电中' : '',
  ].filter(Boolean).join('，')
  return <div className="fold-status" role="group" aria-label="设备状态">
    <time dateTime={time}>{time.replace(/^0/, '')}</time>
    <svg viewBox="0 0 100 104" role="img" aria-label={label} fill="currentColor">
      <g fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round">
        <path d={arc} opacity=".24" />
        {battery !== null && battery > 0 && <path d={arc} pathLength="100" strokeDasharray={battery + ' 100'}
          className={charging ? 'fold-charging' : battery <= 20 ? 'fold-low' : undefined} />}
      </g>
      <NetworkMark {...status} />
      {signal !== null && cellularDots.map(([cx, cy], i) =>
        <circle key={cx} cx={cx} cy={cy} r="5" opacity={i < signal ? 1 : .24} />)}
    </svg>
  </div>
}
