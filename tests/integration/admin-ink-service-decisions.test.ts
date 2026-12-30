import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { readInkRun, readInkRuns } from '../../api/lib/admin-ink/runs.js'
import { skillCatalog } from '../../api/lib/agent/skills/index.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { studioBridge, verificationRequired } from '../../api/lib/ink-assistant/workspace.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'
import { address, command, fixture, target } from '../unit/ink-assistant.fixture.js'
import { nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'
import { queue } from '../unit/ink-assistant-personal.fixture.js'

// Script model protocol and inject one access refusal. All journal writes,
// duplicate handling, later approvals and admin queries use the real service.
describe.runIf(available)('小墨确认卡到后台的真实事务证据', () => {
  it('reconciles a late withdrawal and a late source list on the original rows across restarts', () =>
    withWriter(owner => temporaryJournal(owner, async db => {
      const f = fixture()
      const store = postgresInkStore(db)
      f.studio.hasBook.mockResolvedValue(true)
      f.studio.target.mockResolvedValue(target)
      f.studio.readable.mockResolvedValue({
        books: new Set([address.novelId]), sessions: new Map([[address.sessionId, address.novelId]]), chapters: new Map(),
      })
      const boot = () => createInkService({ ...f, store, now: () => ++f.state.now })
      const now = () => new Date(f.state.now + 1000)
      const page = { userId: owner, page: 1, pageSize: 1, tab: 'stats' as const }
      await boot().execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const make = () => command({ kind: 'search', ...address, query: '潮汐' })
      const order = make()
      const withdrawal = command({ kind: 'withdraw', deliveryId: order.id })
      f.studio.withdraw.mockResolvedValueOnce('pending')
      await boot().execute(owner, order)
      await boot().execute(owner, withdrawal)
      const inspect = (id: string) => readInkRun(db, owner, id, now())
      expect(await inspect(order.id)).toMatchObject({ status: 'cancel-pending' })
      expect(await inspect(withdrawal.id)).toMatchObject({ status: 'unknown', error: 'no_receipt' })
      f.studio.inspect.mockResolvedValue('withdrawn')
      await Promise.all([boot().status(owner, withdrawal.id), boot().status(owner, withdrawal.id)])
      expect(await inspect(order.id)).toMatchObject({ status: 'cancelled' })
      expect(await inspect(withdrawal.id)).toMatchObject({ status: 'done', error: null, task: null })
      expect((await readInkRuns(db, { ...page, kind: 'withdraw' }, now())).summary)
        .toMatchObject({ outcomeSamples: 1, successRate: 100 })
      const late = make()
      f.studio.send.mockResolvedValueOnce('pending')
      await boot().execute(owner, late)
      expect(await inspect(late.id)).toMatchObject({ status: 'unknown', error: 'no_receipt' })
      await boot().execute(owner, make())
      f.studio.inspect.mockResolvedValue('done')
      f.studio.result.mockResolvedValue({ sources: [{ title: 'PRIVATE', url: 'https://example.org' }] })
      await boot().status(owner, late.id)
      const result = await inspect(late.id)
      expect(result).toMatchObject({ status: 'done', error: null, task: { returned: true } })
      expect(JSON.stringify(result)).not.toContain('PRIVATE')
      const original = await store.locked(owner, tx => tx.entry(late.id))
      expect(original?.trace?.missingReceiptAt).toEqual(expect.any(Number))
      expect(original?.answeredBy).toBeTruthy()
      for (const number of [1, 2, 3]) {
        const p = await readInkRuns(db, { ...page, page: number, kind: 'search' }, now())
        expect(p.summary).toMatchObject({ runs: 3, outcomeSamples: 1, successRate: 100 })
      }
      expect((await readInkRuns(db, { ...page, tab: 'errors' }, now())).pagination.total).toBe(0)
      expect(f.studio.withdraw).toHaveBeenCalledOnce()
      expect(f.studio.send).toHaveBeenCalledTimes(3)
    })), 45000)

  it('checks the real gallery, current book revision and private drawing before offering a cover', () =>
    withWriter(async owner => {
      const { novelId } = await manuscript(owner)
      await temporaryJournal(owner, async db => {
        const f = fixture()
        const store = postgresInkStore(db)
        const boot = () => createInkService({ ...f, store, now: () => ++f.state.now })
        const now = () => new Date(f.state.now + 1000)
        const asset = randomUUID()
        f.studio.hasBook.mockImplementation(async (id, book) => id === owner && book === novelId)
        f.studio.readable.mockResolvedValue({ books: new Set([novelId]), sessions: new Map(), chapters: new Map() })
        const draw = command({ kind: 'draw', prompt: '海潮和风', shape: 'wide' })
        const choose = command({ kind: 'choose-book', imageId: draw.id })
        await boot().execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
        f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
        await boot().execute(owner, draw)
        expect(await readInkRun(db, owner, draw.id, now())).toMatchObject({ status: 'unknown', error: 'no_receipt' })
        const bytes = Buffer.alloc(16, 1)
        await db.$executeRaw`UPDATE ink_assistant_drawings SET asset_id=${asset}::uuid, pixels=${bytes},
          digest=repeat('a',64) WHERE owner=${owner} AND request_id=${draw.id}::uuid`
        f.pictures.inspect.mockResolvedValueOnce({ state: 'ready', asset: { id: asset, url: '/api/ink-assistant/pictures/' + asset } })
        await boot().status(owner, draw.id)
        const page = { userId: owner, page: 1, pageSize: 1, tab: 'stats' as const }
        expect((await readInkRuns(db, { ...page, kind: 'draw' }, now())).summary)
          .toMatchObject({ outcomeSamples: 1, successRate: 100 })
        await boot().execute(owner, choose)
        const book = () => readInkRun(db, owner, choose.id, now())
        expect((await book()).status).toBe('awaiting')
        expect((await readInkRun(db, owner, choose.id, new Date(f.state.now + 900001))).status).not.toBe('awaiting')
        await db.$executeRaw`UPDATE novels SET title='新书名' WHERE id=${novelId} AND author_id=${owner}`
        expect((await book()).status).not.toBe('awaiting')
        const apply = command({ kind: 'apply-cover', offerId: choose.id, novelId, confirm: '设为作品封面' })
        await boot().execute(owner, apply)
        expect(await readInkRun(db, owner, apply.id, now())).toMatchObject({ status: 'failed', error: 'conflict' })
        expect(f.pictures.draw).toHaveBeenCalledOnce()
      })
    }), 45000)

  it('distinguishes a queued handoff from execution and approval without changing the polling phase', () =>
    withWriter(owner => temporaryJournal(owner, async db => {
      const f = fixture()
      const store = postgresInkStore(db)
      f.studio.hasBook.mockImplementation(async (id, novelId) => id === owner && novelId === target.novelId)
      f.studio.target.mockImplementation(async (id, novelId, sessionId) =>
        id === owner && novelId === target.novelId && sessionId === target.sessionId ? target : null)
      f.studio.readable.mockResolvedValue({
        books: new Set([address.novelId]), sessions: new Map([[address.sessionId, address.novelId]]), chapters: new Map(),
      })
      const service = createInkService({ ...f, store, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const request = command({ kind: 'search', ...address, query: '潮汐' })
      await service.execute(owner, request)
      const now = () => new Date(f.state.now + 1000)
      const filtered = (status: 'queued' | 'running' | 'awaiting') => readInkRuns(db,
        { userId: owner, page: 1, pageSize: 1, kind: 'search', tab: 'stats', status }, now())
      expect((await filtered('queued')).items).toMatchObject([{ id: request.id, task: { status: 'queued' } }])
      expect((await filtered('running')).pagination.total).toBe(0)
      f.state.now += 1400
      f.studio.inspect.mockResolvedValue('running')
      await service.status(owner, request.id)
      expect(await store.locked(owner, tx => tx.entry(request.id))).toMatchObject({ phase: 'queued', trace: { taskStatus: 'running' } })
      expect(await readInkRun(db, owner, request.id, now())).toMatchObject({ status: 'running', task: { status: 'running' } })
      expect((await filtered('queued')).pagination.total).toBe(0)
      expect(await filtered('running')).toMatchObject({
        items: [{ id: request.id, status: 'running' }], summary: { runs: 1, outcomeSamples: 0, successRate: null },
      })
      f.studio.inspect.mockResolvedValue({ kind: 'approval', key: 'test-approval' })
      await service.status(owner, request.id)
      expect((await filtered('running')).pagination.total).toBe(0)
      expect((await filtered('awaiting')).items).toMatchObject([{ id: request.id, task: { status: 'approval' } }])
      expect(f.studio.send).toHaveBeenCalledOnce()
    })), 45000)

  it.each(['actionCancel', 'actionConfirm'] as const)('separates a refused click from %s on a subsequent request', next =>
    withWriter(owner => temporaryJournal(owner, async db => {
      const f = fixture()
      const changes = vi.fn()
      const store = postgresInkStore(db, changes)
      const studio = studioBridge(db)
      const access = vi.fn(studio.access)
      const service = createInkService({ ...f, store, studio: { ...studio, access, plan: f.studio.plan }, now: () => ++f.state.now })
      const now = new Date(f.state.now + 10000)
      const read = (id: string) => readInkRun(db, owner, id, now)
      const countCharges = () => db.$queryRaw`SELECT count(*)::int AS n FROM ink_assistant_charges WHERE owner=${owner}`
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      // Random hexadecimal UUID tails can contain six consecutive digits, correctly
      // rejected by the public-profile privacy guard. Map digits injectively to letters.
      const nickname = 'Nova' + owner.slice(-12).replace(/\d/g, digit => String.fromCharCode(103 + Number(digit)))
      const original = await db.user.findUniqueOrThrow({ where: { id: owner }, select: { nickname: true } })
      queueTools(f, [[nativeCall('account_profile_update', { nickname })]], '请确认。')
      const chat = command({ kind: 'chat', text: '把我的墨域账号公开昵称改成' + nickname + '。' })
      expect((await service.execute(owner, chat)).component?.kind).toBe('action')
      const source = await store.locked(owner, tx => tx.entry(chat.id))
      const step = source!.tools!.steps[source!.actionOffer!.traceIndex!]
      expect(step.at).toBeGreaterThan(Date.parse(source!.turn.at))
      expect(source!.actionOffer!.deadline).toBe(step.at + 300000)
      f.state.now += 1500
      const denied = command({ kind: 'actionConfirm', offerId: chat.id })
      const before = await service.view(owner)
      const charges = await countCharges()
      changes.mockClear()
      access.mockResolvedValueOnce({ text: verificationRequired })
      const reply = await service.execute(owner, denied)
      expect(reply).toEqual({ text: verificationRequired })
      expect(await service.execute(owner, denied)).toEqual(reply)
      expect(changes).not.toHaveBeenCalled()
      const after = await service.view(owner)
      expect(after.turns).toEqual(before.turns)
      expect(after.profile).toEqual(before.profile)
      expect((await db.user.findUniqueOrThrow({ where: { id: owner }, select: { nickname: true } })).nickname).toBe(original.nickname)
      const origin = await read(chat.id)
      expect(origin.status).toBe('awaiting')
      expect(origin.decisions).toMatchObject([
        { state: 'denied', error: 'denied', runId: denied.id, commit: null, receivedAt: null, appliedAt: null },
        { state: 'awaiting', runId: null },
      ])
      expect(await read(denied.id)).toMatchObject({ status: 'failed', duplicates: 1, decisions: [origin.decisions[0]] })
      expect(JSON.stringify(origin)).not.toMatch(/Nova|星野|offerId|fingerprint|ticket|验证手机号/u)
      const page = { userId: owner, page: 1, pageSize: 1 }
      const pending = () => readInkRuns(db, { ...page, tab: 'runs', status: 'awaiting' }, now)
      expect((await pending()).items.map(item => item.id)).toEqual([chat.id])
      const errors = await readInkRuns(db, { ...page, tab: 'errors', kind: 'actionConfirm' }, now)
      expect(errors.items.map(item => item.id)).toEqual([denied.id])
      const expiry = await readInkRun(db, owner, chat.id, new Date(f.state.now + 300001))
      expect(expiry.decisions.map(item => item.state)).toEqual(['denied', 'expired'])
      const accept = command({ kind: next, offerId: chat.id })
      await service.execute(owner, accept)
      expect(await service.execute(owner, denied)).toEqual(reply)
      expect((await pending()).pagination.total).toBe(0)
      expect((await read(chat.id)).decisions).toMatchObject([
        { state: 'denied', runId: denied.id, commit: null },
        { state: next === 'actionCancel' ? 'cancelled' : 'confirmed', runId: accept.id,
          commit: next === 'actionCancel' ? null : 'ok', appliedAt: null },
      ])
      expect((await service.view(owner)).profile?.name).toBe('小墨')
      expect((await db.user.findUniqueOrThrow({ where: { id: owner }, select: { nickname: true } })).nickname)
        .toBe(next === 'actionConfirm' ? nickname : original.nickname)
      expect(await countCharges()).toEqual(charges)
      const stats = await readInkRuns(db, { ...page, kind: 'actionConfirm', tab: 'stats' }, now)
      expect(stats.summary).toMatchObject(next === 'actionConfirm'
        ? { outcomeSamples: 2, successRate: 50 } : { outcomeSamples: 1, successRate: 0 })
      // Invalid fingerprints cannot be rescued by an otherwise similar trace.
      await db.$executeRaw`UPDATE ink_assistant_turns SET data=jsonb_set(data,'{fingerprint}','"other"')
        WHERE owner=${owner} AND id=${denied.id}::uuid`
      expect((await read(chat.id)).decisions.map(item => item.runId)).toEqual([accept.id])
    })), 45000)

  it('does not create a public-profile confirmation for a nickname with a private-looking numeric sequence', () =>
    withWriter(owner => temporaryJournal(owner, async db => {
      const f = fixture()
      const store = postgresInkStore(db)
      const studio = studioBridge(db)
      const account = vi.fn(studio.account)
      const service = createInkService({ ...f, store, studio: { ...studio, account, plan: f.studio.plan }, now: () => ++f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const original = await db.user.findUniqueOrThrow({ where: { id: owner }, select: { nickname: true, updatedAt: true } })
      const nickname = 'Nova123456'
      queueTools(f, [[nativeCall('account_profile_update', { nickname })]], '未修改。')
      const chat = command({ kind: 'chat', text: '把我的墨域账号公开昵称改成' + nickname + '。' })
      const reply = await service.execute(owner, chat)
      expect(reply.component?.kind).not.toBe('action')
      const source = await store.locked(owner, tx => tx.entry(chat.id))
      expect(source?.actionOffer).toBeUndefined()
      expect(source?.tools?.steps).toContainEqual(expect.objectContaining({ name: 'account_profile_update', state: 'failed' }))
      expect(account).not.toHaveBeenCalled()
      expect(await db.user.findUniqueOrThrow({ where: { id: owner }, select: { nickname: true, updatedAt: true } })).toEqual(original)
    })), 45000)

  it('proves an account version refusal without a permission stub or a new assistant message', () =>
    withWriter(owner => temporaryJournal(owner, async db => {
      const f = fixture()
      const store = postgresInkStore(db)
      const service = createInkService({ ...f, store, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'synthetic' })
      queueTools(f, [[nativeCall('account_profile_update', { nickname: '阿夏' })]], '请确认。')
      const chat = command({ kind: 'chat', text: '把我账号昵称改成阿夏。' })
      expect((await service.execute(owner, chat)).component?.kind).toBe('action')
      const version = (await service.view(owner)).version
      await service.execute(owner, command({ kind: 'profile', name: '别名', look: 'fish', version }))
      const click = command({ kind: 'actionConfirm', offerId: chat.id })
      await service.execute(owner, click)
      const result = await readInkRun(db, owner, chat.id, new Date(f.state.now + 1000))
      expect(result.decisions).toMatchObject([{ state: 'denied', error: 'conflict', runId: click.id }, { state: 'invalidated' }])
      expect((await service.view(owner)).turns.some(turn => turn.id === click.id)).toBe(false)
      expect(f.studio.account).toHaveBeenCalledOnce()
    })), 45000)

  it('counts a real skill change, an expired confirmation and an invalid private request separately', () =>
    withWriter(async owner => {
      const { novelId } = await manuscript(owner)
      await temporaryJournal(owner, async db => {
        const f = fixture()
        const changed = vi.fn()
        const service = createInkService({ ...f, store: postgresInkStore(db, undefined, changed),
          studio: studioBridge(db), now: () => f.state.now })
        await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
        const skill = skillCatalog[0]
        for (const expired of [true, false]) {
          queue(f, 'craft_toggle', { shelf: 'skill', name: skill.name, enable: false })
          const ask = command({ kind: 'chat', text: '停用技能「' + skill.name + '」', novelId })
          expect((await service.execute(owner, ask)).component?.kind).toBe('craft')
          if (expired) f.state.now += 600001
          const click = command({ kind: 'craftConfirm', offerId: ask.id })
          changed.mockClear()
          const reply = await service.execute(owner, click)
          expect(reply.settingsChanged).toBe(expired ? undefined : 'library')
          expect(changed).toHaveBeenCalledTimes(expired ? 0 : 1)
          expect((await readInkRun(db, owner, click.id, new Date(f.state.now + 1000))).status).toBe(expired ? 'failed' : 'done')
        }
        const rejected = command({ kind: 'communitySendConfirm', offerId: randomUUID() })
        await service.execute(owner, rejected)
        const now = new Date(f.state.now + 1000)
        const page = { userId: owner, page: 1, pageSize: 1, tab: 'stats' as const }
        expect((await readInkRuns(db, { ...page, kind: 'craftConfirm' }, now)).summary)
          .toMatchObject({ outcomeSamples: 2, successRate: 50 })
        expect((await readInkRuns(db, { ...page, kind: 'communitySendConfirm' }, now)).summary)
          .toMatchObject({ outcomeSamples: 1, successRate: 0 })
      })
    }), 45000)
})
