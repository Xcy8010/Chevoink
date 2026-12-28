import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import type { ToolContext, ToolResult } from './types.js'
import { runtimeError, runtimeJson } from '../runtime-common.js'
import { prepareToolCursorOperation, rejectToolCursorCall } from '../runtime-tool-cursor.js'
import { commitOperationEffect, recordToolFailure } from '../runtime-operations.js'
import { failedToolResultSchema, readFailedToolResult, reduceExecutionReceipt } from '../runtime-reducer.js'
import { DataAccessError, prisma } from '../../prisma.js'
import { withVerifiedCreditPages } from './account-credit-archive.js'
import { creditAction, creditApprovalRefused, creditNotice, unsafeCreditObservation } from './account-credit-projection.js'

function visibleResult(action: string, result: ToolResult): ToolResult {
  if (!creditAction(action)) return result
  if (result.outcome && (result.failureCode === 'TOOL_APPROVAL_DENIED' || result.failureCode === 'TOOL_APPROVAL_EXPIRED')) {
    return { output: creditApprovalRefused, outcome: result.outcome, failureCode: result.failureCode,
      summary: result.failureCode === 'TOOL_APPROVAL_DENIED' ? '用户拒绝本次操作' : '审批超时，未执行' }
  }
  // Replaying an existing receipt does not rerun the read callback. Preserve
  // its outcome without returning old summaries, display data or raw values.
  const hidden = unsafeCreditObservation(action, result.output)
  return {
    output: hidden ? creditNotice : result.output,
    summary: hidden ? '旧额度记录已隐藏' : result.outcome ? '未找到读取目标'
      : action === 'account_credits' ? '已读取当前账户额度' : '已读取创作区用量占比与趋势',
    ...(result.outcome && { outcome: result.outcome }),
  }
}

/** DB-only reads: the returned observation and baseline are committed together.
 * Never use for paid network, subprocess, filesystem, or a tool with external effects. */
export async function executeDurableRead(ctx: ToolContext, action: 'model_list' | 'account_credits' | 'account_credit_history' | 'account_novels' | 'account_profile' | 'creation_settings_get' | 'account_preferences_get' | 'account_memory_list' | 'account_rule_operations' | 'craft_search' | 'style_leakage_check' | 'research_dossier_get' | 'first_three_prototype_get' | 'style_profile_get' | 'retrieval_trace_read' | 'memory_review_list' | 'character_voice_get' | 'experience_anchor_get' | 'directive_list' | 'project_search' | 'entity_resolve' | 'impact_analyze' | 'structure_validate' | 'story_charter_get' | 'quality_report_get' | 'execution_context_read' | 'chapter_read' | 'plan_read' | 'novel_get_context' | 'chapter_list_summaries' | 'memory_search' | 'volume_list' | 'structure_outline' | 'session_history_search' | 'session_message_read' | 'task_context_list' | 'task_context_read' | 'research_report_read' | 'plan_exit' | 'platform_novel_search' | 'platform_novel_read', args: unknown,
  normalize: (raw: unknown) => unknown, read: (tx: Prisma.TransactionClient) => Promise<ToolResult>): Promise<ToolResult> {
  const capability = ctx.durableRead && { ...ctx.durableRead, lease: { ...ctx.durableRead.lease }, cursor: { ...ctx.durableRead.cursor } }
  if (!capability || capability.lease.userId !== ctx.userId || capability.lease.runId !== ctx.runId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '读取能力与原任务不一致。')
  const grant = ctx.toolAuthority?.get(action)
  if (!grant || grant.permission === 'deny') runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '当前任务不允许此读取。')
  const { lease, cursor } = capability
  const effectiveArgs = runtimeJson(args).value
  const prepared = await prepareToolCursorOperation(lease, cursor, { key: capability.operationKey, action, callId: ctx.callId,
    effectDomain: 'read', targetId: ctx.novelId, requireApproval: grant!.permission === 'ask' || grant!.alwaysConfirm, effectiveArgs, normalize,
    operationInput: runtimeJson({ callId: ctx.callId, novelId: ctx.novelId, chapterId: ctx.chapterId ?? null, args: effectiveArgs }).value }).catch(async error => {
      if (!(error instanceof DataAccessError) || !['RUNTIME_APPROVAL_DENIED', 'RUNTIME_APPROVAL_EXPIRED'].includes(error.code)) throw error
      const rejected = await rejectToolCursorCall(lease, cursor, ctx.callId)
      await reduceExecutionReceipt(lease, { expectedRevision: rejected.pending.revision, expectedHash: rejected.pending.snapshotHash, operationId: rejected.operation.id })
      return { rejected: readFailedToolResult(rejected.receipt.result) }
    })
  if ('rejected' in prepared) return visibleResult(action, prepared.rejected)
  let fresh: string | undefined
  const receipt = await commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash, async tx => {
    ctx.signal.throwIfAborted()
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    if (root.novelId !== ctx.novelId || root.sessionId !== ctx.sessionId) runtimeError('RUNTIME_SCOPE_MISMATCH', '读取不属于原任务范围。')
    const result = await read(tx)
    fresh = result.output
    if (result.outcome === 'failed') throw new DataAccessError(409, 'TOOL_READ_NOT_FOUND', result.output)
    ctx.signal.throwIfAborted()
    return runtimeJson({ toolResult: { ...result, summary: result.summary ?? '读取完成' } }).value
  }, ctx.signal).catch(async error => {
    if (!(error instanceof DataAccessError) || !['TOOL_READ_NOT_FOUND', 'QUALITY_REPORT_NOT_FOUND', 'RETRIEVAL_TRACE_NOT_FOUND', 'CHAPTER_NOT_FOUND',
      'RESEARCH_REPORT_CONFLICT', 'RESEARCH_REPORT_INVALID', 'RESEARCH_REPORT_OFFSET_INVALID', 'RESEARCH_SOURCE_NOT_FOUND'].includes(error.code)) throw error
    return recordToolFailure(lease, { operationId: prepared.operation.id, inputHash: prepared.operation.inputHash, code: error.code, output: error.message, summary: '未找到读取目标' })
  })
  const failure = failedToolResultSchema.safeParse(receipt.result)
  const result = z.object({ toolResult: z.object({ output: z.string(), summary: z.string() }).passthrough() }).parse(receipt.result)
  await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
  if (action === 'execution_context_read' && fresh !== result.toolResult.output && await withVerifiedCreditPages(prisma, lease.taskRootId,
    verified => unsafeCreditObservation(action, result.toolResult.output, verified))) {
    return { output: creditNotice, summary: '旧额度记录已隐藏', ...(failure.success && { outcome: 'failed' as const }) }
  }
  return visibleResult(action, failure.success ? { ...failure.data.toolResult, outcome: 'failed' } : result.toolResult as ToolResult)
}
