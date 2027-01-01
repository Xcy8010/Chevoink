import { createHash } from 'node:crypto'
import { deviceGrant, type DeviceDecision, type DeviceResolution } from '../../../shared/ink-device-plan.js'
import { contextRevision } from './archive.js'
import { readableSource } from './history.js'
import { finishTrace } from './run-trace.js'
import type { ControlJournal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

// Constructed only by the authenticated route. A browser cannot select a
// session in JSON. Never include the binding in model input or client views.
export type DeviceOrigin = { session: string; active: () => Promise<boolean>; supportsClaim: boolean }
// Live call stack only. Neither a persisted model response nor a rebuilt
// chat can reconstitute the authority to act on the originating device.
export type DeviceDispatch = { owner: string; turn: string; epoch: number; origin: DeviceOrigin; now: () => number }
export function sessionBinding(identity: { userId: string; deviceId: string; tokenVersion: number }) {
  return createHash('sha256').update(JSON.stringify([identity.userId, identity.deviceId, identity.tokenVersion])).digest('hex')
}

export function reservedHere(row: RecordEntry, session: string | undefined, now: number) {
  const p = row.pendingDevice
  return !!session && row.phase === 'pending' && !row.hidden && !!row.deviceClaim &&
    p?.session === session && !!p.nonce && p.issuedAt !== undefined && p.issuedAt <= now && now < p.deadline
}

// Both the direct UI control and the assistant tool run here under the
// account lock. Only the claim transaction ever releases an executable plan.
export async function decideDevice(tx: ControlJournal, owner: string, origin: DeviceOrigin, input: DeviceDecision,
  studio: StudioBridge, now: () => number): Promise<DeviceResolution> {
  const unavailable = { state: 'unavailable' } as const
  const { account } = tx
  if (!origin.session || input.epoch !== account.epoch || !account.profile) return unavailable
  const row = await tx.entry(input.request)
  if (!row || row.hidden || row.epoch !== account.epoch || row.turn.id !== input.request) return unavailable
  if (row.deviceCancellation?.session === origin.session) return { state: 'cancelled' }
  const p = row.pendingDevice
  if (!p || p.session !== origin.session || row.phase !== 'pending' || account.activeDevice?.request !== row.turn.id ||
      account.activeDevice.deadline !== p.deadline || !row.deviceClaim || !await origin.active()) return unavailable
  if (p.claimedAt !== undefined) return { state: 'delivered' }
  const step = row.tools?.steps.find(s => s.name === 'device_settings_apply' && s.state === 'pending')
  if (!step || !reservedHere(row, origin.session, now()) || !await readableSource(studio, owner, row)) return unavailable
  if (input.kind === 'cancel') {
    const at = now()
    if (!reservedHere(row, origin.session, at)) return unavailable
    delete account.activeDevice
    delete row.pendingDevice
    delete row.deviceClaim
    row.deviceCancellation = { session: origin.session, at }
    step.state = 'failed'
    step.error = 'interrupted'
    // A mixed turn may already have committed other independent changes.
    row.phase = 'done'
    row.turn.reply = { status: true, text: '已取消，这项设置没有改动。', settingsChanged: row.settingsChanged }
    if (row.trace) row.trace.replySource = 'system'
    finishTrace(row, at)
    await tx.save(row)
    return { state: 'cancelled' }
  }
  if (!origin.supportsClaim || input.nonce !== p.nonce || account.version !== row.version || contextRevision(account) !== row.memoryRevision ||
      account.reminderQuestionId || account.coverQuestionId || account.lastSetting?.id !== p.last ||
      await studio.access(owner) || await studio.plan(owner) !== p.subscription) return unavailable
  const grant = deviceGrant.safeParse({ request: input.request, epoch: input.epoch, ticket: p.ticket,
    issuedAt: p.issuedAt, deadline: p.deadline, plan: p.plan })
  const at = now()
  if (!grant.success || !reservedHere(row, origin.session, at)) return unavailable
  delete p.nonce
  p.claimedAt = at
  await tx.save(row)
  return { state: 'granted', grant: grant.data }
}
