import type { StartAgentLoopRunRequest } from './index.js'

export type AgentQueuedRequestView = {
  id: string
  sessionId: string
  prompt: string
  attachmentCount: number
  status: string
  revision: number
  error: string | null
}
export type AgentHistoryHead = {
  latestRunId: string | null
  latestRunStatus: import('./models.js').AgentRunStatus | null
  historyRevision: string
}
export type AgentQueueSnapshot = {
  items: AgentQueuedRequestView[]
  liveInputMessageId?: string
  /** The latest recorded live input is a bare continuation, without any selection or attachment. */
  liveInputContinuationId?: string
  latestRunId: string | null
  latestRunStatus?: import('./models.js').AgentRunStatus | null
  historyRevision?: string
}
export type AgentQueueAction = 'edit' | 'delete' | 'steer' | 'new' | 'fork'
export type EnqueueAgentRequest = { id: string; input: StartAgentLoopRunRequest; targetRunId?: string; requireActiveOnly?: true }
export type EnqueueAgentResult = { id: string; targetRunId?: string; messageId?: string; messageCreatedAt?: string }

// A bare acknowledgment adds no new work. Do not infer this from any
// sentence that also supplies instructions, a selection or an attachment.
export function isPlainRunContinuation(input: Pick<StartAgentLoopRunRequest, 'prompt' | 'attachments' | 'selection'>) {
  return !input.selection && !input.attachments?.length
    && /^(?:请继续|继续|please continue|continue)[。！!.]?$/iu.test(input.prompt.trim())
}
