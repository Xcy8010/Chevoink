import { z } from 'zod'
import { inkDeviceState } from './ink-device-settings.js'
import { displayFields, modeFields } from './ink-device-settings-undo.js'

// These are the only controls the originating device may read or change.
// One plan has one atomic write scope. Both window modes can be read together.
const mode = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('perspective'), value: z.enum(['work', 'ide']).optional() }),
  z.strictObject({ field: z.literal('creativeFreedom'), value: z.enum(['stable', 'balanced', 'bold']).optional() }),
])
export const devicePatch = inkDeviceState.omit({ undoOf: true, modified: true, outcome: true, window: true }).partial()
export const devicePlan = z.strictObject({
  patch: devicePatch.optional(),
  modes: z.array(mode).min(1).max(2).optional(),
  undo: z.strictObject({ field: z.enum([...displayFields, ...modeFields]).optional() }).optional(),
}).refine(({ patch, modes, undo }) => {
  if (Number(!!patch) + Number(!!modes) + Number(!!undo) !== 1) return false
  if (patch) return Object.keys(patch).length > 0
  return !modes || modes.length === 1 || modes[0].field !== modes[1].field && modes.every(m => !m.value)
})
export const deviceGrantLifetime = 120000
export const deviceGrant = z.strictObject({
  request: z.uuid(), epoch: z.int().nonnegative(), ticket: z.uuid(), plan: devicePlan,
  issuedAt: z.int().nonnegative(), deadline: z.int().positive(),
}).refine(({ issuedAt, deadline }) => deadline > issuedAt && deadline - issuedAt <= deviceGrantLifetime)
export type DevicePlan = z.infer<typeof devicePlan>
export type DeviceGrant = z.infer<typeof deviceGrant>

// A reservation carries no executable plan or receipt. Only its authenticated
// origin may exchange it once. Cancellation never needs the exchange secret.
export const deviceOffer = z.strictObject({ request: z.uuid(), epoch: z.int().nonnegative(), nonce: z.uuid() })
export type DeviceOffer = z.infer<typeof deviceOffer>
export const deviceDecision = z.discriminatedUnion('kind', [
  deviceOffer.extend({ kind: z.literal('claim') }),
  deviceOffer.omit({ nonce: true }).extend({ kind: z.literal('cancel') }),
])
export type DeviceDecision = z.infer<typeof deviceDecision>
export type DeviceResolution = { state: 'granted'; grant: DeviceGrant } |
  { state: 'cancelled' | 'delivered' | 'unavailable' }
