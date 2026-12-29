import type { AgentRun, Prisma, PrismaClient } from '@prisma/client'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { addressedText } from '../../../shared/ink-work-intent.js'
import { withUserRunLock } from '../agent/run-lock.js'
import { matchesAuthor, verifyResumeSource } from './author-queue.js'
import { resumeIntent } from './resume-intent.js'
import { resumeCandidate } from './resume-points.js'
import { boundResume, inspectResume } from './resume-tracking.js'
import type { Delivery, RecordEntry } from './store.js'
import type { StudioState } from './workspace.js'

export { resumeCandidate, resumeIntent }
export { inspectResume, resumeResult } from './resume-tracking.js'
export type { ResumePoint } from './resume-points.js'

function authorized(request: string, delivery: Delivery, confirmed = false) {
  const { queueId, prompt, sender, target } = delivery
  if (request !== queueId || !z.string().uuid().safeParse(request).success || !sender.trim() || delivery.mode !== 'delegate' ||
    delivery.targetRunId !== undefined || delivery.newSession !== undefined || delivery.query !== undefined) return false
  if (confirmed) return true
  const intent = resumeIntent(addressedText(prompt.trim(), sender))
  return intent && !intent.needsSupplement && !intent.inspectOnly &&
    (!intent.book || intent.book === target.novelTitle) && (!intent.title || intent.title === target.title)
}

/** This path never enqueues a prompt. It consumes a single authorized Ink
 * turn and the precise paused checkpoint chosen by the author. */
export async function admitResume(db: PrismaClient, owner: string, request: string, delivery: Delivery): Promise<StudioState> {
  const point = delivery.resume
  if (!point || !authorized(request, delivery, true)) return 'attention'
  const { prisma, DataAccessError } = await import('../prisma.js')
  const { lockNovelActiveScope } = await import('../data/novel-write-lock.js')
  const { assertStudioAccountAccess } = await import('../account-access.js')
  const { assertGovernanceAllowed } = await import('../governance-access.js')
  const { lockOwnedRun, runtimeError, runtimeTransaction } = await import('../agent/runtime-common.js')
  const runtime = await import('../agent/ink-resume.js')
  const { sourceRunId, pauseEventId, kind } = point
  const stale = () => runtimeError('STALE_RESUME_TARGET', '原会话的工作进度已有变化，请重新确认。')

  async function reserve(legacy?: AgentRun) {
    async function accept(tx: Prisma.TransactionClient) {
      // Match the journal's account-before-turn ordering. Reset cannot clear
      // the permission between verification and the committed receipt.
      const [account] = await tx.$queryRaw<{ epoch: string; name: string }[]>`
        SELECT data->>'epoch' AS epoch, data#>>'{profile,name}' AS name
        FROM ink_assistant_accounts WHERE owner = ${owner} FOR UPDATE
      `
      if (!account?.name) return stale()
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'agent-admission:' + owner}, 0))::text`
      await lockNovelActiveScope(tx, delivery.target.novelId)
      await assertGovernanceAllowed(owner, 'agent', tx)
      await assertStudioAccountAccess(owner, undefined, tx)
      const [row] = await tx.$queryRaw<{ data: RecordEntry }[]>`
        SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${request}::uuid FOR UPDATE
      `
      const entry = row?.data
      if (!entry || String(entry.epoch) !== account.epoch || !boundResume(entry, delivery)) return stale()
      if (entry.resumeReceipt) {
        if (legacy) return stale()
        return 'replay' as const
      }
      if (!authorized(request, delivery, !!entry.confirmedAction) || account.name !== delivery.sender || !matchesAuthor(entry, delivery) || !await verifyResumeSource(tx, owner, entry, delivery)) return stale()
      const source = await lockOwnedRun(tx, owner, sourceRunId)
      if (source.novelId !== delivery.target.novelId || source.sessionId !== delivery.target.sessionId ||
        !isDeepStrictEqual(await resumeCandidate(tx, owner, delivery.target), point)) return stale()
      // The old loop still performs its original attachment, model, event
      // journal and concurrency checks. Reserve once, immediately before
      // synchronous registration, after rechecking that exact same source.
      if (kind === 'legacy' && !legacy) return 'legacy' as const
      if (legacy && (!isDeepStrictEqual(legacy, source) || kind !== 'legacy')) return stale()
      if (legacy) await runtime.checkInkResumeSource(tx, source)
      const admitted = legacy ? undefined : await runtime.resumeInkCheckpoint(tx, source, pauseEventId, kind === 'bootstrap')
      const receipt = { runId: admitted?.run.id ?? sourceRunId, pauseEventId, queueId: request }
      const written = await tx.$executeRaw`
        UPDATE ink_assistant_turns SET data = jsonb_set(data, '{resumeReceipt}', ${JSON.stringify(receipt)}::jsonb, true)
        WHERE owner = ${owner} AND id = ${request}::uuid AND NOT (data ? 'resumeReceipt')
      `
      if (written !== 1) return stale()
      return admitted ?? 'reserved' as const
    }
    return db === prisma ? runtimeTransaction(accept) : db.$transaction(accept, { isolationLevel: 'Serializable', timeout: 10_000 })
  }

  return withUserRunLock(owner, async (): Promise<StudioState> => {
    try {
      const result = await reserve()
      if (result === 'replay') return inspectResume(db, owner, delivery)
      if (result === 'legacy') {
        if (db !== prisma) return 'attention'
        await runtime.resumeInkLegacyRunLocked(owner, sourceRunId, {
          pauseEventId, reserve: async source => { if (await reserve(source) !== 'reserved') return stale() },
        })
        return inspectResume(db, owner, delivery)
      }
      if (result === 'reserved') return 'attention'
      // Execution is outside the retryable transaction. The runtime owns
      // dispatch and recovery; reconciliation can only read this receipt.
      if (db === prisma) await runtime.dispatchInkCheckpoint(result).catch(() =>
        console.warn('[ink] 原任务已准入，等待执行器核对派发'))
      return 'running'
    } catch (error) {
      if (error instanceof DataAccessError) return 'attention'
      // An unconfirmed commit must be reconciled, never retried as a new run.
      throw error
    }
  })
}
