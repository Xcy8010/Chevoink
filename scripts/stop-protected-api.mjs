import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { snapshotProductionProcess } from './production-process-snapshot.mjs'

const run = promisify(execFile)

// Single attempt. Keep the admission and lease fence until PM2 has stopped the
// verified process. A conflicting transaction or an unavailable DB aborts the cutover.
export async function stopProtectedApi(db, expected, snapshot, stop) {
  const { start } = JSON.parse(expected)
  if (!Number.isSafeInteger(start) || start < 1) throw Error('Unknown API start time')
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe('LOCK TABLE agent_runs, agent_run_leases IN SHARE MODE NOWAIT')
    // Device work can outlive its lease. An active marker older than this
    // process belongs to an already exited API, never to its in-flight work.
    const [row] = await tx.$queryRawUnsafe(`
      SELECT EXISTS (
        SELECT 1 FROM agent_runs r LEFT JOIN agent_run_leases l ON l.run_id = r.id
        LEFT JOIN agent_task_roots t ON t.id = r.task_root_id
        WHERE r.status IN ('running','queued','awaiting_approval')
          AND (l.run_id IS NULL OR t.execution_location IS DISTINCT FROM 'device' OR (l.device_effect_active AND l.updated_at >= (to_timestamp($1::double precision / 1000) AT TIME ZONE 'UTC'))
            OR l.enabled AND l.expires_at > (clock_timestamp() AT TIME ZONE 'UTC')
            OR r.created_at > (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 minute')
          -- Parked questions hold no executor. A reply must acquire the fenced run.
          AND NOT EXISTS (
            SELECT 1 FROM agent_execution_states s
            JOIN agent_execution_frames f ON f.task_root_id=s.task_root_id AND f.revision=s.revision
            JOIN agent_operations o ON o.task_root_id=s.task_root_id AND o.id=f.snapshot->>'pendingOperationId'
            JOIN agent_execution_outbox q ON q.task_root_id=s.task_root_id AND q.operation_id=o.id
            JOIN agent_execution_outbox p ON p.task_root_id=s.task_root_id AND p.operation_id=o.id
            WHERE s.task_root_id=t.id AND t.execution_location='cloud' AND t.status='waiting_question'
              AND r.status='awaiting_approval' AND l.run_id=r.id AND l.owner_id IS NULL
              AND l.claim_id IS NULL AND l.expires_at IS NULL AND NOT l.device_effect_active
              AND o.kind='tool' AND o.action='ask_user' AND o.status='prepared'
              AND q.type='question.requested' AND p.type='question.parked' AND p.run_id=r.id
              AND p.event_key='question-park:'||q.id AND p.payload->>'requestId'=q.id
              AND NOT EXISTS (SELECT FROM agent_execution_outbox b WHERE b.event_key='question-answer:'||q.id)
          )
          -- Only a polling device with a single dispatch from an exited API.
          -- A new effect must first write device_effect_active under the fence.
          AND NOT EXISTS (
            SELECT 1 FROM agent_execution_states s
            JOIN agent_execution_frames f ON f.task_root_id=s.task_root_id AND f.revision=s.revision
            JOIN agent_operations o ON o.task_root_id=s.task_root_id AND o.id=f.snapshot->>'pendingOperationId'
            JOIN agent_provider_attempts a ON a.operation_id=o.id
            WHERE s.task_root_id=t.id AND t.execution_location='device' AND t.status='active'
              AND r.status='running' AND NOT l.device_effect_active AND l.last_device_effect_state='waiting'
              AND f.snapshot->>'phase'='awaiting_operation' AND o.origin_run_id=r.id AND o.parent_operation_id IS NULL
              AND o.kind='provider' AND o.action='workspaceAgent' AND o.status='dispatched'
              AND a.run_id=r.id AND a.status='dispatched' AND a.completed_at IS NULL AND a.result_hash IS NULL
              AND a.dispatched_at < (to_timestamp($1::double precision / 1000) AT TIME ZONE 'UTC')
              AND NOT EXISTS (SELECT FROM agent_provider_attempts b WHERE b.operation_id=o.id AND b.id<>a.id)
          )
      ) AS busy`, start)
    if (row?.busy !== false) throw Error('Active Agent work; API not stopped')
    if (JSON.stringify(await snapshot()) !== expected) throw Error('API identity changed; API not stopped')
    await stop()
  }, { timeout: 20000 })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'linux' || process.cwd() !== '/opt/chevoink/app/release-' + process.argv[3]
    || !/^[0-9a-f]{40}$/.test(process.argv[3])) throw Error('Unexpected production stage')
  const { PrismaClient } = await import('@prisma/client')
  const shared = parse(readFileSync('/opt/chevoink/shared/app.env'))
  if (shared.APP_ENV !== 'production' || !shared.DATABASE_URL) throw Error('Production database unavailable')
  const db = new PrismaClient({ datasourceUrl: shared.DATABASE_URL })
  try {
    await stopProtectedApi(db, process.argv[2], snapshotProductionProcess, async () => {
      await run('pm2', ['stop', '0'], { timeout: 12000 })
    })
  } finally {
    await db.$disconnect()
  }
}
