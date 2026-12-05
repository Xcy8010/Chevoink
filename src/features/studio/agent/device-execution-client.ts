import { useShellStore } from '@/store/useShellStore'
import { appReleaseSupports } from '../../app-releases/bootstrap'

export const DEVICE_EXECUTION_WAKE_EVENT = 'chevoink:device-execution-wake'

export function deviceExecutionClientHeaders() {
  if (typeof document === 'undefined' || typeof Worker !== 'function' || !document.documentElement.dataset.appRelease
    || !useShellStore.getState().deviceSessionId
    || !appReleaseSupports('agentDeviceRuntime') && !appReleaseSupports('agentCloudObserverLifetime')) return undefined
  return { 'X-Chevoink-Agent-Execution': '1' }
}

/** A continuation may wake an already admitted task after the release changes. */
export function wakeDeviceExecution<T>(result: T): T {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DEVICE_EXECUTION_WAKE_EVENT))
  return result
}
