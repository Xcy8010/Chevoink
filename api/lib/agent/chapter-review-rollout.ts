import type { Prisma } from '@prisma/client'
import { env } from '../../config/env.js'
import type { TaskSpec } from '../../../shared/contracts/task-spec-contracts.js'

/** A queued or resumed task uses its admission decision, not today's channel. */
export function chapterReviewWorkflowEnabled(spec?: unknown): boolean {
  return env.appEnv !== 'production' || (spec as { scope?: { chapterReviewWorkflow?: unknown } } | undefined)?.scope?.chapterReviewWorkflow === 1
}

/** The release may update without resuming an already admitted execution. */
export function agentReviewReadbackEnabled(scope?: Pick<TaskSpec['scope'], 'agentReviewReadback'>): boolean {
  return env.appEnv !== 'production' || scope?.agentReviewReadback === 1
}

export async function canAdmitChapterReviewWorkflow(userId: string, tx: Prisma.TransactionClient): Promise<boolean> {
  return env.appEnv !== 'production' || await (await import('../app-releases.js')).hasChapterReviewWorkflowCapability(userId, tx)
}
