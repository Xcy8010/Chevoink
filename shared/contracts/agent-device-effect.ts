import { z } from 'zod'

export const deviceEffectIntentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('model') }).strict(),
  z.object({ kind: z.literal('finish') }).strict(),
  z.object({ kind: z.literal('tool'), callId: z.string().min(1).max(160) }).strict(),
  z.object({ kind: z.literal('reconcile'), operationId: z.string().min(1).max(64) }).strict(),
])
export type DeviceEffectIntent = z.infer<typeof deviceEffectIntentSchema>

export type DeviceTurnSummary = {
  phase: 'idle' | 'awaiting_operation' | 'completed'
  pendingOperationId: string | null
  chapterWork?: boolean
  modelToolWork?: boolean
  tailRole: 'assistant' | 'other'
  proposalIds: string[]
  answeredIds: string[]
}

export type DeviceEffectCursor = {
  revision: number
  snapshotHash: string
  turn: DeviceTurnSummary
}

export function nextDeviceEffect(turn: DeviceTurnSummary): DeviceEffectIntent {
  if (turn.phase === 'awaiting_operation' && turn.pendingOperationId) {
    return { kind: 'reconcile', operationId: turn.pendingOperationId }
  }
  if (turn.phase === 'completed') return { kind: 'finish' }
  const answered = new Set(turn.answeredIds)
  const callId = turn.proposalIds.find(id => !answered.has(id))
  if (callId) return { kind: 'tool', callId }
  return turn.tailRole === 'assistant' ? { kind: 'finish' } : { kind: 'model' }
}
