import type { ToolCallRequest } from '../ai-service.js'
import { prisma } from '../prisma.js'
import { draftTargetIssue } from './writing-scope.js'
import type { TaskSpec } from '../../../shared/contracts/index.js'
import type { AgentTool, ToolContext } from './tools/types.js'
import { getChapterBaseline } from './baseline.js'
import { agentReviewReadbackEnabled } from './chapter-review-rollout.js'
import { parseToolArgsTolerant } from './tool-argument-parser.js'
import { normalizeToolInput, validateToolInput } from './tools/input-validation.js'
import { replacementStep, type ReplacementDraft } from './replacement-draft.js'

export function legacyReplacementTarget(draft: ReplacementDraft) {
  return { target: draft.target, ...(draft.action === 'plan_save' ? { planHash: draft.version } : { chapterRevision: Number(draft.version) }) }
}

export async function legacyReplacementStep(draft: ReplacementDraft | undefined, action: string, args: Record<string, unknown>,
  ctx: ToolContext) {
  if (!draft && !String(args.writeBatchId ?? '').startsWith('replace:')) return
  const plan = action === 'plan_save'
  const target = plan ? args.planId : args.chapterId
  const id = typeof target === 'string' ? target.trim() : undefined
  const read = id && plan ? ctx.planReplacementReads?.get(id) : undefined
  if (read && read.end < read.total) return { kind: 'defer' as const,
    reason: '整体替换需核对原稿。请用 plan_read 从 offset=' + read.end + ' 继续读取当前计划，再暂存新段。' }
  const step = replacementStep(draft, action, args, id, id && (plan ? read?.hash : getChapterBaseline(ctx.runId, id)))
  if (step?.kind === 'defer' && step.draft?.action === 'chapter_write' && step.draft.parts.length === 1) {
    const reason = await draftTargetIssue(ctx.transaction ?? prisma, ctx, step.draft.target)
    if (reason) return { kind: 'defer' as const, reason }
  }
  return step
}

export function reviewPreflightArgs(call: ToolCallRequest, tool: AgentTool | undefined, scope?: TaskSpec['scope']): Record<string, unknown> | null {
  if (call.incomplete) return null
  try {
    let args = parseToolArgsTolerant(call.arguments, false)
    if (tool) {
      const readback = agentReviewReadbackEnabled(scope)
      args = normalizeToolInput(tool, args, readback)
      const validated = validateToolInput(tool, args)
      if (!validated.success) return null
      args = validated.data
    }
    return args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : null
  } catch { return null } // Ordinary handler reports malformed parameters.
}
