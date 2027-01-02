import { flushDreamCounts } from './dream-metrics.js'
import type { PrismaClient } from '@prisma/client'
import type { createInkService } from './service.js'
import { inkStorageReady } from './availability.js'
import { createTraceRetention } from './trace-retention.js'
import { consumeChapterSaves } from './chapter-saves.js'
import { env } from '../../config/env.js'

type Work = Pick<ReturnType<typeof createInkService>, 'status' | 'due' | 'observe' | 'review'> & Partial<Pick<ReturnType<typeof createInkService>, 'queueObservation' | 'runObservation'>>
type Save = { owner: string; novelId: string; chapterId: string; revision: number }
type Authorize = (owner: string) => Promise<unknown>

// This consumer can only read an operation's existing receipt. It never
// re-admits, submits or charges a task. A process that dies after claiming
// work leaves a finite delay, not an irreversible "in progress" marker.
export async function claimChecks(db: PrismaClient) {
  return db.$queryRaw<{ owner: string; id: string }[]>`
    WITH ready AS (
      SELECT owner, id FROM ink_assistant_turns WHERE recheck_at <= now()
      ORDER BY recheck_at, owner, id LIMIT 32 FOR UPDATE SKIP LOCKED
    )
    UPDATE ink_assistant_turns AS t SET checks = t.checks + 1,
      recheck_at = now() + CASE WHEN t.checks < 4 THEN interval '15 seconds'
        WHEN t.data->>'phase' = 'queued' AND t.data ? 'delivery' THEN interval '45 seconds'
        WHEN t.checks < 20 THEN interval '1 minute' WHEN t.checks < 120 THEN interval '5 minutes'
        ELSE interval '1 hour' END
    FROM ready WHERE t.owner = ready.owner AND t.id = ready.id
    RETURNING t.owner, t.id
  `
}

// Keep only identifiers, never manuscript text. Coalesce auto-saves, look
// up the committed version after a quiet interval and drop superseded work.
export function createInkDispatch(db: PrismaClient, work: Work, allow: Authorize, now = Date.now, notices?: () => Promise<void>) {
  const recent = new Map<string, Save & { at: number }>()
  let durableSaves = false
  const retain = createTraceRetention(db, now)
  // A restored database cannot attest to external effects after its snapshot.
  // Read once at startup so a held worker never resumes from a stale queue.
  const mode = process.env.INK_DISPATCH_MODE
  let stopped = mode !== undefined && mode !== 'live'
  if (stopped) console.warn('[ink] 后台调度处于恢复隔离状态，不领取或投递任务')
  const active = new Set<string>()
  const once = (key: string, next: () => Promise<unknown>) => {
    if (stopped || active.has(key)) return
    active.add(key)
    return next().catch(() => console.warn('[ink] 本轮同步未完成，等待下次核对')).finally(() => active.delete(key))
  }

  async function reconcile() {
    const rows = await claimChecks(db)
    // Keep connections available for interactive work. Isolate a suspended
    // account or one unavailable receipt from the remainder of the batch.
    for (const { owner, id } of rows) {
      if (stopped) return
      try {
        await allow(owner)
        await work.status(owner, id)
      } catch { /* claim already schedules a bounded retry */ }
    }
  }

  async function review() {
    const rows = await db.$queryRaw<{ owner: string }[]>`
      WITH ready AS (
        SELECT owner FROM ink_assistant_accounts WHERE review_at <= now()
        ORDER BY review_at, owner LIMIT 16 FOR UPDATE SKIP LOCKED
      )
      UPDATE ink_assistant_accounts a SET review_at = now() + interval '5 minutes'
      FROM ready WHERE ready.owner = a.owner RETURNING a.owner
    `
    for (const { owner } of rows) {
      if (stopped) return
      try { await work.review(owner) } catch { /* existing evidence stays scheduled */ }
    }
  }

  async function consider() {
    if (env.inkBackgroundReviewEnabled === false) { recent.clear(); return }
    if (work.queueObservation && !durableSaves) {
      const [row] = await db.$queryRaw<{ ready: boolean }[]>`
        SELECT to_regclass('ink_chapter_saves') IS NOT NULL
          AND current_setting('chevoink.capture_ink_saves', true) = 'on' AS ready`
      durableSaves = row?.ready === true
    }
    if (durableSaves) {
      // The PATCH hook is a compatibility path on older databases. The
      // transactional signal covers PATCH and all other writers together.
      recent.clear()
      await consumeChapterSaves(db, () => stopped, async row => {
        const at = row.savedAt.getTime()
        if (now() - at > 1_800_000 || at > now()) return
        await considerSave({ ...row, at })
      })
      return
    }
    let count = 0
    for (const [key, row] of [...recent]) {
      if (stopped || count === 8) break
      if (!work.queueObservation && now() - row.at < 45_000) continue
      if (recent.get(key) !== row) continue
      recent.delete(key)
      if (now() - row.at > 1_800_000) continue
      count++
      try {
        await considerSave(row)
      } catch {
        // A failed persistence attempt must not discard a newer revision or
        // cause an unbounded retry in this tick. Never retry a direct call.
        if (!stopped && work.queueObservation && !recent.has(key) && recent.size < 512) recent.set(key, row)
      }
    }
  }

  async function considerSave(row: Save & { at: number; epoch?: number }) {
    const { owner, novelId, chapterId, revision } = row
    const [account] = await db.$queryRaw<{ epoch: number }[]>`
      SELECT (data->>'epoch')::int AS epoch FROM ink_assistant_accounts
      WHERE owner = ${owner} AND data->>'profile' IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(data->'bookAttention') rule
          WHERE rule->>'novelId' = ${novelId} AND (rule->>'muted' = 'true' OR (rule->>'since')::bigint >= ${row.at}))
        AND COALESCE((data->>'observationsAfter')::bigint, 0) < ${row.at}
        AND COALESCE((data->>'observedAt')::bigint, 0) <= ${now() - 21_600_000}
    `
    if (!account || stopped || (row.epoch !== undefined && row.epoch !== account.epoch)) return
    try { await allow(owner) } catch { return }
    const chapter = await db.chapter.findFirst({
      where: { id: chapterId, authorId: owner, novelId, volume: { novelId, archivedAt: null }, archivedAt: null, revision },
      select: { updatedAt: true },
    })
    if (chapter && !stopped && (row.epoch === undefined || chapter.updatedAt.getTime() === row.at)) {
      await (work.queueObservation ?? work.observe)(owner, { novelId, chapterId, epoch: account.epoch,
        savedAt: chapter.updatedAt.getTime(), reason: 'revision' })
    }
  }

  return {
    saved(owner: string, novelId: string, chapterId: string, revision: number) {
      if (stopped || durableSaves) return
      const prior = recent.get(chapterId)
      if (prior && prior.revision >= revision) return
      if (!prior && recent.size >= 512) recent.delete(recent.keys().next().value!)
      recent.set(chapterId, { owner, novelId, chapterId, revision, at: now() })
    },
    async tick() {
      flushDreamCounts(now())
      if (stopped) return
      try {
        if (!await inkStorageReady(db)) { recent.clear(); return }
      } catch {
        console.warn('[ink] 暂时无法核对存储状态，等待下次核对')
        return
      }
      await Promise.all([once('due', () => work.due((owner, id) => {
        // One optional call per process. A stalled provider must not hold
        // the reminder tick. Unclaimed work remains indexed for the next pass.
        void once('observation', async () => {
          await allow(owner)
          if (!stopped) await work.runObservation?.(owner, id)
        })
      }, () => !stopped && !active.has('observation'), {
        free: kind => !stopped && !active.has(kind),
        start: (kind, job) => { void once(kind, job) },
      })), once('receipts', reconcile), once('saves', consider), once('review', review), notices && once('notices', notices)])
      if (!stopped) await once('trace-retention', retain)
    },
    stop() {
      stopped = true
      recent.clear()
    },
  }
}
