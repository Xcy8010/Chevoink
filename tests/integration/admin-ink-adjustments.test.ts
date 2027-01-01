import { adminInkAdoptersQuery } from '../../shared/contracts/admin-ink.js'
import { readAdopters } from '../../api/lib/admin-ink/adopters.js'
import { readConversation } from '../../api/lib/admin-ink/conversations.js'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { adjustInkAllowance, inkAllowanceSnapshot, readInkAdjustments } from '../../api/lib/admin-ink/adjustments.js'
import { day, inkPolicy, paidCaps, type Plan } from '../../api/lib/ink-assistant/allowance.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore, type Account, type Charge } from '../../api/lib/ink-assistant/store.js'
import { prisma } from '../../api/lib/prisma.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { command, fixture, receipt, tariff } from '../unit/ink-assistant.fixture.js'

const available = await verifyTestDatabase(isTestDatabaseRequired())
const store = postgresInkStore(prisma)
async function read(owner: string) {
  const [row] = await prisma.$queryRaw<{ data: Account }[]>`SELECT data FROM ink_assistant_accounts WHERE owner=${owner}`
  return row?.data
}
async function charges(owner: string) {
  return prisma.$queryRaw<{ data: Charge }[]>`SELECT data FROM ink_assistant_charges WHERE owner=${owner} ORDER BY request_id`
}
async function input(owner: string, percent?: number, plan: Plan = 'free') {
  const expectedVersion = inkAllowanceSnapshot(await read(owner), plan, Date.now()).version
  return { requestKey: randomUUID(), reason: '测试服务中断补偿', expectedVersion,
    ...(percent === undefined ? { mode: 'reset' as const } : { mode: 'add' as const, percent }) }
}
async function isolated(run: (admin: string, owner: string, other: string) => Promise<void>) {
  const admin = randomUUID(), owner = randomUUID(), other = randomUUID()
  const ids = [admin, owner, other]
  const network = vi.fn(async () => { throw Error('Unexpected network access') })
  vi.stubGlobal('fetch', network)
  try {
    await prisma.user.createMany({ data: ids.map(id => ({ id, nickname: '墨水' + id.slice(0, 8),
      passwordHash: 'synthetic-only', phoneVerifiedAt: new Date(), role: id === owner ? 'user' : 'admin', isSuperAdmin: id === admin })) })
    await prisma.creditAccount.create({ data: { userId: owner, periodStartedAt: new Date(), periodEndsAt: new Date(Date.now() + day),
      dailyAllowanceMilli: 200000, dailyUsedMilli: 160000, bonusBalanceMilli: 1234, packBalanceMilli: 5678 } })
    const service = createInkService({ ...fixture(), store })
    for (const id of [owner, other]) await service.execute(id, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    await store.locked(owner, async ({ account }) => {
      account.budget.trialUsed = inkPolicy.trial
      account.platform.budget.proactive.push({ value: 123, until: Date.now() + day })
    })
    const untouched = await read(other)
    const platform = (await read(owner)).platform
    await run(admin, owner, other)
    expect(await read(other)).toEqual(untouched)
    expect((await read(owner)).platform).toEqual(platform)
    expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: owner } })).toMatchObject({
      dailyAllowanceMilli: 200000, dailyUsedMilli: 160000, bonusBalanceMilli: 1234, packBalanceMilli: 5678 })
    expect(await prisma.creditLedgerEntry.count({ where: { userId: owner } })).toBe(0)
    expect(network).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    await prisma.$transaction(async tx => {
      await tx.adminAuditLog.deleteMany({ where: { adminId: admin, targetId: owner } })
      for (const id of [owner, other]) {
        await tx.$executeRaw`DELETE FROM ink_assistant_charges WHERE owner=${id}`
        await tx.$executeRaw`DELETE FROM ink_assistant_issued WHERE owner=${id}`
      }
      await tx.user.deleteMany({ where: { id: { in: ids } } })
    })
  }
}

describe.runIf(available)('小墨额度调整与真实存储', () => {
  it('查领养状态与实时赠送，不靠运行判断并限制私聊可见性', () => isolated(async (admin, owner, other) => {
    const list = (filter = 'all', userId = owner) => readAdopters(prisma, adminInkAdoptersQuery.parse({ userId, filter }), new Date(), true)
    expect(await list('unadopted', admin)).toMatchObject({ items: [{ adopted: false, allowance: null }] })
    expect(await list('empty')).toMatchObject({ adoptedCount: 1, exhaustedCount: 1, items: [{ lastChatAt: null }] })
    const first = (await list()).items[0]
    expect(first.allowance?.remaining).toBe(0)
    await adjustInkAllowance(admin, owner, { ...await input(owner, 15), expectedVersion: first.allowance!.version })
    expect(await list('low')).toMatchObject({ exhaustedCount: 0, items: [{ inkRemainingPercent: 15 }] })
    const at = new Date().toISOString()
    const turn = async (message: string, hidden: boolean, epoch: number) => {
      const id = randomUUID()
      const data = { turn: { id, at, message, reply: { text: '答复' } }, hidden, epoch, phase: 'done', fingerprint: 'private' }
      await prisma.$executeRaw`INSERT INTO ink_assistant_turns (owner,id,data) VALUES (${owner},${id}::uuid,${JSON.stringify(data)}::jsonb)`
    }
    const epoch = (await read(owner)).epoch
    await turn('问题', false, epoch)
    await turn('隐藏', true, epoch)
    await turn('旧版', false, epoch - 1)
    const chat = (actor: string) => prisma.$transaction(tx => readConversation(tx, actor, owner, {}, new Date()))
    await expect(chat(other)).rejects.toMatchObject({ status: 403 })
    const history = await chat(admin)
    expect(history.items.map(item => item.text)).toEqual(['问题', '答复'])
    expect((await list()).items[0].lastChatAt).toBe(at)
  }))

  it('并发双击只赠送一次，历史请求按管理员、用户和内容绑定', () => isolated(async (admin, owner, other) => {
    const order = await input(owner, 40)
    const submit = () => adjustInkAllowance(admin, owner, order)
    const [first, second] = await Promise.all([submit(), submit()])
    expect(second).toEqual(first)
    expect(first.after).toMatchObject({ remaining: 2_000_000, bonus: 2_000_000, bonusPercent: 40 })
    expect((await readInkAdjustments(admin, owner, order.requestKey)).items).toEqual([
      { ...first, at: expect.any(String), reason: order.reason }])
    expect((await readInkAdjustments(admin, other, order.requestKey)).items).toEqual([])
    await expect(adjustInkAllowance(admin, other, order)).rejects.toMatchObject({ code: 'INK_ALLOWANCE_CONFLICT' })
    await expect(adjustInkAllowance(admin, owner, { ...order, percent: 41 })).rejects.toMatchObject({ code: 'INK_ALLOWANCE_CONFLICT' })
    const reset = await input(owner)
    const fresh = await adjustInkAllowance(admin, owner, reset)
    expect(fresh.after.remaining).toBe(7_000_000)
    expect(await submit()).toEqual(first)
    expect(await adjustInkAllowance(admin, owner, reset)).toEqual(fresh)
    expect((await readInkAdjustments(admin, owner)).items).toHaveLength(2)
    expect((await read(owner)).budget.adjustmentRevision).toBe(2)
  }))

  it('不同请求同版本只能提交一次，套餐变化使旧额度快照失效', () => isolated(async (admin, owner) => {
    const add = await input(owner, 10)
    const reset = await input(owner)
    const attempts = await Promise.allSettled([adjustInkAllowance(admin, owner, add), adjustInkAllowance(admin, owner, reset)])
    expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'INK_ALLOWANCE_CONFLICT' } })
    const stale = await input(owner, 50)
    await prisma.creditAccount.update({ where: { userId: owner }, data: { membershipPlan: 'plus', subscriptionEndsAt: new Date(Date.now() + day) } })
    await expect(adjustInkAllowance(admin, owner, stale)).rejects.toMatchObject({ code: 'INK_ALLOWANCE_CONFLICT' })
    const result = await adjustInkAllowance(admin, owner, await input(owner, 50, 'plus'))
    expect(result.after.bonus - result.before.bonus).toBe(paidCaps.plus / 2)
    expect((await readInkAdjustments(admin, owner)).items).toHaveLength(2)
  }))

  it('普通管理员不可调额或查回执，未领养与停用账户不会被创建或修改', () => isolated(async (admin, owner, other) => {
    const order = await input(owner, 25)
    await expect(adjustInkAllowance(other, owner, order)).rejects.toMatchObject({ code: 'SUPER_ADMIN_REQUIRED' })
    await expect(readInkAdjustments(other, owner)).rejects.toMatchObject({ code: 'SUPER_ADMIN_REQUIRED' })
    await expect(adjustInkAllowance(admin, admin, order)).rejects.toMatchObject({ code: 'INK_NOT_ADOPTED' })
    expect(await read(admin)).toBeUndefined()
    await prisma.creditAccount.update({ where: { userId: owner }, data: { suspendedAt: new Date() } })
    await expect(adjustInkAllowance(admin, owner, order)).rejects.toMatchObject({ code: 'INK_ALLOWANCE_CONFLICT' })
    expect((await readInkAdjustments(admin, owner)).items).toEqual([])
    expect((await read(owner)).budget.bonus).toBeUndefined()
  }))

  it('过期且存在争议的未决回执也阻止赠送与重置，保留原证据', () => isolated(async (admin, owner) => {
    await store.locked(owner, async ({ account }) => {
      account.budget.unresolved = [{ request: randomUUID(), epoch: 0, version: 1, started: Date.now() - 2 * day,
        plan: 'plus', pool: 'paid', cap: paidCaps.plus, ceiling: 50000, tariff, phase: 'unresolved',
        disputed: { receipt: randomUUID(), receivedAt: Date.now(), usage: receipt().usage } }]
    })
    const before = await read(owner)
    for (const percent of [10, undefined]) {
      await expect(adjustInkAllowance(admin, owner, await input(owner, percent))).rejects.toThrow(/未结算/)
    }
    expect(await read(owner)).toEqual(before)
    expect((await readInkAdjustments(admin, owner)).items).toHaveLength(0)
  }))

  it('聊天持久化预留阻止重置，重启重放不再发起调用，赠送抵扣保留原成本回执', () => isolated(async (admin, owner) => {
    const f = fixture()
    f.state.plan = 'free'
    const boot = () => createInkService({ ...f, store: postgresInkStore(prisma) })
    const service = boot()
    const chat = command({ kind: 'chat', text: '请描写夜幕下的灯塔。' })
    expect((await service.execute(owner, command({ kind: 'chat', text: '你好。' }))).component?.kind).toBe('limit')
    expect(f.post).not.toHaveBeenCalled()
    const gift = await adjustInkAllowance(admin, owner, await input(owner, 100))
    const started = Promise.withResolvers<void>(), pending = Promise.withResolvers<ReturnType<typeof receipt>>()
    f.post.mockImplementationOnce(async () => { started.resolve(); return pending.promise })
    const run = service.execute(owner, chat)
    try {
      await Promise.race([started.promise, run.then(() => { throw Error('未进入模型回调') })])
      expect((await read(owner)).budget.hold?.bonusReserved).toBeGreaterThan(0)
      await expect(adjustInkAllowance(admin, owner, await input(owner))).rejects.toThrow(/未结算/)
    } finally {
      pending.resolve(receipt('暮色中，灯塔亮了。'))
      await run
    }
    expect((await boot().execute(owner, chat)).text).toBe('暮色中，灯塔亮了。')
    expect(f.post).toHaveBeenCalledOnce()
    const history = await charges(owner)
    expect(history).toHaveLength(1)
    expect(history[0].data.price).toBe(700)
    const row = await read(owner)
    expect(row.budget.trialUsed).toBe(inkPolicy.trial)
    expect(row.budget.bonus?.value).toBe(gift.after.bonus - history[0].data.price)
    const reset = await adjustInkAllowance(admin, owner, await input(owner))
    expect(reset.after.remaining).toBe(inkPolicy.trial + gift.after.bonus - 700)
    expect(await charges(owner)).toEqual(history)
  }))
})
