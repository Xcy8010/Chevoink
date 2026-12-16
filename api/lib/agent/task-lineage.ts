import type { Prisma } from '@prisma/client'
import { prisma } from '../prisma.js'
import { MAIN_RUN_FILTER } from './runtime-child.js'

/** The task immediately preceding the original request. Resuming that request
 * later must not move this boundary; inline children have no author task. */
export async function previousHistoryTask(userId: string, sessionId: string, runId: string, db: Prisma.TransactionClient = prisma) {
  // One snapshot and round trip. Read only the legacy JSON identity, never a
  // task's full prompt/specification or any manuscript into the runtime.
  const runs = await db.$queryRaw<{ id: string; requestId: string | null; progressPaused: boolean | null }[]>`
    WITH owned AS (
      SELECT r.id, r.created_at, r.status, r.task_root_id, COALESCE('task:' || r.task_root_id,
        CASE WHEN jsonb_typeof(r.task_spec->'id') = 'string' THEN 'task:' || NULLIF(r.task_spec->>'id', '') END,
        'run:' || r.id) AS task_id
      FROM agent_runs r
      WHERE r.user_id = ${userId} AND r.session_id = ${sessionId}
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
    ), first_current AS (
      SELECT created_at, id FROM owned WHERE task_id = (SELECT task_id FROM owned WHERE id = ${runId})
      ORDER BY created_at, id LIMIT 1
    ), earlier AS (
      SELECT r.* FROM owned r, first_current c WHERE (r.created_at, r.id) < (c.created_at, c.id)
    ), previous AS (
      SELECT id, created_at, status, task_root_id FROM earlier WHERE task_id = (SELECT task_id FROM earlier ORDER BY created_at DESC, id DESC LIMIT 1)
    )
    SELECT p.id, CASE WHEN p.status = 'paused' AND p.task_root_id IS NOT NULL THEN
      (SELECT e.payload->>'reason' IN ('save_conflict', 'server_timeout')
        OR (e.payload->>'reason' = 'needs_input' AND EXISTS (
          SELECT 1 FROM agent_execution_states s
          JOIN agent_execution_frames f ON f.task_root_id = s.task_root_id AND f.revision = s.revision
          JOIN agent_operations o ON o.task_root_id = s.task_root_id AND o.id = f.snapshot->>'pendingOperationId'
          WHERE s.task_root_id = p.task_root_id AND f.snapshot->>'phase' = 'awaiting_operation'
            AND o.kind = 'tool' AND o.status = 'prepared'
        )) FROM agent_execution_outbox e
       WHERE e.run_id = p.id AND e.task_root_id = p.task_root_id AND e.type = 'run.paused'
       ORDER BY e.sequence DESC LIMIT 1) ELSE false END AS "progressPaused",
      (SELECT m.id FROM previous r JOIN agent_messages m ON m.run_id = r.id
      WHERE m.session_id = ${sessionId} AND m.role = 'user' AND m.id NOT LIKE 'live-%' ORDER BY m.created_at, m.id LIMIT 1) AS "requestId"
    FROM previous p ORDER BY p.created_at, p.id`
  return { runIds: runs.map(run => run.id), requestId: runs[0]?.requestId ?? null,
    ...(runs.at(-1)?.progressPaused ? { progressPaused: true } : {}) }
}

/** A continuation shares failure state with its original request. It may
 * also contain separate author messages or saved work of its own. */
export async function retryTurnRunIds(db: Prisma.TransactionClient, taskRootId: string, runId: string) {
  const links = await db.agentExecutionOutbox.findMany({ where: { taskRootId, type: 'run.resume.queued' },
    orderBy: { sequence: 'asc' }, select: { runId: true, payload: true } })
  const origins = new Map<string, string>()
  for (const { runId, payload } of links) {
    if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.runId === runId && typeof payload.sourceRunId === 'string') {
      origins.set(runId, origins.get(payload.sourceRunId) ?? payload.sourceRunId)
    }
  }
  const original = origins.get(runId) ?? runId
  return [original, ...[...origins].filter(([, source]) => source === original).map(([retryId]) => retryId)]
}

/** Failed attempts may survive deletion to keep their journal and saved work. */
export async function isRetryTurnDeleted(db: Prisma.TransactionClient, { id, sessionId, taskRootId }: {
  id: string; sessionId: string; taskRootId: string | null
}) {
  if (!taskRootId) return false
  const runIds = await retryTurnRunIds(db, taskRootId, id)
  return runIds.length > 1 && await db.agentRun.count({
    where: { id: { in: runIds }, sessionId, taskRootId, ...MAIN_RUN_FILTER },
  }) < runIds.length
}

/** A conversation contains many unrelated tasks. Only explicit continuation retains TaskSpec.id. */
export async function getTaskRunIds(sessionId: string, runId: string, db: Prisma.TransactionClient = prisma): Promise<string[]> {
  const run = await db.agentRun.findFirst({ where: { id: runId, sessionId }, select: { taskSpec: true } })
  const spec = run?.taskSpec
  const taskId = spec && typeof spec === 'object' && !Array.isArray(spec) && typeof spec.id === 'string' ? spec.id : null
  // Legacy records without identity fail closed: never infer ownership from session membership.
  if (!taskId) return [runId]
  const runs = await db.agentRun.findMany({
    where: { sessionId, engine: 'loop', taskSpec: { path: ['id'], equals: taskId }, ...MAIN_RUN_FILTER },
    select: { id: true },
  })
  return [...new Set([runId, ...runs.map(item => item.id)])]
}
