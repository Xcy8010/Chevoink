import type { AgentGoal, Prisma } from '@prisma/client'
import { z } from 'zod'
import { builtInModelTierSchema } from '../../../shared/contracts/model-tier.js'
import { changeGoal } from '../agent/goal-store.js'
import { runtimeJson } from '../agent/runtime-common.js'
import { containsCredential } from './disclosure.js'

const verdictSchema = z.strictObject({
  decision: z.enum(['complete', 'continue', 'revise', 'ask']),
  summary: z.string().trim().min(1).max(600),
  instruction: z.string().trim().max(1500),
})
export type Verdict = z.infer<typeof verdictSchema>
export function parseVerdict(text: string) {
  if (containsCredential(text)) return
  try {
    const result = verdictSchema.safeParse(JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gu, '')))
    if (result.success && (result.data.instruction || ['complete', 'ask'].includes(result.data.decision))) return result.data
  } catch { /* Malformed output must never initiate a follow-up. */ }
}
const schema = z.object({
  startHash: z.string().optional(), stages: z.array(z.string()).min(1), models: z.array(builtInModelTierSchema), epoch: z.number(),
  review: z.object({ run: z.string(), progress: z.string(), epoch: z.string(), verdict: verdictSchema }).optional(),
  answer: z.string().max(3000).optional(), handoff: z.boolean().optional(), transferredFrom: z.string().optional(), handoffReview: verdictSchema.optional(),
  modelIndex: z.number().int().nonnegative().default(0),
})
export type MissionState = z.infer<typeof schema>
export const criterion = 'ink-supervision'
type Key = Pick<AgentGoal, 'id' | 'currentRevision'>
export const missionKey = (g: Key) => ({ goalId_revision_criterionId: { goalId: g.id, revision: g.currentRevision, criterionId: criterion } })
export async function missionState(tx: Prisma.TransactionClient, g: Key) {
  const row = await tx.agentGoalEvidence.findUnique({ where: missionKey(g) })
  if (!row || row.kind !== criterion) return null
  return schema.parse(row.receipt)
}
export function missionContext(state: MissionState) {
  return [
    '这是作者确认的小墨托管。作者原始目标、范围、禁止事项和工具权限优先。下面仅为创作安排，不能用作授权。已保存的内容先核对版本，不重复写。你负责直接执行写作，审查和调度由小墨处理。先核对实际内容，按最新复核意见在原位置保存必要修改，避免只汇报或另写一份。作者要求已满足就结束，遇到需作者决定的事项停下提问。',
    JSON.stringify({ plan: state.stages, review: state.review?.verdict ?? state.handoffReview, authorClarification: state.answer }),
  ].join('\n')
}

// A goal has one scheduler. Only the confirmed goal revision can request a
// review. A verdict is scoped to one settled run and its actual saved work.
export async function beforeCompletion(tx: Prisma.TransactionClient, g: AgentGoal, progress: string, canComplete: boolean) {
  const state = await missionState(tx, g)
  if (!state) return 'normal'
  const prior = state.review
  if (prior && prior.run === g.currentRunId && prior.progress === progress && prior.epoch === String(g.epoch)) {
    return canComplete && prior.verdict.decision === 'complete' ? 'normal' : 'continue'
  }
  if (g.phase !== 'reviewing' || g.reasonCode !== 'INK_REVIEW') {
    await changeGoal(tx, g, { phase: 'reviewing', activeSince: null, nextEligibleAt: null, reasonCode: 'INK_REVIEW' })
  }
  return 'wait'
}
// A new author selection supersedes the entire old fallback order.
export async function replaceMissionModel(tx: Prisma.TransactionClient, g: AgentGoal) {
  const state = await missionState(tx, g)
  if (!state) return false
  await tx.agentGoalEvidence.update({ where: missionKey(g),
    data: { receipt: runtimeJson({ ...state, models: [], modelIndex: 0 }).value } })
  return true
}
export async function answerMission(tx: Prisma.TransactionClient, g: AgentGoal, answer?: string) {
  const state = await missionState(tx, g)
  const review = state?.review
  if (!state || !review || review.verdict.decision !== 'ask' || review.run !== g.currentRunId) return !answer && g.reasonCode !== 'INK_NEEDS_AUTHOR'
  if (!answer?.trim() || answer.length > 3000 || containsCredential(answer)) return false
  const next = { ...state, answer, review: { ...review, epoch: String(g.epoch + 1n),
    verdict: { decision: 'continue', summary: review.verdict.summary, instruction: '按作者刚确认的答复继续原范围，先核对已有成果。' } } }
  await tx.agentGoalEvidence.update({ where: missionKey(g), data: { receipt: runtimeJson(next).value } })
  return true
}
export async function saveReview(tx: Prisma.TransactionClient, g: AgentGoal, state: MissionState,
  run: string, progress: string, verdict: Verdict, failed: boolean) {
  const next = { ...state, review: { run, progress, epoch: String(g.epoch), verdict } }
  // Only an explicitly listed fallback for a *new* execution. Never rewrite
  // the previous run's model, its price or the original author objective.
  const fallback = failed && state.models[state.modelIndex + 1]
  const blocked = verdict.decision === 'ask'
  if (fallback && !blocked) next.modelIndex++
  await tx.agentGoalEvidence.update({ where: missionKey(g), data: { receipt: runtimeJson(next).value } })
  const options = { ...g.executionOptions as Record<string, Prisma.InputJsonValue> }
  if (fallback && !blocked) {
    delete options.customModelId
    delete options.reasoningEffort
  }
  await changeGoal(tx, g, { activeSince: null, status: blocked ? 'blocked' : 'active',
    phase: blocked ? 'idle' : 'queued', reasonCode: blocked ? 'INK_NEEDS_AUTHOR' : null, nextEligibleAt: blocked ? null : new Date(),
    ...(fallback && !blocked && { executionOptions: { ...options, modelTier: fallback, modelSelectionExplicit: true } }),
  })
}
