import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { day, inkPolicy, paidCaps } from '../../api/lib/ink-assistant/allowance.js'
import { readInkQuotas } from '../../api/lib/admin-ink/quotas.js'
import { readInkRun, readInkRuns } from '../../api/lib/admin-ink/runs.js'
import { readInkUser } from '../../api/lib/admin-ink/stats.js'
import type { AdminInkQuotasQuery, AdminInkRunsQuery } from '../../shared/contracts/admin-ink.js'

const now = new Date('2026-12-28T12:00:00.000Z')
const at = new Date(+now - 1000).toISOString()
const profile = { name: 'Nova', look: 'fish' }

it('only counts an owned active credit offer once, then requires the same redemption receipt', async () => {
  await journal(async tx => {
    const rev = { epoch: 0, version: 1 }
    const id = randomUUID()
    const tail = randomUUID()
    const offer = { cardId: 'owned', cycle: '2026-12-28T01:00:00.000Z', deadline: +now + 60000 }
    const reply = { component: { kind: 'studio-limit', next: ['confirm-card', 'wait'] } }
    await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=data || ${JSON.stringify(rev)}::jsonb WHERE owner='a'`
    await tx.$executeRaw`UPDATE credit_system_settings SET formal_membership_at='2026-12-01'`
    await tx.$executeRaw`INSERT INTO credit_accounts(user_id,membership_plan,subscription_ends_at,agent_credit_reset_cards_enabled,
      bonus_balance_milli,pack_balance_milli) VALUES ('a','plus','2027-01-01',true,0,0)`
    await tx.$executeRaw`INSERT INTO membership_windows VALUES ('a','plus',10000,10000,
      '2026-12-28 01:00','2026-12-29','2026-12-28 01:00',NULL)`
    await tx.$executeRaw`INSERT INTO credit_reset_cards VALUES ('b','owned',NULL,NULL,'2027-01-01','2026-12-01')`
    await writeTurn(tx, 'a', id, { ...rev, offer, answeredBy: tail, turn: { at, id, reply },
      trace: { v: 1, kind: 'draw', choice: 'preview' } })
    await writeTurn(tx, 'a', tail, { ...rev, followUp: true, turn: { at, id: tail, resultOf: id, replyTo: { turnId: id, side: 'user' }, reply } })
    const page = { userId: 'a', page: 1, pageSize: 1, tab: 'stats' as const }
    const open = async (clock = now) => (await readInkRuns(tx, { ...page, status: 'awaiting' }, clock)).items.map(r => r.id)
    expect(await open()).toEqual([])
    await tx.$executeRaw`UPDATE credit_reset_cards SET user_id='a'`
    expect(await open()).toEqual([id])
    expect(await open(new Date(offer.deadline))).toEqual([])
    await tx.$executeRaw`UPDATE membership_windows SET used_milli=9000`
    expect(await open()).toEqual([])
    await tx.$executeRaw`UPDATE membership_windows SET used_milli=10000,cycle_started_at='2026-12-28 02:00'`
    expect(await open()).toEqual([])
    await tx.$executeRaw`UPDATE membership_windows SET cycle_started_at='2026-12-28 01:00'`
    await tx.$executeRaw`INSERT INTO agent_personalizations VALUES ('a','[{"toolName":"account_credits","permission":"ask"}]')`
    expect(await open()).toEqual([])
    await tx.$executeRaw`UPDATE agent_personalizations SET tool_rules='[]'`
    expect(await open()).toEqual([id])
    const request = randomUUID()
    const redemption = { ...offer, usedBy: request }
    await tx.$executeRaw`UPDATE ink_assistant_turns SET data=jsonb_set(data,'{offer}',${JSON.stringify(redemption)}::jsonb)
      WHERE owner='a' AND id=${id}::uuid`
    expect(await open()).toEqual([])
    await writeTurn(tx, 'a', request, { ...rev, redemption, trace: { v: 1, kind: 'redeem', effect: 'card-used' },
      turn: { id: request, at, reply: { creditsChanged: true } } })
    const status = async () => (await readInkRun(tx, 'a', request, now)).status
    expect(await status()).toBe('unknown')
    await tx.$executeRaw`UPDATE credit_reset_cards SET used_at='2026-12-28 11:59:59',use_key=${'agent:' + request}`
    expect(await status()).toBe('done')
    for (const kind of ['redeem', 'withdraw', 'draw', 'apply-cover', 'cover', 'search', 'delegate', 'actionConfirm']) {
      const old = randomUUID()
      await writeTurn(tx, 'a', old, { ...rev, trace: { v: 1, kind },
        ...(kind === 'actionConfirm' && { pause: { runId: 'old' } }), turn: { at, id: old, reply: { text: '已成功' } } })
      expect(await readInkRun(tx, 'a', old, now)).toMatchObject({ status: 'unknown', error: null })
    }
    expect((await readInkRuns(tx, { ...page, kind: 'redeem' }, now)).summary).toMatchObject({ outcomeSamples: 1, successRate: 100 })
    const errors = await readInkRuns(tx, { ...page, tab: 'errors' }, now)
    expect((await readInkUser(tx, 'a', now)).errorCount).toBe(errors.pagination.total)
  })
})

it('attributes a late craft menu to the source only, until superseded or consumed', async () => {
  await journal(async tx => {
    const id = randomUUID()
    const tail = randomUUID()
    const rev = { epoch: 0, version: 1 }
    const reply = { component: { kind: 'craft', label: '确认查看' } }
    const craftOffer = { owner: 'a', turnId: id, stage: 'preview', deadline: +now + 50000 }
    await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=data || ${JSON.stringify(rev)}::jsonb WHERE owner='a'`
    await writeTurn(tx, 'a', id, { ...rev, craftOffer, answeredBy: tail, turn: { at, id, reply } })
    await writeTurn(tx, 'a', tail, { ...rev, followUp: true, turn: { at, id: tail, resultOf: id, replyTo: { turnId: id, side: 'user' }, reply } })
    const open = async () => (await readInkRuns(tx, { page: 1, pageSize: 1, status: 'awaiting', tab: 'runs' }, now)).items
    expect(await open()).toMatchObject([{ id }])
    await writeTurn(tx, 'b', randomUUID(), { ...rev })
    expect(await open()).toMatchObject([{ id }])
    await writeTurn(tx, 'a', randomUUID(), { ...rev })
    expect(await open()).toEqual([])
  })
})

const budget = { trialUsed: 0, paid: [], proactive: [] }
const account = { budget, profile, adoptedAt: +now - day, notes: [{ label: 'PRIVATE', value: 'PRIVATE' }] }

// Use only synthetic data, with no public tables visible even on a missing
// fixture. The integration runner enforces isolation before starting Prisma.
async function journal(run: (tx: Prisma.TransactionClient) => Promise<void>) {
  const discard = new Error('Discard the isolated admin fixture')
  await expect(prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    await tx.$executeRaw`CREATE TEMP TABLE users (
      id text PRIMARY KEY,nickname text,email text,phone text,created_at timestamp,last_active_at timestamp,
      role text DEFAULT 'user',is_super_admin boolean DEFAULT false,banned_at timestamp
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TYPE pg_temp."MembershipPlan" AS ENUM ('free','plus','pro69','pro149','pro299','ultra')`
    await tx.$executeRaw`CREATE TEMP TABLE credit_system_settings (
      id text, formal_membership_at timestamp, public_beta_enabled boolean, daily_allowance_milli int, globally_paused boolean
    ) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO credit_system_settings VALUES ('global',NULL,true,450000,false)`
    await tx.$executeRaw`CREATE TEMP TABLE credit_accounts (
      user_id text PRIMARY KEY,membership_plan "MembershipPlan",subscription_started_at timestamp,subscription_ends_at timestamp,
      pending_subscription_ends_at timestamp,pending_membership_plan "MembershipPlan",period_ends_at timestamp,
      free_daily_withheld boolean,suspended_at timestamp,daily_allowance_milli int,daily_used_milli int,
      bonus_balance_milli int DEFAULT 999999,pack_balance_milli int DEFAULT 999999,agent_credit_reset_cards_enabled boolean DEFAULT false
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE credit_reset_cards (
      user_id text,id text,use_key text,used_at timestamp,expires_at timestamp,granted_at timestamp
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE tester_entitlements (user_id text,enabled boolean,expires_at timestamp) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_personalizations (user_id text,tool_rules jsonb) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE novels (
      author_id text,id text,title text,display_title text,cover_asset_id text,status text,visibility text,updated_at timestamp
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_drawings (
      owner text,request_id uuid,operation_id text,asset_id uuid,pixels bytea,dismissed boolean
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE membership_windows (
      user_id text, plan "MembershipPlan", allowance_milli int, used_milli int, started_at timestamp,
      ends_at timestamp, cycle_started_at timestamp, closed_at timestamp
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_accounts (owner text PRIMARY KEY,data jsonb) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_turns (
      owner text,id uuid,seq bigserial,data jsonb,PRIMARY KEY(owner,id)
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_charges (
      owner text,request_id uuid,data jsonb,PRIMARY KEY(owner,request_id)
    ) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO users (id,nickname,email,phone,created_at,last_active_at)
      SELECT id,id,'PRIVATE','PRIVATE','2026-12-01','2026-12-28' FROM unnest(ARRAY['a','b','c','d','e','f']) id`
    await tx.$executeRaw`INSERT INTO ink_assistant_accounts SELECT id,${JSON.stringify(account)}::jsonb FROM users WHERE id!='f'`
    await run(tx)
    throw discard
  }, { timeout: 20000 })).rejects.toBe(discard)
}

async function writeTurn(tx: Prisma.TransactionClient, owner: string, id: string, data: object) {
  await tx.$executeRaw`INSERT INTO ink_assistant_turns (owner,id,data) VALUES (${owner},${id}::uuid,${JSON.stringify({
    phase: 'done', turn: { id, at, message: 'PRIVATE', reply: { text: 'PRIVATE' } }, ...data,
  })}::jsonb)`
}

it('links a consumed visible tail and independent child card across pages without replaying steps or exposing private ids', async () => {
  await journal(async tx => {
    const originId = randomUUID()
    const visible = randomUUID()
    const child = randomUUID()
    const applied = randomUUID()
    const cancelled = randomUUID()
    const revision = { epoch: 0, version: 5 }
    const base = { traceIndex: 0, deadline: +now + 10000, label: 'PRIVATE', detail: 'PRIVATE' }
    const offer = { ...base, action: { kind: 'profile', name: 'PRIVATE', prior: randomUUID() } }
    const origin = { ...revision, trace: { v: 1, kind: 'chat', replySource: 'mixed' },
      tools: { steps: [
        { source: 'model', name: 'assistant_profile_update', state: 'pending', commit: 'ok' },
        { source: 'model', name: 'account_profile_update', state: 'pending' },
      ] }, actionOffer: offer, answeredBy: visible, actionConsumedBy: applied }
    await writeTurn(tx, 'a', originId, origin)
    await writeTurn(tx, 'a', visible, { ...revision, followUp: true, actionOffer: offer,
      turn: { id: visible, at, resultOf: originId, reply: { text: 'PRIVATE' } } })
    await writeTurn(tx, 'a', child, { ...revision, followUp: true, actionSource: originId, actionConsumedBy: cancelled,
      actionOffer: { ...base, traceIndex: 1, action: { kind: 'publicProfile', owner: 'a', origin: originId } },
      turn: { id: child, at, replyTo: { side: 'user', turnId: originId }, reply: { text: '' } } })
    const fingerprint = createHash('sha256').update(JSON.stringify([0, { kind: 'actionConfirm', offerId: visible }, null])).digest('hex')
    await writeTurn(tx, 'a', applied, { ...revision, version: 6, fingerprint, trace: { v: 1, kind: 'actionConfirm',
      receivedAt: +now - 100, appliedAt: +now - 70, replySource: 'system' } })
    await writeTurn(tx, 'a', cancelled, { ...revision, trace: { v: 1, kind: 'actionCancel',
      decision: { originId, offerId: child, index: 1, state: 'cancelled' } } })
    const page = (page: number) => readInkRuns(tx, { tab: 'runs', page, pageSize: 1, userId: 'a' }, now)
    const all = []
    for (let i = 1; i <= 3; i++) all.push((await page(i)).items[0])
    const source = all.find(row => row.id === originId)!
    expect(source.replySource).toBe('mixed')
    expect(source.steps?.[0]).toMatchObject({ state: 'pending', commit: 'ok' })
    expect(source.appliedAt).toBeNull()
    expect(source.decisions).toMatchObject([
      { originId, runId: applied, state: 'confirmed', index: 0, commit: 'ok',
        receivedAt: new Date(+now - 100).toISOString(), appliedAt: new Date(+now - 70).toISOString() },
      { originId, runId: cancelled, state: 'cancelled', index: 1, commit: null, appliedAt: null },
    ])
    expect(all.find(row => row.id === applied)?.decisions).toEqual([source.decisions[0]])
    expect(all.find(row => row.id === cancelled)).toMatchObject({ status: 'cancelled', decisions: [source.decisions[1]] })
    expect(await readInkUser(tx, 'a', now)).toMatchObject({ chatCount: 1, toolCount: 2, coverage: { retainedRuns: 3 } })
    const tools = await readInkRuns(tx, { tab: 'tools', page: 1, pageSize: 1 }, now)
    expect(tools.pagination.total).toBe(1)
    expect(tools.items[0].decisions).toEqual(source.decisions)
    for (const secret of [visible, child, fingerprint, 'PRIVATE', 'offerId']) expect(JSON.stringify(all)).not.toContain(secret)
    // A second owner can have the same logical IDs, but not an implicit
    // cross-owner tail, confirmation, decision or client receipt.
    await writeTurn(tx, 'b', originId, origin)
    expect((await readInkRun(tx, 'b', originId, now)).decisions).toEqual([])
    await tx.$executeRaw`UPDATE ink_assistant_turns SET data=jsonb_set(data,'{fingerprint}','"wrong"')
      WHERE owner='a' AND id=${applied}::uuid`
    expect((await readInkRun(tx, 'a', originId, now)).decisions[0]).toMatchObject({
      state: 'unknown', runId: null, commit: null, appliedAt: null,
    })
  })
})

it('keeps previews, expiry, denial, no-op, write failure, and actual profile commits distinct', async () => {
  await journal(async tx => {
    const revision = { epoch: 0, version: 3 }
    await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=data || ${JSON.stringify(revision)}::jsonb WHERE owner='a'`
    for (const state of ['awaiting','expired','denied','unchanged','failed','ok','unknown'] as const) {
      const originId = randomUUID()
      const id = randomUUID()
      const preview = state === 'awaiting' || state === 'expired'
      const action = { kind: 'publicProfile', owner: 'a', origin: originId, profile: { nickname: 'PRIVATE' } }
      const label = { label: 'PRIVATE', detail: 'PRIVATE' }
      await writeTurn(tx, 'a', originId, { ...revision, trace: { v: 1, kind: 'chat', replySource: 'tool_receipt' },
        actionOffer: { action, ...label, traceIndex: 0, deadline: +now + (state === 'expired' ? -10 : 10000) },
        ...(!preview && { actionConsumedBy: id }),
        tools: { steps: [{ name: 'account_profile_update', state: 'pending', source: 'model' }] },
        turn: { at, id: originId, message: 'PRIVATE', reply: preview ? { component: { ...label, kind: 'action' } } : {} } })
      if (!preview) {
        const decision = { originId, index: 0, offerId: state === 'unknown' ? randomUUID() : originId,
          state: state === 'denied' ? 'denied' : 'confirmed', commit: state === 'denied' ? undefined : state }
        await writeTurn(tx, 'a', id, { ...revision, trace: { v: 1, kind: 'actionConfirm', decision,
          ...(state === 'failed' && { error: 'commit_failed' }) } })
      }
      const result = await readInkRun(tx, 'a', originId, now)
      expect(result.replySource).toBe('tool_receipt')
      expect(result.decisions).toHaveLength(1)
      expect(result.decisions[0]).toMatchObject({
        state: ['unchanged','failed','ok'].includes(state) ? 'confirmed' : state,
        commit: ['unchanged','failed','ok'].includes(state) ? state : null,
        appliedAt: null, runId: preview || state === 'unknown' ? null : id,
      })
      expect(JSON.stringify(result)).not.toContain('PRIVATE')
    }
    const errors = await readInkRuns(tx, { tab: 'errors', page: 1, pageSize: 20 }, now)
    expect(errors.pagination.total).toBe(2)
    expect((await readInkUser(tx, 'a', now)).errorCount).toBe(2)
  })
})

it('never mistakes a settled first call for the full chain when a continuation is unresolved or disputed', async () => {
  await journal(async tx => {
    const id = randomUUID()
    const next = randomUUID()
    await writeTurn(tx, 'a', id, { trace: { v: 1, kind: 'chat', replySource: 'model' } })
    const q = async () => (await readInkRuns(tx, { tab: 'costs', userId: 'a', page: 1, pageSize: 10 }, now)).items[0]
    const claim = { request: next, turnId: id, pool: 'free', started: +now - 300, ceiling: 1000, phase: 'unresolved' }
    const hold = async (unresolved: object[]) => tx.$executeRaw`UPDATE ink_assistant_accounts
      SET data=jsonb_set(data,'{budget,unresolved}',${JSON.stringify(unresolved)}::jsonb) WHERE owner='a'`
    await hold([claim])
    expect(await q()).toMatchObject({ settlement: 'pending', cost: { coverage: 'missing', costCny: null, receipts: 0 } })
    const receipt = { turnId: id, usage: { input: 15, output: 10, read: 5, shortWrite: 3, hourWrite: 2 }, price: 1500 }
    await tx.$executeRaw`INSERT INTO ink_assistant_charges VALUES ('a',${id}::uuid,
      ${JSON.stringify({ ...receipt, pool: 'free' })}::jsonb)`
    expect(await q()).toMatchObject({ settlement: 'pending', replySource: 'model', cost: {
      coverage: 'partial', receipts: 1, inputTokens: 25, costCny: null, platformCny: null,
      subtotal: { costCny: 0.000015, platformCny: 0 } }, quota: { pendingCount: 1 } })
    await hold([{ ...claim, disputed: { receipt: 'PRIVATE' } }])
    expect(await q()).toMatchObject({ settlement: 'disputed', cost: { coverage: 'partial', costCny: null } })
    expect((await readInkUser(tx, 'a', now)).errorCount).toBe(1)
    await hold([])
    await tx.$executeRaw`INSERT INTO ink_assistant_charges VALUES ('a',${next}::uuid,
      ${JSON.stringify({ ...receipt, pool: 'proactive', disputed: { receipt: 'PRIVATE' } })}::jsonb)`
    const recovered = await q()
    expect(recovered).toMatchObject({ settlement: 'settled', hadDispute: true, cost: {
      coverage: 'linked', receipts: 2, inputTokens: 50, costCny: 0.00003, platformCny: 0.000015 } })
    expect(JSON.stringify(recovered)).not.toContain('PRIVATE')
    const detail = await readInkRun(tx, 'a', id, now)
    expect(detail).not.toHaveProperty('cost')
    expect(detail).not.toHaveProperty('quota')
  })
})

it('isolates identical request IDs, excludes follow-up copies, paginates ties and exposes only attributable receipts', async () => {
  await journal(async tx => {
    const q = (filter: Partial<AdminInkRunsQuery> = {}) => readInkRuns(tx, { tab: 'runs', page: 1, pageSize: 20, ...filter }, now)
    const id = randomUUID()
    const trace = { v: 1, kind: 'chat', startedAt: +now - 1000, finishedAt: +now - 100, firstResponseMs: 200,
      receivedAt: +now - 80, appliedAt: +now - 70, unknown: 'PRIVATE' }
    const steps = [{ name: 'ink_find', subject: 'chapter', state: 'ok', durationMs: 9, at: +now - 990 },
      { name: 'account_profile_update', subject: 'accountName', state: 'failed', error: 'denied', at: +now - 970 },
      { name: 'assistant_profile_update', subject: 'assistantName', state: 'ok', commit: 'ok', source: 'model', readOnly: false, at: +now - 960,
        arguments: 'PRIVATE' }, { name: 'PRIVATE', state: 'PRIVATE', error: 'PRIVATE', subject: 'PRIVATE' }]
    await writeTurn(tx, 'a', id, { trace, tools: { steps } })
    await writeTurn(tx, 'b', id, { trace: { ...trace, error: 'commit_failed', applyFailedAt: +now - 10, appliedAt: undefined } })
    await writeTurn(tx, 'a', randomUUID(), { trace, followUp: true, tools: { steps } })
    await writeTurn(tx, 'c', randomUUID(), { trace: { ...trace, kind: 'notice' } })
    const expired = randomUUID()
    await writeTurn(tx, 'a', expired, { turn: { at: new Date(+now - 40 * day).toISOString() } })
    const usage = { input: 15, output: 10, read: 5, shortWrite: 3, hourWrite: 2 }
    const receipt = { turnId: id, pool: 'paid', usage, price: 1500, card: { model: 'PRIVATE' } }
    await tx.$executeRaw`INSERT INTO ink_assistant_charges VALUES
      ('a',${id}::uuid,${JSON.stringify(receipt)}::jsonb),
      ('a',${randomUUID()}::uuid,${JSON.stringify(receipt)}::jsonb),
      ('b',${id}::uuid,${JSON.stringify({ ...receipt, price: 9999, pool: 'proactive' })}::jsonb)`
    const first = await q({ pageSize: 1 })
    expect(first.pagination).toMatchObject({ total: 3, totalPages: 3, hasMore: true })
    expect(first.items[0]).toMatchObject({ user: { id: 'a' }, id, kind: 'chat', status: 'done', durationMs: 900,
      firstResponseMs: 200, settlement: 'settled', appliedAt: new Date(+now - 70).toISOString() })
    expect(first.items[0]).not.toHaveProperty('cost')
    expect(first.items[0].steps?.map(s => s.name)).toEqual(['ink_find','account_profile_update','assistant_profile_update',null])
    expect(first.items[0].steps?.[2]).toMatchObject({ state: 'ok', subject: 'assistantName', commit: 'ok', source: 'model', readOnly: false })
    expect((await q({ page: 2, pageSize: 1 })).items[0].user.id).toBe('b')
    expect((await q({ page: 42, pageSize: 1 })).pagination.page).toBe(3)
    expect((await q({ userId: 'b', status: 'failed', kind: 'chat' })).items[0].error).toBe('commit_failed')
    expect((await q({ tab: 'tools' })).pagination.total).toBe(1)
    expect((await q({ tab: 'errors' })).pagination.total).toBe(2)
    await expect(readInkRun(tx, 'a', expired, now)).rejects.toMatchObject({ status: 404 })
    await expect(readInkRun(tx, 'c', id, now)).rejects.toMatchObject({ status: 404 })
    expect(await readInkRun(tx, 'a', id, now)).toEqual(first.items[0])
    const costs = await q({ tab: 'costs' })
    expect(costs.items[0].cost).toMatchObject({ coverage: 'linked', receipts: 2, inputTokens: 50, outputTokens: 20,
      cacheReadTokens: 10, cacheWriteTokens: 10, costCny: 0.00003, platformCny: 0 })
    expect(costs.items[1].cost).toMatchObject({ platformCny: 0.00009999, receipts: 1 })
    expect(costs.items[2].cost).toMatchObject({ coverage: 'missing', costCny: null })
    expect(JSON.stringify([first, costs])).not.toContain('PRIVATE')
    for (const tab of ['users','stats'] as const) {
      const { summary } = await q({ tab })
      expect(summary).toMatchObject({ adoptedUsers: 5, activeUsers: 2, runs: 3, averageRunsPerActiveUser: 1,
        averageFirstResponseMs: 200, firstResponseSamples: 3, durationSamples: 3, averageDurationMs: 900 })
      expect(summary?.plans[0]).toEqual({ plan: 'free', adopted: 5, active: 2 })
      expect(summary?.trend[0]).toMatchObject({ date: '2026-12-28', runs: 3 })
    }
    const user = await readInkUser(tx, 'a', now)
    expect(user).toMatchObject({ adopted: true, profile, chatCount: 1, toolCount: 4, memoryCount: 1,
      coverage: { retainedRuns: 2, tracedRuns: 1 }, errorCount: 1 })
    expect(JSON.stringify(user)).not.toContain('PRIVATE')
  })
})

it('separates durable task receipts, real memory events, absent history and unknown outcomes', async () => {
  await journal(async tx => {
    const id = randomUUID()
    await writeTurn(tx, 'a', id, { replySequence: 1, delivery: { mode: 'delegate', prompt: 'PRIVATE' },
      notification: 'result', turn: { at, reply: { component: { kind: 'task', status: 'done', result: { summary: 'PRIVATE' } } } } })
    await writeTurn(tx, 'a', randomUUID(), { trace: { v: 1, kind: 'remember', startedAt: +now - 500,
      memoryReadMs: 21, memoryWrite: 'ok', memorySync: 'pending', duplicates: 2 } })
    await writeTurn(tx, 'a', randomUUID(), { phase: 'unknown', trace: { v: 1, kind: 'chat', error: 'no_receipt' } })
    const get = (tab: AdminInkRunsQuery['tab']) => readInkRuns(tx, { tab, page: 1, pageSize: 10 }, now)
    const tasks = await get('tasks')
    expect(tasks.items).toHaveLength(1)
    expect(tasks.items[0]).toMatchObject({ task: { mode: 'delegate', status: 'done', returned: true }, kind: 'unknown',
      steps: null, durationMs: null, firstResponseMs: null, receivedAt: null, appliedAt: null })
    const memory = await get('memory')
    expect(memory.items).toHaveLength(1)
    expect(memory.items[0].memory).toEqual({ readMs: 21, count: 1, write: 'ok', sync: 'pending' })
    expect((await get('errors')).pagination.total).toBe(2)
    expect(JSON.stringify([tasks, memory])).not.toContain('PRIVATE')
    expect((await readInkUser(tx, 'a', now)).taskCount).toBe(1)
    await expect(readInkUser(tx, 'not-present', now)).rejects.toMatchObject({ status: 404 })
  })
})

it('counts blocked and failed tasks independently of approvals, notifications and useful return values', async () => {
  await journal(async tx => {
    const write = async (mode: string, taskStatus: string | undefined, status: string, result?: unknown, patch?: object) => {
      const id = randomUUID()
      const trace = { v: 1, kind: 'delegate', taskStatus, ...(result !== undefined && { resultPublishedAt: +now - 20 }) }
      await writeTurn(tx, 'a', id, { trace, delivery: { mode }, replySequence: 1, ...patch,
        turn: { at, id, reply: { text: 'PRIVATE', component: { kind: 'task', status, result } } } })
      return id
    }
    const held = await write('delegate', 'held', 'attention')
    const failed = await write('delegate', 'failed', 'attention')
    const paused = await write('delegate', 'paused', 'attention')
    const legacy = await write('delegate', undefined, 'attention')
    const approval = await write('delegate', 'approval', 'attention', undefined, { phase: 'queued' })
    const question = await write('delegate', 'question', 'attention', undefined, { phase: 'queued' })
    const notice = await write('delegate', undefined, 'done', 'PRIVATE', { notification: 'result' })
    const empty = await write('search', 'done', 'done', { sources: [], summary: 'PRIVATE' })
    const wrong = await write('cover', 'done', 'done', { sources: [{ title: 'PRIVATE', url: 'https://example.com' }] })
    const missingTail = await write('delegate', 'done', 'done', { summary: 'PRIVATE' }, { answeredBy: randomUUID() })
    const search = await write('search', 'done', 'done', { sources: [{ title: 'PRIVATE', url: 'https://example.com' }] })
    const cover = await write('cover', 'done', 'done', { covers: ['/api/uploads/novel-covers/PRIVATE.png'] })
    const query = (tab: AdminInkRunsQuery['tab']) => readInkRuns(tx, { tab, page: 1, pageSize: 20 }, now)
    const tasks = await query('tasks')
    const get = (id: string) => tasks.items.find(item => item.id === id)
    expect(tasks.pagination.total).toBe(12)
    expect(get(held)).toMatchObject({ status: 'attention', task: { status: 'held' } })
    expect(get(failed)).toMatchObject({ status: 'failed', task: { status: 'failed' } })
    expect(get(paused)).toMatchObject({ status: 'attention', task: { status: 'paused' } })
    expect(get(legacy)).toMatchObject({ status: 'attention', task: { status: 'attention' } })
    for (const id of [approval, question]) expect(get(id)?.status).toBe('awaiting')
    expect(get(notice)?.task).toMatchObject({ notified: true, returned: null })
    for (const id of [empty, wrong, missingTail, notice]) {
      expect(get(id)?.task).toMatchObject({ returned: null, resultPublishedAt: null })
    }
    for (const id of [search, cover]) expect(get(id)?.task).toMatchObject({
      returned: true, resultPublishedAt: new Date(+now - 20).toISOString(),
    })
    expect((await query('errors')).items.map(row => row.id).sort()).toEqual([held, failed, paused, legacy].sort())
    expect(await readInkUser(tx, 'a', now)).toMatchObject({ taskCount: 12, errorCount: 4 })
    const stats = (await query('stats')).summary
    expect(stats).toMatchObject({ runs: 12, outcomeSamples: 6 })
    expect(stats?.successRate).toBeCloseTo(100 / 3)
    expect(JSON.stringify(tasks)).not.toContain('PRIVATE')
  })
})

it('filters before paging, respects plan changes, trial exhaustion, holds, expired windows, disputed and platform charges', async () => {
  await journal(async tx => {
    const q = (filter: Partial<AdminInkQuotasQuery> = {}) => readInkQuotas(tx, { page: 1, pageSize: 20, ...filter }, now)
    const change = async (id: string, patch: object) => {
      await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=${JSON.stringify({
        ...account, budget: { ...budget, ...patch }, platform: { budget: { hold: { pool: 'proactive', ceiling: 123 } } },
      })}::jsonb WHERE owner=${id}`
    }
    await change('a', { trialUsed: inkPolicy.trial })
    const until = +now + 5000
    await change('b', { paid: [{ value: paidCaps.plus, until }, { value: paidCaps.plus, until: +now }] })
    const pending = { request: randomUUID(), started: +now - 300, pool: 'free', ceiling: inkPolicy.trial / 10 }
    await change('c', { hold: pending, parallel: [{ ...pending, request: randomUUID() }],
      unresolved: [{ ...pending, request: randomUUID(), pool: 'paid', started: +now - day * 2 }] })
    await change('d', { unresolved: [{ ...pending, disputed: { receipt: 'PRIVATE' } }] })
    await tx.$executeRaw`INSERT INTO credit_accounts (user_id,membership_plan,subscription_ends_at,pending_membership_plan,
      pending_subscription_ends_at,period_ends_at,daily_allowance_milli,daily_used_milli)
      VALUES ('b','free','2026-12-15','plus','2027-01-01','2026-12-29',450000,225000)`
    const list = await q()
    expect(list.items.map(row => row.state)).toEqual(['trialEnded','exhausted','pending','disputed','normal','unadopted'])
    expect(list.items[0]).toMatchObject({ recoversAt: null, inkUsedPercent: 100, inkRemainingPercent: 0 })
    expect(list.items[1]).toMatchObject({ plan: 'plus', studioRemainingPercent: 50, inkRemainingPercent: 0,
      inkUsedPercent: 100, recoversAt: new Date(until).toISOString() })
    expect(list.items[2]).toMatchObject({ inkHeldPercent: 20, inkUsedPercent: 0, inkRemainingPercent: 80, pendingCount: 3 })
    expect(list.items[3]).toMatchObject({ disputedCount: 1 })
    expect(list.items[4]).toMatchObject({ inkRemainingPercent: 100, pendingCount: 0 })
    expect(list.items[5]).toMatchObject({ inkRemainingPercent: null })
    expect((await q({ pageSize: 1, state: 'normal' })).items[0].user.id).toBe('e')
    expect((await q({ plan: ['plus','ultra'], pageSize: 1, search: 'b' })).items[0]).toEqual(list.items[1])
    expect((await q({ userId: 'b', state: 'disputed' })).pagination.total).toBe(0)
    expect(await readInkUser(tx, 'c', now)).toMatchObject(list.items[2])
    await tx.$executeRaw`UPDATE credit_system_settings SET formal_membership_at='2026-12-01'`
    await tx.$executeRaw`INSERT INTO membership_windows VALUES ('b','plus',999999,275000,'2026-12-22','2026-12-31','2026-12-22',NULL)`
    expect((await q({ userId: 'b' })).items[0]).toMatchObject({ studioRemainingPercent: 50, inkRemainingPercent: 0 })
    await change('b', { paid: [{ until }] })
    expect((await q({ userId: 'b' })).items[0]).toMatchObject({ state: 'unknown', inkRemainingPercent: null })
    expect(await tx.$queryRaw`SELECT count(*)::int AS count FROM credit_accounts`).toEqual([{ count: 1 }])
    expect(await tx.$queryRaw`SELECT count(*)::int AS count FROM ink_assistant_accounts`).toEqual([{ count: 5 }])
  })
})

it('bounds long-history pages and distinguishes resolved disputes, old receipt gaps and cleared history', async () => {
  await journal(async tx => {
    await tx.$executeRaw`INSERT INTO ink_assistant_turns (owner,id,data)
      SELECT 'a', ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        jsonb_build_object('turn',jsonb_build_object('at',${at}::text,'message',repeat('PRIVATE',80)), 'phase','done')
      FROM generate_series(1,1201) n`
    const pages = (page: number) => readInkRuns(tx, { tab: 'runs', page, pageSize: 50, userId: 'a' }, now)
    const first = await pages(1)
    const last = await pages(25)
    expect(first.pagination).toMatchObject({ total: 1201, totalPages: 25, hasMore: true })
    expect(first.items).toHaveLength(50)
    expect(last.items).toHaveLength(1)
    expect(last.items[0].id).toBe('00000000-0000-4000-8000-000000001201')
    expect(JSON.stringify(first)).not.toContain('PRIVATE')
    const id = first.items[0].id
    await tx.$executeRaw`INSERT INTO ink_assistant_charges VALUES ('a',${id}::uuid,
      '{"price":0,"refundedQuota":123,"disputed":{"receipt":"PRIVATE"}}'::jsonb)`
    const [cost] = (await readInkRuns(tx, { tab: 'costs', userId: 'a', page: 1, pageSize: 1 }, now)).items
    expect(cost).toMatchObject({ settlement: 'settled', hadDispute: true, cost: {
      receipts: 1, inputTokens: null, costCny: 0, platformCny: null, coverage: 'legacy',
    } })
    expect(JSON.stringify(cost)).not.toContain('PRIVATE')
    const cleared = { ...account, epoch: 1, adoptedAt: undefined, notes: [] }
    await tx.$executeRaw`UPDATE ink_assistant_accounts SET data=${JSON.stringify(cleared)}::jsonb WHERE owner='b'`
    expect(await readInkUser(tx, 'b', now)).toMatchObject({
      adoptedAt: null, chatCount: null, toolCount: null, taskCount: null, errorCount: null, coverage: { reset: true },
    })
    const empty = await readInkRuns(tx, { userId: 'b', tab: 'stats', page: 1, pageSize: 10 }, now)
    expect(empty.summary).toMatchObject({ activeUsers: 0, adoptedUsers: 1, successRate: null,
      averageDurationMs: null, averageFirstResponseMs: null, averageRunsPerActiveUser: null, trend: [] })
  })
})
