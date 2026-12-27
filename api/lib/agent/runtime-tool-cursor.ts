import { replacementStep } from './replacement-draft.js'
import { agentReviewReadbackEnabled } from './chapter-review-rollout.js'
import { isDeviceExecutionPlacement } from './execution-placement.js'
import { readEffectiveNativeTooling, readNativeToolAdmission } from './native-tool-policy.js'
import { liveAttachmentCall } from './runtime-live-attachments.js'
import { incompleteWriteGuidance, writeCutoffCounts, writeFamily } from './write-sections.js'
import { PERSONALIZATION_WRITE_ACTIONS } from './personalization-operations.js'
import { DataAccessError } from '../prisma.js'
import { findPlanByIdentity } from './novel-plan-contract.js'
import { hasRetiredNativeArguments, verifiedAssistantToolViews, toolWithNativeView } from './runtime-tool-view.js'
import { effectToolParameters } from './next-prompt.js'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { runtimeError, runtimeJson, runtimeJsonHash, TASK_ARTIFACT_ACTIONS } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { prepareOperationInTransaction, recordToolFailureInTransaction } from './runtime-operations.js'
import { parseToolArgsTolerant } from './tool-argument-parser.js'
import { coerceToolArgumentEnvelope } from './tools/argument-coercion.js'
import { normalizeToolInput, validateToolInput } from './tools/input-validation.js'
import type { AgentTool } from './tools/types.js'
import { assertToolApproval, readToolApprovalOutcome } from './runtime-approval.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { readObservedBaseline } from './runtime-observed-baseline.js'
import { resolveDurableChapterTarget } from './chapter-write-target.js'
import { sequentialWritingEnabled } from './sequential-writing-rollout.js'
import { STRUCTURE_MUTATIONS, structureContentTargets } from './runtime-common.js'

export type ToolExecutionCursor = { expectedRevision: number; expectedHash: string }
export const argumentNormalizationSchema = z.object({ version: z.literal(1), rawArguments: z.string(), normalizedArgsHash: z.string().regex(/^[a-f0-9]{64}$/),
  sourceRevision: z.number().int().nonnegative(), sourceSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()

/** These two tools stopped filling missing literary decisions. Only their
 * already-prepared calls may reuse admitted args. Caller holds the current lease;
 * this read grants no effect or approval and leaves fresh normalization intact. */
export async function readPreparedLiteraryArguments(tx: Prisma.TransactionClient, token: RunLeaseToken, input: {
  action: string; callId: string; rawArguments: string; cursor: ToolExecutionCursor
}) {
  if (!['scene_task_build', 'first_three_prototype_build'].includes(input.action)) return null
  const current = await readExecutionStateInTransaction(tx, token.taskRootId)
  if (current.frame.state.phase !== 'awaiting_operation') return null
  const operation = await tx.agentOperation.findFirst({ where: { id: current.frame.state.pendingOperationId!, taskRootId: token.taskRootId,
    kind: 'tool', action: input.action, status: 'prepared' } })
  if (!operation || operation.taskRootId !== token.taskRootId || operation.kind !== 'tool' || operation.action !== input.action
    || operation.status !== 'prepared' || operation.parentOperationId !== null
    || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原文学工具操作缺失或冻结输入损坏。')
  // Prototype artifact envelopes bind taskRootId rather than novelId. Keep the
  // existing general reader strict and authenticate this exact legacy shape here.
  const saved = z.object({ kind: z.literal('tool'), action: z.literal(input.action), parentOperationId: z.null(), input: z.object({
    callId: z.string(), novelId: z.string().optional(), taskRootId: z.string().optional(), args: z.record(z.string(), z.unknown()),
    normalization: argumentNormalizationSchema,
  }).passthrough() }).strict().safeParse(operation.inputSnapshot)
  if (!saved.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '原文学工具参数准入证据不完整。')
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
  const original = taskSpecSchema.parse(current.originalSpec), frozen = saved.data.input, normalization = frozen.normalization
  if (root.userId !== token.userId || root.novelId !== original.scope.novelId
    || (input.action === 'scene_task_build' ? frozen.novelId !== root.novelId
      : frozen.taskRootId !== token.taskRootId || frozen.novelId !== undefined && frozen.novelId !== root.novelId)
    || frozen.callId !== input.callId || runtimeJsonHash(frozen.args) !== normalization.normalizedArgsHash
    || normalization.rawArguments !== input.rawArguments || normalization.sourceRevision !== input.cursor.expectedRevision
    || normalization.sourceSnapshotHash !== input.cursor.expectedHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原文学工具的归属、调用或参数哈希不一致。')
  const source = await readExecutionFrame(tx, token.taskRootId, normalization.sourceRevision)
  let index = source.state.messages.length - 1
  while (index >= 0 && source.state.messages[index].role === 'tool') index--
  const assistant = source.state.messages[index]
  const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(item => !source.state.messages.slice(index + 1)
    .some(message => message.role === 'tool' && message.toolCallId === item.id)) : undefined
  if (source.state.phase !== 'idle' || source.snapshotHash !== normalization.sourceSnapshotHash
    || operation.operationKey !== `exec:${source.state.nextOperationSequence}` || !call || call.id !== frozen.callId
    || call.name !== input.action || call.incomplete || call.arguments !== normalization.rawArguments
    || current.frame.revision !== source.revision + 1 || current.frame.state.pendingOperationId !== operation.id
    || current.frame.state.nextOperationSequence !== source.state.nextOperationSequence + 1 || current.frame.state.turn !== source.state.turn
    || runtimeJsonHash(current.frame.state.messages) !== runtimeJsonHash(source.state.messages)) return runtimeError('RUNTIME_RECEIPT_INVALID', '原文学工具缺少当前待执行状态与真实来源帧。')
  return frozen.args
}

/** Historical identity only; usable by late accounting without fabricating an
 * active lease. This reader grants no new provider/effect/cursor authority. */
export async function readToolOperationSource(tx: Prisma.TransactionClient, operation: { kind: string; action: string; taskRootId: string; operationKey: string; inputSnapshot: unknown; inputHash: string }) {
  if (operation.kind !== 'tool' || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具快照损坏。')
  const saved = z.object({ kind: z.literal('tool'), action: z.literal(operation.action), input: z.object({ novelId: z.string(), callId: z.string(),
    args: z.record(z.string(), z.unknown()), normalization: argumentNormalizationSchema }).passthrough() }).safeParse(operation.inputSnapshot)
  if (!saved.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具参数准入快照不一致。')
  const normalization = saved.data.input.normalization
  if (runtimeJsonHash(saved.data.input.args) !== normalization.normalizedArgsHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具参数准入快照不一致。')
  const source = await readExecutionFrame(tx, operation.taskRootId, normalization.sourceRevision)
  let index = source.state.messages.length - 1
  while (index >= 0 && source.state.messages[index].role === 'tool') index--
  const assistant = source.state.messages[index]
  const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(item => !source.state.messages.slice(index + 1).some(message => message.role === 'tool' && message.toolCallId === item.id)) : undefined
  if (source.state.phase !== 'idle' || source.snapshotHash !== normalization.sourceSnapshotHash || operation.operationKey !== `exec:${source.state.nextOperationSequence}`
    || !call || call.id !== saved.data.input.callId || call.name !== operation.action || call.incomplete || call.arguments !== normalization.rawArguments) return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具工作缺少真实调用的执行位置。')
  return { input: saved.data.input, source }
}

/** Read saved work after real tool admission. This grants no new effect or
 * provider authority and never projects a tool message; those boundaries retain
 * their original policy, lease, approval and receipt checks. */
export async function readAdmittedToolOperation(token: RunLeaseToken, input: { operationId: string; action: string; novelId: string; callId: string }, transaction?: Prisma.TransactionClient) {
  token = { ...token }; input = { ...input }
  const work = async (tx: Prisma.TransactionClient) => {
    const operation = await tx.agentOperation.findFirst({ where: { id: input.operationId, taskRootId: token.taskRootId, kind: 'tool', action: input.action } })
    if (!operation || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '复核工作缺少原工具操作或冻结输入损坏。')
    const saved = await readToolOperationSource(tx, operation), source = saved.source
    if (saved.input.novelId !== input.novelId || saved.input.callId !== input.callId) return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具工作的作品、调用或参数准入快照不一致。')
    if (operation.status === 'prepared') {
      const current = await readExecutionStateInTransaction(tx, token.taskRootId)
      if (current.frame.revision !== source.revision + 1 || current.frame.state.phase !== 'awaiting_operation' || current.frame.state.pendingOperationId !== operation.id) return runtimeError('RUNTIME_STATE_CONFLICT', '原工具工作不是当前待执行操作。')
    }
    return { operation, input: saved.input }
  }
  return transaction ? (await import('./runtime-lease.js')).withRunLeaseInTransaction(transaction, token, work) : withRunLease(token, work)
}

export const toolRejectionSchema = z.object({ version: z.literal(1), rawArguments: z.string(), incomplete: z.boolean(),
  code: z.enum(['TOOL_NOT_AUTHORIZED', 'TOOL_ARGUMENTS_INCOMPLETE', 'TOOL_ARGUMENTS_INVALID', 'TOOL_SCHEMA_INVALID', 'TOOL_CONTRACT_RETIRED', 'TOOL_APPROVAL_DENIED', 'TOOL_APPROVAL_EXPIRED', 'TOOL_BASELINE_REQUIRED', 'TOOL_TARGET_REQUIRED', 'TOOL_TARGET_AMBIGUOUS', 'PERSONALIZATION_AUTHOR_REQUIRED']),
  target: z.object({ kind: z.literal('plan'), id: z.string().min(1), title: z.string() }).strict().optional(),
  baseline: z.object({ kind: z.enum(['chapter', 'plan', 'structure']), id: z.string().nullable() }).strict().optional(),
  approval: z.object({ requestId: z.string(), decisionId: z.string(), decisionHash: z.string() }).strict().optional(),
  validation: z.object({ version: z.literal(1), schemaHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
  sourceRevision: z.number().int().nonnegative(), sourceSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()

/** This observes only a rejection proven from frozen input. No execution callback
 * is accepted, so an unknown effect cannot be relabeled as a harmless failure. */
export async function rejectToolCursorCall(token: RunLeaseToken, cursor: ToolExecutionCursor, callId: string, tool?: AgentTool) {
  token = { ...token }; cursor = { ...cursor }
  // Capture references before awaits; never resolve a different registry entry during replay.
  const validator = tool ? { name: tool.name, description: tool.description, parameters: tool.parameters, coerceArgs: tool.coerceArgs } : undefined
  if (!Number.isSafeInteger(cursor.expectedRevision) || cursor.expectedRevision < 0) runtimeError('RUNTIME_STATE_INVALID', '工具拒绝位置无效。')
  return withRunLease(token, async tx => {
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    // The state reader has already verified this exact frame and its event in
    // this transaction. Historical cursors still load their original receipt.
    const frame = current.frame.revision === cursor.expectedRevision ? current.frame
      : await readExecutionFrame(tx, token.taskRootId, cursor.expectedRevision)
    if (frame.snapshotHash !== cursor.expectedHash || frame.state.phase !== 'idle') runtimeError('RUNTIME_STATE_CONFLICT', '拒绝记录必须绑定原始空闲执行位置。')
    let index = frame.state.messages.length - 1
    while (index >= 0 && frame.state.messages[index].role === 'tool') index--
    const assistant = frame.state.messages[index]
    const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(item => !frame.state.messages.slice(index + 1)
      .some(message => message.role === 'tool' && message.toolCallId === item.id)) : undefined
    if (!call || call.id !== callId) return runtimeError('RUNTIME_STATE_CONFLICT', '不能拒绝其他轮次或已回答调用。')
    const spec = taskSpecSchema.parse(current.originalSpec), scope = spec.scope
    const effective = await readEffectiveNativeTooling(tx, token, current.configuration, spec)
    const grant = effective.toolAuthority.find(item => item.name === call.name)
    const published = (await verifiedAssistantToolViews(tx, token.taskRootId, frame, current.configuration.tools, scope)).find(tool => tool.function.name === call.name)
    let code: z.infer<typeof toolRejectionSchema>['code'] | undefined
    let validation: z.infer<typeof toolRejectionSchema>['validation']
    let validationHint = ''
    let approval: z.infer<typeof toolRejectionSchema>['approval']
    let baseline: z.infer<typeof toolRejectionSchema>['baseline']
    let explicitTarget: z.infer<typeof toolRejectionSchema>['target']
    const personal = PERSONALIZATION_WRITE_ACTIONS.includes(call.name)
    if (!published || !grant || grant.permission === 'deny' || frame.state.liveInputPhase === 'reply'
      && !liveAttachmentCall(frame.state.liveInputAttachments, call.name, call.arguments)) code = 'TOOL_NOT_AUTHORIZED'
    else if (call.incomplete) code = 'TOOL_ARGUMENTS_INCOMPLETE'
    else {
      let parsed: unknown
      try { parsed = call.arguments ? parseToolArgsTolerant(call.arguments, false) : {} }
      catch { code = 'TOOL_ARGUMENTS_INVALID' }
      if (!code && hasRetiredNativeArguments(call.name, parsed)) code = 'TOOL_CONTRACT_RETIRED'
      if (!code && validator) {
        if (validator.name !== call.name) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '字段校验器不匹配实际工具合同。')
        const schemaHash = runtimeJsonHash(published.function.parameters)
        // An exception is an implementation fault, not proof of invalid user/model data.
        // Leave it for recovery instead of recording a deterministic schema rejection.
        const actualValidator = toolWithNativeView(validator, published)
        const normalized = normalizeToolInput(validator, parsed, agentReviewReadbackEnabled(scope))
        const validated = validateToolInput(actualValidator, normalized)
        if (!validated.success) {
          code = 'TOOL_SCHEMA_INVALID'
          validation = { version: 1, schemaHash }
          // Return bounded field-level feedback, not the original argument
          // payload, so the next turn can fix the error without guessing.
          validationHint = validated.error.issues.slice(0, 8)
            .map(issue => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
            .join('；').slice(0, 1800)
        } else {
          const args = validated.data as Record<string, unknown>
          if (personal) {
            const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
            const { readPersonalizationWriteAdmission } = await import('./personalization-authority.js')
            if (await readPersonalizationWriteAdmission(tx, { ...token, sessionId: root.sessionId, novelId: root.novelId }, call.name, args) === 'reject')
              code = 'PERSONALIZATION_AUTHOR_REQUIRED'
          }
          const initialChapterId = scope.selection?.chapterId ?? (scope.chapterIds?.length === 1 ? scope.chapterIds[0] : null)
          const target = ['chapter_write', 'chapter_append', 'chapter_edit_range', 'chapter_rename'].includes(call.name)
            ? { kind: 'chapter' as const, id: sequentialWritingEnabled(spec) ? await resolveDurableChapterTarget(tx,
              { userId: token.userId, runId: token.runId, novelId: scope.novelId, chapterId: initialChapterId },
              call.name, args, { rootId: token.taskRootId, revision: frame.revision }, published.function.parameters)
              : (typeof args.chapterId === 'string' ? args.chapterId.trim() : '') || initialChapterId }
            : ['plan_save', 'plan_rename', 'plan_delete'].includes(call.name) && typeof args.planId === 'string' ? { kind: 'plan' as const, id: args.planId } : null
          if (target && (!target.id || !await readObservedBaseline(tx, token.taskRootId, frame.revision, target.kind === 'plan'
            ? { kind: 'plan', id: target.id, ...(call.name === 'plan_save' && args.mode === 'append' ? { versionOnly: true } : {}) }
            : { kind: 'chapter', id: target.id, writeAction: call.name }))) {
            code = 'TOOL_BASELINE_REQUIRED'
            baseline = target
          }
          if (!code && call.name === 'plan_save' && !args.planId) {
            try {
              const existing = await findPlanByIdentity(tx, token.userId, scope.novelId, args)
              if (existing) { code = 'TOOL_TARGET_REQUIRED'; explicitTarget = { kind: 'plan', id: existing.id, title: existing.title } }
            } catch (error) { if (error instanceof DataAccessError && error.code === 'PLAN_TARGET_AMBIGUOUS') code = 'TOOL_TARGET_AMBIGUOUS'; else throw error }
          }
          if (!code && STRUCTURE_MUTATIONS.some(name => name === call.name)) {
            if (!await readObservedBaseline(tx, token.taskRootId, frame.revision, { kind: 'structure', id: scope.novelId })) {
              code = 'TOOL_BASELINE_REQUIRED'; baseline = { kind: 'structure', id: scope.novelId }
            } else for (const id of structureContentTargets(call.name, args)) {
              if (!await readObservedBaseline(tx, token.taskRootId, frame.revision, { kind: 'chapter', id })) {
                code = 'TOOL_BASELINE_REQUIRED'; baseline = { kind: 'chapter', id }; break
              }
            }
          }
        }
      }
    }
    if (!code && grant) {
      const original = taskSpecSchema.safeParse(current.originalSpec)
      const markedWriter = original.success && !!original.data.scope.writingCoordinationProtocol
        && ['chapter_write', 'chapter_append', 'chapter_edit_range'].includes(call.name)
      const outcome = personal || grant.permission === 'ask' || grant.alwaysConfirm
        ? await readToolApprovalOutcome(tx, token, frame.snapshotHash, call.id, call.name, call.arguments)
        : markedWriter || call.name === 'chapter_bridge_commit' ? await (await import('./runtime-approval.js')).readWritingServiceRefusal(tx, token,
          { sourceHash: frame.snapshotHash, callId: call.id, toolName: call.name, rawArguments: call.arguments }) : null
      if (outcome && (outcome.status === 'denied' || outcome.status === 'expired') && outcome.decision) {
        code = outcome.status === 'expired' ? 'TOOL_APPROVAL_EXPIRED' : 'TOOL_APPROVAL_DENIED'
        approval = { requestId: outcome.request.id, decisionId: outcome.decision.id, decisionHash: runtimeJsonHash(outcome.decision.payload) }
      }
    }
    if (!code) return runtimeError('RUNTIME_STATE_CONFLICT', '未确认拒绝原因，不能跳过执行或审批。')
    const rejection = { version: 1 as const, rawArguments: call.arguments, incomplete: Boolean(call.incomplete), code, ...(explicitTarget ? { target: explicitTarget } : {}), ...(baseline ? { baseline } : {}), ...(validation ? { validation } : {}), ...(approval ? { approval } : {}),
      sourceRevision: frame.revision, sourceSnapshotHash: frame.snapshotHash }
    const operation = await prepareOperationInTransaction(tx, token, { key: `exec:${frame.state.nextOperationSequence}`, kind: 'tool', action: call.name,
      input: { callId, args: {}, rejection } })
    const pending = await saveExecutionStateInTransaction(tx, token, { ...cursor, snapshot: { ...frame.state, phase: 'awaiting_operation',
      pendingOperationId: operation.id, nextOperationSequence: frame.state.nextOperationSequence + 1 } })
    const unavailable = code === 'TOOL_NOT_AUTHORIZED' && !published && grant && grant.permission !== 'deny'
      && frame.state.liveInputPhase !== 'reply' && (scope.cloudToolWindowProtocol || scope.serverToolWindowProtocol || scope.deviceToolWindowProtocol)
      && effective.tools.some(tool => tool.function.name === 'execution_context_read')
    const summary = unavailable ? '本轮未加载工具' : code === 'PERSONALIZATION_AUTHOR_REQUIRED' ? '未保存个性化变更' : code === 'TOOL_TARGET_AMBIGUOUS' ? '同名计划身份不唯一，需要明确目标' : explicitTarget ? '同名计划已存在，需要明确目标' : baseline ? '需要先读取目标，未执行写入' : code === 'TOOL_APPROVAL_DENIED' ? '用户拒绝本次操作' : code === 'TOOL_APPROVAL_EXPIRED' ? '审批超时，未执行' : code === 'TOOL_NOT_AUTHORIZED' ? '当前任务未授权此工具' : code === 'TOOL_ARGUMENTS_INCOMPLETE' ? '工具参数未生成完整' : code === 'TOOL_CONTRACT_RETIRED' ? '旧协调参数未执行' : code === 'TOOL_SCHEMA_INVALID' ? '参数校验失败' : '参数解析失败'
    const family = writeFamily(call.name)
    let repeatedCutoff = false
    if (code === 'TOOL_ARGUMENTS_INCOMPLETE' && family && frame.state.stagnation) {
      const proof = frame.state.stagnation
      const event = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: token.taskRootId, eventKey: `stagnation:${token.taskRootId}:${proof.sourceRevision}` } })
      if (!event || runtimeJsonHash(event.payload) !== proof.payloadHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '分段重试缺少原始执行进展回执。')
      const previous = z.object({ writeCutoffs: writeCutoffCounts.optional() }).parse(event.payload)
      repeatedCutoff = event.runId === token.runId && Boolean(previous.writeCutoffs?.[family])
    }
    const output = code === 'TOOL_TARGET_AMBIGUOUS' ? '本次未执行。相同类型、父大纲和章节目标存在多份同名计划；请从计划清单选择真实planId，读取核对后明确传入planId，未猜选或覆盖。' : explicitTarget ? `本次未执行。同名计划已存在，planId=${explicitTarget.id}。请先用 plan_read 读取核对，再在 plan_save 中明确传入该 planId 修订；不凭标题覆盖，也不要重复创建。`
      : baseline ? `本次未执行，原正文、结构或计划未改动。请先用 ${baseline.kind === 'structure' ? 'volume_list 或 structure_outline' : baseline.kind === 'chapter' ? 'chapter_read' : 'plan_read'} 读取${baseline.id ? `目标 ${baseline.id}` : '当前任务范围内的明确目标'}，再根据保存的读取观察重新发起写入。不能使用其他任务的历史读取代替。`
      : approval ? '本次未执行。审批已拒绝或超时；不得换工具、换窗口或重复发起相同操作绕过用户决定。说明未完成部分，等待明确的新指示。'
      : code === 'PERSONALIZATION_AUTHOR_REQUIRED' ? '本次未执行。个性化变更缺少可核实的作者来源。来自引用、工具、附件、作品和推测的内容不能用作记忆来源。'
      : unavailable ? '本轮尚未加载该工具。请用 execution_context_read 的 toolNames 加载完整定义，再用原目标调用；不要重复生成已有候选。'
      : code === 'TOOL_NOT_AUTHORIZED' ? '本次未执行。只能使用当前任务授权的工具，不得从历史任务或其他窗口恢复权限。'
      : code === 'TOOL_CONTRACT_RETIRED' ? '本次旧协调调用未执行，原正文和费用证据保留。下一轮按当前工具说明用章节或编译编号继续；正文工具只传实际修改参数，检查不需要阶段、证明或七张表。原作者范围、取消、预算和未知费用仍按实际回执校验。'
      : code === 'TOOL_SCHEMA_INVALID' ? `本次未执行，已有内容未改动。参数字段校验失败：${validationHint}。请按原工具结构修正这些字段后再调用，不重复发送相同参数，也不要删除必要场景来绕过校验。`
      : (code === 'TOOL_ARGUMENTS_INCOMPLETE' ? incompleteWriteGuidance(call.name, call.arguments.length, repeatedCutoff) : undefined)
        ?? '本次未执行。请按公布的工具参数结构重新生成完整参数，不重复发送相同损坏参数。'
    let recordedOutput = output
    if (operation.status === 'failed' && code === 'TOOL_ARGUMENTS_INCOMPLETE') {
      // Retrying an already settled rejection must compare its original bytes.
      const oldOutput = call.name === 'plan_save' ? '计划未写入。先plan_read核对已保存部分；长计划按完整小节分次保存，每次建议不超过2000字符且独立调用。首次保存首节，后续mode=append并携带planId及contentHash作为expectedContentHash；完成全部小节才可汇报完成。不能补括号执行残文、重复已保存内容或缩短原目标。'
        : '本次未执行。请按公布的工具参数结构重新生成完整参数，不重复发送相同损坏参数。'
      const original = await tx.agentEffectReceipt.findUnique({ where: { operationId: operation.id }, select: { resultHash: true } })
      const previous = call.name === 'plan_save' && incompleteWriteGuidance(call.name, call.arguments.length, repeatedCutoff, true)
      for (const candidate of [previous, incompleteWriteGuidance(call.name, call.arguments.length, repeatedCutoff, 'preDraft'), oldOutput]) {
        if (candidate && original?.resultHash === runtimeJsonHash({ outcome: 'failed', effectApplied: false, code,
          toolResult: { output: candidate, summary } })) recordedOutput = candidate
      }
    }
    const receipt = await recordToolFailureInTransaction(tx, token, { operationId: operation.id, inputHash: operation.inputHash, code, output: recordedOutput, summary })
    return { operation, pending, receipt }
  })
}

/** normalize is a pure server schema/default transform, not a tool execution.
 * Its exact input/output linkage is saved before any business effect. */
export async function prepareToolCursorOperation(token: RunLeaseToken, cursor: ToolExecutionCursor, input: {
  key: string; action: string; callId: string; targetId: string; operationInput: Prisma.InputJsonValue; effectiveArgs: unknown;
  requireApproval?: boolean;
  effectDomain?: 'chapter' | 'plan' | 'read' | 'structure' | 'task' | 'compiler' | 'memory' | 'metadata' | 'import' | 'configuration' | 'changeset' | 'deletion';
  normalize: (parsed: unknown) => unknown
}, transaction?: import('./runtime-common.js').RuntimeTx) {
  token = { ...token }; cursor = { ...cursor }
  input = { ...input, operationInput: runtimeJson(input.operationInput).value, effectiveArgs: runtimeJson(input.effectiveArgs).value }
  if (!Number.isSafeInteger(cursor.expectedRevision) || cursor.expectedRevision < 0) runtimeError('RUNTIME_STATE_INVALID', '工具执行位置无效。')
  const work = async (tx: import('./runtime-common.js').RuntimeTx) => {
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    const frame = current.frame.revision === cursor.expectedRevision ? current.frame
      : await readExecutionFrame(tx, token.taskRootId, cursor.expectedRevision)
    if (frame.snapshotHash !== cursor.expectedHash || frame.state.phase !== 'idle' || input.key !== `exec:${frame.state.nextOperationSequence}`) runtimeError('RUNTIME_STATE_CONFLICT', '工具必须从原执行位置准入。')
    const originalTask = taskSpecSchema.parse(current.originalSpec)
    const originalOperation = current.frame.state.phase === 'awaiting_operation' && current.frame.state.pendingOperationId
      ? await tx.agentOperation.findUniqueOrThrow({ where: { id: current.frame.state.pendingOperationId } }) : null
    const admitted = originalOperation ? readNativeToolAdmission(originalOperation) : null
    const effective = current.frame.state.phase === 'idle' || admitted
      ? await readEffectiveNativeTooling(tx, token, current.configuration, originalTask) : current.configuration
    let grant = effective.toolAuthority.find(item => item.name === input.action)
    if (admitted && grant) grant = { ...grant, alwaysConfirm: grant.alwaysConfirm || admitted.grant.alwaysConfirm,
      dangerous: grant.dangerous || admitted.grant.dangerous,
      permission: grant.permission === 'deny' || admitted.grant.permission === 'deny' ? 'deny'
        : grant.permission === 'ask' || admitted.grant.permission === 'ask' ? 'ask' : 'allow' }
    if (input.action === 'novel_delete' && (input.effectDomain !== 'deletion' || !input.requireApproval)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '删除只能通过独立终态提交，且必须明确确认。')
    if (input.effectDomain === 'deletion' && (input.action !== 'novel_delete' || input.targetId !== token.taskRootId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '删除能力仅属于原作者任务。')
    if (input.action === 'novel_import' && input.effectDomain !== 'import') runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '导入不能通过只读或旧写入适配器执行。')
    if (input.effectDomain === 'import' && (input.action !== 'novel_import' || input.targetId !== token.taskRootId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '导入能力仅允许原任务的专用导入流程。')
    const plan = input.effectDomain === 'plan'
    const configuration = input.effectDomain === 'configuration'
    if (configuration && (!['agent_configure', 'model_assign', ...PERSONALIZATION_WRITE_ACTIONS].includes(input.action) || input.targetId !== token.taskRootId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '配置能力只能用于本任务已获准的设置操作。')
    const read = input.effectDomain === 'read' || configuration
    const metadata = input.effectDomain === 'metadata'
    if (metadata && (!['task_scope_bind', 'novel_create', 'novel_publish', 'novel_archive', 'cover_generate', 'cover_apply', 'research_dossier_build', 'session_rename', 'novel_rename', 'novel_update_meta', 'cover_prompt_set', 'story_charter_save', 'reader_promise_save', 'reader_promise_update'].includes(input.action) || input.targetId !== token.taskRootId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '作品设置能力不能用于其他动作。')
    const memory = input.effectDomain === 'memory'
    if (memory && (!['memory_save', 'memory_event_save', 'memory_relation_save'].includes(input.action) || input.targetId !== token.taskRootId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '记忆能力仅允许原任务保存记忆。')
    const task = input.effectDomain === 'task' && ['todo_write', ...TASK_ARTIFACT_ACTIONS].includes(input.action) && input.targetId === token.taskRootId
    if (input.effectDomain === 'task' && !task) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '任务状态能力仅允许更新原任务待办。')
    const structure = input.effectDomain === 'structure'
    const changeset = input.effectDomain === 'changeset'
    if (changeset && (!['changeset_apply', 'changeset_rollback'].includes(input.action)
      || input.targetId !== taskSpecSchema.parse(current.originalSpec).scope.novelId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '变更集能力仅允许当前作品的已确认操作。')
    const compiler = input.effectDomain === 'compiler'
    if (compiler && (!['story_compiler_prepare', 'scene_task_build', 'continuity_validate', 'chapter_bridge_commit', 'quality_analyze'].includes(input.action) || input.targetId !== token.taskRootId)) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '编译能力只允许本任务的准备、场景构建、连续性/质量检查与终态提交。')
    if (!grant || grant.permission === 'deny'
      || (!plan && !read && !structure && !task && !compiler && !memory && !metadata && !changeset && current.configuration.protectedChapterIds.includes(input.targetId))) runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '原冻结授权不允许此次工具效果。')
    let index = frame.state.messages.length - 1
    while (index >= 0 && frame.state.messages[index].role === 'tool') index--
    const assistant = frame.state.messages[index]
    const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(item => !frame.state.messages.slice(index + 1)
      .some(message => message.role === 'tool' && message.toolCallId === item.id)) : undefined
    if (!call || call.id !== input.callId || call.name !== input.action || call.incomplete) runtimeError('RUNTIME_STATE_CONFLICT', '工具不是当前下一条完整待执行调用。')
    if (frame.state.liveInputPhase === 'reply' && !liveAttachmentCall(frame.state.liveInputAttachments, call!.name, call!.arguments)) {
      return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '补充消息答复阶段只能读取本次附件。')
    }
    const frozenArgs = await readPreparedLiteraryArguments(tx, token, { action: input.action, callId: input.callId,
      rawArguments: call!.arguments, cursor })
    const oldDefinition = current.configuration.tools.find(tool => tool.function.name === input.action)
    let published = admitted?.definition ?? effective.tools.find(tool => tool.function.name === input.action)
    let validatedSourceArguments: unknown
    if (!originalOperation) {
      const views = await verifiedAssistantToolViews(tx, token.taskRootId, frame, current.configuration.tools, originalTask.scope)
      const definition = views.find(tool => tool.function.name === input.action)
      const raw = coerceToolArgumentEnvelope(call!.arguments ? parseToolArgsTolerant(call!.arguments, false) : {})
      const sourceTool = input.action === 'execution_context_read'
        ? (await import('./tools/task-context-tools.js')).executionContextReadForTask(originalTask.scope, isDeviceExecutionPlacement(current.root))
        : (await import('./tools/registry.js')).getToolByName(input.action)
      // Decode the same supported representations as live dispatch before
      // validating the actual published contract. Do not use the adapter's
      // final parse here: it may strip custom fields before they are checked.
      const sourceNormalized = sourceTool ? normalizeToolInput(sourceTool, raw, agentReviewReadbackEnabled(originalTask.scope)) : raw
      if (!definition || hasRetiredNativeArguments(input.action, raw)
        || !z.fromJSONSchema(effectToolParameters(input.action, definition.function.parameters)).safeParse(sourceNormalized).success)
        return runtimeError('RUNTIME_INPUT_INVALID', '工具参数不符合产生本轮助手的实际工具视图，未执行。')
      published = definition
      validatedSourceArguments = sourceNormalized
    }
    const savedArguments = originalOperation ? z.object({ input: z.object({
      args: z.record(z.string(), z.unknown()), normalization: argumentNormalizationSchema,
    }) }).safeParse(originalOperation.inputSnapshot).data?.input.args : undefined
    let normalized: unknown
    try {
      // Prepared work keeps the originally admitted arguments. A fresh
      // adapter consumes the same normalization as its provider contract.
      normalized = savedArguments ?? input.normalize(frozenArgs ?? validatedSourceArguments
        ?? coerceToolArgumentEnvelope(call!.arguments ? parseToolArgsTolerant(call!.arguments, false) : {}))
    }
    catch { return runtimeError('RUNTIME_INPUT_INVALID', '原始工具参数不能安全归一化，未执行。') }
    // Derive the complete approved text again from the authenticated source
    // frame. Neither the model's final fragment nor an adapter can supply it.
    if (!originalOperation && (input.effectDomain === 'plan' || input.action === 'chapter_write' || input.action === 'chapter_append' || input.action === 'chapter_edit_range')) {
      const base = input.operationInput as { expectedRevision?: number; expected?: { hash?: string } }
      const replacement = replacementStep(frame.state.replacementDraft, input.action, normalized as Record<string, unknown>,
        input.targetId, base.expectedRevision ?? base.expected?.hash)
      if (replacement?.kind === 'defer') return runtimeError('RUNTIME_INPUT_INVALID', replacement.reason)
      if (replacement) normalized = { ...normalized as Record<string, unknown>, content: replacement.content }
    }
    const normalizedArgsHash = runtimeJsonHash(normalized)
    if (frozenArgs && normalizedArgsHash !== runtimeJsonHash(frozenArgs)) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原冻结文学参数不能被新归一化改写。')
    if (normalizedArgsHash !== runtimeJsonHash(input.effectiveArgs)) runtimeError('RUNTIME_IDENTITY_CONFLICT', '实际工具参数与原调用的归一化结果不同。')
    if (token.parent) {
      const parentRoot = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.parent.taskRootId } })
      const parentSpec = taskSpecSchema.parse(parentRoot.specSnapshot)
      const tool = (await import('./tools/registry.js')).getToolByName(input.action)
      // Original offsets are immutable. A delegated helper cannot infer shifted
      // ranges, replace a chapter, rename it or indirectly auto-repair outside
      // the selection. Preserve context and return a report for the parent.
      if (parentSpec.scope.selection && tool && !tool.readOnly) return runtimeError('RUNTIME_CHILD_SELECTION_READ_ONLY', '选区子任务只能读取并报告，不能扩大到整章或猜测新的选区范围。')
      // New protocol chapterIds are editor context, not the model's locked
      // target. Domain writes still read the authenticated parent binding.
      if (parentSpec.scope.agentWritingProtocol === 1 && tool && !tool.readOnly
        && (input.effectDomain === 'chapter' || input.effectDomain === 'compiler')) {
        const scope = await (await import('./writing-scope.js')).readWritingScope(tx,
          { userId: token.userId, novelId: parentRoot.novelId, runId: token.runId })
        const args = normalized as Record<string, unknown>
        const id = typeof args.chapterId === 'string' ? args.chapterId : input.effectDomain === 'chapter' ? input.targetId : null
        if (id && scope.writing?.kind === 'bounded' && !scope.writing.targets.some(target => (target.chapterId ?? scope.bindings?.targets.find(binding => binding.orderIndex === target.orderIndex)?.chapterId) === id))
          return runtimeError('RUNTIME_CHILD_TARGET_NOT_AUTHORIZED', '子任务目标不在主Agent已锁定的正文范围内。')
      }
      const finite = !parentSpec.scope.agentWritingProtocol && parentSpec.scope.chapterIds?.length && !parentSpec.postconditions.some(item => item.code === 'EARLIER_CONTENT_UNCHANGED')
      if (finite && tool && !tool.readOnly) {
        const effective = normalized as Record<string, unknown>
        const ids = [typeof effective.chapterId === 'string' ? effective.chapterId : null,
          ...(input.effectDomain === 'chapter' ? [input.targetId] : [])].filter((id): id is string => Boolean(id))
        if (!ids.length || ids.some(id => !parentSpec.scope.chapterIds!.includes(id))) return runtimeError('RUNTIME_CHILD_TARGET_NOT_AUTHORIZED', '子任务写入目标不在原父任务允许的章节范围内。')
      }
    }
    let personalApproval = false
    if (!originalOperation && configuration && PERSONALIZATION_WRITE_ACTIONS.includes(input.action)) {
      const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
      const admission = await (await import('./personalization-authority.js')).readPersonalizationWriteAdmission(tx,
        { ...token, novelId: root.novelId, sessionId: root.sessionId }, input.action, normalized)
      if (admission === 'reject') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '个性化操作缺少可核实的作者来源。')
      personalApproval = admission === 'confirm'
    }
    if (input.requireApproval || grant!.permission === 'ask' || grant!.alwaysConfirm || personalApproval && !originalOperation)
      await assertToolApproval(tx, token, frame.snapshotHash, input.callId, input.action, call!.arguments, normalizedArgsHash)
    const base = input.operationInput
    if (!base || typeof base !== 'object' || Array.isArray(base)) return runtimeError('RUNTIME_INPUT_INVALID', '工具操作需要对象输入。')
    const envelope = base as Prisma.InputJsonObject
    if (envelope.callId !== input.callId || runtimeJsonHash(envelope.args) !== normalizedArgsHash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '操作信封与归一化参数不同。')
    const normalization = { version: 1 as const, rawArguments: call!.arguments, normalizedArgsHash,
      sourceRevision: frame.revision, sourceSnapshotHash: frame.snapshotHash }
    const oldGrant = current.configuration.toolAuthority.find(item => item.name === input.action)
    const toolAdmission = admitted ?? (published && (!oldGrant || !oldDefinition || runtimeJsonHash(oldGrant) !== runtimeJsonHash(grant)
      || runtimeJsonHash(oldDefinition.function.parameters) !== runtimeJsonHash(published.function.parameters))
      ? { version: 1 as const, grant: grant!, definition: published } : null)
    const operation = await prepareOperationInTransaction(tx, token, { key: input.key, kind: 'tool', action: input.action,
      input: runtimeJson({ ...base, normalization, ...(toolAdmission ? { toolAdmission } : {}) }).value })
    const pending = await saveExecutionStateInTransaction(tx, token, { ...cursor, snapshot: { ...frame.state, phase: 'awaiting_operation',
      pendingOperationId: operation.id, nextOperationSequence: frame.state.nextOperationSequence + 1 } })
    return { operation, pending }
  }
  return transaction ? (await import('./runtime-lease.js')).withRunLeaseInTransaction(transaction, token, work) : withRunLease(token, work)
}
