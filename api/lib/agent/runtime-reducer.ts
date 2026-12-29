import { declineBatch, recordWritePart } from './write-batch-progress.js'
import { localStyleSelection, styleFollowup } from './style-selection.js'
import { coverSelectionTurn } from './runtime-cover-contract.js'
import { originalPrompt } from './original-request.js'
import { requestsCoverWork } from './cover-generation-authority.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { liveAttachmentCall } from './runtime-live-attachments.js'
import { agentQuestionPromptsSchema } from '../../../shared/contracts/schemas.js'
import { hasRetiredNativeArguments, verifiedAssistantToolViews } from './runtime-tool-view.js'
import { parseToolArgsTolerant } from './tool-argument-parser.js'
import { isDraftReferenceRead } from './tool-turn-history.js'
import { nextPart } from './replacement-draft.js'
import { z } from 'zod'
import { runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { durableChatResultSchema, projectDurableAssistantResult } from './runtime-common.js'
import { readExecutionFrame, readExecutionStateInTransaction, saveExecutionState, saveExecutionStateInTransaction, type executionSnapshotSchema } from './runtime-state.js'
import { argumentNormalizationSchema, toolRejectionSchema } from './runtime-tool-cursor.js'
import { readToolApprovalOutcome } from './runtime-approval.js'
import { PERSONALIZATION_WRITE_ACTIONS } from './personalization-operations.js'
import { readObservedBaseline } from './runtime-observed-baseline.js'
import { formatDurableToolObservation, formatReferencedToolObservation, TOOL_OBSERVATION_INLINE_BYTES } from './runtime-common.js'
import { executionContextReadForTask } from './tools/task-context-tools.js'
import { toOpenAIParameters, toOpenAIToolPresentation } from './tool-schema.js'
import { toolHistoryReceiptSchema, trackModelHistoryReceipt } from './runtime-model-history.js'
import { formatNovelSetupRecap, hasNovelDirectionDelivery, isNovelSetupAuthorityFailure, NOVEL_SETUP_BLOCKED_NOTICE, novelSetupNotice, novelSetupRecapSchema } from './novel-initialization.js'
import { QUESTION_CANCELLED_NOTICE, QUESTION_TIMEOUT_NOTICE } from './tools/interact-tools.js'
import { hasSetupPredictionField, modelNovelSetupNextPrompt } from './next-prompt.js'
export { formatDurableToolObservation } from './runtime-common.js'

type Message = z.infer<typeof executionSnapshotSchema>['messages'][number]
const successfulModel = z.object({ outcome: z.literal('succeeded'), result: durableChatResultSchema }).strict()
const toolInput = z.object({ input: z.object({ callId: z.string().min(1), args: z.record(z.string(), z.unknown()), normalization: argumentNormalizationSchema.optional(), rejection: toolRejectionSchema.optional() }) })
const writtenChapter = z.object({ kind: z.literal('chapterDiff'), chapterId: z.string(), revision: z.number().int().nonnegative(), appliedDirectly: z.literal(true) })
const toolResult = z.object({ toolResult: z.object({ output: z.string(), summary: z.string().optional(),
  observedState: z.unknown().optional(),
  questionTimedOut: z.literal(true).optional(), questionCancelled: z.literal(true).optional(),
  questionCancellationVersion: z.literal(2).optional(), display: z.unknown().optional(), novelSetupRecap: novelSetupRecapSchema.optional() }) })
export const failedToolResultSchema = z.object({ outcome: z.literal('failed'), effectApplied: z.literal(false), code: z.string(), argumentRejected: z.literal(true).optional(),
  toolResult: z.object({ output: z.string(), summary: z.string() }) }).strict()

/** Project a saved failure without dropping its machine-readable cause. */
export function readFailedToolResult(value: unknown) {
  const failure = failedToolResultSchema.parse(value)
  return { ...failure.toolResult, outcome: 'failed' as const, failureCode: failure.code }
}

export function hasAnsweredQuestionBatch(args: unknown, display: unknown) {
  const requested = z.object({ questions: agentQuestionPromptsSchema }).safeParse(args)
  const answered = z.object({ kind: z.literal('question'), answer: z.string(), answers: z.array(z.string().min(1)) }).safeParse(display)
  return requested.success && answered.success && requested.data.questions.length === answered.data.answers.length
    && answered.data.answers[0] === answered.data.answer
}

/** Reduce a specific saved pending frame, never the latest conversational summary.
 * A retry names the same revision/hash/operation, even after the head has moved.
 * Children validate and append under one parent/child lease transaction. Main
 * runs retain separate receipt-read and CAS transactions. Neither path nests
 * lease/root transactions or performs provider calls or settlement here.
 * This is context recovery, not completion proof, authorization, or billing. */
export async function reduceExecutionReceipt(token: RunLeaseToken, input: {
  expectedRevision: number; expectedHash: string; operationId: string
}) {
  const lease = { ...token }, cursor = { ...input }
  if (!Number.isSafeInteger(cursor.expectedRevision) || cursor.expectedRevision < 0
    || !/^[a-f0-9]{64}$/.test(cursor.expectedHash)) runtimeError('RUNTIME_STATE_INVALID', '回执归约位置无效。')
  const reduce = async (tx: RuntimeTx) => {
    const current = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const frame = current.frame.revision === cursor.expectedRevision ? current.frame
      : await readExecutionFrame(tx, lease.taskRootId, cursor.expectedRevision)
    if (frame.snapshotHash !== cursor.expectedHash || frame.state.phase !== 'awaiting_operation'
      || frame.state.pendingOperationId !== cursor.operationId) runtimeError('RUNTIME_STATE_CONFLICT', '回执与原待执行位置不一致。')
    const operation = await tx.agentOperation.findFirst({ where: { id: cursor.operationId, taskRootId: lease.taskRootId }, include: { effectReceipt: true } })
    if (!operation || (operation.status !== 'succeeded' && !(operation.kind === 'tool' && operation.status === 'failed'))) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原操作没有确认终态，不能将部分结果当成交付。')
    if (!operation.inputSnapshot || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原操作输入损坏。')
    let appended: Message
    let liveAttachments = frame.state.liveInputAttachments
    const followup: Message[] = []
    let emptyProviderReasoning = false
    let baselineRepair = false
    let closeDraft = false
    let batches = frame.state.writeBatches
    if (operation.kind === 'provider') {
      const attempts = await tx.agentProviderAttempt.findMany({ where: { operationId: operation.id, status: 'succeeded', dispatchedAt: { not: null } }, take: 2 })
      if (attempts.length !== 1) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '模型成功回执不唯一，不能猜测采用哪次结果。')
      const attempt = attempts[0], parsed = successfulModel.safeParse(attempt.result)
      if (!parsed.success || !attempt.resultHash || runtimeJsonHash(attempt.result) !== attempt.resultHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '模型结果回执不完整或损坏。')
      const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
      if (!event || event.taskRootId !== lease.taskRootId || event.operationId !== operation.id || event.type !== 'provider.result.recorded'
        || runtimeJsonHash(event.payload) !== runtimeJsonHash({ attemptId: attempt.id, status: 'succeeded', resultHash: attempt.resultHash })) runtimeError('RUNTIME_RECEIPT_INVALID', '模型结果与持久事件不一致。')
      const result = parsed.data.result
      emptyProviderReasoning = result.reasoning === ''
      if (result.toolCalls.some(call => !call.id || !call.name) || new Set(result.toolCalls.map(call => call.id)).size !== result.toolCalls.length) runtimeError('RUNTIME_RECEIPT_INVALID', '模型工具调用身份缺失或重复。')
      appended = projectDurableAssistantResult(result, frame.state.liveInputPhase === 'reply' ? undefined : frame.state.reportDraft)
      if (frame.state.liveInputPhase === 'reply' && !result.toolCalls.length && liveAttachments?.some(item => !item.observed)) {
        appended = { role: 'assistant', content: '这次补充里还有附件内容没能读到，我暂时无法核实其中的细节。' }
      }
    } else if (operation.kind === 'tool') {
      const receipt = operation.effectReceipt, parsedInput = toolInput.safeParse(operation.inputSnapshot)
      const parsedResult = toolResult.safeParse(receipt?.result)
      if (!receipt || !parsedInput.success || !parsedResult.success || runtimeJsonHash(receipt.result) !== receipt.resultHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '工具输入关联或结果回执缺失。')
      const failed = operation.status === 'failed'
      const failure = failed ? failedToolResultSchema.safeParse(receipt.result) : null
      if (failure && !failure.success) runtimeError('RUNTIME_RECEIPT_INVALID', '工具失败观察不完整。')
      const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `${failed ? 'observation' : 'effect'}:${operation.id}` } })
      if (!event || event.taskRootId !== lease.taskRootId || event.operationId !== operation.id || event.type !== (failed ? 'tool.observation.recorded' : 'effect.committed')
        || runtimeJsonHash(event.payload) !== runtimeJsonHash({ operationId: operation.id, resultHash: receipt.resultHash, ...(failed ? { outcome: 'failed' } : {}) })) runtimeError('RUNTIME_RECEIPT_INVALID', '工具结果与持久事件不一致。')
      const draft = frame.state.replacementDraft
      const matchesDraft = (args: unknown) => !!draft && draft.action === operation.action
        && z.object({ writeBatchId: z.literal(nextPart(draft)), writeBatchFinal: z.literal(true),
          [draft.action === 'plan_save' ? 'planId' : 'chapterId']: z.literal(draft.target) }).safeParse(args).success
      if (!failed) batches = recordWritePart(batches, operation.action, parsedInput.data.input.args, parsedResult.data.toolResult.display)
      closeDraft = !failed && matchesDraft(parsedInput.data.input.args)
      const callId = parsedInput.data.input.callId
      // Only the latest assistant turn may own this reply. Old turns are not authority.
      let assistantIndex = frame.state.messages.length - 1
      while (assistantIndex >= 0 && frame.state.messages[assistantIndex].role === 'tool') assistantIndex--
      const assistant = frame.state.messages[assistantIndex]
      const calls = assistant?.role === 'assistant' ? assistant.toolCalls?.filter(call => call.id === callId) : undefined
      const rejection = parsedInput.data.input.rejection
      if (!calls || calls.length !== 1 || calls[0].name !== operation.action || (calls[0].incomplete && !rejection)
        || frame.state.messages.slice(assistantIndex + 1).some(message => message.role === 'tool' && message.toolCallId === callId)) runtimeError('RUNTIME_STATE_CONFLICT', '工具结果不属于当前未回答的完整调用。')
      const normalization = parsedInput.data.input.normalization
      if (rejection) {
        if (rejection.code === 'PERSONALIZATION_AUTHOR_REQUIRED' && !PERSONALIZATION_WRITE_ACTIONS.includes(operation.action))
          runtimeError('RUNTIME_RECEIPT_INVALID', '个性化来源拒绝不匹配原操作。')
        if ((rejection.code === 'TOOL_TARGET_REQUIRED') !== Boolean(rejection.target)
          || (rejection.target && operation.action !== 'plan_save')) runtimeError('RUNTIME_RECEIPT_INVALID', '目标拒绝缺少原计划身份。')
        if ((rejection.code === 'TOOL_BASELINE_REQUIRED') !== Boolean(rejection.baseline)) runtimeError('RUNTIME_RECEIPT_INVALID', '基线拒绝缺少对应目标。')
        if (rejection.baseline?.id && await readObservedBaseline(tx, lease.taskRootId, rejection.sourceRevision, { kind: rejection.baseline.kind, id: rejection.baseline.id, writeAction: operation.action })) runtimeError('RUNTIME_RECEIPT_INVALID', '原执行位置已有读取基线，不能伪造缺失观察。')
        const approvalCode = rejection.code === 'TOOL_APPROVAL_DENIED' || rejection.code === 'TOOL_APPROVAL_EXPIRED'
        if (approvalCode !== Boolean(rejection.approval)) runtimeError('RUNTIME_RECEIPT_INVALID', '审批拒绝缺少原决定。')
        if (rejection.approval) {
          const outcome = await readToolApprovalOutcome(tx, lease, rejection.sourceSnapshotHash, callId, operation.action, rejection.rawArguments)
          if (!outcome || !outcome.decision || outcome.status !== (rejection.code === 'TOOL_APPROVAL_EXPIRED' ? 'expired' : 'denied')
            || outcome.request.id !== rejection.approval.requestId || outcome.decision.id !== rejection.approval.decisionId
            || runtimeJsonHash(outcome.decision.payload) !== rejection.approval.decisionHash) runtimeError('RUNTIME_RECEIPT_INVALID', '审批拒绝与原决定不一致。')
          closeDraft = matchesDraft(outcome?.requestData.args)
          batches = declineBatch(batches, operation.action, outcome?.requestData.args)
        }
        const source = await readExecutionFrame(tx, lease.taskRootId, rejection.sourceRevision)
        const definition = rejection.validation
          ? (await verifiedAssistantToolViews(tx, lease.taskRootId, source, current.configuration.tools, taskSpecSchema.parse(current.originalSpec).scope)).find(tool => tool.function.name === operation.action)
          : current.configuration.tools.find(tool => tool.function.name === operation.action)
        if (rejection.code === 'TOOL_CONTRACT_RETIRED' && !hasRetiredNativeArguments(operation.action, parseToolArgsTolerant(rejection.rawArguments, false))) runtimeError('RUNTIME_RECEIPT_INVALID', '旧协调拒绝与实际原调用不一致。')
        if ((rejection.code === 'TOOL_SCHEMA_INVALID') !== Boolean(rejection.validation)
          || (rejection.validation && (!definition || runtimeJsonHash(definition.function.parameters) !== rejection.validation.schemaHash))) runtimeError('RUNTIME_RECEIPT_INVALID', '字段拒绝回执未绑定原始工具schema。')
        if (!failure?.success || failure.data.code !== rejection.code || normalization
          || rejection.sourceRevision >= frame.revision || source.snapshotHash !== rejection.sourceSnapshotHash
          || runtimeJsonHash(source.state.messages) !== runtimeJsonHash(frame.state.messages)
          || rejection.rawArguments !== calls![0].arguments || rejection.incomplete !== Boolean(calls![0].incomplete)
          || Object.keys(parsedInput.data.input.args).length !== 0) runtimeError('RUNTIME_RECEIPT_INVALID', '工具拒绝观察与原始调用不一致。')
      } else if (normalization) {
        const source = await readExecutionFrame(tx, lease.taskRootId, normalization.sourceRevision)
        if (normalization.sourceRevision >= frame.revision || source.snapshotHash !== normalization.sourceSnapshotHash
          || runtimeJsonHash(source.state.messages) !== runtimeJsonHash(frame.state.messages)
          || normalization.rawArguments !== calls![0].arguments || normalization.normalizedArgsHash !== runtimeJsonHash(parsedInput.data.input.args)) runtimeError('RUNTIME_RECEIPT_INVALID', '参数归一化回执与原调用或实际效果不同。')
      } else {
        let originalArgs: unknown
        try { originalArgs = JSON.parse(calls![0].arguments) } catch { return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具参数不能解析，不能猜测调用关联。') }
        if (runtimeJsonHash(originalArgs) !== runtimeJsonHash(parsedInput.data.input.args)) runtimeError('RUNTIME_STATE_CONFLICT', '工具回执参数与原调用不同，需要明确的参数归一化回执。')
      }
      const output = parsedResult.data.toolResult.output
      if (frame.state.liveInputPhase === 'reply' && liveAttachments?.length) {
        const call = calls![0]
        const source = liveAttachmentCall(liveAttachments, call.name, call.arguments)
        if (source) {
          const observed = !failed && z.object({ toolResult: z.object({ outcome: z.enum(['failed']).optional(),
            observedAttachment: z.object({ url: z.string(), end: z.number().positive() }).optional(), display: z.object({ kind: z.string() }).optional() }) }).safeParse(receipt.result)
          const hasContent = observed && observed.success && observed.data.toolResult.outcome !== 'failed'
            && (call.name === 'read_file' ? observed.data.toolResult.observedAttachment?.url === source.url : Boolean(observed.data.toolResult.display))
          liveAttachments = liveAttachments.map(item => item.url === source.url ? { ...item, attempted: true, ...(hasContent ? { observed: true } : {}) } : item)
        }
      }
      const device = Boolean(lease.device && current.root.executionLocation === 'device' && current.root.placementProtocolVersion === 1)
      const scope = taskSpecSchema.safeParse(current.originalSpec).data?.scope
      const reader = executionContextReadForTask(scope, device)
      const readerSchemas = [toOpenAIParameters(reader.parameters), toOpenAIToolPresentation(reader, scope).parameters].map(runtimeJsonHash)
      const canReadArchive = current.configuration.tools.some(tool => tool.function.name === reader.name
        && readerSchemas.includes(runtimeJsonHash(tool.function.parameters)))
        && current.configuration.toolAuthority.some(grant => grant.name === 'execution_context_read' && grant.permission === 'allow' && !grant.alwaysConfirm)
      appended = { role: 'tool', toolCallId: callId, content: operation.action !== 'execution_context_read' && canReadArchive
        && Buffer.byteLength(output, 'utf8') > TOOL_OBSERVATION_INLINE_BYTES
        ? formatReferencedToolObservation(operation.action, output, { operationId: operation.id, resultHash: receipt.resultHash })
        : formatDurableToolObservation(operation.action, output) }
      // Rejecting references rolls back the whole chapter transaction. Only
      // a verified failed receipt with the submitted references can request
      // corrected arguments. Never replay an executed or uncertain write.
      const chapterWriter = ['chapter_write', 'chapter_append', 'chapter_edit_range'].includes(operation.action)
      const rejectedReferences = chapterWriter && failure?.success && failure.data.code === 'REVIEW_DECISION_REQUIRED'
        && Array.isArray(parsedInput.data.input.args.retainedFindings) && parsedInput.data.input.args.retainedFindings.length > 0
      baselineRepair = rejection?.baseline?.kind === 'chapter' && chapterWriter
      if (baselineRepair || rejectedReferences || failure?.success && failure.data.argumentRejected || (rejection && ['TOOL_ARGUMENTS_INCOMPLETE', 'TOOL_ARGUMENTS_INVALID', 'TOOL_SCHEMA_INVALID'].includes(rejection.code))) {
        appended.argumentRejected = true
      }
      if (!failed && normalization && isDraftReferenceRead(operation.action)) appended.verifiedRead = true
      if (canReadArchive && !failed && normalization && trackModelHistoryReceipt(operation.action)) {
        const { summary, observedState, display } = parsedResult.data.toolResult
        const chapter = writtenChapter.safeParse(display).data
        const target = chapter ? { kind: 'chapter', id: chapter.chapterId, revision: chapter.revision }
          : toolHistoryReceiptSchema.shape.target.safeParse(observedState).data
        appended.historyReceipt = { operationId: operation.id, resultHash: receipt.resultHash,
          ...(summary ? { summary } : {}), ...(target ? { target } : {}),
          assistant: { revision: normalization.sourceRevision, hash: normalization.sourceSnapshotHash, messageIndex: assistantIndex } }
      }
      if (!failed && !lease.parent && operation.action === 'novel_import' && current.configuration.initialImportUrl
        && assistant?.role === 'assistant' && assistant.toolCalls?.length === 1
        && z.object({ importBoundary: z.literal(true) }).safeParse(receipt.result).success) {
        followup.push({ role: 'assistant', content: parsedResult.data.toolResult.output,
          localCompletion: { kind: 'attachment_import', operationId: operation.id } })
      }
      if (!failed && !lease.parent && operation.action === 'ask_user' && localStyleSelection(assistant)) {
        const selection = styleFollowup(operation.action, operation.id, receipt.result, localStyleSelection(assistant))
        if (selection) followup.push(selection)
      }
      if (!failed && !lease.parent && ['style_create', 'cover_generate'].includes(operation.action) && assistant?.role === 'assistant'
        && current.configuration.tools.some(tool => tool.function.name === 'ask_user')
        && current.configuration.toolAuthority.some(grant => grant.name === 'ask_user' && grant.permission !== 'deny')) {
        const selection = operation.action === 'cover_generate'
          ? coverSelectionTurn(operation.id, operation.inputSnapshot, receipt.result, callId)
          : current.configuration.tools.some(tool => tool.function.name === 'style_apply')
            && styleFollowup(operation.action, operation.id, receipt.result)
        if (selection) {
          // Sibling proposals predate the author's choice. Never execute them as if approved.
          const answered = new Set(frame.state.messages.slice(assistantIndex + 1)
            .flatMap(item => item.role === 'tool' ? [item.toolCallId] : []))
          for (const sibling of assistant.toolCalls ?? []) {
            if (sibling.id !== callId && !answered.has(sibling.id)) followup.push({ role: 'tool', toolCallId: sibling.id,
              content: operation.action === 'style_create' ? '选择文笔前拟定的调用未执行，请根据作者的回答继续。' : '选图前拟定的调用未执行，请根据作者的回答继续。' })
          }
          followup.push(selection)
        }
      }
      if (!lease.parent && assistant?.role === 'assistant' && ['ask_user', 'novel_create', 'novel_update_meta'].includes(operation.action)) {
        const spec = taskSpecSchema.safeParse(current.originalSpec).data
        const directionSetup = spec?.scope.novelInitializationProtocol === 2 && hasNovelDirectionDelivery(spec)
        const tool = parsedResult.data.toolResult
        const timeout = !failed && operation.action === 'ask_user' && tool.questionTimedOut
        const cancelled = !failed && operation.action === 'ask_user' && tool.questionCancelled
        const unanswered = cancelled && tool.questionCancellationVersion === 2
        const answeredBatch = !failed && operation.action === 'ask_user' && hasAnsweredQuestionBatch(parsedInput.data.input.args, tool.display)
        const display = z.object({ kind: z.literal('question'), answer: z.string().min(1) }).safeParse(tool.display)
        const answeredDirection = !failed && operation.action === 'ask_user' && directionSetup
          && parsedInput.data.input.args.purpose === 'novel_direction' && display.success
        const metadata = z.object({ title: z.string().trim().min(1), summary: z.string().trim().min(1), tags: z.array(z.string()).min(1) })
          .safeParse(parsedInput.data.input.args)
        const setupTitle = !failed && operation.action !== 'ask_user' && directionSetup && !requestsCoverWork(originalPrompt(current.originalRequest) ?? spec.goals.join('\n')) && metadata.success ? metadata.data.title : ''
        const setupBlocked = directionSetup && isNovelSetupAuthorityFailure(operation.action, failure?.data?.code)
        if (timeout || cancelled || answeredDirection || answeredBatch || setupTitle || setupBlocked) {
          const finished = new Set(frame.state.messages.slice(assistantIndex + 1)
            .flatMap(item => item.role === 'tool' ? [item.toolCallId] : []))
          for (const sibling of assistant.toolCalls ?? []) {
            if (sibling.id !== callId && !finished.has(sibling.id)) followup.push({ role: 'tool', toolCallId: sibling.id,
              content: !timeout && !cancelled && (answeredDirection || answeredBatch)
                ? '此调用在作者回答前拟定，未执行。请按作者实际选择重新拟定下一步。' : '本轮已结束，此调用未执行。' })
          }
        }
        const setupSuggestion = setupTitle && tool.novelSetupRecap ? modelNovelSetupNextPrompt(assistant, tool.novelSetupRecap,
          hasSetupPredictionField(current.configuration.tools.find(item => item.function.name === operation.action)?.function.parameters)
            ? calls[0].arguments : undefined) : undefined
        if (cancelled || timeout || setupTitle) followup.push({ role: 'assistant',
          content: unanswered ? output : cancelled ? QUESTION_CANCELLED_NOTICE : timeout ? QUESTION_TIMEOUT_NOTICE
            : tool.novelSetupRecap ? formatNovelSetupRecap(tool.novelSetupRecap) : novelSetupNotice(setupTitle),
          ...(setupSuggestion ? { nextPrompt: setupSuggestion } : {}),
          localCompletion: { kind: unanswered ? 'question_unanswered' : cancelled ? 'question_cancelled' : timeout ? 'question_timeout' : 'novel_setup', operationId: operation.id } })
        if (setupBlocked) followup.push({ role: 'assistant', content: NOVEL_SETUP_BLOCKED_NOTICE,
          localCompletion: { kind: 'novel_setup_blocked', operationId: operation.id } })
      }
    } else return runtimeError('RUNTIME_STATE_CONFLICT', '内部操作不能伪装成模型工具回复。')
    const snapshot = { ...frame.state, ...(liveAttachments ? { liveInputAttachments: liveAttachments } : {}), phase: 'idle' as const, pendingOperationId: null, messages: [...frame.state.messages, appended, ...followup] }
    if (closeDraft) delete snapshot.replacementDraft
    if (batches) snapshot.writeBatches = batches
    // Keep the original task's report while answering an interjection. The
    // applied response itself must stay adjacent to its provider receipt.
    if (frame.state.liveInputPhase === 'apply' && appended.role === 'assistant' && !appended.toolCalls?.length) {
      delete snapshot.liveInputPhase
      delete snapshot.liveInputAttachments
    }
    if (frame.state.liveInputPhase && current.head.revision > cursor.expectedRevision) {
      const legacy = { ...snapshot, liveInputPhase: frame.state.liveInputPhase,
        ...(frame.state.liveInputAttachments ? { liveInputAttachments: frame.state.liveInputAttachments } : {}) }
      delete legacy.reportDraft
      const saved = await readExecutionFrame(tx, lease.taskRootId, cursor.expectedRevision + 1)
      if (saved.previousHash === cursor.expectedHash && saved.snapshotHash === runtimeJsonHash(legacy)) return legacy
    }
    if ((emptyProviderReasoning || baselineRepair || batches && !frame.state.writeBatches) && current.head.revision > cursor.expectedRevision) {
      // Legacy frames omitted empty reasoning or a baseline repair hint.
      // Only accept the exact projection already saved under this parent.
      const previous = await tx.agentExecutionFrame.findUnique({ where: { taskRootId_revision: {
        taskRootId: lease.taskRootId, revision: cursor.expectedRevision + 1 } } })
      if (previous?.previousHash === cursor.expectedHash && batches && !frame.state.writeBatches) {
        const legacy = { ...snapshot }
        delete legacy.writeBatches
        if (previous.snapshotHash === runtimeJsonHash(legacy)) return legacy
      }
      const message = { ...appended }
      if (message.role === 'assistant') delete message.reasoning
      if (message.role === 'tool') delete message.argumentRejected
      const legacy = { ...snapshot, messages: [...frame.state.messages, message, ...followup] }
      if (previous?.previousHash === cursor.expectedHash && previous.snapshotHash === runtimeJsonHash(legacy)) return legacy
    }
    return snapshot
  }
  if (lease.parent) return withRunLease(lease, async tx => saveExecutionStateInTransaction(tx, lease,
    { expectedRevision: cursor.expectedRevision, expectedHash: cursor.expectedHash, snapshot: await reduce(tx) }))
  const snapshot = await withRunLease(lease, reduce)
  return saveExecutionState(lease, { expectedRevision: cursor.expectedRevision, expectedHash: cursor.expectedHash, snapshot })
}
