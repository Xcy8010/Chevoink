import type { AgentUIMessage } from '../../../../../shared/contracts/index.js'
import { getMessageText } from './panel-helpers'
import { projectAgentAuthorParts } from '../../../../../shared/agent-author-view.js'
import { combineRunTimings, unknownRunTiming } from '../../../../../shared/agent-timing.js'
import type { AgentRunTiming } from '../../../../../shared/contracts/agent-events.js'

export type MessageBlock = { firstId: string; lastId: string; ops: number; hasAuthorOutput: boolean; goalId?: string; runIds?: string[]; authorId?: string }

export function projectBlockTimings(messages: readonly AgentUIMessage[], blocks: Map<string, MessageBlock>, activeRunId: string | null) {
  const byRun = new Map<string, AgentRunTiming>()
  for (const message of messages) {
    const timing = message.runTiming
    if (!timing) continue
    const previous = byRun.get(message.runId)
    if (previous && (previous.sourceRunId ?? message.runId) === (timing.sourceRunId ?? message.runId)
      && (previous.lastSeq > timing.lastSeq || previous.elapsedMs !== null && timing.elapsedMs === null
        && (timing.status === 'unknown' || timing.status === 'running'))) continue
    byRun.set(message.runId, timing)
  }
  const result = new Map<string, AgentRunTiming>()
  for (const block of new Set(blocks.values())) {
    const scopes = new Map<string, AgentRunTiming>()
    for (const runId of block.runIds ?? []) {
      const stored = byRun.get(runId) ?? unknownRunTiming()
      const timing = stored.status === 'running' && (stored.sourceRunId ?? runId) !== activeRunId
        ? { ...stored, elapsedMs: null, activeSince: null, status: 'unknown' as const } : stored
      scopes.set(timing.scopeId ?? runId, timing)
    }
    result.set(block.firstId, combineRunTimings([...scopes.values()]))
  }
  return result
}

/** Internal goal dispatch records are context, never an additional author message. */
export function shouldRenderAuthorMessage(message: AgentUIMessage): boolean {
  return message.role === 'user' && !message.goalContinuation
}

/** Pure presentation projection: never mutates messages or changes run state. */
export function projectMessages(messages: readonly AgentUIMessage[]) {
  const blockInfoById = new Map<string, MessageBlock>()
  const blockByAuthorId = new Map<string, MessageBlock>()
  const modelChanges = new Map<string, NonNullable<AgentUIMessage['requestModel']>>()
  let previousModel: AgentUIMessage['requestModel']
  let lastUserId: string | undefined
  let authorId: string | undefined
  let ids: string[] = []
  let assistantIds: string[] = []
  let goalId: string | null = null
  let ops = 0
  let hasAuthorOutput = false
  let runIds = new Set<string>()
  let recentConversationText = ''
  let lastAssistantId: string | undefined
  const flush = () => {
    if (assistantIds.length > 0) {
      const block: MessageBlock = { firstId: assistantIds[0], lastId: assistantIds[assistantIds.length - 1], ops, hasAuthorOutput, runIds: [...runIds], ...(goalId ? { goalId } : {}), ...(authorId ? { authorId } : {}) }
      for (const id of ids) blockInfoById.set(id, block)
      if (authorId) blockByAuthorId.set(authorId, block)
      authorId = undefined
    }
    ids = []
    assistantIds = []
    goalId = null
    ops = 0
    hasAuthorOutput = false
    runIds = new Set()
  }
  for (const message of messages) {
    if (shouldRenderAuthorMessage(message)) lastUserId = message.id
    if (message.role === 'assistant') {
      // A run boundary is not a goal boundary. Explicit ordinary/new-goal
      // ownership still separates adjacent assistant messages.
      if (ids.length > 0 && (message.goalId ?? null) !== goalId) flush()
      goalId = message.goalId ?? null
      ids.push(message.id)
      runIds.add(message.runId)
      assistantIds.push(message.id)
      lastAssistantId = message.id
      for (const part of projectAgentAuthorParts(message.parts, false, { includePreparing: true })) {
        if (part.type === 'tool-call') ops++
        if (part.type === 'text' || part.type === 'context-compaction' || (part.type === 'tool-call' && !part.subagentCallId)) hasAuthorOutput = true
      }
    } else if (message.liveInput) {
      runIds.add(message.runId)
    } else if (message.goalContinuation && message.goalId) {
      if (ids.length > 0 && message.goalId !== goalId) flush()
      goalId = message.goalId
      ids.push(message.id)
      runIds.add(message.runId)
    } else {
      flush()
      authorId = message.id
      const current = message.requestModel
      const before = previousModel ?? message.previousRequestModel
      if (current?.picked && before && (before.modelTier !== current.modelTier
        || before.customModelId !== current.customModelId)) modelChanges.set(message.id, before)
      if (current) previousModel = current
    }
  }
  flush()
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].goalContinuation) continue
    const text = getMessageText(messages[index].parts, messages[index].role).replace(/\s+/g, ' ').trim()
    if (text) {
      recentConversationText = text.slice(0, 1000)
      break
    }
  }
  return { blockInfoById, blockByAuthorId, recentConversationText, lastAssistantId, modelChanges, lastUserId }
}
