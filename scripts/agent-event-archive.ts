import { parseArgs } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { maintainEventPage } from './lib/agent-event-archive.js'

// Deliberately do not load application env files, start workers or log Prisma
// errors. Supply the scoped maintenance connection through protected storage.
async function main() {
  const { values } = parseArgs({ allowPositionals: false, strict: true, options: {
    run: { type: 'string' }, user: { type: 'string' }, session: { type: 'string' }, novel: { type: 'string' },
    after: { type: 'string' }, verify: { type: 'boolean' }, restore: { type: 'boolean' },
    confirm: { type: 'string' }, 'backup-drill': { type: 'string' },
  } })
  const { run, user, session, novel, after = '0', verify, restore, confirm } = values
  const url = process.env.AGENT_EVENT_MAINTENANCE_URL
  if (!run || !user || !session || !novel || !url || !/^(0|[1-9]\d*)$/.test(after) || verify && restore) throw new Error('invalid')
  const db = new PrismaClient({ datasourceUrl: url, log: [] })
  try {
    const report = await maintainEventPage(db, { action: verify ? 'verify' : restore ? 'restore' : 'archive',
      scope: { runId: run, userId: user, sessionId: session, novelId: novel },
      after: Number(after), confirm, backupDrill: values['backup-drill'] })
    console.log(JSON.stringify({ dryRun: !confirm, ...report }))
    if (confirm && !report.changed) process.exitCode = 2
  } finally { await db.$disconnect() }
}

main().catch(() => {
  console.error('未确认操作结果。检查参数、受限连接、备份和预演编号，先只读核对原任务当页，禁止自动重试。')
  process.exitCode = 1
})
