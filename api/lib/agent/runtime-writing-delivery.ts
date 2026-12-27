import { unfinishedBatch } from './write-batch-progress.js'
import { randomUUID } from 'node:crypto'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { readWritingTodoSyncDelivery } from './runtime-writing-todo.js'
import { runtimeJson } from './runtime-common.js'
import { withManuscriptRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { readCompletedWritingDelivery } from './writing-scope.js'
import { readLimitedWritingDelivery, limitedReviewDependency } from './writing-delivery-limitations.js'
import { missingReviewEvidence } from './runtime-missing-review.js'
import { readDurableTodoItems } from './tools/durable-todo.js'
import { completedWritingTodoGuidance } from './tools/todo-tools.js'
import { CHAPTER_MEMORY_GUIDANCE, CHAPTER_MEMORY_MARKER, CHAPTER_MEMORY_TOOLS } from './tool-execution-guidance.js'
import { readEffectiveNativeTooling } from './native-tool-policy.js'
import { isAgent2FeatureEnabled } from '../agent2-feature-flags.js'

/** Append a server-projected candidate. A verified missing review may be
 * disclosed alongside saved work while its operation and usage remain open. */
export async function advanceDurableWritingDelivery(token: RunLeaseToken) {
  return withManuscriptRunLease(token, async tx => {
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
    const state = await readExecutionStateInTransaction(tx, root.id)
    if (state.frame.state.phase !== 'idle' || state.frame.state.liveInputPhase || state.frame.state.replacementDraft || unfinishedBatch(state.frame.state.writeBatches)) return null
    let assistantIndex = state.frame.state.messages.length - 1
    while (assistantIndex >= 0 && state.frame.state.messages[assistantIndex].role === 'tool') assistantIndex--
    const assistant = state.frame.state.messages[assistantIndex]
    if (assistant?.role === 'assistant' && assistant.toolCalls?.some(call => !state.frame.state.messages.slice(assistantIndex + 1).some(message => message.role === 'tool' && message.toolCallId === call.id))) return null
    const subject = { userId: token.userId, novelId: root.novelId, runId: token.runId }
    const missing = await missingReviewEvidence(tx, subject)
    const completed = missing ? null : await readCompletedWritingDelivery(tx, subject)
    const todos = await readDurableTodoItems(tx, root.id, state.frame.revision)
    const unfinishedTodos = todos.some(item => item.status === 'pending' || item.status === 'in_progress')
    if (missing && todos.some(item => (item.status === 'pending' || item.status === 'in_progress') && !limitedReviewDependency(item.content))) return null
    const todoDelivery = completed ?? (!missing && unfinishedTodos ? await readWritingTodoSyncDelivery(tx, subject, taskSpecSchema.parse(state.originalSpec)) : null)
    const limited = missing?.proof ?? (completed || todoDelivery ? null : await readLimitedWritingDelivery(tx, subject))
    const delivery = completed ?? limited
    if (!delivery && !todoDelivery) return null
    if (await tx.agentOperation.count({ where: { taskRootId: root.id, id: { notIn: missing?.operationIds ?? [] }, status: { in: ['prepared', 'dispatched', 'unknown'] } } })
      || await tx.agentProviderAttempt.count({ where: { operation: { taskRootId: root.id }, id: { notIn: missing?.attemptIds ?? [] }, status: { in: ['prepared', 'dispatched', 'unknown'] } } })) return null
    const latest = state.frame.state.messages.at(-1)
    if (todoDelivery && unfinishedTodos) {
      const content = completedWritingTodoGuidance(todos)
      if (latest?.role === 'system' && latest.content === content) return null
      const next = await saveExecutionStateInTransaction(tx, token, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
        snapshot: { ...state.frame.state, messages: [...state.frame.state.messages, { role: 'system', content }] } })
      await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: token.runId,
        eventKey: `writing-todo-sync:${root.id}:${next.revision}`, type: 'writing.todo_sync', payload: runtimeJson({ sourceRevision: state.frame.revision,
          sourceHash: state.frame.snapshotHash, revision: next.revision, snapshotHash: next.snapshotHash,
          chapters: todoDelivery.chapters.map(({ id, revision, contentHash }) => ({ id, revision, contentHash })), todos }).value } })
      return next
    }
    if (!delivery) return null
    if (latest?.role === 'assistant' && !latest.toolCalls?.length && latest.content === delivery.text) return null
    const chapters = delivery.chapters.map(({ id, revision, contentHash }) => ({ id, revision, contentHash }))
    const allowsMemory = (authority: typeof state.configuration.toolAuthority) => CHAPTER_MEMORY_TOOLS
      .every(name => authority.some(grant => grant.name === name && grant.permission === 'allow' && !grant.alwaysConfirm))
    if (!missing && !token.parent && state.configuration.mode === 'build' && state.configuration.agentType === 'orchestrator'
      && allowsMemory(state.configuration.toolAuthority) && isAgent2FeatureEnabled('memory2', token.userId)) {
      const marker = `${CHAPTER_MEMORY_MARKER}${runtimeJson(chapters).hash}]`
      const content = `${marker} 以下章节已保存：${JSON.stringify(chapters.map(({ id, revision }) => ({ id, revision })))}。只处理这些章涉及的记忆，然后交付现有稿件。\n${CHAPTER_MEMORY_GUIDANCE}`
      const messages = state.frame.state.messages
      const hasCheck = messages.some(message => message.role === 'system' && message.content?.startsWith(marker))
      const needsCheck = !hasCheck && latest?.role === 'tool'
      if (needsCheck || (hasCheck && latest?.role !== 'assistant')) {
        const { toolAuthority } = await readEffectiveNativeTooling(tx, token, state.configuration, taskSpecSchema.parse(state.originalSpec))
        if (allowsMemory(toolAuthority)) {
          if (needsCheck) return saveExecutionStateInTransaction(tx, token, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
            snapshot: { ...state.frame.state, messages: [...messages, { role: 'system', content }] } })
          // Allow lookup, saves and any needed correction before presenting
          // the exact prose. Only an ordinary final model response ends the check.
          return null
        }
      }
    }
    const proof = runtimeJson({ version: 1, chapters, text: delivery.text,
      ...(limited ? { limitedWritingDelivery: limited } : {}) })
    const next = await saveExecutionStateInTransaction(tx, token, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
      snapshot: { ...state.frame.state, messages: [...state.frame.state.messages, { role: 'assistant', content: delivery.text }] } })
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: token.runId,
      eventKey: `writing-delivery:${root.id}:${next.revision}`, type: 'writing.delivery.projected', payload: { sourceRevision: state.frame.revision,
        sourceHash: state.frame.snapshotHash, revision: next.revision, snapshotHash: next.snapshotHash, proof: proof.value, proofHash: proof.hash } } })
    return next
  }, { timeoutMs: 20_000 })
}
