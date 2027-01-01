import { describe, it, expect, vi } from 'vitest'
import { fixture, command, address, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { paidCaps, reservations } from '../../api/lib/ink-assistant/allowance.js'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'

const ack = '我从两个角度读一遍。'
const first = '核对南港的人物线'
const second = '核对雾山的历史'
const independent = [{ prompt: first, source: { chapterOrder: 1 } }, { prompt: second }]
type Job = { prompt: string; source?: { chapterOrder: number }; after?: number[] }
async function schedule(f: ReturnType<typeof fixture>, items: Job[], text = '请分析南港人物线和雾山历史。') {
  const req = command({ kind: 'chat', text, ...address })
  queueTools(f, [[discover('ink_parallel')], [nativeCall('ink_parallel', { ack, items })]])
  await f.service.execute('a', req)
  return req
}
async function start(items: Job[] = independent, text?: string) {
  const f = fixture()
  f.state.plan = 'ultra'
  const source = vi.fn(async () => ({ data: '灯塔', version: '1', readTools: ['chapter_read'] }))
  Object.assign(f.studio, { parallelSource: source })
  await f.adopt()
  const req = await schedule(f, items, text)
  const group = () => f.store.locked('a', async tx => tx.account.work?.[0])
  expect((await group())?.items).toHaveLength(items.length)
  const change = async (operation: string, text: string) => {
    const work = (await group())!
    queueTools(f, [[discover('ink_work')], [nativeCall('ink_work', { operation, id: work.id, generation: work.generation })]], '好的。')
    await f.say(text)
  }
  return { ...f, source, group, change, req }
}
const final = JSON.stringify({ decision: 'deliver', text: '南港和雾山是同一个故事的两端。' })
describe('小墨内部任务隔离', () => {
  it('跨实例并行领取，前台仍可聊天，结果只由主小墨汇总一次', async () => {
    const f = await start()
    const gate = Promise.withResolvers<void>()
    const before = f.post.mock.calls.length
    f.post.mockImplementationOnce(async () => { await gate.promise; return receipt('前半条资料') })
    f.post.mockImplementationOnce(async () => { await gate.promise; return receipt('后半条资料') })
    const busy = f.boot().due()
    await vi.waitFor(() => expect(f.post.mock.calls.length).toBe(before + 2))
    const drafts = f.model.prepare.mock.calls.slice(-2).map(([draft]) => JSON.stringify(draft.messages))
    expect(drafts[0]).toContain(first)
    expect(drafts[0]).not.toContain(second)
    expect(drafts[1]).not.toContain('灯塔')
    expect(drafts[1]).toContain(second)
    await f.boot().due()
    expect(f.post.mock.calls.length).toBe(before + 2)
    expect((await f.view()).working).toBe('checking')
    f.post.mockResolvedValueOnce(receipt('下午好。'))
    expect((await f.say('你好')).text).toContain('下午好')
    gate.resolve()
    await busy
    f.post.mockResolvedValueOnce(receipt(final))
    await f.boot().due()
    await f.boot().due()
    const view = await f.view()
    expect(view.working).toBeUndefined()
    expect(view.turns.filter(t => t.reply.text.includes('故事的两端'))).toHaveLength(1)
    expect(JSON.stringify(view)).not.toContain('前半条资料')
    expect(await f.group()).toBeUndefined()
  })
  it('前置未完成不领取，资料变更不交付旧意见', async () => {
    const f = await start([independent[0], { prompt: second, after: [1] }])
    f.post.mockResolvedValueOnce(receipt('第一项完成'))
    await f.boot().due()
    expect((await f.group())?.items.map(t => t.result)).toEqual(['第一项完成', undefined])
    f.source.mockResolvedValue({ data: '作者改写', version: '2', readTools: ['chapter_read'] })
    await f.boot().due()
    expect((await f.group())?.state).toBe('blocked')
  })
  it('取消后迟到结果只结算，不送回对话', async () => {
    const f = await start()
    const gate = Promise.withResolvers<void>()
    f.post.mockImplementationOnce(async () => { await gate.promise; return receipt('内部迟到结果') })
    const pending = f.boot().due()
    await vi.waitFor(async () => expect((await f.group())?.items[0].request).toBeTruthy())
    await f.change('cancel', '取消刚才的两项分析。')
    gate.resolve()
    await pending
    expect(await f.group()).toBeUndefined()
    expect(JSON.stringify(await f.view())).not.toContain('内部迟到结果')
  })

  it('两个进程按账户领取，取消仍在途的调用不释放并发名额', async () => {
    const f = await start([...independent, { prompt: '核对年份' }, { prompt: '核对季节' }])
    const gate = Promise.withResolvers<void>()
    for (let i = 0; i < 3; i++) f.post.mockImplementationOnce(async () => { await gate.promise; return receipt() })
    const busy = Promise.all([f.boot().due(), f.boot().due()])
    try {
      await vi.waitFor(() => expect(reservations(f.store.read().account).filter(r => r.hold.phase === 'dispatched')).toHaveLength(3))
      await f.change('cancel', '取消这次核查。')
      await schedule(f, independent, '重新分析人物和历史。')
      const count = f.post.mock.calls.length
      await f.boot().due()
      expect(f.post).toHaveBeenCalledTimes(count)
    } finally {
      gate.resolve()
      await busy
    }
    f.state.now += 16000
    await f.boot().due()
    expect((await f.group())?.items.every(i => i.result)).toBe(true)
    expect(reservations(f.store.read().account)).toHaveLength(0)
  })

  it('暂停不提交迟到审查，恢复后只重审，重复原消息和结算不再投递', async () => {
    const f = await start()
    await f.boot().due()
    const gate = Promise.withResolvers<void>()
    const stale = receipt(JSON.stringify({ decision: 'deliver', text: '旧审查意见' }))
    f.post.mockImplementationOnce(async () => { await gate.promise; return stale })
    const busy = f.boot().due()
    await vi.waitFor(() => expect(f.store.read().account.work?.[0].review).toBeTruthy())
    await f.change('pause', '暂停这次核对。')
    gate.resolve()
    await busy
    expect((await f.group())?.state).toBe('paused')
    expect((await f.view()).working).toBeUndefined()
    expect(JSON.stringify(await f.view())).not.toContain('旧审查意见')
    await f.change('resume', '请继续。')
    const fresh = receipt(final)
    f.post.mockResolvedValueOnce(fresh)
    const count = f.post.mock.calls.length
    await f.boot().due()
    const debit = f.store.read().charges.find(c => c.receipt === fresh.receipt)!
    await f.boot().reconcileModel('a', debit.request, fresh)
    await f.boot().execute('a', f.req)
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(count + 1)
    expect(f.store.read().charges.filter(c => c.request === debit.request)).toHaveLength(1)
    expect((await f.view()).turns.filter(t => t.reply.text.includes('故事的两端'))).toHaveLength(1)
  })

  it('作者回答前不推断、不轮询，等待不消耗执行期限，回答回到原请求', async () => {
    const f = await start()
    await f.boot().due()
    const prior = (await f.group())!.generation
    f.post.mockResolvedValueOnce(receipt(JSON.stringify({ decision: 'ask', text: '保留原年代吗？' })))
    await f.boot().due()
    expect((await f.group())?.state).toBe('waiting')
    expect((await f.view()).working).toBeUndefined()
    const id = (await f.group())!.id
    queueTools(f, [[discover('ink_work')], [nativeCall('ink_work', { operation: 'answer', id, generation: prior })]], '等你回答。')
    await f.say('旧版本答复')
    expect((await f.group())?.state).toBe('waiting')
    await f.change('resume', '继续。')
    const count = f.post.mock.calls.length
    f.state.now += 3700000
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(count)
    expect((await f.group())?.state).toBe('waiting')
    await f.change('answer', '保留原年代。')
    f.post.mockResolvedValueOnce(receipt(final))
    await f.boot().due()
    const review = JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content)
    expect(review.clarification).toContain('保留原年代吗？')
    expect(review.clarification).toContain('保留原年代。')
    expect(review.clarification).not.toContain('旧版本答复')
    expect(await f.group()).toBeUndefined()
    expect((await f.view()).turns.filter(t => t.reply.text.includes('故事的两端'))).toHaveLength(1)
  })

  it.each(['plan', 'model', 'rate', 'routeRevision', 'quota', 'restricted'] as const)('领取前复查 %s，变更后不消费', async kind => {
    const f = await start()
    if (kind === 'plan') f.state.plan = 'plus'
    if (kind === 'model') f.state.tariff!.model = 'other'
    if (kind === 'rate') f.state.tariff!.input++
    if (kind === 'routeRevision') f.state.tariff!.routeRevision = 'pinned:2'
    if (kind === 'restricted') f.studio.assertBackgroundAllowed.mockRejectedValue(Error('restricted'))
    if (kind === 'quota') await f.store.control('a', async tx => {
      tx.account.budget.paid = [{ value: paidCaps.ultra - 1, until: f.state.now + 60000 }]
    })
    const before = f.post.mock.calls.length
    await f.boot().due()
    expect((await f.group())?.state).toBe('blocked')
    expect(f.post).toHaveBeenCalledTimes(before)
    expect(reservations(f.store.read().account)).toHaveLength(0)
  })

  it('并发期间作者改稿，旧来源及同组迟到结果不能恢复任务', async () => {
    const f = await start()
    const firstGate = Promise.withResolvers<void>()
    const lastGate = Promise.withResolvers<void>()
    const count = f.post.mock.calls.length
    f.post.mockImplementationOnce(async () => { await firstGate.promise; return receipt('旧稿意见') })
    f.post.mockImplementationOnce(async () => { await lastGate.promise; return receipt('迟到意见') })
    const busy = f.boot().due()
    await vi.waitFor(() => expect(f.post).toHaveBeenCalledTimes(count + 2))
    f.source.mockResolvedValue({ data: '改后正文', version: '2', readTools: ['chapter_read'] })
    firstGate.resolve()
    await vi.waitFor(async () => expect((await f.group())?.state).toBe('blocked'))
    lastGate.resolve()
    await busy
    await f.boot().due()
    expect((await f.group())?.state).toBe('blocked')
    expect((await f.group())?.items[0].result).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(count + 2)
    expect(JSON.stringify(await f.view())).not.toContain('旧稿意见')
  })

  it('账本写入中断，重启从已知回执结算并复用结果，只提交一次', async () => {
    const f = await start()
    await f.boot().due()
    const answer = receipt(final)
    const count = f.post.mock.calls.length
    f.store.failures = 1
    f.post.mockResolvedValueOnce(answer)
    await f.boot().due()
    expect(reservations(f.store.read().account)[0].slot.proof?.receipt).toBe(answer.receipt)
    await Promise.all([f.boot().review('a'), f.boot().review('a')])
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(count + 1)
    expect(f.store.read().charges.filter(c => c.receipt === answer.receipt)).toHaveLength(1)
    expect((await f.view()).turns.filter(t => t.reply.text.includes('故事的两端'))).toHaveLength(1)
  })

  it('调用超时后保留原预留，重启只查账，只有用量的回执不得推断完成或重发', async () => {
    const f = await start([independent[0], { prompt: second, after: [1] }])
    const gateway = '1'.repeat(23) + 'x'.repeat(16)
    f.post.mockImplementationOnce(async link => { await link?.(gateway); throw Error('missing response') })
    const count = f.post.mock.calls.length
    await f.boot().due()
    const held = reservations(f.store.read().account)[0].hold
    expect(held.phase).toBe('unresolved')
    expect(held.ceiling).toBeGreaterThan(0)
    expect((await f.group())?.state).toBe('blocked')
    await f.boot().due()
    f.state.now += 260000
    f.model.recover.mockResolvedValue({ kind: 'usage', id: gateway, quota: 91, usage: receipt().usage })
    await Promise.all([f.boot().review('a'), f.boot().review('a')])
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(count + 1)
    expect(f.model.recover).toHaveBeenCalledTimes(1)
    expect(f.store.read().charges.filter(c => c.request === held.request)).toHaveLength(1)
    expect((await f.group())?.state).toBe('paused')
    expect((await f.group())?.items.every(t => !t.result)).toBe(true)
    expect((await f.group())?.items[0].failed).toBe(true)
    await f.change('resume', '继续，说明缺失的部分。')
    const before = f.post.mock.calls.length
    f.post.mockResolvedValueOnce(receipt(JSON.stringify({ decision: 'deliver', text: '人物和历史均未核实。' })))
    await f.boot().due()
    const review = f.model.prepare.mock.calls.at(-1)![0]
    expect(review.messages[0].content).toContain('主小墨')
    expect(JSON.parse(review.messages.at(-1)!.content).inputs).toMatchObject([{ failed: true }, { failed: true }])
    expect(f.post).toHaveBeenCalledTimes(before + 1)
    expect(await f.group()).toBeUndefined()
  })

  it('明确拒绝仅重试失败项，独立成功不重放，后续拿到真实重试产物', async () => {
    const f = await start([...independent, { prompt: '时间线', after: [1] }])
    f.post.mockRejectedValueOnce(new ProviderRefusal(429)).mockResolvedValueOnce(receipt('历史已核'))
    await f.boot().due()
    expect((await f.group())?.items.map(i => i.retries)).toEqual([1, 0, 0])
    const before = f.post.mock.calls.length
    f.post.mockResolvedValueOnce(receipt('人物补录'))
    await f.boot().due()
    expect((await f.group())?.items.map(i => i.result)).toEqual(['人物补录', '历史已核', undefined])
    f.post.mockResolvedValueOnce(receipt('时间线已核'))
    await f.boot().due()
    const input = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    expect(input).toContain('人物补录')
    expect(input).not.toContain('历史已核')
    expect(f.post).toHaveBeenCalledTimes(before + 2)
  })

  it('只返工不合格项及其下游，独立产物不重做', async () => {
    const f = await start([...independent, { prompt: '下游核对', after: [1] }, { prompt: '终检', after: [3] }])
    f.post.mockResolvedValueOnce(receipt('旧版人物')).mockResolvedValueOnce(receipt('独立历史'))
    await f.boot().due()
    f.post.mockResolvedValueOnce(receipt('下游旧稿'))
    await f.boot().due()
    f.post.mockResolvedValueOnce(receipt('终检旧稿'))
    await f.boot().due()
    f.post.mockResolvedValueOnce(receipt(JSON.stringify({ decision: 'revise', item: 1, text: '核对年代' })))
    await f.boot().due()
    expect((await f.group())?.items.map(t => t.result)).toEqual([undefined, '独立历史', undefined, undefined])
    const before = f.post.mock.calls.length
    for (const answer of ['人物修订', '下游修订', '终检修订', final]) {
      f.post.mockResolvedValueOnce(receipt(answer))
      await f.boot().due()
    }
    const drafts = f.model.prepare.mock.calls.slice(-4).map(([d]) => d.messages.at(-1)!.content)
    expect(drafts[0]).toContain('核对年代')
    expect(drafts[1]).toContain('人物修订')
    expect(drafts[1]).not.toContain('独立历史')
    expect(drafts[2]).toContain('下游修订')
    expect(drafts[3]).toContain('独立历史')
    expect(drafts.join('')).not.toContain('旧稿')
    expect(f.post).toHaveBeenCalledTimes(before + 4)
    expect(await f.group()).toBeUndefined()
  })

  it.each(['不并行', '请你独自执行', '不要调用小墨子代理', '预算不超过0.2元', '别额外扣费'])('明确限制「%s」时拒绝并行提议', async restriction => {
    const f = fixture()
    f.state.plan = 'ultra'
    Object.assign(f.studio, { parallelSource: vi.fn() })
    await f.adopt()
    await schedule(f, [{ prompt: first }, { prompt: second }], '分析人物和历史，' + restriction + '。')
    expect(f.store.read().account.work?.length ?? 0).toBe(0)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('拒绝写作助手及正文引用不扩大限制', async () => {
    const f = await start(independent, '不要委派写作助手。核对人物与历史，台词里有“不并行”和“预算不超过1元”。')
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('免费体验不得启动后台推理', async () => {
    const f = fixture()
    f.state.plan = 'free'
    Object.assign(f.studio, { parallelSource: vi.fn() })
    await f.adopt()
    await schedule(f, [{ prompt: first }, { prompt: second }])
    expect(f.store.read().account.work?.length ?? 0).toBe(0)
    const before = f.post.mock.calls.length
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(before)
  })

  it('作者补充仅使已发出的旧版主审失效，保留独立阅读且新限制阻止继续', async () => {
    const f = await start()
    await f.boot().due()
    const gate = Promise.withResolvers<void>()
    const before = f.post.mock.calls.length
    f.post.mockImplementationOnce(async () => {
      await gate.promise
      return receipt(JSON.stringify({ decision: 'deliver', text: '旧版主审' }))
    })
    const busy = f.boot().due()
    await vi.waitFor(() => expect(f.post).toHaveBeenCalledTimes(before + 1))
    await f.change('amend', '补充，别透露凶手。')
    gate.resolve()
    await busy
    expect((await f.group())?.items.every(t => !!t.result)).toBe(true)
    expect(JSON.stringify(await f.view())).not.toContain('旧版主审')
    await f.change('amend', '不要并行处理。')
    expect((await f.group())?.state).toBe('paused')
    const calls = f.post.mock.calls.length
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(calls)
  })

  it('已确认托管目标不得争用，同轮任务不接受自依赖', async () => {
    const f = await start()
    await f.store.control('a', async tx => {
      tx.account.missions = [{ ...address, epoch: 0, goalId: 'other', next: f.state.now + 60000 }]
    })
    const before = f.post.mock.calls.length
    await f.boot().due()
    expect(f.post).toHaveBeenCalledTimes(before)
    expect((await f.group())?.state).toBe('blocked')
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.store.control('a', async tx => { delete tx.account.missions })
    await schedule(f, [{ prompt: first, after: [1] }, { prompt: second }], '另核对其他两项。')
    expect(f.store.read().account.work).toHaveLength(1)
  })

  it('长任务不停，另一部作品的短任务先复核交付，回复与费用按原请求隔离', async () => {
    const f = await start()
    const a = (await f.group())!
    const gate = Promise.withResolvers<void>()
    const before = f.post.mock.calls.length
    for (const text of ['南港候选', '雾山候选']) {
      f.post.mockImplementationOnce(async () => { await gate.promise; return receipt(text) })
    }
    const busy = f.boot().due()
    try {
      await vi.waitFor(() => expect(f.post).toHaveBeenCalledTimes(before + 2))
      const ids = (await f.group())!.items.map(t => t.request)
      f.studio.hasBook.mockImplementation(async (owner, id) => owner === 'a' && ['book', 'river'].includes(id))
      f.studio.readable.mockResolvedValue({ books: new Set(['book', 'river']),
        sessions: new Map([['thread', 'book']]), chapters: new Map() })
      Object.assign(f.studio, { parallelSource: async (_owner: string, target: { novelId: string }) => target.novelId === 'river'
        ? { data: '河谷钟声', version: '2', readTools: ['chapter_read'] } : f.source() })
      const b = command({ kind: 'chat', text: '另看河谷第一章，核对钟声。', novelId: 'river' })
      queueTools(f, [[discover('ink_parallel')], [nativeCall('ink_parallel',
        { ack: '我看看钟声。', items: [{ prompt: '核对钟声', source: { chapterOrder: 1 } }] })]])
      await f.boot().execute('a', b)
      const groupB = f.store.read().account.work?.find(w => w.parent === b.id)
      expect(groupB?.novelId).toBe('river')
      const bDraft = receipt('河谷候选')
      const bFinal = receipt(JSON.stringify({ decision: 'deliver', text: '河谷在傍晚响钟。' }))
      f.post.mockResolvedValueOnce(bDraft).mockResolvedValueOnce(bFinal)
      await f.boot().due()
      await f.boot().due()
      const inputs = f.model.prepare.mock.calls.slice(-2).map(([d]) => d.messages.at(-1)!.content)
      expect(inputs.every(input => input.includes('河谷钟声') && !/南港|雾山|灯塔/u.test(input))).toBe(true)
      expect((await f.view()).turns.find(t => t.reply.text.includes('河谷在傍晚'))?.resultOf).toBe(b.id)
      const row = f.store.read()
      for (const { receipt } of [bDraft, bFinal]) {
        const charge = row.charges.find(c => c.receipt === receipt)!
        expect(row.entries.get(charge.request)?.parallel?.group).toBe(groupB!.id)
      }
      expect(row.account.work?.map(w => w.id)).toEqual([a.id])
      await f.change('amend', '南港只看人物动机。')
      expect((await f.group())!.items.map(t => t.request)).toEqual(ids)
      expect(f.studio.send).not.toHaveBeenCalled()
    } finally {
      gate.resolve()
      await busy
    }
    f.post.mockResolvedValueOnce(receipt(final))
    await f.boot().due()
    const last = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    expect(last).toContain('南港只看人物动机。')
    expect(last).not.toContain('河谷')
    expect((await f.view()).turns.find(t => t.reply.text.includes('故事的两端'))?.resultOf).toBe(f.req.id)
    expect(await f.group()).toBeUndefined()
  })
})
