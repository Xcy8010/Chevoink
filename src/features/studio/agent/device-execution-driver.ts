import { checkDeviceAbort } from './device-runtime-support'
import { chooseDeviceToolWindow, type DeviceToolWindow, type DeviceToolWindowWork } from '../../../../shared/contracts/agent-device-tool-window'
import { nextDeviceEffect, type DeviceEffectCursor, type DeviceEffectIntent } from '../../../../shared/contracts/agent-device-effect'

import { composeDeviceChapter, type DeviceChapterResult, type DeviceChapterWork } from '../../../../shared/contracts/agent-device-chapter'

export type DeviceRunGrant = { runId: string; claimId: string; epoch: string }
export type DeviceRunState = 'progress' | 'waiting' | 'stopped'

export type DeviceEffectRequest = { sequence: number; cursor: Pick<DeviceEffectCursor, 'revision' | 'snapshotHash'>; intent: DeviceEffectIntent; chapter?: DeviceChapterResult; toolWindow?: DeviceToolWindow }

export type DeviceExecutionPort = {
  claim(runId: string, claimId: string, signal: AbortSignal): Promise<{ epoch: string; cursor: DeviceEffectCursor }>
  advance(grant: DeviceRunGrant, request: DeviceEffectRequest, signal: AbortSignal): Promise<{ state: DeviceRunState; cursor: DeviceEffectCursor }>
  readChapter(grant: DeviceRunGrant, operationId: string, signal: AbortSignal): Promise<DeviceChapterWork>
  readModelWork(grant: DeviceRunGrant, cursor: Pick<DeviceEffectCursor, 'revision' | 'snapshotHash'>, signal: AbortSignal): Promise<DeviceToolWindowWork | null>
  renew(grant: DeviceRunGrant, signal: AbortSignal): Promise<void>
  release(grant: DeviceRunGrant): Promise<void>
}

export function waitForDeviceWork(ms: number, signal: AbortSignal): Promise<void> {
  checkDeviceAbort(signal)
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

/** Run scheduling lives with the device. No work is retried under an old grant.
 * The next owner starts from the server's durable frame and operation receipts. */
export async function driveDeviceRun(
  port: DeviceExecutionPort,
  runId: string,
  claimId: string,
  signal: AbortSignal,
  onGrant: (grant: DeviceRunGrant, active: boolean) => void,
) {
  const owner = new AbortController()
  const close = () => owner.abort(signal.reason)
  signal.addEventListener('abort', close, { once: true })
  if (signal.aborted) close()
  let grant: DeviceRunGrant | undefined
  let renewal: Promise<void> | undefined
  let completed = false

  async function renewUntilClosed(current: DeviceRunGrant) {
    while (!owner.signal.aborted) {
      await waitForDeviceWork(10_000, owner.signal)
      await port.renew(current, owner.signal)
    }
  }

  try {
    checkDeviceAbort(owner.signal)
    const claimed = await port.claim(runId, claimId, owner.signal)
    checkDeviceAbort(owner.signal)
    const { epoch } = claimed
    let cursor = claimed.cursor
    let sequence = 0
    grant = { runId, claimId, epoch }
    onGrant(grant, true)
    renewal = renewUntilClosed(grant).catch(error => { owner.abort(error) })
    while (!owner.signal.aborted) {
      const { revision, snapshotHash, turn } = cursor
      const intent = nextDeviceEffect(turn)
      const chapter = turn.chapterWork && intent.kind === 'reconcile'
        ? composeDeviceChapter(await port.readChapter(grant, intent.operationId, owner.signal))
        : undefined
      const work = turn.modelToolWork && intent.kind === 'model'
        ? await port.readModelWork(grant, { revision, snapshotHash }, owner.signal) : null
      checkDeviceAbort(owner.signal)
      const result = await port.advance(grant, {
        sequence: ++sequence, cursor: { revision, snapshotHash }, intent,
        ...(chapter ? { chapter } : {}), ...(work ? { toolWindow: chooseDeviceToolWindow(work) } : {}),
      }, owner.signal)
      cursor = result.cursor
      if (result.state === 'stopped') {
        completed = true
        break
      }
      if (result.state === 'waiting') await waitForDeviceWork(3_000, owner.signal)
    }
    checkDeviceAbort(owner.signal)
  } finally {
    owner.abort()
    signal.removeEventListener('abort', close)
    await renewal
    if (grant) {
      onGrant(grant, false)
      if (!completed) await port.release(grant).catch(() => { /* Without an acknowledged release the lease expires. */ })
    }
  }
}
