import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { assertMembershipCatalog, membershipMigrations, readMembershipCatalog } from '../../scripts/verify-release-migration.mjs'
import { verifyTestDatabase } from '../support/database-preflight.js'

await verifyTestDatabase(true)
afterAll(() => prisma.$disconnect())

it('preserves legacy balances and inactive membership while requiring the reviewed PostgreSQL catalog', async () => {
  const schema = 'migration_membership_' + randomBytes(6).toString('hex')
  const rollback = Error('isolated membership migration fixture rollback')
  await expect(prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`)
    await tx.$executeRawUnsafe(`SET LOCAL search_path = "${schema}"`)
    await tx.$executeRaw`CREATE TABLE credit_accounts (user_id varchar(64) PRIMARY KEY, daily_used_milli int, bonus_balance_milli int)`
    await tx.$executeRaw`CREATE TABLE credit_ledger_entries (user_id varchar(64), daily_delta_milli int, metadata jsonb)`
    await tx.$executeRaw`CREATE TABLE credit_system_settings (id varchar(32) PRIMARY KEY)`
    await tx.$executeRaw`CREATE TABLE ai_usage_logs (id varchar(64) PRIMARY KEY)`
    await tx.$executeRaw`CREATE TABLE agent_provider_attempts (operation_id varchar(64))`
    await tx.$executeRaw`INSERT INTO credit_accounts VALUES ('legacy', 12000, 345000)`
    await tx.$executeRaw`INSERT INTO credit_system_settings VALUES ('global')`

    assertMembershipCatalog(await readMembershipCatalog(tx, 'before'), 'before')
    await tx.$executeRaw`CREATE INDEX membership_orders_one_paid_wechat_test ON credit_accounts(user_id)`
    const conflict = await readMembershipCatalog(tx, 'before')
    expect(() => assertMembershipCatalog(conflict, 'before')).toThrow(/indexes/)
    await tx.$executeRaw`DROP INDEX membership_orders_one_paid_wechat_test`
    for (const [name] of membershipMigrations) {
      const sql = readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8')
      for (const statement of sql.split(';').map(part => part.trim()).filter(Boolean)) {
        await tx.$executeRawUnsafe(statement)
      }
    }

    const catalog = await readMembershipCatalog(tx, 'after')
    assertMembershipCatalog(catalog, 'after')
    expect(() => assertMembershipCatalog(catalog, 'before')).toThrow(/relations/)
    expect(await tx.$queryRaw`SELECT formal_membership_at FROM credit_system_settings`).toEqual([{ formal_membership_at: null }])
    expect(await tx.$queryRaw`SELECT daily_used_milli, bonus_balance_milli, membership_plan, pack_balance_milli FROM credit_accounts`).toEqual([
      { daily_used_milli: 12000, bonus_balance_milli: 345000, membership_plan: 'free', pack_balance_milli: 0 },
    ])
    await tx.$executeRaw`INSERT INTO credit_accounts (user_id, daily_used_milli, bonus_balance_milli) VALUES ('old-api', 0, 1000)`
    expect(await tx.$queryRaw`SELECT membership_plan, pack_balance_milli FROM credit_accounts WHERE user_id='old-api'`).toEqual([
      { membership_plan: 'free', pack_balance_milli: 0 },
    ])
    await tx.$executeRaw`ALTER TABLE credit_system_settings ALTER COLUMN formal_membership_at SET DEFAULT CURRENT_TIMESTAMP`
    const defaultDrift = await readMembershipCatalog(tx, 'after')
    expect(() => assertMembershipCatalog(defaultDrift, 'after')).toThrow(/columns/)
    await tx.$executeRaw`ALTER TABLE credit_system_settings ALTER COLUMN formal_membership_at DROP DEFAULT`
    await tx.$executeRaw`DROP INDEX membership_orders_one_paid_wechat_test`
    const missingIndex = await readMembershipCatalog(tx, 'after')
    expect(() => assertMembershipCatalog(missingIndex, 'after')).toThrow(/indexes/)
    throw rollback
  }, { timeout: 30_000 })).rejects.toBe(rollback)
})
