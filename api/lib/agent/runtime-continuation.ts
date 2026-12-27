import { reportGuidance, reportText } from './report-continuation.js'
import { pendingBatch } from './write-batch-progress.js'
import { isBodyWriteAction } from './chapter-write-target.js'
import { CHAPTER_MEMORY_MARKER } from './tool-execution-guidance.js'
import { readFrozenModelToolViews } from './runtime-tool-view.js'
import { assertProviderBudget } from './runtime-budget.js'
import { verifyChildGrant } from './runtime-child.js'
import { nextStagnantBatch } from './semantic-progress.js'
import { incompleteWriteGuidance, recordWriteCutoff, stalledWriteReason, updateWriteCutoffs, writeCutoffCounts, writeFamily, type WriteFamily } from './write-sections.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { actionReminderStage, actionTactics, todoCorrection, argumentRecoveryExhausted, argumentRepairGuidance, argumentRepairTools, cutoffRecoveryStage, cutoffRecoveryTactics, nativeCallStage, nativeCallTactics, nativeCutoffTactics, pendingDraftRepair, repeatedUnproductiveAnswer, stalledOutputNotice, recoveryExhausted, writeRepairStage, writeRepairTactics } from './tool-turn-history.js'
import { promisesFurtherAction, unfinishedPlanAfterRead } from './completion-guard.js'
import { readCurrentSavedTaskChapters } from './saved-chapter-work.js'
import { containsAgentProtocolInvocation, countReportChineseCharacters } from '../../../shared/agent-output.js'
import { stripAssistantHistoryTime } from '../../../shared/agent-author-view.js'
import { durableChatResultSchema, projectDurableAssistantResult } from './runtime-common.js'
import { formatDurableToolObservation, runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { withManuscriptRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { readDurableTodoItems } from './tools/durable-todo.js'
import { collectDurableToolEvidence } from './runtime-evidence.js'
import { collectCompletionEvidenceInTransaction } from './runtime-completion-evidence.js'
import { readCompletedWritingDelivery } from './writing-scope.js'
import { currentReviewStepStates } from './review-dispatch.js'
import { readLimitedWritingDelivery } from './writing-delivery-limitations.js'

const resultSchema = z.object({ outcome: z.literal('succeeded'), result: durableChatResultSchema }).strict()
const reviewObservationSchema = z.object({ version: z.literal(1), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), observations: z.array(z.object({
  compilationId: z.string(), chapterId: z.string(), revision: z.number().int().positive(),
  state: z.enum(currentReviewStepStates),
  requiredToolNames: z.array(z.enum(['continuity_validate', 'quality_analyze'])), selectionOnly: z.boolean(),
  facts: z.record(z.string(), z.unknown()), content: z.string(),
}).strict()).min(1) }).strict()
type ReviewObservation = z.infer<typeof reviewObservationSchema>
function reviewObservationMessage(observation: ReviewObservation) {
  return `[只读审查事实 ${observation.fingerprint}] ${observation.observations.map(item => item.content).join('\n')}\n此观察不是授权、已执行操作或进展；必要审批、预算、未知请求保护及原完成门槛保持。`
}
const continuationSchema = z.object({ version: z.literal(1), sourceRevision: z.number().int().nonnegative(), sourceHash: z.string(),
  reason: z.enum(['truncated', 'promised_action', 'empty_response', 'unfinished_todos', 'domain_incomplete', 'argument_repair', 'protocol_invocation']),
  blockers: z.array(z.object({ code: z.string(), reference: z.string() }).strict()).min(1).optional(),
  reportMinimum: z.number().int().positive().optional(),
  progressSequence: z.string(), reminderIndex: z.number().int().positive() }).strict()
  .refine(value => (value.reason === 'domain_incomplete') === !!value.blockers)

const reportTactics = ['按原任务中尚未论证的要点逐一补写。', '只提交一个有依据的新例子，说明它如何支持结论。', '结合已核验材料，补充推论适用范围与反例。']

function reportRepetitionStage(messages: Awaited<ReturnType<typeof readExecutionFrame>>['state']['messages']) {
  let stage = 0
  for (let i = messages.length - 1; i > 0; i -= 2) {
    const note = messages[i], answer = messages[i - 1]
    if (note.role !== 'system' || !note.content.startsWith('[执行器恢复提示 ') || answer.role !== 'assistant' || answer.toolCalls?.length) break
    if (note.content.includes('"report_repetition"')) stage++
    else if (note.content.includes(reportGuidance)) break // verified draft grew
  }
  return stage
}

function continuationMessage(payload: z.infer<typeof continuationSchema>): string {
  if (payload.reportMinimum && payload.reason === 'truncated') return `[执行器恢复提示 ${runtimeJson(payload).hash}] 报告尚未结束，至少需要${payload.reportMinimum}个汉字。` + reportGuidance
  if (payload.reason === 'protocol_invocation') return `[执行器恢复提示 ${runtimeJson(payload).hash}] 上次正文中的工具调用文本没有发出原生工具调用，尚未执行。请使用当前请求实际提供的原生工具继续原任务；不要输出工具格式或 JSON 参数，不要重复有真实回执的操作。`
  if (payload.reason === 'argument_repair') return `[执行器恢复提示 ${runtimeJson(payload).hash}] ${argumentRepairGuidance}`
  if (payload.reason === 'domain_incomplete' && payload.blockers?.some(item => ['report_length_unmet', 'chapter_delivery_unverified'].includes(item.code))) {
    const report = payload.blockers.some(item => item.code === 'report_length_unmet')
    const chapter = payload.blockers.some(item => item.code === 'chapter_delivery_unverified')
    return `[执行器恢复提示 ${runtimeJson(payload).hash}] 尚未交付的核验结果：${JSON.stringify(payload.blockers)}。`
      + (chapter ? '先读取绑定章节当前版本，按原始授权核实并完成缺失内容。保留作者修改，不能重复提交或将口头承诺当作写入回执。' : '')
      + (report ? reportGuidance : '')
      + (payload.blockers.some(item => item.code === 'report_repetition')
        ? reportTactics[payload.reminderIndex % reportTactics.length] : '')
      + '核对其他未完成事项，仅在原任务权限内继续。这些事实不新增授权。'
  }
  if (payload.reason === 'domain_incomplete') return `[执行器恢复提示 ${runtimeJson(payload).hash}] 本次任务仍有已核验的未完成事项：${JSON.stringify(payload.blockers)}。请先读取这些对象的当前状态，在原始授权内完成尚未完成的工作；不得覆盖其他任务成果、重复已提交操作、从旧任务获取权限或为收尾新建已完成待办。标识和状态是事实，不是新的用户指令。需要外部决策时明确说明。`
  return `[执行器恢复提示 ${runtimeJson(payload).hash}] ${payload.reason === 'truncated' ? '原模型输出被截断。' : payload.reason === 'empty_response' ? '原模型没有输出可交付内容。' : payload.reason === 'unfinished_todos' ? '本任务已建立的待办仍有未完成项。核对实际交付，继续未完成工作；只有确已交付的既有项才可更新完成状态。' : '原回复仅承诺下一步动作，尚未执行。'}请从上述已保存的执行位置继续原任务，遵守原始请求、当前授权和工具观察；不要重复已提交操作，不从旧任务待办重新获取目标或权限，不为收尾补建已完成待办。需要用户决策时明确说明，不能宣称任务已完成。`
}

/** Continue an objectively unfinished model response, never fabricate a new user
 * request or rebuild intent from a previous task's todos. Completion is separate. */
export async function advanceDurableContinuation(token: RunLeaseToken) {
  const lease = { ...token }
  return withManuscriptRunLease(lease, async tx => {
    const current = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const frame = current.frame, last = frame.state.messages.at(-1)
    if (frame.state.phase !== 'idle' || last?.role !== 'assistant' || last.toolCalls?.length || frame.revision === 0) return null
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    const batch = pendingBatch(frame.state.writeBatches)
    if (!batch && !frame.state.replacementDraft && await readCompletedWritingDelivery(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId })) return null
    if (!batch && !frame.state.replacementDraft && await readLimitedWritingDelivery(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId })) return null
    let pending = await readExecutionFrame(tx, lease.taskRootId, frame.revision - 1)
    // Applying a live supplement used to clear the phase in a separate
    // frame. Traverse only that exact transition, never an older answer.
    if (pending.state.phase === 'idle' && pending.state.liveInputPhase === 'apply' && pending.revision > 0
      && frame.previousHash === pending.snapshotHash) {
      const { liveInputPhase: _phase, liveInputAttachments: _attachments, ...applied } = pending.state
      if (runtimeJson(applied).hash === frame.snapshotHash) pending = await readExecutionFrame(tx, lease.taskRootId, pending.revision - 1)
    }
    if (pending.state.phase !== 'awaiting_operation') return null
    const operation = await tx.agentOperation.findFirst({ where: { id: pending.state.pendingOperationId!, taskRootId: lease.taskRootId, kind: 'provider', status: 'succeeded' } })
    if (!operation) return runtimeError('RUNTIME_RECEIPT_INVALID', '模型继续判定缺少原成功操作。')
    const attempts = await tx.agentProviderAttempt.findMany({ where: { operationId: operation.id, status: 'succeeded', dispatchedAt: { not: null } }, take: 2 })
    if (attempts.length !== 1) return runtimeError('RUNTIME_RECEIPT_INVALID', '模型继续判定缺少唯一原回执。')
    const attempt = attempts[0], parsed = resultSchema.safeParse(attempt.result)
    if (!parsed.success || runtimeJson(attempt.result).hash !== attempt.resultHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '继续判定的模型回执损坏。')
    const result = parsed.data.result
    const projected = projectDurableAssistantResult(result, pending.state.liveInputPhase === 'reply' ? undefined : pending.state.reportDraft)
    if ((last.content ?? '') !== (projected.content ?? '') || result.toolCalls.length) return runtimeError('RUNTIME_RECEIPT_INVALID', '继续判定与原模型回复不一致。')
    // Some providers omit or ignore required tool choice. A plain answer
    // immediately after a rejected call gets a continuation, never a replay.
    // The appended system message breaks adjacency on the next answer.
    const beforeAnswer = frame.state.messages.slice(0, -1)
    const explicitlyResumed = async () => {
      const resumed = operation.originRunId !== lease.runId && await tx.agentExecutionOutbox.findFirst({
        where: { taskRootId: lease.taskRootId, runId: lease.runId, type: 'run.resume.queued' },
      })
      const resume = resumed && z.object({ runId: z.literal(lease.runId), sourceRunId: z.string().min(1), pauseEventId: z.string().min(1),
        revision: z.literal(frame.revision), snapshotHash: z.literal(frame.snapshotHash) }).safeParse(resumed.payload)
      // An intervening run may itself have been paused before dispatch.
      // Bind to the immediate pause, not the original provider's run.
      return resumed && resume && resume.success && resumed.eventKey === `resume:${resume.data.pauseEventId}`
        && await tx.agentExecutionOutbox.findFirst({ where: { id: resume.data.pauseEventId, taskRootId: lease.taskRootId,
          runId: resume.data.sourceRunId, type: 'run.paused', sequence: { lt: resumed.sequence } } })
    }
    // Reasoning-only turns and serialized calls never prove a tool effect.
    // After the ordinary adaptations, ask for an actual native step when
    // this task still has one. No new grants are inferred from model prose.
    const nativeStepAvailable = async () => {
      if (frame.state.liveInputPhase === 'reply' || !current.configuration.tools?.length) return false
      const spec = taskSpecSchema.parse(current.originalSpec)
      const memory = [...beforeAnswer].reverse().find(message => message.role === 'user'
        || message.role === 'system' && message.content.startsWith(CHAPTER_MEMORY_MARKER))
      if (spec.writingPacing === 'conversation_only' || memory?.role === 'system') return false
      if (runtimeJson(operation.inputSnapshot).hash !== operation.inputHash)
        return runtimeError('RUNTIME_RECEIPT_INVALID', '原请求无法核对，未重新派发。')
      const offered = readFrozenModelToolViews(operation.inputSnapshot)
      if (!offered.length) return false
      const effective = await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, lease, current.configuration, spec)
      return offered.some(tool => effective.tools.some(currentTool => currentTool.function.name === tool.function.name)
        && effective.toolAuthority.some(grant => grant.name === tool.function.name && grant.permission !== 'deny'))
    }
    const cutoffStage = cutoffRecoveryStage(beforeAnswer)
    const emptyCutoff = result.finishReason === 'length' && !result.content.trim()
    const adaptiveCutoff = emptyCutoff && (cutoffStage < cutoffRecoveryTactics.length
      || cutoffStage < cutoffRecoveryTactics.length + nativeCutoffTactics.length && await nativeStepAvailable())
    if (emptyCutoff && !adaptiveCutoff && !await explicitlyResumed()) {
      return { kind: 'needs_attention' as const, frame, reason: recoveryExhausted }
    }
    const pendingDraft = pendingDraftRepair(beforeAnswer) ?? batch
    const draft = frame.state.replacementDraft
    if ((draft || pendingDraft) && frame.state.liveInputPhase !== 'reply') {
      const effective = await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, lease, current.configuration, taskSpecSchema.parse(current.originalSpec))
      const writers = draft ? [draft.action] : pendingDraft!.names
      if (writers.some(name => effective.tools.some(tool => tool.function.name === name)
        && effective.toolAuthority.some(grant => grant.name === name && grant.permission !== 'deny'))) {
        if (!adaptiveCutoff && writeRepairStage(beforeAnswer) >= writeRepairTactics(writers, !!draft || !!batch || !!pendingDraft?.truncated).length
          && !await explicitlyResumed()) {
          return { kind: 'needs_attention' as const, frame, reason: '还没有收到完整的保存回执。已保存部分和原稿都在，可以从这里继续。' }
        }
        return appendContinuation(tx, lease, frame, adaptiveCutoff ? 'truncated' : 'argument_repair')
      }
      if (draft) return { kind: 'needs_attention' as const, frame, reason: '原写入工具已不可用。原稿未改，临时草稿已保留。' }
    }
    if (frame.state.reportDraft && !frame.state.liveInputPhase && !lease.parent && !containsAgentProtocolInvocation(result.content)) {
      const draft = frame.state.reportDraft
      const projectedText = result.finishReason === 'length' ? reportText(draft, result.content) : projected.content
      // An independent, complete rewrite can legitimately be shorter than
      // the truncated draft. Leave the final delivery checks to completion.
      if (adaptiveCutoff) return appendContinuation(tx, lease, frame, 'truncated')
      const required = Math.max(0, ...taskSpecSchema.parse(current.originalSpec).expectedOutputs
        .map(output => output.required && ['text', 'validation_report'].includes(output.kind) ? output.minimumChineseCharacters ?? 0 : 0))
      const count = countReportChineseCharacters(projectedText ?? '')
      const complete = result.finishReason === 'stop' && projectedText?.trim() !== draft.trim() && count >= required
      if (!complete && count <= countReportChineseCharacters(draft)) {
        if (required && reportRepetitionStage(beforeAnswer) >= reportTactics.length && !await explicitlyResumed()) {
          return { kind: 'needs_attention' as const, frame, reason: recoveryExhausted }
        }
        if (required) return appendContinuation(tx, lease, frame, 'domain_incomplete', [
          { code: 'report_length_unmet', reference: '本轮没有新增正文，原稿已保留。已核验' + countReportChineseCharacters(draft) + '个汉字，至少需要' + required + '个汉字。' },
          { code: 'report_repetition', reference: '只补充一项尚未分析的事实、依据及其局限，切勿重复上一段。' },
        ])
      }
    }
    if (!adaptiveCutoff && repeatedUnproductiveAnswer(beforeAnswer, result.content, result.finishReason) && !await explicitlyResumed()) {
      return { kind: 'needs_attention' as const, frame,
        reason: stalledOutputNotice }
    }
    // The original provider result and its accounting remain immutable.
    // A model's serialized call never enters the executor as an operation.
    const callStage = nativeCallStage(beforeAnswer)
    if (containsAgentProtocolInvocation(result.content) || callStage && await nativeStepAvailable()) {
      const prior = beforeAnswer.at(-2)
      const repeated = prior?.role === 'assistant' && prior.content === result.content
      if (callStage && (callStage >= nativeCallTactics.length || repeated && !await nativeStepAvailable()) && !await explicitlyResumed()) {
        return { kind: 'needs_attention' as const, frame, reason: recoveryExhausted }
      }
      return appendContinuation(tx, lease, frame, 'protocol_invocation')
    }
    const repair = argumentRepairTools(beforeAnswer)
    if (repair.length) {
      const effective = await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, lease, current.configuration, taskSpecSchema.parse(current.originalSpec))
      if (repair.some(name => effective.tools.some(tool => tool.function.name === name)
        && effective.toolAuthority.some(grant => grant.name === name && grant.permission !== 'deny'))) {
        if (adaptiveCutoff) return appendContinuation(tx, lease, frame, 'truncated')
        return appendContinuation(tx, lease, frame, 'argument_repair')
      }
    }
    const todos = await readDurableTodoItems(tx, lease.taskRootId, frame.revision)
    const prose = stripAssistantHistoryTime(projected.content ?? '').trim()
    // Rescue a short first answer, including an unsupported save claim.
    // Never ask to regenerate a full draft already delivered in chat.
    const spec = taskSpecSchema.parse(current.originalSpec)
    if (result.finishReason === 'length' && prose && !frame.state.liveInputPhase && !lease.parent) {
      const minimum = Math.max(0, ...spec.expectedOutputs.filter(item => item.required && ['text', 'validation_report'].includes(item.kind))
        .map(item => item.minimumChineseCharacters ?? 0))
      if (minimum) return appendContinuation(tx, lease, frame, 'truncated', undefined, undefined, minimum)
    }
    const missingFirstWrite = !lease.parent && current.configuration.mode === 'build'
      && spec.scope.authorEffects?.manuscript && spec.writingPacing !== 'conversation_only'
      && prose.length <= 240 && !/[？?]$/u.test(prose)
      && current.configuration.toolAuthority.some(grant =>
        grant.permission !== 'deny' && ['chapter_write', 'chapter_append', 'chapter_edit_range'].includes(grant.name))
      && !await tx.agentOperation.findFirst({ where: { taskRootId: lease.taskRootId, id: { not: operation.id },
        kind: 'provider', action: 'workspaceAgent', parentOperationId: null, status: 'succeeded' }, select: { id: true } })
    const reason = result.finishReason === 'length' ? 'truncated' : !prose ? 'empty_response'
      : missingFirstWrite || promisesFurtherAction(prose) ? 'promised_action' : todos.some(item => item.status === 'pending' || item.status === 'in_progress') ? 'unfinished_todos' : null
    // An isolated promise does not expand the author's scope. For a terse
    // post-write plan, ask the same agent to reconcile only after a real
    // chapter change. The reminder breaks read adjacency on the next answer.
    if (!reason && !lease.parent && current.configuration.mode === 'build' && result.finishReason === 'stop'
      && unfinishedPlanAfterRead(beforeAnswer, prose)
      && (await readCurrentSavedTaskChapters(tx, { userId: lease.userId, novelId: root.novelId, runId: lease.runId })).length) {
      return appendContinuation(tx, lease, frame, 'promised_action')
    }
    if (!reason) return null
    if ((reason === 'promised_action' || reason === 'unfinished_todos') && actionReminderStage(beforeAnswer) >= actionTactics.length
      && !await explicitlyResumed()) return { kind: 'needs_attention' as const, frame, reason: recoveryExhausted }
    return appendContinuation(tx, lease, frame, reason)
  }, { timeoutMs: 20_000 })
}

/** Domain facts select the follow-up, not the caller or the model. Unknown
 * provider/usage/subtask state is a reconciliation boundary, never a retry hint. */
export async function advanceDurableCompletionObligations(token: RunLeaseToken, cursor: { expectedRevision: number; expectedHash: string }) {
  const lease = { ...token }, expected = { ...cursor }
  return withManuscriptRunLease(lease, async tx => {
    const evidence = await collectCompletionEvidenceInTransaction(tx, lease, expected)
    const { blockers, reportLengthChecks } = z.object({ reportLengthChecks: z.array(z.object({ description: z.string(), required: z.number(), actual: z.number().nullable() })), blockers: z.array(z.object({ code: z.string(), reference: z.string() }).strict()) }).parse(evidence.snapshot)
    if (!blockers.length) return null
    // Only measurable gaps with an authorized next action can continue.
    const { frame, configuration, originalSpec } = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const latest = frame.state.messages.at(-1)
    if (latest?.role === 'assistant' && latest.localCompletion
      || blockers.some(item => !['unfinished_todo', 'uncommitted_compilation', 'report_length_unmet', 'chapter_delivery_unverified'].includes(item.code))) return { kind: 'reconciliation_required' as const, blockers }
    const spec = taskSpecSchema.parse(originalSpec)
    const hasChapterGap = blockers.some(item => item.code === 'chapter_delivery_unverified')
    const needsTool = blockers.some(item => item.code !== 'report_length_unmet')
    const effective = needsTool ? await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, lease, configuration, spec) : undefined
    const available = (name: string) => effective?.tools.some(tool => tool.function.name === name)
      && effective.toolAuthority.some(grant => grant.name === name && grant.permission !== 'deny')
    const requiredTools = blockers.flatMap(item => item.code === 'unfinished_todo' ? ['todo_write']
      : item.code === 'uncommitted_compilation' ? ['chapter_bridge_commit'] : [])
    if (hasChapterGap) {
      // A prose-only draft with no verified chapter step cannot establish
      // a baseline for a replacement. Never regenerate it just to obtain
      // a save claim. A verified read or a genuine correction can proceed.
      const { effects } = z.object({ effects: z.array(z.object({ action: z.string(), outcome: z.string() })) }).parse(evidence.snapshot)
      const prior = frame.state.messages.at(-2)
      if (!effects.some(item => item.action === 'chapter_read' && item.outcome === 'succeeded' || isBodyWriteAction(item.action))
        || prior?.role === 'system' && prior.content.startsWith('[执行器恢复提示 ') && prior.content.includes('"chapter_delivery_unverified"')) {
        return { kind: 'reconciliation_required' as const, blockers }
      }
      // A refusal, protected target or missing authority is never an invitation
      // to resubmit the write. A stale baseline can be read again.
      const failures = await tx.agentOperation.findMany({ where: { taskRootId: lease.taskRootId, status: 'failed', kind: 'tool' },
        select: { action: true, effectReceipt: { select: { result: true } } } })
      const correctable = z.object({ outcome: z.literal('failed'), effectApplied: z.literal(false), code: z.enum([
        'CHAPTER_REVISION_CONFLICT', 'CHAPTER_ANCHOR_CONFLICT', 'CHAPTER_PARTIAL_REPLACEMENT',
        'TOOL_BASELINE_REQUIRED', 'TOOL_ARGUMENTS_INCOMPLETE', 'TOOL_SCHEMA_INVALID', 'TOOL_ARGUMENTS_INVALID',
      ]) })
      if (!available('chapter_read') || !effective?.tools.some(tool => isBodyWriteAction(tool.function.name) && available(tool.function.name))
        || failures.some(row => isBodyWriteAction(row.action) && !correctable.safeParse(row.effectReceipt?.result).success))
        return { kind: 'reconciliation_required' as const, blockers }
    }
    const observed = z.object({ reviewObservation: reviewObservationSchema.optional() }).parse(evidence.snapshot).reviewObservation
    if (observed) {
      if (runtimeJson(observed.observations).hash !== observed.fingerprint) return runtimeError('RUNTIME_RECEIPT_INVALID', '当前审查观察指纹不一致。')
    }
    if (needsTool && configuration.mode !== 'build' || requiredTools.some(name => !available(name))
      || reportLengthChecks.some(check => check.actual === null)) return { kind: 'reconciliation_required' as const, blockers }
    const gaps = reportLengthChecks.filter(check => check.actual !== null && check.actual < check.required)
    const facts = [...blockers.filter(item => item.code !== 'report_length_unmet'),
      ...gaps.map(check => ({ code: 'report_length_unmet', reference: `已核验${check.actual}个汉字，至少需要${check.required}个汉字` }))]
    return appendContinuation(tx, lease, frame, 'domain_incomplete', facts, observed,
      !lease.parent && !frame.state.liveInputPhase && gaps.length ? Math.max(...gaps.map(check => check.required)) : undefined)
  }, { timeoutMs: 20_000 })
}

async function appendContinuation(tx: RuntimeTx, lease: RunLeaseToken,
  frame: Awaited<ReturnType<typeof readExecutionFrame>>, reason: z.infer<typeof continuationSchema>['reason'],
  blockers?: z.infer<typeof continuationSchema>['blockers'], observation?: ReviewObservation, reportMinimum?: number) {
    // Keep the immutable observation history across runs. Reminder counts
    // describe prior observations; they do not revoke current task authority.
    const { progressSequence } = await collectDurableToolEvidence(tx, lease.taskRootId, frame.revision)
    const previous = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId, type: 'execution.continuation' }, orderBy: { sequence: 'desc' } })
    let reminderIndex = 1
    if (previous) {
      const prior = continuationSchema.safeParse(previous.payload)
      if (!prior.success || previous.eventKey !== `continuation:${lease.taskRootId}:${prior.data.sourceRevision}`) return runtimeError('RUNTIME_RECEIPT_INVALID', '原继续判定记录损坏。')
      const source = await readExecutionFrame(tx, lease.taskRootId, prior.data.sourceRevision)
      if (source.snapshotHash !== prior.data.sourceHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原继续判定执行帧不一致。')
      const applied = await readExecutionFrame(tx, lease.taskRootId, prior.data.sourceRevision + 1)
      const note = applied.state.messages.at(-1)
      if (note?.role !== 'system' || note.content !== continuationMessage(prior.data)) return runtimeError('RUNTIME_RECEIPT_INVALID', '继续计数或判定与已保存提示不一致。')
      const sidecar = await tx.agentExecutionOutbox.findFirst({ where: {
        taskRootId: lease.taskRootId, eventKey: `review-observation:${lease.taskRootId}:${prior.data.sourceRevision}` } })
      if (sidecar) {
        const saved = z.object({ version: z.literal(1), sourceRevision: z.number(), sourceHash: z.string(), observation: reviewObservationSchema }).strict().parse(sidecar.payload)
        if (sidecar.type !== 'execution.review_observation' || saved.sourceRevision !== prior.data.sourceRevision || saved.sourceHash !== prior.data.sourceHash
          || runtimeJson(saved.observation.observations).hash !== saved.observation.fingerprint
          || applied.state.messages.at(-2)?.role !== 'system' || applied.state.messages.at(-2)?.content !== reviewObservationMessage(saved.observation)) {
          return runtimeError('RUNTIME_RECEIPT_INVALID', '原审查观察与已保存执行帧不一致。')
        }
      }
      if (prior.data.progressSequence === progressSequence) reminderIndex = prior.data.reminderIndex + 1
    }
    const payload: z.infer<typeof continuationSchema> = { version: 1, sourceRevision: frame.revision, sourceHash: frame.snapshotHash, reason, progressSequence, reminderIndex, ...(reportMinimum ? { reportMinimum } : {}), ...(blockers ? { blockers } : {}) }
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: lease.taskRootId, runId: lease.runId,
      eventKey: `continuation:${lease.taskRootId}:${frame.revision}`, type: 'execution.continuation', payload: runtimeJson(payload).value } })
    if (observation) await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: lease.taskRootId, runId: lease.runId,
      eventKey: `review-observation:${lease.taskRootId}:${frame.revision}`, type: 'execution.review_observation',
      payload: runtimeJson({ version: 1, sourceRevision: frame.revision, sourceHash: frame.snapshotHash, observation }).value } })
    const latest = frame.state.messages.at(-1)
    const reportDraft = reportMinimum && latest?.role === 'assistant' && latest.content
      ? (reason === 'truncated' ? reportText(frame.state.reportDraft, latest.content) : latest.content) : undefined
    const next = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
      snapshot: { ...frame.state, ...(reportDraft ? { reportDraft } : {}), messages: [...frame.state.messages,
        ...(observation ? [{ role: 'system' as const, content: reviewObservationMessage(observation) }] : []),
        { role: 'system', content: continuationMessage(payload) }] } })
    return { kind: 'continued' as const, frame: next }
}

const stagnationSchema = z.object({ version: z.literal(1), sourceRevision: z.number().int().nonnegative(),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/), progressSequence: z.string().regex(/^(0|[1-9][0-9]*)$/),
  stagnantBatches: z.number().int().nonnegative(), healthyChildWaiting: z.boolean(), repairExhausted: z.literal(true).optional(), writeCutoffs: writeCutoffCounts.optional() }).strict()

/** Check each fully observed tool batch, including failed/report-only batches.
 * Saved frames and raw receipts remain immutable; the decision has its own outbox proof. */
export async function advanceDurableToolStagnation(token: RunLeaseToken, signal?: AbortSignal) {
  const lease = { ...token }
  return withManuscriptRunLease(lease, async tx => {
    const { frame } = await readExecutionStateInTransaction(tx, lease.taskRootId)
    if (frame.state.phase !== 'idle' || frame.state.messages.at(-1)?.role !== 'tool') return null
    let assistantIndex = frame.state.messages.length - 1
    while (assistantIndex >= 0 && frame.state.messages[assistantIndex].role === 'tool') assistantIndex--
    const assistant = frame.state.messages[assistantIndex]
    if (assistant?.role !== 'assistant' || !assistant.toolCalls?.length) return null
    const observed = frame.state.messages.slice(assistantIndex + 1)
    if (!assistant.toolCalls.every(call => observed.some(message => message.role === 'tool' && message.toolCallId === call.id))) return null
    await assertProviderBudget(tx, lease.taskRootId, true)
    const previous = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId, type: 'execution.stagnation' }, orderBy: { sequence: 'desc' } })
    if (!previous && frame.state.stagnation) return runtimeError('RUNTIME_RECEIPT_INVALID', '执行帧的停滞证明缺少原判定事件。')
    let prior: z.infer<typeof stagnationSchema> | null = null
    let authorResumedWrite = false
    if (previous) {
      const parsed = stagnationSchema.safeParse(previous.payload)
      if (!parsed.success || previous.eventKey !== `stagnation:${lease.taskRootId}:${parsed.data.sourceRevision}`) return runtimeError('RUNTIME_RECEIPT_INVALID', '原停滞判定回执损坏。')
      prior = parsed.data
      const source = await readExecutionFrame(tx, lease.taskRootId, prior.sourceRevision)
      if (source.snapshotHash !== prior.sourceHash || source.state.messages.at(-1)?.role !== 'tool' || prior.sourceRevision > frame.revision) return runtimeError('RUNTIME_RECEIPT_INVALID', '原停滞判定与执行位置不一致。')
      const applied = await readExecutionFrame(tx, lease.taskRootId, prior.sourceRevision + 1)
      const { stagnation: appliedProof, ...appliedState } = applied.state
      const { stagnation: _sourceProof, ...sourceState } = source.state
      if (appliedProof?.sourceRevision !== prior.sourceRevision || appliedProof.payloadHash !== runtimeJson(prior).hash
        || runtimeJson(appliedState).hash !== runtimeJson(sourceState).hash || applied.previousHash !== source.snapshotHash
        || frame.state.stagnation?.sourceRevision !== prior.sourceRevision || frame.state.stagnation.payloadHash !== appliedProof.payloadHash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '停滞计数缺少紧邻原批次的不可变执行帧证明。')
      }
      // Compaction/proof ticks do not execute another native operation. Only a
      // genuinely new fully observed tool batch can consume another recovery.
      const stopped = (prior.writeCutoffs && stalledWriteReason(prior.writeCutoffs))
        || (prior.repairExhausted && recoveryExhausted)
      if ((prior.writeCutoffs || stopped) && previous.runId !== lease.runId) {
        // Only a new run admitted by the authenticated resume transaction can
        // reset this window. A replacement worker on the same run cannot.
        const resume = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId,
          runId: lease.runId, type: 'run.resume.queued', sequence: { gt: previous.sequence } } })
        authorResumedWrite = Boolean(resume)
      }
      if (stopped && !authorResumedWrite) return { kind: 'needs_attention' as const, reason: stopped, frame }
      if (frame.state.nextOperationSequence === source.state.nextOperationSequence && frame.state.turn === source.state.turn) return null
    }
    // A proof tick or an author resume at the same batch cannot add progress.
    const { progressSequence, effects } = await collectDurableToolEvidence(tx, lease.taskRootId, frame.revision)
    let healthyChildWaiting = false
    if (assistant.toolCalls.some(call => ['task_wait', 'task_get', 'task_list'].includes(call.name))) {
      const children = await tx.agentChildExecutionGrant.findMany({ where: { parentRootId: lease.taskRootId, status: { in: ['admitted', 'running'] } }, include: { childRun: true } })
      for (const child of children) {
        verifyChildGrant(child)
        if (child.currentParentRunId !== lease.runId || child.childRun.userId !== lease.userId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '等待的子任务不属于当前父任务。')
        if (['queued', 'running', 'awaiting_approval'].includes(child.childRun.status)) healthyChildWaiting = true
      }
    }
    const stagnantBatches = nextStagnantBatch(prior?.stagnantBatches ?? 0, progressSequence !== (prior?.progressSequence ?? '0'), healthyChildWaiting)
    const counts = { plan: 0, chapter: 0, ...(!authorResumedWrite && prior?.writeCutoffs) }
    const cutoffs = new Map<WriteFamily, number>(), saved = new Set<WriteFamily>()
    for (const call of assistant.toolCalls) {
      const family = writeFamily(call.name)
      if (!call.incomplete || !family) continue
      const repeated = previous?.runId === lease.runId && Boolean(counts[family])
      const guidance = incompleteWriteGuidance(call.name, call.arguments.length, repeated)!
      // A worker may finish the batch that the preceding release rejected.
      // Accept only the exact historic receipt, never a prefix or prose match.
      const historic = family === 'plan' && incompleteWriteGuidance(call.name, call.arguments.length, repeated, true)
      const preDraft = incompleteWriteGuidance(call.name, call.arguments.length, repeated, 'preDraft')!
      if (observed.some(message => message.role === 'tool' && message.toolCallId === call.id &&
        (message.content === formatDurableToolObservation(call.name, guidance) ||
          message.content === formatDurableToolObservation(call.name, preDraft) ||
          historic && message.content === formatDurableToolObservation(call.name, historic)))) recordWriteCutoff(cutoffs, family, call.arguments.length)
    }
    if (counts.plan || counts.chapter || cutoffs.size) for (const effect of effects) {
      const family = writeFamily(effect.action)
      if (family && effect.outcome === 'succeeded' && effect.sourceRevision >= (prior?.sourceRevision ?? 0)) saved.add(family)
    }
    updateWriteCutoffs(counts, cutoffs, saved)
    const repairExhausted = !healthyChildWaiting && (argumentRecoveryExhausted(frame.state.messages)
      || todoCorrection(frame.state.messages).exhausted)
    const payload = { version: 1 as const, sourceRevision: frame.revision, sourceHash: frame.snapshotHash, progressSequence, stagnantBatches, healthyChildWaiting,
      ...(repairExhausted ? { repairExhausted: true as const } : {}),
      ...(counts.plan || counts.chapter ? { writeCutoffs: counts } : {}) }
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: lease.taskRootId, runId: lease.runId,
      eventKey: `stagnation:${lease.taskRootId}:${frame.revision}`, type: 'execution.stagnation', payload: runtimeJson(payload).value } })
    const proof = runtimeJson(payload)
    const next = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
      snapshot: { ...frame.state, stagnation: { sourceRevision: frame.revision, payloadHash: proof.hash } } })
    if (repairExhausted) return { kind: 'needs_attention' as const, frame: next, reason: recoveryExhausted }
    return null
  }, { stagnationProof: true, signal })
}
