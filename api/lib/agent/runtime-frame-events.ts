import { coverSelectionTurn } from './runtime-cover-contract.js'
import { getAgentToolPresentation } from '../../../shared/agent-tool-presentation.js'
import { rejectedMemorySection } from './memory-retry-target.js'
import { z } from 'zod'
import { REVIEW_OUTCOMES } from '../../../shared/review-lifecycle.js'
import type { AgentExecutionOutbox } from '@prisma/client'
import type { AgentStreamEventBody, AgentToolDisplayPayload, AgentMessagePart, AgentRollbackSnapshot } from '../../../shared/contracts/index.js'
import { appendAgentFinalTextAfterTools } from '../../../shared/agent-author-view.js'
import { normalizeAgentFinalText, prependAgentActivityTitle, readAgentActivityTitle, visibleAgentActivityTitle } from '../../../shared/agent-activity-title.js'
import { formatFullContentRefusal, isFullContentRefusal, usesAgentContentPolicy } from '../generative-content-policy.js'
import { argumentRepairTools, pendingDraftRepair } from './tool-turn-history.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { projectReviewWriteDeferral } from './runtime-review-deferral.js'
import { formatNovelSetupRecap, hasNovelDirectionDelivery, isNovelSetupAuthorityFailure, NOVEL_SETUP_BLOCKED_NOTICE, novelSetupNotice, novelSetupRecapSchema } from './novel-initialization.js'
import { failedToolResultSchema, hasAnsweredQuestionBatch } from './runtime-reducer.js'
import { LEGACY_QUESTION_CANCELLED_NOTICE, LEGACY_QUESTION_TIMEOUT_NOTICE, QUESTION_CANCELLED_NOTICE, QUESTION_TIMEOUT_NOTICE } from './tools/interact-tools.js'
import { isDurablePublicWebOperation, projectDurablePublicWeb } from './runtime-public-web.js'
import { semanticHistoryDigest } from './semantic-compaction.js'
import { isChapterBodyWriter } from './saved-chapter-work.js'
import { readSavedChapterWrapUp } from './writing-scope.js'

export const durableMessageId = (rootId: string, turn: number, liveReply = false) => `${liveReply ? 'live-reply' : 'dm'}-${runtimeJson({ rootId, turn }).hash.slice(0, 48)}`
const sourceSchema = z.object({ revision: z.number().int().nonnegative(), snapshotHash: z.string(), previousHash: z.string().nullable() }).strict()
const operationInput = z.object({ input: z.object({ callId: z.string(), args: z.unknown() }) })
const historyRollback = z.object({ toolResult: z.object({ snapshot: z.object({ target: z.enum(['chapter', 'novel']),
  targetId: z.string(), field: z.string(), previousValue: z.string().nullable() }).optional() }) })
const reviewedChapterSchema = z.object({ chapterId: z.string().min(1), revision: z.number().int().nonnegative() })

/** The existing history table is the UI projection, not execution authority.
 * Caller holds the root lock and commits this with the source projection marker. */
export async function persistProjectedMessages(tx: RuntimeTx, source: AgentExecutionOutbox, sessionId: string, bodies: AgentStreamEventBody[]) {
  for (const body of bodies) {
    if (!['message.start', 'activity.title', 'context.compaction', 'reasoning.delta', 'text.final', 'tool.call', 'tool.result'].includes(body.type) || !('messageId' in body)) continue
    const old = await tx.agentMessage.findUnique({ where: { id: body.messageId }, include: { run: { select: { taskRootId: true } } } })
    if (old && (old.sessionId !== sessionId || old.role !== 'assistant' || old.run.taskRootId !== source.taskRootId)) {
      return runtimeError('RUNTIME_SCOPE_MISMATCH', '历史消息不属于原持久任务，不能覆盖。')
    }
    let parts = (old?.parts ?? []) as unknown as AgentMessagePart[]
    if (body.type === 'context.compaction') {
      const receipt = z.object({ historyDigest: semanticHistoryDigest }).safeParse(source.payload)
      parts = [{ type: 'context-compaction', state: body.state,
        ...(body.state === 'completed' && receipt.success ? { historyDigest: receipt.data.historyDigest } : {}) }]
    } else if (body.type === 'activity.title') {
      parts = prependAgentActivityTitle(parts, body.title)
    } else if (body.type === 'reasoning.delta') {
      const existing = parts.find(part => part.type === 'reasoning')
      parts = existing ? parts.map(part => part === existing ? { ...existing, text: existing.text + body.delta } : part)
        : [...parts, { type: 'reasoning', text: body.delta }]
    } else if (body.type === 'text.final' && body.afterTools && !body.asReasoning) {
      parts = appendAgentFinalTextAfterTools(parts, body.text)
    } else if (body.type === 'text.final') {
      parts = parts.filter(part => part.type !== 'text')
      if (body.text) parts = [...parts, { type: body.asReasoning ? 'reasoning' : 'text', text: body.text }]
    } else if (body.type === 'tool.call') {
      const index = parts.findIndex(part => part.type === 'tool-call' && part.callId === body.callId)
      if (index < 0) parts = [...parts, { type: 'tool-call', callId: body.callId, toolName: body.toolName, title: body.title, args: body.args ?? null, status: 'running', ...(body.importWaiting ? { importWaiting: body.importWaiting } : {}) }]
      else parts = parts.map((part, at) => at === index && part.type === 'tool-call'
        ? { ...part, title: body.title, toolName: body.toolName, args: body.args ?? part.args, ...(body.importWaiting ? { importWaiting: body.importWaiting } : {}) } : part)
    } else if (body.type === 'tool.result') {
      const index = parts.findIndex(part => part.type === 'tool-call' && part.callId === body.callId)
      let snapshot: AgentRollbackSnapshot | undefined
      if (body.ok && source.type === 'execution.state.saved') {
        const position = sourceSchema.parse(source.payload)
        const previous = await readExecutionFrame(tx, source.taskRootId, position.revision - 1)
        const receipt = await tx.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: previous.state.pendingOperationId! } })
        snapshot = historyRollback.parse(receipt.result).toolResult.snapshot
      }
      const result = { status: body.ok ? 'success' as const : 'failed' as const, summary: body.summary,
        ...(body.toolName !== 'continuity_validate' && body.toolName !== 'chapter_bridge_commit' && body.reviewOutcome ? { reviewOutcome: body.reviewOutcome } : {}),
        ...(body.reviewedChapter ? { reviewedChapter: body.reviewedChapter } : {}),
        ...(body.durationMs !== undefined ? { durationMs: body.durationMs } : {}), ...(body.display ? { display: body.display } : {}),
        ...(snapshot ? { snapshot } : {}) }
      if (index < 0) parts = [...parts, { type: 'tool-call', callId: body.callId, toolName: body.toolName, title: body.toolName, args: null, ...result }]
      else parts = parts.map((part, at) => at === index && part.type === 'tool-call' ? { ...part, ...result } : part)
    }
    await tx.agentMessage.upsert({ where: { id: body.messageId },
      create: { id: body.messageId, runId: source.runId, sessionId, role: 'assistant', parts: runtimeJson(parts).value, createdAt: source.createdAt },
      update: { parts: runtimeJson(parts).value } })
  }
}

/** Only committed execution frames drive final UI content, not partial provider
 * receipts or a model's declaration of task completion. */
export async function projectExecutionFrame(tx: RuntimeTx, source: AgentExecutionOutbox,
  batchHead?: Awaited<ReturnType<typeof readExecutionStateInTransaction>>): Promise<AgentStreamEventBody[]> {
  const parsed = sourceSchema.safeParse(source.payload)
  if (!parsed.success || source.type !== 'execution.state.saved' || source.eventKey !== `state:${source.taskRootId}:${parsed.data.revision}`) return runtimeError('RUNTIME_RECEIPT_INVALID', '执行帧事件源无效。')
  const frame = await readExecutionFrame(tx, source.taskRootId, parsed.data.revision)
  if (frame.snapshotHash !== parsed.data.snapshotHash) runtimeError('RUNTIME_RECEIPT_INVALID', '执行帧事件摘要不一致。')
  const current = batchHead ?? await readExecutionStateInTransaction(tx, source.taskRootId)
  if (current.root.id !== source.taskRootId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '历史事件不属于当前任务。')
  if (frame.revision === 0) return [{ type: 'run.started', agent: { type: current.configuration.agentType, title: 'Chevoink Agent',
    model: current.configuration.model.modelName ?? current.configuration.model.tier }, mode: current.configuration.mode, title: '创作任务' }]
  const previous = await readExecutionFrame(tx, source.taskRootId, frame.revision - 1)
  const messageId = durableMessageId(source.taskRootId, frame.state.turn, frame.state.liveInputPhase === 'reply')
  const deferred = await projectReviewWriteDeferral(tx, source.taskRootId, previous, frame, messageId)
  if (deferred) return deferred
  if (frame.state.phase === 'awaiting_operation' && previous.state.pendingOperationId !== frame.state.pendingOperationId) {
    const operation = await tx.agentOperation.findFirst({ where: { id: frame.state.pendingOperationId!, taskRootId: source.taskRootId } })
    if (!operation || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '待执行操作事件缺少原输入。')
    if (isDurablePublicWebOperation(operation)) return projectDurablePublicWeb(operation, previous, frame)
    if (operation.kind === 'provider') return [{ type: 'message.start', messageId, role: 'assistant' }, { type: 'execution.progress', revision: frame.revision, stage: 'model' }]
    if (operation.kind === 'tool') {
      if (operation.action === 'ask_user') return [{ type: 'execution.progress', revision: frame.revision, stage: 'tool' }]
      const input = operationInput.safeParse(operation.inputSnapshot)
      if (!input.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '工具事件缺少原调用身份。')
      const { humanizeAgentVisibleText } = await import('./visible-text.js')
      const grant = (await import('./native-tool-policy.js')).readNativeToolAdmission(operation)?.grant
        ?? current.configuration.toolAuthority.find(item => item.name === operation.action)
      return [{ type: 'tool.call', messageId, callId: input.data.input.callId, toolName: operation.action,
        title: humanizeAgentVisibleText(operation.action), args: (operation.action === 'memory_save' && rejectedMemorySection(operation.inputSnapshot)?.args) || input.data.input.args, autoApproved: grant?.permission === 'allow' && !grant.alwaysConfirm }]
    }
  }
  if (previous.state.phase === 'awaiting_operation' && frame.state.phase === 'idle') {
    const [appended, ...followup] = frame.state.messages.slice(previous.state.messages.length)
    if (!appended) {
      // A rejected or never-sent request produced no assistant message. Only
      // its verified cursor reset can be presented as model progress.
      if (previous.state.pendingOperationId && previous.snapshotHash === frame.previousHash
        && runtimeJson({ ...previous.state, phase: 'idle', pendingOperationId: null }).hash === frame.snapshotHash
        && await (await import('./runtime-model-failover.js')).isRecordedModelRetry(tx, source.taskRootId,
          previous.state.pendingOperationId, source.sequence)) {
        return [{ type: 'execution.progress', revision: frame.revision, stage: 'model' }]
      }
      return runtimeError('RUNTIME_RECEIPT_INVALID', '执行归约事件不符合消息追加合同。')
    }
    if (appended.role === 'user') {
      const operation = await tx.agentOperation.findFirst({ where: { id: previous.state.pendingOperationId!, taskRootId: source.taskRootId },
        include: { effectReceipt: true } })
      if (operation && isDurablePublicWebOperation(operation)) {
        if (operation.status !== 'succeeded' || !operation.effectReceipt || runtimeJson(operation.effectReceipt.result).hash !== operation.effectReceipt.resultHash) {
          return runtimeError('RUNTIME_RECEIPT_INVALID', '平台查证事件缺少原回执。')
        }
        return projectDurablePublicWeb(operation, previous, frame, operation.effectReceipt)
      }
    }
    const { humanizeAgentVisibleText } = await import('./visible-text.js')
    if (appended.role === 'assistant') {
      if (followup.length) return runtimeError('RUNTIME_RECEIPT_INVALID', '模型归约事件不符合消息追加合同。')
      const events: AgentStreamEventBody[] = []
      const raw = appended.content ?? ''
      if (!appended.toolCalls?.length && usesAgentContentPolicy(previous.state.messages) && isFullContentRefusal(raw)) {
        return [{ type: 'text.final', messageId, text: formatFullContentRefusal(raw), asReasoning: false, replyOnly: true }]
      }
      // A tool-free correction answer may still be superseded. Only a
      // terminal decision can publish it; ordinary replies keep streaming.
      if (!appended.toolCalls?.length && previous.state.liveInputPhase !== 'reply' && (argumentRepairTools(previous.state.messages).length
        || pendingDraftRepair(previous.state.messages))) {
        return [{ type: 'execution.progress', revision: frame.revision, stage: 'model' }]
      }
      const toolCall = appended.toolCalls?.find(call => call.name !== 'task_respond')
      const metadata = toolCall ? readAgentActivityTitle(raw) : { text: normalizeAgentFinalText(raw) }
      const title = metadata.title && visibleAgentActivityTitle(metadata.title)
      const wrapUp = previous.state.liveInputPhase !== 'reply' && !toolCall && previous.state.messages.some(message => message.role === 'assistant' && message.toolCalls?.some(call => isChapterBodyWriter(call.name)))
        ? await readSavedChapterWrapUp(tx, { runId: source.runId, novelId: current.root.novelId, userId: current.root.userId }, metadata.text)
        : undefined
      let prose = humanizeAgentVisibleText(wrapUp ?? metadata.text)
      // A tool-only first turn can omit its opening. Describe only the actual
      // first operation, never infer completion or write into model history.
      if (!prose.trim() && toolCall && frame.state.turn === 1 && toolCall.name !== 'ask_user') {
        const binding = await tx.agentGoalExecution.findUnique({ where: { runId: source.runId },
          select: { trigger: true, goalId: true, goalRevision: true } })
        if (binding && binding.trigger !== 'subagent') {
          const revision = await tx.agentGoalRevision.findUniqueOrThrow({ where: {
            goalId_revision: { goalId: binding.goalId, revision: binding.goalRevision },
          }, select: { objective: true } })
          if (!/(?:不要|无需|不必|省略|别).{0,6}(?:汇报|过程|进度|开场)|只(?:要|输出|回复)正文/u.test(revision.objective)) {
            const action = title ?? getAgentToolPresentation(toolCall.name).label
            prose = '我先' + action.replace(/^正在/u, '') + '。'
          }
        }
      }
      if (title) events.push({ type: 'activity.title', messageId, title })
      if (appended.reasoning) events.push({ type: 'reasoning.delta', messageId, delta: appended.reasoning })
      // A reply with no pending calls can be visible before completion is committed.
      // This only controls the waiting animation, never the run lifecycle.
      events.push({ type: 'text.final', messageId, text: prose, asReasoning: false,
        ...(!appended.toolCalls?.length && previous.state.liveInputPhase !== 'reply' && prose.trim() ? { replyOnly: true as const } : {}) })
      return events
    }
    if (appended.role === 'tool') {
      const operation = await tx.agentOperation.findFirst({ where: { id: previous.state.pendingOperationId!, taskRootId: source.taskRootId }, include: { effectReceipt: true } })
      if (operation && !followup.length && ['quality_analyze', 'continuity_validate'].includes(operation.action)) {
        const { missingReviewNotice, recordedMissingReview } = await import('./runtime-missing-review.js')
        if (appended.content === missingReviewNotice) {
          if (!await recordedMissingReview(tx, operation, previous.snapshotHash, appended.toolCallId))
            return runtimeError('RUNTIME_RECEIPT_INVALID', '检查状态缺少原操作记录。')
          return [{ type: 'tool.result', messageId, callId: appended.toolCallId, toolName: operation.action, ok: false,
            reviewOutcome: 'provider_unresolved', summary: '检查回执尚未确认', durationMs: 0 }]
        }
      }
      const receipt = operation?.effectReceipt
      const parsedResult = z.object({ code: z.string().optional(), toolResult: z.object({ output: z.string().optional(), summary: z.string(), failureCode: z.string().optional(), reviewOutcome: z.enum(REVIEW_OUTCOMES).optional(), display: z.unknown().optional(), outcome: z.literal('failed').optional(), questionTimedOut: z.literal(true).optional(),
        questionCancelled: z.literal(true).optional(), questionCancellationVersion: z.literal(2).optional(), novelSetupRecap: novelSetupRecapSchema.optional(),
        reviewRequestFinished: z.unknown().optional() }) }).safeParse(receipt?.result)
      if (!operation || !receipt || !parsedResult.success || !['succeeded', 'failed'].includes(operation.status)
        || runtimeJson(receipt.result).hash !== receipt.resultHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '工具结果事件缺少完整回执。')
      const last = followup.at(-1)
      const terminal = last?.role === 'assistant' ? last : undefined
      const recap = terminal?.localCompletion?.kind === 'novel_setup' ? parsedResult.data.toolResult.novelSetupRecap : undefined
      if (followup.length) {
        const args = operationInput.parse(operation.inputSnapshot).input.args
        const direction = z.object({ purpose: z.literal('novel_direction') }).safeParse(args).success
          && z.object({ kind: z.literal('question'), answer: z.string().min(1) }).safeParse(parsedResult.data.toolResult.display).success
        const answeredBatch = hasAnsweredQuestionBatch(args, parsedResult.data.toolResult.display)
        const title = z.object({ title: z.string().trim().min(1) }).safeParse(args)
        const blocked = terminal?.localCompletion?.kind === 'novel_setup_blocked'
        const selection = operation.action === 'cover_generate'
          ? coverSelectionTurn(operation.id, operation.inputSnapshot, receipt.result, appended.toolCallId) : undefined
        let validTerminal = Boolean(selection && terminal && runtimeJson(terminal).hash === runtimeJson(selection).hash)
        if (terminal?.localCompletion?.operationId === operation.id && !terminal.toolCalls?.length) {
          if (blocked) {
            const failure = failedToolResultSchema.safeParse(receipt.result)
            const spec = taskSpecSchema.safeParse(current.originalSpec).data
            validTerminal = failure.success && isNovelSetupAuthorityFailure(operation.action, failure.data.code)
              && spec?.scope.novelInitializationProtocol === 2 && hasNovelDirectionDelivery(spec)
              && terminal.content === NOVEL_SETUP_BLOCKED_NOTICE
          } else if (terminal.localCompletion.kind === 'attachment_import') {
            validTerminal = operation.action === 'novel_import' && !!current.configuration.initialImportUrl
              && z.object({ importBoundary: z.literal(true) }).safeParse(receipt.result).success
              && terminal.content === parsedResult.data.toolResult.output
          } else if (terminal.localCompletion.kind === 'question_timeout') {
            validTerminal = operation.action === 'ask_user' && parsedResult.data.toolResult.questionTimedOut === true
              && (terminal.content === QUESTION_TIMEOUT_NOTICE || terminal.content === LEGACY_QUESTION_TIMEOUT_NOTICE)
          } else if (terminal.localCompletion.kind === 'question_cancelled' || terminal.localCompletion.kind === 'question_unanswered') {
            const result = parsedResult.data.toolResult
            const unanswered = result.questionCancellationVersion === 2
            validTerminal = operation.action === 'ask_user' && result.questionCancelled === true
              && unanswered === (terminal.localCompletion.kind === 'question_unanswered')
              && (!unanswered || typeof result.output === 'string')
              && (unanswered ? terminal.content === result.output : terminal.content === QUESTION_CANCELLED_NOTICE || terminal.content === LEGACY_QUESTION_CANCELLED_NOTICE)
          } else {
            validTerminal = ['novel_create', 'novel_update_meta'].includes(operation.action) && title.success
              && terminal.content === (recap ? formatNovelSetupRecap(recap) : novelSetupNotice(title.data.title))
          }
        }
        const skipped = terminal ? followup.slice(0, -1) : followup
        let assistantIndex = previous.state.messages.length - 1
        while (previous.state.messages[assistantIndex]?.role === 'tool') assistantIndex--
        const assistant = previous.state.messages[assistantIndex]
        const answered = new Set(previous.state.messages.slice(assistantIndex + 1)
          .flatMap(message => message.role === 'tool' ? [message.toolCallId] : []))
        const expected = assistant?.role === 'assistant'
          ? assistant.toolCalls?.filter(call => call.id !== appended.toolCallId && !answered.has(call.id)).map(call => call.id) ?? [] : []
        if (operation.status !== (blocked ? 'failed' : 'succeeded') || (terminal ? !validTerminal : operation.action !== 'ask_user' || (!direction && !answeredBatch))
          || runtimeJson(frame.state.messages.slice(0, previous.state.messages.length)).hash !== runtimeJson(previous.state.messages).hash
          || skipped.length !== expected.length || skipped.some((message, index) => message.role !== 'tool' || message.toolCallId !== expected[index])) {
          return runtimeError('RUNTIME_RECEIPT_INVALID', '本轮收尾与原工具回执不一致。')
        }
      }
      const reviewedChapter = reviewedChapterSchema.safeParse(parsedResult.data.toolResult.reviewRequestFinished).data
      return [{ type: 'tool.result', messageId, callId: appended.toolCallId, toolName: operation.action, ok: operation.status === 'succeeded' && parsedResult.data.toolResult.outcome !== 'failed',
        summary: humanizeAgentVisibleText(parsedResult.data.toolResult.summary), durationMs: Math.max(0, receipt.createdAt.getTime() - operation.createdAt.getTime()),
        ...(operation.action !== 'continuity_validate' && operation.action !== 'chapter_bridge_commit' && parsedResult.data.toolResult.reviewOutcome ? { reviewOutcome: parsedResult.data.toolResult.reviewOutcome } : {}),
        ...(reviewedChapter ? { reviewedChapter } : {}),
        ...(parsedResult.data.code || parsedResult.data.toolResult.failureCode ? { failureCode: parsedResult.data.code ?? parsedResult.data.toolResult.failureCode } : {}),
        ...(operation.status === 'succeeded' && parsedResult.data.toolResult.display ? { display: parsedResult.data.toolResult.display as AgentToolDisplayPayload } : {}) },
      ...(terminal?.content ? [{ type: 'text.final' as const, messageId, text: terminal.content, asReasoning: false, afterTools: true as const, replyOnly: true as const }] : [])]
    }
  }
  return [{ type: 'execution.progress', revision: frame.revision, stage: frame.state.phase === 'completed' ? 'finalizing' : 'checkpoint' }]
}
