import { readFile } from 'node:fs/promises'
import type { Prisma, PrismaClient } from '@prisma/client'
import { expect } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { fixture } from '../unit/ink-assistant.fixture.js'

// The isolated integration image can predate the assistant tables. Project
// the same schema into pg_temp, committing only this fixture's ordinary Studio
// writes. The real worker needs a subsequent connection to see the queued job.
export async function temporaryJournal<T>(owner: string, run: (local: PrismaClient) => Promise<T>) {
  const source = await readFile(new URL('../../prisma/migrations/20261227080000_ink_assistant/migration.sql', import.meta.url), 'utf8')
  const ddl = source.replace(/^--.*$/gm, '').replace(/CREATE TABLE ink_assistant_/g, 'CREATE TEMP TABLE ink_assistant_')
    .replace('REFERENCES users(id)', 'REFERENCES ink_test_authors(id)')
    .replace('REFERENCES account_device_sessions(id)', 'REFERENCES ink_test_devices(id)')
  const gate = fixture().store
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`CREATE TEMP TABLE ink_test_authors (id varchar(64) PRIMARY KEY) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_test_devices (id varchar(64) PRIMARY KEY) ON COMMIT DROP`
    for (const statement of ddl.split(';').map(part => part.trim()).filter(Boolean)) {
      expect(statement).toMatch(/^CREATE (TEMP TABLE |(UNIQUE )?INDEX )ink_assistant_/)
      await tx.$executeRawUnsafe(statement.startsWith('CREATE TEMP TABLE') ? statement + ' ON COMMIT DROP' : statement)
    }
    // Same-connection FOR UPDATE cannot contend with itself. Keep the real
    // SQL journal and use the existing per-owner test queue for concurrent clicks.
    const local = new Proxy(tx, {
      get(target, key) {
        if (key === '$transaction') return (fn: (client: Prisma.TransactionClient) => Promise<unknown>) =>
          gate.locked(owner, () => fn(tx))
        return Reflect.get(target, key)
      },
    }) as PrismaClient
    await tx.$executeRaw`INSERT INTO ink_test_authors VALUES (${owner})`
    return run(local)
  }, { timeout: 20_000 })
}
