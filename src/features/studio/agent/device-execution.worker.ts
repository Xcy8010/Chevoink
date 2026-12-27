/// <reference lib="webworker" />

import {
  createDeviceExecutor, DEVICE_PROTOCOL, type DeviceCommand, type DeviceEndpoint, type DeviceReport, type DeviceStart,
} from './device-executor'
import { deviceRuntimeSupported } from './device-runtime-support'

const scope = self as unknown as DedicatedWorkerGlobalScope
let executor: DeviceEndpoint | undefined
const report = (message: DeviceReport) => scope.postMessage(message) // Only protocol status and grants leave the worker.
function fail() {
  executor?.terminate()
  report({ type: 'fault' })
}
scope.addEventListener('unhandledrejection', event => { event.preventDefault(); fail() })
scope.addEventListener('messageerror', fail)
scope.addEventListener('message', ({ data }: MessageEvent<DeviceStart | DeviceCommand>) => {
  if (data.type !== 'start') {
    executor?.postMessage(data)
    return
  }
  if (executor) return
  if (data.protocol !== DEVICE_PROTOCOL || !deviceRuntimeSupported()) return fail()
  executor = createDeviceExecutor(data, report)
})
if (deviceRuntimeSupported()) report({ type: 'boot', protocol: DEVICE_PROTOCOL })
else fail()
