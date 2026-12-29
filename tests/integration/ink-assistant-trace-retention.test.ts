import { inkAdminRelations } from '../support/ink-admin-relations.js'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { abnormal, facts } from '../../api/lib/admin-ink/facts.js'
import { day } from '../../api/lib/ink-assistant/allowance.js'
import { retireTracePage } from '../../api/lib/ink-assistant/trace-retention.js'
import { finishTrace } from '../../api/lib/ink-assistant/run-trace.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { adminInkRetentionDays } from '../../shared/contracts/admin-ink.js'

type Tx = Prisma.TransactionClient
const now = Date.parse('2020-03-12T12:00:00Z')
const cutoff = now - day * adminInkRetentionDays
const startedAt = cutoff - 10_000
const budget = { paid: [], trialUsed: 0, proactive: [] }
const account = { profile: { name: 'test', look: 'ink' }, epoch: 2, version: 8, budget, platform: { budget } }
const trace = { v: 1, kind: 'chat', timingsRetirable: true, startedAt, finishedAt: cutoff - 1,
  firstResponseMs: 203, memoryReadMs: 0, duplicates: 0, replySource: 'model' }
const step = { name: 'ink_find', at: startedAt + 500, state: 'ok', source: 'model', readOnly: true, durationMs: 8 }

async function journal(run: (tx: Tx) => Promise<void>) {
  const discard = new Error('Discard isolated trace fixture')
  await expect(prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_accounts (owner text PRIMARY KEY,data jsonb) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_turns (
      owner text,id uuid,seq bigserial,data jsonb,recheck_at timestamptz,checks int DEFAULT 3,
      attachment bytea DEFAULT 'synthetic',PRIMARY KEY(owner,id)
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE UNIQUE INDEX ink_assistant_scroll ON ink_assistant_turns(owner,seq DESC)`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_charges (
      owner text,request_id uuid,data jsonb,PRIMARY KEY(owner,request_id)
    ) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO ink_assistant_accounts SELECT id,${JSON.stringify(account)}::jsonb
      FROM unnest(ARRAY['a','b']) id`
    await run(tx)
    throw discard
  }, { timeout: 20_000 })).rejects.toBe(discard)
}

async function add(tx: Tx, extra: object = {}, owner = 'a', id: string = randomUUID()) {
  const data = { phase: 'done', epoch: 2, version: 7, fingerprint: 'unchanged', clientTicket: randomUUID(),
    trace, turn: { id, at: new Date(startedAt).toISOString(), message: 'synthetic', reply: { text: 'received' } },
    ...extra }
  await tx.$executeRaw`INSERT INTO ink_assistant_turns(owner,id,data) VALUES (${owner},${id}::uuid,${JSON.stringify(data)}::jsonb)`
  return id
}

function rows(tx: Tx) {
  return tx.$queryRaw<{ id: string; data: RecordEntry; position: string }[]>`
    SELECT owner,id,seq,data,checks,recheck_at,attachment,ctid::text AS position FROM ink_assistant_turns ORDER BY owner,seq`
}

function counts(tx: Tx) {
  return tx.$queryRaw`WITH ${facts({ tab: 'runs', page: 1, pageSize: 1, userId: 'a' })}
    SELECT count(*) AS runs,count(*) FILTER (WHERE traced) AS traced,count(*) FILTER (WHERE delegated) AS delegated,
      count(*) FILTER (WHERE kind='chat') AS chats,sum(tool_count) AS tools,count(*) FILTER (WHERE ${abnormal}) AS errors
    FROM facts`
}

it('trims only expired samples once, retaining delivery, tool, memory, ownership and cumulative evidence', async () => {
  await journal(async tx => {
    await inkAdminRelations(tx)
    const tools = { steps: [step, { ...step, name: 'assistant_memory_save', readOnly: false, commit: 'ok', subject: 'memory' }],
      committed: true, memoryState: { version: 7, enabled: true, closed: false, removed: [], superseded: [] } }
    const id = await add(tx, { tools, trace: { ...trace, memoryWrite: 'ok', memorySync: 'ok' } })
    await add(tx, { clientTicket: undefined, trace: { ...trace, receivedAt: cutoff - 1, appliedAt: cutoff - 1 } })
    await add(tx, { trace: { ...trace, duplicates: 1 } })
    await add(tx, {}, 'b', id)
    const before = await rows(tx)
    const totals = await counts(tx)
    const cursor = await retireTracePage(tx, undefined, now, false)
    expect(cursor).toEqual({ owner: 'a' })
    const after = await rows(tx)
    const expected = structuredClone(before)
    for (const entry of expected.slice(0,2)) {
      delete entry.data.clientTicket
      delete entry.data.trace!.memoryReadMs
      delete entry.data.trace!.firstResponseMs
      for (const s of entry.data.tools?.steps ?? []) delete s.durationMs
    }
    const stable = (list: typeof before) => list.map(row => ({ ...row, position: undefined }))
    expect(stable(after)).toEqual(stable(expected))
    expect(await counts(tx)).toEqual(totals)
    const replay = structuredClone(after[0].data)
    finishTrace(replay, now)
    expect(replay).toEqual(after[0].data)
    await retireTracePage(tx, undefined, now, false)
    expect(await rows(tx)).toEqual(after)
    await retireTracePage(tx, cursor, now, false)
    expect((await rows(tx))[3].data.clientTicket).toBeUndefined()
  })
})

it('advances through protected pages in both directions and treats the exact deadline as retained', async () => {
  await journal(async tx => {
    await add(tx)
    const protectedRows = [
      { trace: undefined }, { trace: { ...trace, timingsRetirable: undefined } }, { trace: { ...trace, timingsRetirable: false } },
      { trace: { ...trace, v: 2 } }, { phase: 'pending' }, { phase: 'unknown' }, { outcome: 'cancelled' },
      { trace: { ...trace, finishedAt: cutoff } }, { trace: { ...trace, startedAt: cutoff } },
      { trace: { ...trace, finishedAt: 'invalid' } }, { trace: { ...trace, firstResponseMs: -1 } },
      { trace: { ...trace, taskStatus: 'approval' } }, { trace: { ...trace, memorySync: 'pending' } },
      { trace: { ...trace, decision: { state: 'confirmed' } } }, { trace: { ...trace, error: 'no_receipt' } },
      { trace: { ...trace, applyFailedAt: cutoff - 2 } }, { trace: { ...trace, appliedAt: now } },
      { trace: { ...trace, receivedAt: now }, clientTicket: undefined },
      { tools: { steps: [{ ...step, state: 'unknown' }] } }, { tools: { steps: [{ ...step, state: 'pending' }] } },
      { tools: { steps: [{ ...step, commit: 'failed' }] } }, { tools: { steps: {} } },
      { actionOffer: {} }, { delivery: {} }, { followUp: true }, { hidden: true }, { chatRetry: {} },
      { epoch: 3 }, { version: 9 }, { approvedOrder: 'protected' },
    ]
    for (const other of protectedRows) await add(tx, other)
    const before = await rows(tx)
    const first = await retireTracePage(tx, undefined, now, false)
    expect(first?.seq).toBeDefined()
    expect(await rows(tx)).toEqual(before)
    expect(await retireTracePage(tx, first, now, false)).toEqual({ owner: 'a' })
    const after = await rows(tx)
    expect(after[0].data.clientTicket).toBeUndefined()
    expect(after.slice(1)).toEqual(before.slice(1))
    const reverse = await retireTracePage(tx, undefined, now, true)
    expect(reverse?.seq).toBeDefined()
    expect(await retireTracePage(tx, reverse, now, true)).toEqual({ owner: 'a' })
    expect(await rows(tx)).toEqual(after)
  })
})

it('retains both funding pools, rechecks and malformed timestamps and skips when the storage clock is untrustworthy', async () => {
  await journal(async tx => {
    expect(await retireTracePage(tx, undefined, now, false)).toBeUndefined()
    const id = await add(tx)
    const original = await rows(tx)
    for (const fund of [{ proof: {} }, { budget: { ...budget, hold: {} } }, { budget: { ...budget, parallel: [{}] } },
      { budget: { ...budget, unresolved: [{ disputed: {} }] } }]) {
      for (const state of [{ ...account, ...fund }, { ...account, platform: { budget, ...fund } }]) {
        await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=${JSON.stringify(state)}::jsonb WHERE owner='a'`
        await retireTracePage(tx, undefined, now, false)
        expect(await rows(tx)).toEqual(original)
      }
    }
    await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=${JSON.stringify(account)}::jsonb WHERE owner='a'`
    for (const at of [Number.NaN, -1, now - 1]) await retireTracePage(tx, undefined, at, false)
    expect(await rows(tx)).toEqual(original)
    await tx.$executeRaw`UPDATE ink_assistant_turns SET recheck_at=now() WHERE owner='a' AND id=${id}::uuid`
    const scheduled = await rows(tx)
    await retireTracePage(tx, undefined, now, false)
    expect(await rows(tx)).toEqual(scheduled)
  })
})

it('leaves the cursor and the row untouched during another process’s retention transaction', async () => {
  await journal(async tx => {
    await add(tx)
    const before = await rows(tx)
    await prisma.$transaction(async other => {
      await other.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ink-trace-retention'))`
      const cursor = { owner: 'a', seq: 4n }
      expect(await retireTracePage(tx, cursor, now, false)).toEqual(cursor)
      expect(await rows(tx)).toEqual(before)
    })
    await retireTracePage(tx, undefined, now, false)
    expect((await rows(tx))[0].data.clientTicket).toBeUndefined()
  })
})
