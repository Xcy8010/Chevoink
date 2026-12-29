import type { AgentUIMessage, AuthorRequestModel } from '../../../shared/contracts/agent-events.js'
import { creditModelTierSchema } from '../../../shared/contracts/model-tier.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'

type RequestRun = { startRequest: unknown; modelTier?: string; customModelId?: string | null }
type MessageRecord = { id: string; role: string; run: RequestRun & { userId: string; messages: Array<{ id: string }> } }
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

export function authorRequestModel(run: RequestRun): AuthorRequestModel | undefined {
  // A later retry can update the run. Keep the original request's identity.
  const saved = object(run.startRequest)
  // Direct reset-card commands create a transcript without invoking a model.
  if (saved && !saved.newTask && !saved.selection && !saved.publicWebQuestion && !saved.pinnedSubagentId
    && !(Array.isArray(saved.attachments) && saved.attachments.length)
    && typeof saved.prompt === 'string' && readCreditResetCardCommand(saved.prompt)) return
  const tier = creditModelTierSchema.safeParse(saved?.modelTier ?? run.modelTier)
  if (!tier.success) return
  const id = saved?.modelTier ? saved.customModelId : run.customModelId
  if (tier.data === 'custom' && (typeof id !== 'string' || !id)) return
  return {
    modelTier: tier.data,
    ...(tier.data === 'custom' && typeof id === 'string' ? { customModelId: id } : {}),
    ...(saved?.composerModelPicked === true && saved.modelSelectionExplicit === true ? { picked: true } : {}),
  }
}

export function historyRequestSource(record: MessageRecord) {
  const saved = object(record.run.startRequest)
  const steering = object(saved?.authorSteering)
  return steering?.sourceMessageId === record.id ? object(steering.admission) : record.run.messages[0]?.id === record.id ? saved : null
}

/** Read-only correlation from an already-owned, persisted admission. No request authority is inferred. */
export function historyClientRequest(record: MessageRecord, userId: string): Pick<AgentUIMessage, 'clientRequestId' | 'liveInput' | 'requestModel'> {
  if (record.role !== 'user' || record.run.userId !== userId) return {}
  if (record.id.startsWith('live-')) return { liveInput: true, clientRequestId: record.id.slice(5) }
  const first = record.run.messages[0]?.id === record.id
  const source = historyRequestSource(record)
  const requestModel = first ? authorRequestModel(record.run) : undefined
  return {
    ...(typeof source?.clientRequestId === 'string' ? { clientRequestId: source.clientRequestId } : {}),
    ...(requestModel ? { requestModel } : {}),
  }
}
