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
