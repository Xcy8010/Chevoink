import type { Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { verifyInkCatalog } from '../../scripts/verify-release-migration.mjs'
import express from 'express'
import request from 'supertest'
import { buildSessionTokens, evictUserBanCache, resolveSessionGate } from '../../api/lib/auth-session.js'
import { inkAssistantModule } from '../../api/lib/ink-assistant/router.js'
import { env } from '../../api/config/env.js'
import { inkNotices } from '../../api/lib/ink-assistant/notices.js'
import { prisma } from '../../api/lib/prisma.js'
import type { AgentUIMessage } from '../../shared/contracts/agent-events.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { claimChecks, createInkDispatch } from '../../api/lib/ink-assistant/dispatch.js'
import { inkStorageReady } from '../../api/lib/ink-assistant/availability.js'
import { readWorkReference, projectInkSenders } from '../../api/lib/ink-assistant/studio-context.js'
import { sealPrivateArt, hasPrivateArt } from '../../api/lib/ink-assistant/private-art.js'
import { studioBridge, taskDraft, queuePayload } from '../../api/lib/ink-assistant/workspace.js'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'
import { fixture, command, iso, origin, receipt, address, target } from '../unit/ink-assistant.fixture.js'

it('keeps the writing transaction usable before and during assistant schema rollout', async () => {
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    const reference = () => readWorkReference(tx, 'a', 'thread', 'book', '灯塔')
    expect(await reference()).toBeNull()
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_accounts (owner text) ON COMMIT DROP`
    expect(await reference()).toBeNull()
    const user = vi.fn(), reminders = vi.fn()
    const worker = createInkDispatch(tx as PrismaClient, {
      due: reminders, status: vi.fn(), observe: vi.fn(), review: vi.fn(),
    }, user)
    worker.saved('a', 'book', 'chapter', 1)
    await worker.tick()
    worker.stop()
    expect(user).not.toHaveBeenCalled()
    expect(reminders).not.toHaveBeenCalled()
    expect(await tx.$queryRaw`SELECT 1 AS ready`).toEqual([{ ready: 1 }])
  })
})

// Run the actual table, constraint and index definitions in one private
// namespace. Never touch a real account or depend on any seeded stories.
async function temporaryJournal(run: (tx: Prisma.TransactionClient, local: PrismaClient) => Promise<void>, verifyMigration = false) {
  const source = await readFile(new URL('../../prisma/migrations/20261227080000_ink_assistant/migration.sql', import.meta.url), 'utf8')
  const discard = new Error('discard temporary journal')
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    await tx.$executeRaw`CREATE TEMP TABLE users (id varchar(64) PRIMARY KEY) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO users VALUES ('a'), ('b')`
    await tx.$executeRaw`CREATE TEMP TABLE account_device_sessions (id varchar(64) PRIMARY KEY) ON COMMIT DROP`
    const before = verifyMigration ? await verifyInkCatalog(tx, 'before') : null
    const ddl = source.replace(/^--.*$/gm, '').replaceAll('CREATE TABLE ink_assistant_', 'CREATE TEMP TABLE ink_assistant_')
    for (const statement of ddl.split(';').map(part => part.trim()).filter(Boolean)) {
      expect(statement).toMatch(/^CREATE (TEMP TABLE |(UNIQUE )?INDEX )ink_assistant_/)
      await tx.$executeRawUnsafe(statement)
    }
    if (verifyMigration) {
      expect(await verifyInkCatalog(tx, 'after', before)).toEqual({ objects: 25, emptyTables: 7, indexes: 17 })
    }
    const local = new Proxy(tx, {
      get(target, key) {
        if (key === '$transaction') return (fn: (db: Prisma.TransactionClient) => unknown) => fn(tx)
        return Reflect.get(target, key)
      },
    }) as PrismaClient
    expect(await inkStorageReady(tx)).toBe(true)
    await run(tx, local)
    throw discard
  }).catch(error => { if (error !== discard) throw error })
}

it('verifies the exact new assistant catalog and rejects collisions or premature writes', async () => {
  await temporaryJournal(async tx => {
    await expect(verifyInkCatalog(tx, 'before')).rejects.toThrow('already exist')
    await expect(verifyInkCatalog(tx, 'after')).rejects.toThrow('Unexpected assistant catalog')
    await tx.$executeRaw`INSERT INTO ink_assistant_accounts (owner, data) VALUES ('a', '{}'::jsonb)`
    await expect(verifyInkCatalog(tx, 'after', { objects: 0 })).rejects.toThrow('ink_assistant_accounts')
  }, true)
})

it('binds adoption, unread receipts and reset to the verified browser account through the real router', async () => {
  const owner = randomUUID(), other = randomUUID()
  const path = '/api/ink-assistant'
  const ids = [owner, other]
  const auth = (id: string) => 'Bearer ' + buildSessionTokens(id, 0).accessToken
  const bearer = auth(owner), second = auth(other)
  await prisma.user.createMany({ data: ids.map(id => ({ id, nickname: 'ink-' + id.slice(0, 8), passwordHash: 'test-only' })) })
  try {
    await temporaryJournal(async (tx, local) => {
      await tx.$executeRaw`INSERT INTO users VALUES (${owner}), (${other})`
      const api = express()
      api.use(express.json())
      api.use(async (req, res, next) => { await resolveSessionGate(req, res); next() })
      const ink = inkAssistantModule(local, fixture().policy, 'offline-' + randomUUID())
      api.use(path, ink.router)
      const client = request(api)
      const read = async (resource: string, token = bearer) =>
        (await client.get(path + resource).set('Authorization', token).expect(200)).body.data
      const post = (resource: string, body: object, token = bearer) =>
        client.post(path + resource).set('Authorization', token).send(body)
      await client.get(path + '/identity').expect(401)
      const empty = { epoch: 0, received: 0, seen: 0 }
      expect(await read('/identity')).toMatchObject({ profile: null, inbox: empty })
      const adopt = command({ kind: 'adopt', name: '澄澄', look: 'fish' })
      await post('/commands', { ...adopt, owner: other }).expect(400)
      await post('/commands', adopt).expect(200).expect('Cache-Control', 'private, no-store')
      await post('/commands', adopt).expect(200)
      const first = await read('/')
      expect(first.profile).toMatchObject({ name: '澄澄', look: 'fish' })
      expect(first.turns).toHaveLength(1)
      expect(first.turns[0]).toMatchObject({ acknowledgement: expect.stringContaining('私人助理澄澄 👋'),
        reply: { text: '初次见面，你想让我怎么称呼你？', component: { kind: 'greeting' } } })
      expect(first.inbox).toEqual({ ...empty, received: 2 })
      expect(await read('/inbox', second)).toEqual(empty)
      const cursor = { epoch: 0, through: 1 }
      await post('/seen', cursor, second).expect(200)
      expect(await read('/inbox')).toEqual(first.inbox)
      // The pinned model above is intentionally offline. A saved name must
      // not create a counterfeit assistant reply or increment unread counts.
      const greeting = command({ kind: 'chat', text: '叫我小夏' })
      const status = '/status/' + greeting.id + '?epoch=0'
      const click = { epoch: 0, request: greeting.id, attempt: greeting.id }
      const unavailable = { text: '', delivery: 'not-sent', failure: 'unavailable' }
      const stale = { text: '', delivery: 'not-sent', failure: 'stale' }
      expect(await read(status)).toEqual({ text: '', absent: true })
      const name = await post('/commands', greeting).expect(200)
      expect(name.body.data).toEqual(unavailable)
      const failed = await read('/')
      expect(failed.turns[1]).toMatchObject({ id: greeting.id, message: '叫我小夏',
        reply: { ...unavailable, retryAttempt: greeting.id } })
      expect(await read(status)).toEqual(failed.turns[1].reply)
      await client.post(path + '/retry').send(click).expect(401)
      await post('/retry', { ...click, text: '替换原问题' }).expect(400)
      expect((await post('/retry', click, second).expect(200)).body.data).toEqual(stale)
      expect((await post('/retry', click).expect(200).expect('Cache-Control', 'private, no-store')).body.data).toEqual(unavailable)
      expect(await read('/')).toMatchObject({ version: failed.version, turns: failed.turns })
      await post('/seen', cursor).expect(200)
      expect(await read('/inbox')).toEqual({ epoch: 0, received: 2, seen: 1 })
      const populated = await read('/identity')
      const reset = command({ kind: 'reset', version: populated.version, confirm: '确认重置', agreements: 'cancel' })
      await post('/commands', { ...reset, action: { ...reset.action, confirm: '' } }).expect(400)
      expect((await read('/')).turns).toHaveLength(2)
      await post('/commands', reset).expect(200)
      expect(await read(status)).toEqual(stale)
      expect((await post('/retry', click).expect(200)).body.data).toEqual(stale)
      await post('/seen', cursor).expect(200)
      expect(await read('/')).toMatchObject({ inbox: { ...empty, epoch: 1 }, turns: [], profile: first.profile })
      expect(JSON.stringify(await read('/', second))).not.toMatch(/澄澄|小夏/)

      // A dropped response is neither absent nor a refusal. Read the same
      // journal through HTTP without letting the router dispatch a model.
      const f = fixture(), store = postgresInkStore(local)
      const assistant = createInkService({ ...f, store })
      const lost = command({ kind: 'chat', text: '今天聊什么？' }, 1)
      f.post.mockRejectedValueOnce(Error('lost response'))
      await assistant.execute(owner, lost)
      const hold = await store.locked(owner, async journal => journal.account.budget.hold)
      expect(hold).toMatchObject({ request: lost.id, phase: 'unresolved' })
      const unknown = { text: '', delivery: 'unanswered' }
      expect(await read('/status/' + lost.id + '?epoch=1')).toEqual(unknown)
      expect((await post('/retry', { epoch: 1, request: lost.id }).expect(200)).body.data).toEqual(unknown)
      expect(await store.locked(owner, async journal => journal.account.budget.hold)).toEqual(hold)
      expect(f.post).toHaveBeenCalledOnce()
      expect(await tx.$queryRaw`SELECT request_id FROM ink_assistant_charges WHERE owner = ${owner}`).toEqual([])
    })
  } finally {
    ids.forEach(id => evictUserBanCache(id))
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
  }
})

it('revalidates a failed document question and commits just one in-place reply and charge after restart', () =>
  temporaryJournal(async (tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const boot = () => createInkService({ ...f, store, now: () => f.state.now })
    await boot().execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const document = { name: '试读.txt', text: '灰雁掠过芦苇荡。' }
    const msg = command({ kind: 'chat', novelId: 'book', text: '这段读起来怎么样？', document, surface: 'windows' })
    f.model.prepare.mockResolvedValueOnce(null)
    await boot().execute('a', msg)
    const prompt = f.model.prepare.mock.calls[0][0].messages
    expect(JSON.stringify(prompt)).toContain(document.text)
    const before = await boot().view('a')
    const row = before.turns.at(-1)!
    expect(row).toMatchObject({ id: msg.id, reply: { delivery: 'not-sent', retryAttempt: msg.id } })
    expect(JSON.stringify(before)).not.toContain(document.text)
    const click = { epoch: 0, request: msg.id, attempt: msg.id }
    f.state.allowed = false
    expect((await boot().retry('a', click)).failure).toBe('stale')
    expect(f.post).not.toHaveBeenCalled()
    f.state.allowed = true
    const reply = await boot().retry('a', click)
    expect(reply.text).toContain('盐痕')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(prompt)
    expect(await boot().retry('a', click)).toEqual(reply)
    expect(await boot().execute('a', msg)).toEqual(reply)
    expect(await boot().status('a', msg.id, 0)).toEqual(reply)
    const after = await boot().view('a')
    expect(after.turns.map(t => t.id)).toEqual(before.turns.map(t => t.id))
    expect(after.turns.at(-1)).toMatchObject({ at: row.at, message: row.message, reply })
    expect(after.inbox.received).toBe(before.inbox.received + 1)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(await tx.$queryRaw`SELECT request_id = ${msg.id}::uuid AS original FROM ink_assistant_charges WHERE owner = 'a'`)
      .toEqual([{ original: false }])
    expect(await tx.$queryRaw`SELECT data ? 'chatRetry' AS retained FROM ink_assistant_turns WHERE owner = 'a' AND id = ${msg.id}::uuid`)
      .toEqual([{ retained: false }])
  }))

it('reads only mailbox metadata when browsing and never provisions an account on view', () =>
  temporaryJournal(async (tx, local) => {
    const store = postgresInkStore(local)
    const f = fixture()
    const assistant = createInkService({ ...f, store, now: () => f.state.now })
    expect((await assistant.view('b')).turns).toEqual([])
    expect(await tx.$queryRaw`SELECT owner FROM ink_assistant_accounts WHERE owner='b'`).toEqual([])
    await assistant.execute('a', command({ kind: 'adopt', name: 'Nova', look: 'ink' }))
    await store.locked('a', async ({ account }) => {
      account.notes = Array.from({ length: 2500 }, (_, i) => ({
        id: randomUUID(), scope: { kind: 'personal' }, label: '偏好' + i, value: '先给结果。', updated: i,
      }))
      account.quietOnce = { start: f.state.now, end: f.state.now + 300000 }
    })
    const page = await assistant.view('a')
    expect(page).toMatchObject({ profile: { name: 'Nova' }, quietOnce: { start: f.state.now } })
    const projection = await store.history('a', async ({ account }) => account)
    expect(projection).not.toHaveProperty('notes')
    expect(projection).not.toHaveProperty('budget')
    await store.control('a', async ({ account }) => {
      expect(account).not.toHaveProperty('notes')
      account.inbox = { received: 2, seen: 2 }
    })
    expect(await store.inbox('a')).toMatchObject({ received: 2, seen: 2 })
    expect(await store.locked('a', async ({ account }) => account.notes.length)).toBe(2500)
  }))

it('publishes a delayed observation at the new cursor, preserving its id and access after a JSONB round trip', () =>
  temporaryJournal(async (_tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const assistant = createInkService({ ...f, store, now: () => f.state.now })
    await assistant.execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    await assistant.execute('a', command({ kind: 'watch', novelId: 'book', text: '留意灯塔' }))
    const interim = command({ kind: 'chat', text: '我有哪些提醒事项？' })
    f.post.mockImplementationOnce(async () => {
      await assistant.execute('a', interim)
      const snapshot = await store.inbox('a')
      await assistant.seen('a', { through: snapshot.received, epoch: 0 })
      f.state.now += 20_000
      return receipt(JSON.stringify({ quote: '圆窗却亮着一束灯光。', note: '灯塔里有人吗？' }))
    })
    const result = await assistant.observe('a', { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 })
    expect(result).toBeTruthy()
    const page = await assistant.view('a')
    expect(page.turns.slice(-2).map(t => t.id)).toEqual([interim.id, result!.turnId])
    expect(page.inbox.received - page.inbox.seen).toBe(1)
    expect((await assistant.view('a', result!.turnId)).turns.at(-1)?.id).toBe(interim.id)
    f.state.allowed = false
    expect(JSON.stringify(await assistant.view('a'))).not.toContain('圆窗却亮着一束灯光')
  }))

it('admits an original spoken search through the same persisted check as the dispatcher', () =>
  temporaryJournal(async (_tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const assistant = createInkService({ ...f, store, now: () => f.state.now })
    await assistant.execute('a', command({ kind: 'adopt', name: '阿墨', look: 'ink' }))
    const msg = command({ kind: 'chat', text: '阿墨，帮我联网查一下，潮汐与月相有什么关系？', ...address })
    let matched = false
    f.studio.send.mockImplementationOnce(async (owner, delivery, id) => {
      const stored = await store.locked(owner, tx => tx.entry(id))
      matched = matchesAuthor(stored, delivery)
      return matched ? 'queued' : 'attention'
    })
    await assistant.execute('a', msg)
    expect(matched).toBe(true)
    expect(f.studio.send).toHaveBeenCalledOnce()
  }))

it('saves and replays text without an attachment, commits one seen receipt and erases only the private transcript', () =>
  temporaryJournal(async (tx, local) => {
    const f = fixture()
    const notices: string[] = []
    const store = postgresInkStore(local, owner => notices.push(owner))
    const boot = () => createInkService({ ...f, store, now: () => f.state.now })
    const assistant = boot()
    await assistant.execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const msg = command({ kind: 'chat', text: '灯塔的窗子像什么？' })
    await assistant.execute('a', msg)
    await boot().execute('a', msg)
    expect(f.post).toHaveBeenCalledOnce()
    expect((await boot().view('a', msg.id)).turns).toHaveLength(1)
    expect(await store.inbox('a')).toEqual({ epoch: 0, received: 3, seen: 0 })
    expect(await assistant.seen('a', { through: 1, epoch: 0 })).toEqual({ epoch: 0, received: 3, seen: 1 })
    expect((await boot().seen('a', { through: 5, epoch: 0 })).seen).toBe(1)
    expect((await store.inbox('b')).received).toBe(0)
    const length = notices.length
    await boot().view('a')
    expect(notices).toHaveLength(length)
    expect(new Set(notices)).toEqual(new Set(['a']))

    const id = randomUUID(), op = randomUUID(), asset = randomUUID()
    await store.locked('a', async journal => {
      await journal.issue(id, op)
      await journal.attach!(msg.id, Buffer.from('first'), Buffer.from('second'))
    })
    await tx.$executeRaw`UPDATE ink_assistant_turns SET recheck_at = now() WHERE owner = 'a' AND id = ${msg.id}::uuid`
    expect(await claimChecks(local)).toEqual([{ owner: 'a', id: msg.id }])
    expect(await claimChecks(local)).toEqual([])
    await sealPrivateArt(tx, 'a', op, asset, { bytes: Buffer.from('art'), digest: '0'.repeat(64), width: 1, height: 1 })
    expect(await hasPrivateArt(tx, 'a', op, asset)).toBeTruthy()
    expect(await hasPrivateArt(tx, 'b', op, asset)).toBeFalsy()

    await assistant.execute('a', command({ kind: 'remind', text: '核对结局', zone: 'Asia/Shanghai', due: iso(5000) }))
    f.state.now += 6_000
    expect(await store.due(f.state.now, 10)).toEqual(['a'])
    expect(await boot().due()).toHaveLength(1)
    expect(await boot().due()).toHaveLength(0)
    const before = await assistant.view('a')
    await assistant.execute('a', command({ kind: 'reset', version: before.version, agreements: 'keep', confirm: '确认重置' }))
    expect((await boot().inbox('a')).epoch).toBe(1)
    expect(await hasPrivateArt(tx, 'a', op, asset)).toBeFalsy()
    expect(await store.locked('a', journal => journal.issued(msg.id))).toBe(true)
    expect(await tx.$queryRaw`SELECT COUNT(*)::int AS n FROM ink_assistant_charges WHERE owner = 'a'`).toEqual([{ n: 1 }])
  }))

it('projects only the same author and work facts, including changes and loss of session access', () =>
  temporaryJournal(async (tx, local) => {
    await tx.$executeRaw`CREATE TEMP TABLE agent_sessions (id text, user_id text, novel_id text, status text, spawned_from_run_id text)`
    await tx.$executeRaw`CREATE TEMP TABLE novels (id text, author_id text, status text)`
    await tx.$executeRaw`CREATE TEMP TABLE volumes (id text, novel_id text, archived_at timestamp(3))`
    await tx.$executeRaw`CREATE TEMP TABLE chapters (id text, author_id text, novel_id text, updated_at timestamp(3), archived_at timestamp(3), volume_id text)`
    await tx.$executeRaw`INSERT INTO novels VALUES ('book','a','draft'), ('other','a','draft')`
    await tx.$executeRaw`INSERT INTO agent_sessions VALUES ('thread','a','book','active',null),('second','a','book','active',null),
      ('third','a','other','active',null), ('child','a','book','active','root')`
    const f = fixture(), store = postgresInkStore(local)
    const assistant = createInkService({ ...f, store, now: () => f.state.now })
    await assistant.execute('a', command({ kind: 'adopt', name: '小墨', look: 'fish' }))
    await assistant.execute('a', command({ kind: 'remember', scope: { kind: 'personal' }, label: '称呼', value: '阿夏', version: 1 }))
    const remember = (value: string, version: number) => assistant.execute('a', command({ kind: 'remember',
      scope: { kind: 'work', novelId: 'book' }, label: '陈伯', value, version }))
    await remember('送信人', 2)
    const read = (id: string, work = 'book', owner = 'a') => readWorkReference(tx, owner, id, work, '陈伯是谁')
    expect(await read('thread')).toContain('送信人')
    await remember('外公的同事', 3)
    const result = await read('second')
    expect(result).toContain('外公的同事')
    expect(result).not.toMatch(/送信人|阿夏/)
    await tx.$executeRaw`INSERT INTO volumes VALUES ('volume','book',null)`
    await tx.$executeRaw`INSERT INTO chapters VALUES ('chapter-2','a','book',${new Date(origin)},null,'volume')`
    const check = command({ kind: 'chat', text: '帮我看看第一章。', novelId: 'book' })
    await assistant.execute('a', check)
    await assistant.execute('a', command({ kind: 'chat', novelId: 'book', text: '记住这本书里，周五停航是伏笔。',
      replyTo: { turnId: check.id, side: 'ink' } }))
    expect(await read('second')).toContain('周五停航')
    await tx.$executeRaw`UPDATE volumes SET archived_at = now()`
    expect(await read('second')).not.toContain('周五停航')
    await tx.$executeRaw`UPDATE volumes SET archived_at = null`
    expect(await read('second')).toContain('周五停航')
    await tx.$executeRaw`UPDATE chapters SET updated_at = updated_at + interval '1 second'`
    const revised = await read('second')
    expect(revised).not.toContain('周五停航')
    expect(revised).toContain('外公的同事')
    expect(await read('child')).toBeNull()
    expect(await read('third', 'other')).toBeNull()
    expect(await read('thread', 'book', 'b')).toBeNull()
    await tx.$executeRaw`UPDATE novels SET status = 'archived' WHERE id = 'book'`
    expect(await read('thread')).toBeNull()
  }))

it('projects authenticated companion attribution only for the dispatched request and real run in its session', () =>
  temporaryJournal(async tx => {
    await tx.$executeRaw`CREATE TEMP TABLE agent_queued_requests (id text, user_id text, run_id text, session_id text, status text, payload jsonb)`
    const envelope = { clientRequestId: 'q', inkOrigin: { version: 1, name: '阿墨' }, humanAdmission: { origin: 'http' } }
    await tx.$executeRaw`INSERT INTO agent_queued_requests VALUES ('q', 'a', 'run', 'thread', 'dispatched', ${JSON.stringify(envelope)}::jsonb)`
    const author: AgentUIMessage = { id: 'first', runId: 'run', clientRequestId: 'q', role: 'user', parts: [], createdAt: iso(0) }
    const transcript: AgentUIMessage[] = [{ ...author }, { ...author, liveInput: true }, { ...author, role: 'assistant' },
      { ...author, runId: 'fork' }, { ...author, clientRequestId: 'new' }]
    await projectInkSenders(tx, 'a', 'thread', transcript)
    expect(transcript.map(m => m.inkSender)).toEqual(['阿墨', undefined, undefined, undefined, undefined])
    await projectInkSenders(tx, 'b', 'thread', [author])
    await projectInkSenders(tx, 'a', 'elsewhere', [author])
    expect(author.inkSender).toBeUndefined()
  }))

it('delivers only agreed events once per opted-in login and never clears chat unread by alerting', () =>
  temporaryJournal(async (tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const service = createInkService({ ...f, store, now: () => f.state.now })
    const active = vi.fn(async () => true)
    const allow = vi.fn(async () => true)
    const notices = inkNotices(local, { decision: service.notification, active, allow })
    const device = { userId: 'a', deviceId: 'dev', tokenVersion: 3 }
    const { binding } = await notices.preference(device)
    const prior = (await notices.preference({ ...device, userId: 'b' })).binding
    expect(binding).toMatch(/^[0-9a-f]{64}$/)
    expect(prior).not.toBe(binding)
    expect((await notices.preference({ ...device, tokenVersion: 4 })).binding).not.toBe(binding)
    await tx.$executeRaw`INSERT INTO account_device_sessions VALUES ('dev')`
    expect(await notices.enroll(device, { binding, mode: 'page' })).toEqual({ ok: false })
    await service.execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    expect(await notices.enroll(device, { binding: prior, mode: 'page' })).toEqual({ ok: false })
    expect(await notices.enroll(device, { binding, mode: 'page' })).toEqual({ ok: true })
    expect(await notices.enroll(device, { binding: prior, mode: 'off' })).toEqual({ ok: false })
    expect(await notices.preference(device)).toMatchObject({ mode: 'page' })
    await service.execute('a', command({ kind: 'chat', text: '普通聊天' }))
    expect(await notices.take(device, binding)).toBeNull()
    const fire = async () => {
      await service.execute('a', command({ kind: 'remind', text: '私密约定', zone: 'Asia/Shanghai',
        due: new Date(f.state.now + 1000).toISOString() }))
      f.state.now += 2000
      expect(await service.due()).toHaveLength(1)
    }
    await fire()
    const unread = await store.inbox('a')
    expect(await notices.take(device, prior)).toBeNull()
    expect(await notices.take({ ...device, tokenVersion: 2 }, binding)).toBeNull()
    expect(await notices.take({ ...device, userId: 'b' }, binding)).toBeNull()
    const both = await Promise.all([notices.take(device, binding), notices.take(device, binding)])
    expect(both.filter(Boolean)).toEqual([{ kind: 'agreed' }])
    expect(await store.inbox('a')).toEqual(unread)
    await fire()
    await fire()
    let count = 0
    const combined = inkNotices(local, { active, allow, decision: async (_, turnId) => ({
      turnId, kind: count++ === 0 ? 'agreed' : 'attention',
    }) })
    expect(await combined.take(device, binding)).toEqual({ kind: 'both' })
    expect(await notices.take(device, binding)).toBeNull()
    await fire()
    await service.seen('a', { through: (await store.inbox('a')).received, epoch: 0 })
    expect(await notices.take(device, binding)).toBeNull()
    await fire()
    active.mockResolvedValue(false)
    expect(await notices.take(device, binding)).toBeNull()
    active.mockResolvedValue(true)
    await fire()
    const { version } = await service.view('a')
    await service.execute('a', command({ kind: 'reset', version, confirm: '确认重置', agreements: 'cancel' }))
    expect(await notices.take(device, binding)).toBeNull()
    await notices.enroll(device, { binding, mode: 'off' })
    expect(await notices.preference(device)).toMatchObject({ mode: 'off' })
  }))


it('follows only unresolved handoffs on the original live run and never consumes an approval', () =>
  temporaryJournal(async (tx, local) => {
    await tx.$executeRaw`CREATE TEMP TABLE agent_personalizations (
      user_id text PRIMARY KEY, tool_rules jsonb NOT NULL DEFAULT '[]'
    ) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_execution_outbox (
      sequence bigserial, id text PRIMARY KEY, run_id text, task_root_id text, event_key text UNIQUE, type text, payload jsonb
    ) ON COMMIT DROP`
    const put = (id: string, type: string, link = id, run = 'run', root = 'root', delay = 600) =>
      tx.$executeRaw`INSERT INTO agent_execution_outbox(id, run_id, task_root_id, event_key, type, payload)
        VALUES (${id}, ${run}, ${root}, ${link}, ${type}, jsonb_build_object('expiresAt', now() + ${delay} * interval '1 second'))`
    const goal = taskDraft({ kind: 'delegate', ...address, text: '帮忙核对第二章的日期。' }, '小墨', target, randomUUID())
    const envelope = { ...queuePayload(goal), inkOrigin: { version: 1, name: '小墨' } }
    const row = { status: 'dispatched', revision: 1, sessionId: target.sessionId, runId: 'run', payload: envelope as unknown }
    const run = { id: 'run', status: 'running', taskRootId: 'root' }
    const port = new Proxy(local, { get(original, key) {
      if (key === 'agentSession') return { findFirst: () => ({ id: target.sessionId, title: target.title, novelId: target.novelId,
        novel: { title: target.novelTitle } }), findMany: () => [{ id: target.sessionId, title: target.title, novelId: target.novelId,
          novel: { title: target.novelTitle }, runs: [{ ...run, novelId: target.novelId }] }] }
      if (key === 'agentQueuedRequest') return { findFirst: () => row }
      if (key === 'agentRun') return { findFirst: () => run }
      return Reflect.get(original, key)
    } })
    const inspect = () => studioBridge(port).inspect('a', goal)
    const brief = async () => (await studioBridge(port).tasks('a', { session: target.sessionId }))[0].status
    await put('other', 'approval.requested', 'other', 'other')
    await put('wrong', 'approval.requested', 'wrong', 'run', 'wrong')
    await put('expired', 'approval.requested', 'expired', 'run', 'root', -2)
    expect(await inspect()).toEqual('running')
    await put('one', 'approval.requested')
    expect(await inspect()).toEqual({ kind: 'approval', key: 'one' })
    expect(await brief()).toBe('等你确认')
    await put('answered', 'approval.resolved', 'approval-decision:one')
    expect(await inspect()).toEqual('running')
    await put('two', 'question.requested')
    expect(await inspect()).toEqual({ kind: 'question', key: 'two' })
    expect(await brief()).toBe('等你回复')
    await put('got-it', 'question.resolved', 'question-answer:two')
    expect(await inspect()).toEqual('running')
    expect(await brief()).toBe('还在处理')
    run.status = 'completed'
    expect(await brief()).toBe('已完成')
    expect(await inspect()).toEqual('done')
    await tx.$executeRaw`INSERT INTO agent_personalizations(user_id, tool_rules)
      VALUES ('a', '[{"toolName":"task_context_list","permission":"deny"}]'::jsonb)`
    expect(await studioBridge(port).tasks('a', { session: target.sessionId })).toEqual([])
    row.revision = 2
    row.payload = queuePayload(goal)
    expect(await inspect()).toEqual('changed')
    row.sessionId = 'elsewhere'
    expect(await inspect()).toEqual('changed')
  }))

it('uses encrypted per-login destinations, purges stale subscriptions and rechecks quiet hours at send time', () =>
  temporaryJournal(async (tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const service = createInkService({ ...f, store, now: () => f.state.now })
    const push = vi.fn(async () => 410)
    const present = vi.fn(() => false)
    const active = vi.fn(async () => true)
    const notices = inkNotices(local, { decision: service.notification, push, active, present,
      allow: async () => true, config: () => ({ publicKey: 'fixture', privateKey: 'fixture', subject: 'mailto:demo@example.com' }) })
    await tx.$executeRaw`INSERT INTO account_device_sessions VALUES ('remote')`
    const device = { userId: 'a', deviceId: 'remote', tokenVersion: 1 }
    const { binding } = await notices.preference(device)
    const browser = { endpoint: 'https://fcm.googleapis.com/fcm/send/abcdefghijklmnoPQRSTUV',
      keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') } }
    await service.execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const saved = env.modelConfigEncryptionKey
    env.modelConfigEncryptionKey = randomUUID()
    try {
      await notices.enroll(device, { binding, mode: 'push', subscription: browser })
      const [data] = await tx.$queryRaw<{ secret: string }[]>`SELECT secret FROM ink_assistant_devices`
      expect(data.secret).not.toContain(browser.endpoint)
      const fire = async () => {
        await service.execute('a', command({ kind: 'remind', text: '检查私人稿件', zone: 'Asia/Shanghai',
          due: new Date(f.state.now + 1000).toISOString() }))
        f.state.now += 2000
        const [{ turnId }] = await service.due()
        await tx.$executeRaw`UPDATE ink_assistant_notices SET ready_at = now()`
        return turnId
      }
      await fire()
      await service.execute('a', command({ kind: 'silence', version: (await service.view('a')).version,
        silence: { start: 22 * 60, end: 11 * 60, zone: 'Asia/Shanghai' } }))
      await notices.tick()
      expect(push).not.toHaveBeenCalled()
      await service.execute('a', command({ kind: 'silence', version: (await service.view('a')).version, silence: null }))
      present.mockReturnValue(true)
      await fire()
      await notices.tick()
      expect(push).not.toHaveBeenCalled()
      present.mockReturnValue(false)
      const turnId = await fire()
      active.mockRejectedValueOnce(Error('temporary device lookup error'))
      await notices.tick()
      expect(push).not.toHaveBeenCalled()
      await tx.$executeRaw`UPDATE ink_assistant_notices SET ready_at = now()`
      push.mockResolvedValueOnce(429)
      await notices.tick()
      await notices.tick()
      expect(push).toHaveBeenCalledExactlyOnceWith(browser, { kind: 'agreed', turnId })
      push.mockClear()
      await tx.$executeRaw`UPDATE ink_assistant_notices SET ready_at = now()`
      await Promise.all([notices.tick(), notices.tick()])
      expect(push).toHaveBeenCalledExactlyOnceWith(browser, { kind: 'agreed', turnId })
      expect(await notices.preference(device)).toMatchObject({ mode: 'off' })
    } finally { env.modelConfigEncryptionKey = saved }
  }))

it('uses the private journal to recover distant details across ordinary additions and to revalidate cached ranges', () =>
  temporaryJournal(async (tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const boot = () => createInkService({ ...f, store, now: () => f.state.now })
    const service = boot()
    const say = (text: string) => service.execute('a', command({ kind: 'chat', text }))
    await service.execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    await say('我们把见面的暗号定成折纸山雀。')
    const original = (await service.view('a')).turns.at(-1)!
    const items = [{ id: original.id, stamp: original.stamp! }]
    expect(await service.checkHistory('a', { epoch: 0, items })).toMatchObject({ changed: [], missing: [] })
    expect(await service.checkHistory('b', { epoch: 0, items })).toMatchObject({ changed: [], missing: [original.id] })
    expect(await service.checkHistory('a', { epoch: 0, items: [{ id: original.id, stamp: 'old' }] })).toMatchObject({
      changed: [{ id: original.id, message: original.message, stamp: original.stamp }], missing: [],
    })
    await tx.$executeRaw`
      INSERT INTO ink_assistant_turns (owner, id, data)
      SELECT 'a', token, jsonb_build_object('phase','done','context',true,'version',1,'epoch',0,
        'turn',jsonb_build_object('id',token,'at','2026-11-01T00:00:00Z','message','普通问题'||n||'，见面聊什么？',
          'reply', jsonb_build_object('text','简短答复')))
      FROM (SELECT n, md5(n::text)::uuid token FROM generate_series(1, 420) n) AS samples`
    await say('以后叫我阿夏。')
    const ranked = await store.locked('a', j => j.recall({ terms: ['见面', '暗号'], epoch: 0, floor: 0 }))
    expect(ranked).toHaveLength(10)
    expect(ranked.at(-1)?.turn.message).toContain('折纸山雀')
    await say('你还记得我们上次定的暗号吗？')
    const context = JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)
    expect(context).toContain('折纸山雀')
    expect(context).toContain('阿夏')
    expect(context).not.toContain('普通问题200')
    const latest = await boot().view('a')
    expect(latest.turns).toHaveLength(50)
    expect((await boot().view('a', latest.history?.before)).turns).toHaveLength(25)
    await service.execute('a', command({ kind: 'reset', confirm: '确认重置', agreements: 'cancel', version: latest.version }))
    expect(await service.checkHistory('a', { epoch: 0, items })).toMatchObject({ epoch: 1, missing: [original.id] })
    expect(await store.locked('a', j => j.recall({ terms: ['暗号'], epoch: 0, floor: 0 }))).toEqual([])
  }))

it('settles an actual journal charge per inference while retaining one request and one reply', () =>
  temporaryJournal(async (tx, local) => {
    const f = fixture(), store = postgresInkStore(local)
    const assistant = createInkService({ ...f, store, now: () => f.state.now })
    await assistant.execute('a', command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const prior = (await assistant.view('a')).turns.length
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [{ type: 'function', id: 'read',
      function: { name: 'ink_find', arguments: JSON.stringify({ area: 'sessions', book: target.novelTitle }) } }] })
    const task = command({ kind: 'chat', text: '我记得有一封信，在哪儿写的来着？' })
    const a = await assistant.execute('a', task)
    expect(a.text).toContain('盐痕')
    expect(await assistant.execute('a', task)).toEqual(a)
    const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM ink_assistant_charges WHERE owner='a'`
    expect(row.n).toBe(2)
    expect((await assistant.view('a')).turns).toHaveLength(prior + 1)
    expect(f.post).toHaveBeenCalledTimes(2)
  }))
