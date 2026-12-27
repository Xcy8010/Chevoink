import { useSyncExternalStore } from 'react'
import type { DeviceHealth } from './device-execution-host'
import { useShellStore } from '@/store/useShellStore'
import { appReleaseSupports } from '../../app-releases/bootstrap'

export type DeviceStopIntent = { runId: string; state: 'pending' | 'stopped' | 'released' }
export const DEVICE_EXECUTION_STOP_EVENT = 'chevoink:device-execution-stop-intent'

export function notifyDeviceStop(intent: DeviceStopIntent) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DEVICE_EXECUTION_STOP_EVENT, { detail: intent }))
}

export const DEVICE_EXECUTION_WAKE_EVENT = 'chevoink:device-execution-wake'

type DeviceChannel = { userId: string; sessionId: string; ready: () => Promise<boolean> }
let channel: DeviceChannel | undefined
let health: DeviceHealth | null = null
const subscribers = new Set<() => void>()
const subscribe = (notify: () => void) => { subscribers.add(notify); return () => { subscribers.delete(notify) } }

export function useDeviceHealth() {
  return useSyncExternalStore(subscribe, () => health, () => null)
}

export function registerDeviceChannel(next: DeviceChannel) {
  channel = next
  return (value: DeviceHealth | null) => {
    if (channel !== next) return
    if (!value) channel = undefined
    if (health === value) return
    health = value
    for (const notify of subscribers) notify()
  }
}

export function deviceProblem(value: DeviceHealth | null) {
  if (value === 'session') return '请重新登录，再继续处理任务'
  if (value === 'unavailable') return '当前浏览器无法运行创作任务，请更新浏览器或在其他设备上打开'
  return '暂时连不上创作服务，请检查网络连接'
}

export async function deviceExecutionClientHeaders(existingOnly = false) {
  if (typeof document === 'undefined' || !document.documentElement.dataset.appRelease) return
  const { deviceSessionId, sessionUser } = useShellStore.getState()
  const device = appReleaseSupports('agentDeviceRuntime')
  const cloud = appReleaseSupports('agentCloudObserverLifetime')
  if (!device && !cloud) return
  // Only the server knows this account's current entitlement. Even an answer
  // to a question can admit a new root, so never silently fall back to legacy.
  const unavailable = { 'X-Chevoink-Agent-Execution': '1;device=unavailable' }
  const current = channel
  if (!device || !deviceSessionId || !current || current.sessionId !== deviceSessionId || current.userId !== sessionUser?.id) return unavailable
  const verified = existingOnly ? health === 'ready' : await current.ready()
  const latest = useShellStore.getState()
  if (current !== channel || latest.deviceSessionId !== deviceSessionId || latest.sessionUser?.id !== current.userId || health === 'session') {
    throw new Error(deviceProblem('session'))
  }
  // A native stop or pagehide can invalidate the host in the same tick
  // as the readiness result. Never use the previous host's positive grant.
  return verified && health === 'ready' ? { 'X-Chevoink-Agent-Execution': '1' } : unavailable
}

/** A continuation may wake an already admitted task after the release changes. */
export function wakeDeviceExecution<T>(result: T): T {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DEVICE_EXECUTION_WAKE_EVENT))
  return result
}
