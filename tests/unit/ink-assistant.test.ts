import { memoryReview, eraseItem, workNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { InkAction } from '../../shared/contracts/ink-assistant.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'
import { allowance, cost, day, deferUnknown, emptyBudget, limitReply, paidCaps, reserve, settle } from '../../api/lib/ink-assistant/allowance.js'
import { modelReply, readMeter, managedInkModel, minimumChat } from '../../api/lib/ink-assistant/model.js'
import { cardDecision, queuePayload } from '../../api/lib/ink-assistant/workspace.js'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'
import { address, command, credit, fixture, iso, origin, receipt, target, tariff } from './ink-assistant.fixture.js'

const search = { kind: 'search', ...address, query: '潮差和月相有什么关系？' } as const
const cover = { kind: 'cover', ...address, brief: '雾港，远处有一盏灯。' } as const
const delegate = { kind: 'delegate', ...address, text: '列两处时间疑点，别改正文。' } as const
const memo = { kind: 'remember', label: '寄信人', value: '沈遥', scope: { kind: 'work', novelId: 'book' }, version: 1 } as const
const confirm = (offerId: string): InkAction => ({ kind: 'redeem', offerId, confirm: '确认使用一张重置卡' })
const reset = (version: number, agreements: 'keep' | 'cancel' = 'cancel'): InkAction =>
  ({ kind: 'reset', version, agreements, confirm: '确认重置' })

describe('one private assistant per owner', () => {
  it('starts with no conversation and announces only after adoption', async () => {
    const f = fixture()
    expect(await f.view()).toMatchObject({ profile: null, turns: [] })
    expect((await f.say('你好')).text).toContain('领养')
    await f.adopt()
    expect((await f.view()).turns).toMatchObject([{
      reply: { text: '', component: { kind: 'greeting', name: '小墨' } },
    }])
    expect((await f.view()).turns[0].acknowledgement).toBeUndefined()
    expect((await f.view('b')).turns).toEqual([])
    expect(f.post).not.toHaveBeenCalled()
  })
  it.each(['actor', 'owner', 'system', 'userId', 'model', 'price', 'humanAdmission', 'taskApprovalTools', 'resumeRunId'])('rejects client supplied %s', key => {
    expect(inkCommand.safeParse(command({ ...search, [key]: 'x' })).success).toBe(false)
  })
  it('rejects unconfirmed resets, unconfirmed cards, and unsafe lengths', () => {
    expect(inkCommand.safeParse({ ...command(reset(0)), action: { ...reset(0), confirm: '' } }).success).toBe(false)
    expect(inkCommand.safeParse({ ...command(search), action: { kind: 'redeem', offerId: randomUUID() } }).success).toBe(false)
    expect(inkCommand.safeParse(command({ ...search, query: '稿'.repeat(121) })).success).toBe(false)
  })
  it('preserves one identity through nickname, appearance and service restarts', async () => {
    const f = fixture()
    await f.adopt()
    const original = await f.view()
    const adoptedAt = f.store.read().account.adoptedAt
    await f.act({ kind: 'profile', look: 'fish', name: '阿蓝', version: 1 })
    f.identity({ user_address: '阿夏' })
    queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })]])
    await f.say('小墨，记住：称呼：阿夏')
    const restored = await f.boot().view('a')
    expect(restored).toMatchObject({ epoch: original.epoch, profile: { name: '阿蓝', look: 'fish' } })
    expect(restored.turns[0].id).toBe(original.turns[0].id)
    expect(f.store.read().account.adoptedAt).toBe(adoptedAt)
    const note = f.store.read().account.notes[0]
    expect(note.value).toEqual('阿夏')
    f.identity({ user_address: '夏夏' })
    queueTools(f, [[nativeCall('user_address_preference_update', { name: '夏夏' })]], '那就叫夏夏，听起来蛮亲切的。')
    expect((await f.say('阿蓝，记住：称呼：夏夏')).text).toBe('那就叫夏夏，听起来蛮亲切的。')
    expect(f.store.read().account.notes).toMatchObject([{ id: note.id, value: '夏夏' }])
    await f.boot().execute('a', command({ kind: 'chat', text: '小墨，我怎么称呼你，你又怎么叫我？' }))
    const context = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(context[0].content).not.toMatch(/阿蓝|夏夏/u)
    const facts = JSON.parse(context[1].content.slice('参考资料\n'.length))
    expect(facts).toMatchObject({ 助理昵称: '阿蓝', 助理形象: '大肥鱼·鱼酱', 作者称呼: '夏夏' })
    // Skin is a truthful visual fact, not a second partner or model persona.
    expect(facts).not.toHaveProperty('形象')
    expect(facts).not.toHaveProperty('look')
    expect(context[1].content).not.toContain('阿夏')
    queueTools(f, [[nativeCall('assistant_profile_get')]])
    await f.boot().execute('a', command({ kind: 'chat', text: '你现在用的是什么形象？' }))
    const results = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
    expect(results).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ name: '阿蓝', look: 'fish' }) }))
    expect(await f.boot().view('b')).toMatchObject({ profile: null, turns: [] })
  })
  it('continues the same conversation after a rename and appearance change, including after restart', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('我想把港口叫星汐港，这个名字怎么样？', 'book')
    await f.act({ kind: 'profile', name: '阿蓝', look: 'fish', version: 1 })
    await f.boot().execute('a', command({ kind: 'chat', novelId: 'book', text: '小墨，我刚想到的名字是什么？' }))
    const context = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(context[1].content).toContain('阿蓝')
    expect(context.map(m => m.content).join(' ')).toContain('星汐港')
    expect(f.post).toHaveBeenCalledTimes(2)
    memoryReview(f, workNote('港口', '雾港'))
    queueTools(f, [[discover('assistant_memory_save')], [nativeCall('assistant_memory_save', { book: target.novelTitle, label: '港口', value: '雾港' })]])
    await f.say('记住，港口是雾港', 'book')
    memoryReview(f, eraseItem('fiction', '港口'))
    queueTools(f, [[discover('assistant_memory_forget')], [nativeCall('assistant_memory_forget', { id: f.store.read().account.notes[0].id })]])
    await f.say('忘记港口', 'book')
    await f.act({ kind: 'profile', name: '小墨', look: 'ink', version: 4 })
    await f.say('之前想的名字是什么？', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toContain('星汐港')
  })
  it('separates work, author preferences and private conversation across books and users', async () => {
    const f = fixture()
    await f.adopt()
    await f.act(memo)
    f.identity({ user_address: '阿夏' })
    queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })]])
    await f.say('记住：称呼：阿夏')
    queueTools(f, [[discover('chapter_read')], [nativeCall('chapter_read', { current: true })]])
    await f.say('上次写到哪里了？', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).toContain('邮戳上是明天')
    expect(await f.service.workMemory('a', 'book', 'thread')).toMatchObject({ facts: [{ label: '寄信人', value: '沈遥' }] })
    expect(await f.service.workMemory('a', 'wrong', 'thread')).toBeNull()
    expect(await f.service.workMemory('b', 'book', 'thread')).toBeNull()
    await f.say('你好')
    const context = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
    expect(context).toContain('阿夏')
    expect(context).not.toMatch(/沈遥|邮戳/)
    f.state.allowed = false
    expect(await f.service.workMemory('a', 'book', 'thread')).toBeNull()
    expect((await f.say('正文', 'book')).text).toContain('暂不可用')
    expect(f.post).toHaveBeenCalledTimes(6)
  })
  it('prevents a stale device reverting a decision or a prior chat reviving a forgotten fact', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('寄信人是沈遥', 'book')
    await f.act(memo)
    const id = f.store.read().account.notes[0].id
    await f.act({ ...memo, version: 2, value: '小易' })
    await f.act({ ...memo, version: 2, value: '误写' })
    expect(f.store.read().account.notes).toMatchObject([{ id, value: '小易' }])
    await f.act({ kind: 'forget', noteId: id, version: 3 })
    await f.say('想一个角色', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0])).not.toMatch(/沈遥|小易|误写/)
    expect(f.store.read().account.notes).toHaveLength(0)
  })
  it('pages in chronological order without crossing account boundaries', async () => {
    const f = fixture()
    await f.adopt()
    for (let i = 0; i < 76; i++) await f.say('小墨还剩多少额度？')
    const { turns, history } = await f.view()
    expect(turns).toHaveLength(50)
    expect(history?.before).toBe(turns[0].id)
    const older = await f.service.view('a', history!.before)
    expect(older.turns).toHaveLength(25)
    const oldest = await f.service.view('a', older.history!.before)
    expect(oldest.turns).toHaveLength(2)
    expect(oldest.history?.before).toBeUndefined()
    expect(new Set([...oldest.turns, ...older.turns, ...turns].map(t => t.id)).size).toBe(77)
    expect((await f.service.view('a', randomUUID())).turns).toEqual([])
    expect(f.post).toHaveBeenCalledTimes(76)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/trialUsed|paidCaps|5000000/u)
  })
})

describe('managed model, evidence and duplicate delivery', () => {
  it('compares the frozen model by fields, including after JSONB key reordering', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'chat', text: '想一个线索' })
    const other = command({ kind: 'chat', text: '另一句' })
    await Promise.all([f.service.execute('a', msg), f.service.execute('a', msg), f.boot().execute('a', other)])
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges.map(x => x.request).sort()).toEqual([msg.id, other.id].sort())
    expect(await f.boot().execute('a', msg)).toMatchObject({ text: expect.stringContaining('盐痕') })
    const changed = await f.service.execute('a', { ...msg, action: { kind: 'chat', text: '被改写' } })
    expect(changed.text).toContain('变化')
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges.filter(x => x.request === msg.id)).toHaveLength(1)
    expect(JSON.stringify(await f.view())).not.toMatch(/receipt|routeRevision|fixture-text|usage|ceiling|price|hold|budget|fingerprint/)
  })
  it('uses only the pinned enabled built-in row; no user model, fallback or provider probing', async () => {
    const seen: unknown[] = []
    const db = { aiModelConfig: { findMany: async (options: unknown) => { seen.push(options); return [] } } }
    expect(await managedInkModel(db as never, 'pinned').current()).toBeNull()
    expect(seen).toMatchObject([{ where: { enabled: true, archivedAt: null, displayName: '小墨', ownerUserId: null, id: 'pinned' } }])
  })
  it.each(['disabled', 'revised', 'downgrade', 'permission', 'missing-key'])('rechecks %s immediately before sending', async mode => {
    const f = fixture()
    await f.adopt()
    f.model.prepare.mockImplementationOnce(async () => {
      if (mode === 'disabled') f.state.tariff = null
      if (mode === 'revised') f.state.tariff = { ...tariff, routeRevision: 'pinned:2' }
      if (mode === 'downgrade') f.state.plan = 'free'
      if (mode === 'permission') f.state.allowed = false
      return mode === 'missing-key' ? null : f.post
    })
    await f.say('核对原文', 'book')
    expect(f.post).not.toHaveBeenCalled()
    expect(f.store.read().account.budget.hold).toBeUndefined()
    expect(f.store.read().charges).toHaveLength(0)
  })
  it('retains known metering through ledger rollback; status never buys a second answer', async () => {
    const f = fixture()
    await f.adopt()
    f.store.failures = 1
    const msg = command({ kind: 'chat', text: '想个线索' })
    expect((await f.service.execute('a', msg)).component?.kind).toBe('recheck')
    expect(f.store.read().account.proof).toBeDefined()
    expect((await f.boot().status('a', msg.id)).text).toContain('盐痕')
    await f.boot().status('a', msg.id)
    expect(f.store.read().charges).toHaveLength(1)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('preserves an unknown debit through reset and upgrade but discards its late reply', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'chat', text: '临时消息' })
    f.post.mockRejectedValueOnce(Error('transport-lost'))
    await f.service.execute('a', msg)
    f.state.plan = 'ultra'
    f.state.now += 2 * day
    await f.act(reset(1))
    f.post.mockResolvedValueOnce(receipt('潮水能带走整封信，带不走落在岸边的邮戳。'))
    await f.act({ kind: 'chat', text: '重置后想写潮水' }, 1)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().account.budget.unresolved?.map(h => h.request)).toEqual([msg.id])
    const late = receipt('这句话不应当再出现')
    await Promise.all([f.service.reconcileModel('a', msg.id, late), f.service.reconcileModel('a', msg.id, late)])
    const { turns } = await f.view()
    expect(turns).toHaveLength(2)
    expect(turns[0].reply.component?.kind).toBe('greeting')
    expect(turns[1].reply.text).toBe('潮水能带走整封信，带不走落在岸边的邮戳。')
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.store.read().account.budget.unresolved).toBeUndefined()
    await f.service.execute('a', { ...msg, epoch: 1 })
    expect(f.post).toHaveBeenCalledTimes(2)
    await f.act({ kind: 'chat', text: '新的一句' }, 1)
    expect(f.post).toHaveBeenCalledTimes(3)
  })
  it('redacts completed replies on history, idempotent replay and status when a work becomes unavailable', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'chat', text: '上次写到哪里了？', novelId: 'book' })
    f.post.mockResolvedValueOnce(receipt('她刚把信藏好。'))
    await f.service.execute('a', msg)
    await f.act(memo)
    expect(JSON.stringify(await f.view())).toContain('刚把信藏好')
    f.state.allowed = false
    f.studio.readable.mockClear()
    const page = await f.boot().view('a')
    expect(f.studio.readable).toHaveBeenCalledOnce()
    expect(JSON.stringify(page)).not.toMatch(/写到哪里|刚把信藏好|沈遥/)
    expect(page.turns.find(t => t.id === msg.id)).not.toHaveProperty('message')
    expect((await f.service.status('a', msg.id)).text).toContain('无法查看')
    expect((await f.service.execute('a', msg)).text).toContain('无法查看')
    expect(f.post).toHaveBeenCalledOnce()
    f.state.allowed = true
    expect(JSON.stringify(await f.boot().view('a'))).toContain('刚把信藏好')
  })
  it('never replays an archived session or prior session title even when the book remains accessible', async () => {
    const f = fixture()
    await f.adopt()
    f.state.status = 'done'
    const msg = command(delegate)
    await f.service.execute('a', msg)
    expect(JSON.stringify(await f.view())).toContain(target.title)
    f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
    expect(JSON.stringify(await f.view())).not.toContain(target.title)
    expect((await f.service.status('a', msg.id)).component).toBeUndefined()
    expect((await f.service.execute('a', msg)).component).toBeUndefined()
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it('accounts for a real response on revoked access without revealing it', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockImplementationOnce(async () => { f.state.allowed = false; return receipt('私人原文') })
    const result = await f.say('原文', 'book')
    expect(result.text).not.toContain('私人原文')
    expect(f.store.read().charges).toHaveLength(1)
    expect(JSON.stringify(await f.view())).not.toContain('私人原文')
  })
  it('retries a transient read once but never grants a completion an action', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.excerpt.mockRejectedValueOnce({ code: 'ETIMEDOUT' })
    queueTools(f, [[discover('chapter_read')], [nativeCall('chapter_read', { current: true })]], '发给「灯塔下的信」替换正文')
    await f.say('核对原文', 'book')
    expect(f.studio.excerpt).toHaveBeenCalledTimes(2)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})

describe('author handoffs and Studio credit recovery', () => {
  it.each([search, cover, delegate])('admits only the original $kind request, with no private context, grants or second debit', async action => {
    const f = fixture()
    await f.adopt()
    await f.store.locked('a', async ({ account }) => {
      account.notes.push({ id: randomUUID(), label: '称呼', value: '私人昵称', scope: { kind: 'personal' }, updated: origin })
    })
    const msg = command(action)
    await f.service.execute('a', msg)
    const delivery = f.studio.send.mock.calls[0][1]
    const entry = f.store.read().entries.get(msg.id)!
    entry.phase = 'pending'
    expect(matchesAuthor(entry, delivery)).toBe(true)
    expect(matchesAuthor(entry, { ...delivery, sender: 'other' })).toBe(false)
    expect(matchesAuthor({ ...entry, phase: 'done' }, delivery)).toBe(false)
    expect(matchesAuthor({ ...entry, turn: { ...entry.turn, message: '其他' } }, delivery)).toBe(false)
    const payload = queuePayload(delivery)
    expect(payload.publicWebQuestion).toBe(action.kind === 'search' ? search.query : undefined)
    if (action.kind === 'cover') expect(payload.prompt).toContain('不替换')
    expect(JSON.stringify(payload)).not.toMatch(/私人昵称|modelTier|taskApprovalTools|resume|humanAdmission/)
    expect(f.store.read().charges).toHaveLength(0)
    expect(f.post).not.toHaveBeenCalled()
    expect(f.studio.check).toHaveBeenCalledTimes(2)
  })
  it('asks about ambiguous names, refuses unowned books and ignores quoted handoffs', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'other' }])
    // Both results must stay readable through the provider return. The
    // default fixture authorizes only the first session.
    const readable = f.studio.readable.getMockImplementation()!
    f.studio.readable.mockImplementation(async (owner, refs) => {
      const allowed = await readable(owner, refs)
      if (allowed.sessions.has('thread')) allowed.sessions.set('other', 'book')
      return allowed
    })
    queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { session: target.title })]])
    expect((await f.say('小墨，发给「灯塔下的信」列两个疑点')).component?.kind).toBe('target')
    await f.act({ ...delegate, sessionId: 'not-owned' })
    await f.say('这段对白是“发给「灯塔下的信」列两个疑点”')
    await f.say('小墨，发给「灯塔下的信」使用一张重置卡')
    expect(f.studio.send).not.toHaveBeenCalled()
    queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { session: target.title })]])
    const msg = command({ kind: 'chat', text: '小墨，发给「灯塔下的信」列两个疑点' })
    await f.service.execute('a', msg)
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.act({ kind: 'actionConfirm', offerId: msg.id })
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(f.studio.send.mock.calls[0][1].prompt).toBe('小墨，发给「灯塔下的信」列两个疑点')
  })
  it('recovers after lost queue response by inspecting, never resending, then withdraws once', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command(search)
    f.studio.send.mockRejectedValueOnce(Error('lost'))
    await f.service.execute('a', msg)
    await f.service.execute('a', msg)
    expect((await f.boot().status('a', msg.id)).component).toMatchObject({ status: 'queued' })
    await Promise.all([f.act({ kind: 'withdraw', deliveryId: msg.id }), f.act({ kind: 'withdraw', deliveryId: msg.id })])
    expect(f.studio.withdraw).toHaveBeenCalledOnce()
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect((await f.service.status('a', msg.id)).component).toMatchObject({ status: 'withdrawn' })
  })
  it('a status poll while admission is pending cannot consume the author request', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command(cover)
    f.studio.inspect.mockResolvedValueOnce('pending')
    f.studio.check.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      await f.boot().status('a', msg.id)
      expect(f.store.read().entries.get(msg.id)?.phase).toBe('pending')
      return null
    })
    await f.service.execute('a', msg)
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect((await f.view()).turns.at(-1)?.reply.component).toMatchObject({ kind: 'task', status: 'queued' })
  })
  it('does not open another credit path when a task already occupies available units', () => {
    const snapshot = credit()
    snapshot.formalMembership!.walletExhausted = false
    expect(cardDecision(snapshot, origin)?.reply.text).toContain('结算')
    snapshot.formalMembership!.spendable = true
    expect(cardDecision(snapshot, origin)).toBeNull()
    snapshot.suspended = true
    expect(cardDecision(snapshot, origin)?.offer).toBeUndefined()
  })
  it('offers usage settings, wait, upgrade and packs only when applicable', () => {
    const snapshot = credit()
    snapshot.resetCards!.agentEnabled = false
    expect(cardDecision(snapshot, origin)?.reply.component).toMatchObject({ next: ['usage', 'wait'] })
    snapshot.resetCards!.availableCards = []
    expect(cardDecision(snapshot, origin)?.reply.component).toMatchObject({ next: ['packs', 'upgrade', 'wait'] })
    snapshot.plan = 'ultra'
    expect(cardDecision(snapshot, origin)?.reply.component).toMatchObject({ next: ['packs', 'wait'] })
    snapshot.formalMembership!.subscriptionEndsAt = iso(600000)
    expect(cardDecision(snapshot, origin)?.reply.component).toMatchObject({ next: ['packs'] })
  })
  it('does not automatically use a card if the last Studio credit disappeared after planning', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.check.mockResolvedValueOnce(null).mockResolvedValueOnce(cardDecision(credit(), origin))
    const result = await f.act(search)
    expect(result.component).toMatchObject({ kind: 'studio-limit', resetsAt: iso(3600000), next: ['confirm-card', 'wait'] })
    expect(f.studio.redeem).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(JSON.stringify(await f.view())).not.toContain('fixture-card')
    expect((await f.say('你好')).text).toContain('盐痕')
  })
  it('requires one unexpired owner-bound confirmation; no implicit task replay after redemption', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    f.state.limit = cardDecision(credit(), origin)
    const msg = command(cover)
    await f.service.execute('a', msg)
    await f.act(confirm(msg.id), 0, 'b')
    expect(f.studio.redeem).not.toHaveBeenCalled()
    const result = await Promise.all([f.act(confirm(msg.id)), f.act(confirm(msg.id))])
    expect(result.filter(x => x.text.includes('已使用一张重置卡'))).toHaveLength(1)
    expect(f.studio.redeem).toHaveBeenCalledOnce()
    const next = command(cover)
    await f.service.execute('a', next)
    f.state.now += 300001
    await f.act(confirm(next.id))
    expect(f.studio.redeem).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('reconciles a lost card acknowledgement via the original key', async () => {
    const f = fixture()
    await f.adopt()
    f.state.limit = cardDecision(credit(), origin)
    const original = command(search)
    await f.service.execute('a', original)
    const use = command(confirm(original.id))
    f.studio.redeem.mockRejectedValueOnce(Error('lost'))
    await f.service.execute('a', use)
    f.studio.used.mockResolvedValueOnce(true)
    expect((await f.boot().status('a', use.id)).text).toContain('已使用一张重置卡')
    await f.service.execute('a', use)
    expect(f.studio.redeem).toHaveBeenCalledOnce()
    expect(f.studio.used.mock.calls[0][1]).toBe(use.id)
  })
})

describe('durable agreements and private allowance', () => {
  const reminder = { kind: 'remind', due: iso(5000), zone: 'Asia/Shanghai', text: '核对第五章' } as const
  it.each(['keep', 'cancel'] as const)('honors reset choice %s across restart, no second delivery or paid call', async choice => {
    const f = fixture()
    await f.adopt()
    await f.act(memo)
    await f.act(reminder)
    await f.act(reset(3, choice))
    expect(f.store.read().account.notes).toEqual([])
    expect((await f.view()).turns).toMatchObject([{ reply: { component: { kind: 'greeting' } } }])
    f.state.now += 6000
    const once = (await Promise.all([f.boot().due(), f.service.due()])).flat()
    expect(once).toHaveLength(choice === 'keep' ? 1 : 0)
    expect(f.post).not.toHaveBeenCalled()
  })
  it('retains only selected live agreements, drops the deleted source and rechecks work access', async () => {
    const f = fixture()
    await f.adopt()
    await f.act(reminder)
    await f.act({ ...reminder, text: '写人物小传', due: iso(60000) })
    await f.act({ kind: 'watch', novelId: 'book', text: '留意潮汐时间' })
    const { agreements, version } = await f.view()
    expect(agreements).toHaveLength(3)
    const [keep, , watch] = agreements!
    const pick = (keepIds: string[]) => f.act({ kind: 'reset', version, confirm: '确认重置', agreements: 'cancel', keepIds })
    await pick([keep.id, randomUUID()])
    await pick([keep.id, keep.id])
    expect((await f.view()).epoch).toBe(0)
    f.state.allowed = false
    expect((await f.view()).agreements).toHaveLength(2)
    await pick([watch.id])
    expect((await f.view()).epoch).toBe(0)
    await pick([keep.id])
    expect(await f.view()).toMatchObject({ epoch: 1, agreements: [keep], turns: [{ reply: { component: { kind: 'greeting' } } }] })
    expect(f.store.read().account.agreements[0].anchor).toBeUndefined()
    f.state.now += 70000
    const delivered = await f.boot().due()
    expect(delivered).toHaveLength(1)
    expect((await f.view()).turns[1].reply.text).toContain(reminder.text)
    expect(f.post).not.toHaveBeenCalled()
  })

  it('does not schedule a contradictory timezone or dispatch an old time after editing', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ ...reminder, due: '2026-12-21T08:00:00-03:00' })
    expect(f.store.read().account.agreements).toEqual([])
    await f.act(reminder)
    const id = f.store.read().account.agreements[0].id
    await f.act({ kind: 'reschedule', agreementId: id, due: iso(300000), zone: reminder.zone, version: 2 })
    f.state.now += 6000
    expect(await f.service.due()).toEqual([])
    await f.act({ kind: 'cancel', agreementId: id, version: 3 })
    f.state.now += 300000
    expect(await f.service.due()).toEqual([])
  })
  it('never starts a tool or paid call without assistant access, including after reset', async () => {
    const f = fixture()
    f.state.plan = 'free'
    f.policy.trial = 0
    await f.adopt()
    for (const action of [search, cover, delegate]) expect((await f.act(action)).component?.kind).toBe('limit')
    await f.act(reset(1))
    f.state.now += 100 * day
    expect((await f.act({ kind: 'chat', text: '还在吗？' }, 1)).component).toEqual({ kind: 'limit', upgrade: true })
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.model.current).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
    expect(limitReply('ultra', '小墨').component).toEqual({ kind: 'limit', upgrade: false })
  })
  it('rolls non-exhausted debits, locks fully consumed days, and unlocks only the upgrade delta', () => {
    const budget = emptyBudget()
    const policy = { trial: 700, proactive: 50000 }
    budget.paid = [{ value: paidCaps.plus - 700, until: origin + 5000 }]
    expect(allowance(budget, 'plus', policy, origin + 5000).free).toEqual(paidCaps.plus)
    const hold = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan: 'plus' as const,
      pool: 'paid' as const, ceiling: 700, cap: paidCaps.plus, tariff }
    expect(reserve(budget, hold, policy)).toBe(true)
    expect(reserve(budget, hold, policy)).toBe(false)
    settle(budget, hold.request, receipt().usage, origin + 10)
    expect(allowance(budget, 'plus', policy, origin + day)).toMatchObject({ free: 0, next: origin + day + 10 })
    expect(allowance(budget, 'pro69', policy, origin + day).free).toEqual(paidCaps.pro69 - paidCaps.plus)
    expect(allowance(budget, 'plus', policy, origin + day + 10).free).toEqual(paidCaps.plus)
    expect(allowance(budget, 'plus', policy, origin, true).free).toBe(policy.proactive)
  })
  it.each([120000, 3700000])('locks exhausted Plus spend from dispatch even with a %i ms late receipt', delay => {
    const budget = emptyBudget()
    const policy = { trial: 5000000, proactive: 200000 }
    budget.paid = [{ value: paidCaps.plus - minimumChat, until: origin + 3600000 }]
    const hold = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan: 'plus' as const, minimum: minimumChat,
      pool: 'paid' as const, ceiling: minimumChat, cap: paidCaps.plus, tariff }
    expect(reserve(budget, hold, policy)).toBe(true)
    Object.assign(budget.hold!, { phase: 'unresolved', dispatchedAt: origin })
    deferUnknown({ budget })
    settle(budget, hold.request, receipt().usage, origin + delay)
    expect(allowance(budget, 'plus', policy, origin + day - 1, false, minimumChat)).toMatchObject({ free: 0, next: origin + day })
    expect(allowance(budget, 'pro69', policy, origin + day - 1).free).toBe(paidCaps.pro69 - paidCaps.plus + minimumChat - 700)
    expect(allowance(budget, 'plus', policy, origin + day).free).toBe(paidCaps.plus)
  })
  it('retains historical evidence across a newer charge without counting it until the late receipt arrives', () => {
    const budget = emptyBudget(), policy = { trial: 5000000, proactive: 200000 }
    budget.paid = [{ value: paidCaps.plus - minimumChat, until: origin + 60000 }]
    const hold = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan: 'plus' as const, minimum: minimumChat,
      pool: 'paid' as const, ceiling: minimumChat, cap: paidCaps.plus, tariff }
    expect(reserve(budget, hold, policy)).toBe(true)
    Object.assign(budget.hold!, { phase: 'unresolved', dispatchedAt: origin })
    deferUnknown({ budget })
    const next = { ...hold, request: randomUUID(), started: origin + 90000 }
    expect(reserve(budget, next, policy)).toBe(true)
    settle(budget, next.request, receipt().usage, next.started)
    expect(allowance(budget, 'plus', policy, next.started).free).toBe(paidCaps.plus - minimumChat - 700)
    settle(budget, hold.request, receipt().usage, origin + 120000)
    expect(allowance(budget, 'plus', policy, origin + day - 1, false, minimumChat)).toMatchObject({ free: 0, next: origin + day })
    expect(allowance(budget, 'plus', policy, origin + day).free).toBe(paidCaps.plus - 700)
    expect(allowance(budget, 'plus', policy, next.started + day).free).toBe(paidCaps.plus)
  })
  it.each(['unresolved', 'dispatched'] as const)('keeps evidence for a %s hold in place when an expired receipt lands first', phase => {
    const budget = emptyBudget(), policy = { trial: 5000000, proactive: 200000 }
    const old = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan: 'plus' as const, minimum: minimumChat,
      pool: 'paid' as const, ceiling: minimumChat, cap: paidCaps.plus, tariff }
    expect(reserve(budget, old, policy)).toBe(true)
    Object.assign(budget.hold!, { phase: 'unresolved', dispatchedAt: origin })
    deferUnknown({ budget })
    const start = origin + 2 * day
    budget.paid = [{ value: paidCaps.plus - minimumChat, until: start + 60000 }]
    const live = { ...old, request: randomUUID(), started: start }
    expect(reserve(budget, live, policy)).toBe(true)
    Object.assign(budget.hold!, { phase, dispatchedAt: start })
    settle(budget, old.request, receipt().usage, start + 90000)
    expect(budget.paid).toEqual([{ value: paidCaps.plus - minimumChat, until: start + 60000 }])
    expect(budget.hold?.request).toBe(live.request)
    budget.hold!.phase = 'unresolved'
    settle(budget, live.request, receipt().usage, start + 120000)
    expect(allowance(budget, 'plus', policy, start + day - 1, false, minimumChat)).toMatchObject({ free: 0, next: start + day })
    expect(allowance(budget, 'plus', policy, start + day).free).toBe(paidCaps.plus)
    expect(budget.paid).toHaveLength(1)
  })
  it('settles an old Plus receipt without locking the author’s newer Pro spend to a new day', () => {
    const budget = emptyBudget()
    const policy = { trial: 5000000, proactive: 200000 }
    budget.paid = [{ value: 7200000, until: origin + 3600000 }]
    const a = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan: 'plus' as const, minimum: 50000,
      pool: 'paid' as const, ceiling: 200000, cap: paidCaps.plus, tariff }
    expect(reserve(budget, a, policy)).toBe(true)
    Object.assign(budget.hold!, { phase: 'unresolved', dispatchedAt: origin })
    deferUnknown({ budget })
    expect(allowance(budget, 'plus', policy, origin).free).toBe(100000)
    const b = { ...a, request: randomUUID(), plan: 'pro69' as const, cap: paidCaps.pro69, ceiling: 400000, started: origin + 1 }
    expect(reserve(budget, b, policy)).toBe(true)
    settle(budget, b.request, { ...receipt().usage, input: 0, output: 4000 }, origin + 10)
    settle(budget, a.request, { ...receipt().usage, input: 3, output: 4 }, origin + 20)
    expect(allowance(budget, b.plan, policy, origin + 3600000).free).toBe(paidCaps.pro69 - 400460)
    expect(allowance(budget, b.plan, policy, origin + day).free).toBe(paidCaps.pro69 - 400000)
    expect(allowance(budget, b.plan, policy, origin + day + 10).free).toBe(paidCaps.pro69)
  })
  it.each(['paid', 'free'] as const)('keeps old %s evidence after the spend window and never refreshes trial usage', pool => {
    const budget = emptyBudget()
    const policy = { trial: 5000000, proactive: 200000 }
    const plan = pool === 'free' ? 'free' : 'plus'
    const cap = pool === 'free' ? policy.trial : paidCaps.plus
    const hold = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan, pool, ceiling: 200000, cap, tariff } as const
    expect(reserve(budget, hold, policy)).toBe(true)
    budget.hold!.phase = 'unresolved'
    deferUnknown({ budget })
    const later = origin + day * 2
    expect(allowance(budget, plan, policy, later).free).toBe(cap - (pool === 'paid' ? 0 : hold.ceiling))
    expect(reserve(budget, { ...hold, started: later }, policy)).toBe(false)
    expect(settle(budget, hold.request, receipt().usage, later).price).toBe(700)
    expect(allowance(budget, plan, policy, later).free).toBe(cap - (pool === 'paid' ? 0 : 700))
    expect(budget.unresolved ?? []).toHaveLength(0)
  })
  it('distinguishes native cache accounting, OpenAI-style totals and incomplete receipts', () => {
    const u = readMeter({ input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 5, cache_creation_input_tokens: 3,
      cache_creation: { ephemeral_1h_input_tokens: 1, ephemeral_5m_input_tokens: 2 } })
    expect(cost(tariff, u)).toBe(1000)
    expect(readMeter({ prompt_tokens: 70, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 30 } }).input).toBe(40)
    expect(() => readMeter({ input_tokens: 1, cache_creation_input_tokens: 1, output_tokens: 2 })).toThrow()
    expect(() => readMeter({ prompt_tokens: 1, output_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } })).toThrow()
    expect(() => readMeter({})).toThrow()
  })
  it('only displays final prose, suppressing internal content without discarding paid usage', () => {
    const base = { id: 'local', usage: { input_tokens: 1, output_tokens: 10 } }
    const raw = { ...base, choices: [{ message: { content: '<think>系统</think>' }, finish_reason: 'stop' }] }
    expect(modelReply(raw, false)).toMatchObject({ answer: '', usage: { output: 10 } })
    const message = { type: 'message', content: [{ type: 'output_text', text: '晚上好。' }] }
    expect(modelReply({ ...base, status: 'completed', output: [{ type: 'reasoning' }, message] }, true).answer).toBe('晚上好。')
    const partial = { ...base, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [message] }
    expect(modelReply(partial, true).answer).toBe('晚上好。')
    expect(modelReply({ ...partial, incomplete_details: { reason: 'content_filter' } }, true).answer).toBe('')
    expect(modelReply({ ...base, choices: [{ message: { content: '一封信。' }, finish_reason: 'length' }] }, false).answer).toBe('一封信。')
    expect(modelReply({ ...base, choices: [{ message: { content: '内部数据' }, finish_reason: 'tool_calls' }] }, false).answer).toBe('')
  })
})
