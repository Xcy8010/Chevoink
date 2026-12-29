import { memoryReview, eraseItem } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { allowance } from '../../api/lib/ink-assistant/allowance.js'
import { minimumChat, providerRejection } from '../../api/lib/ink-assistant/model.js'

const reject = (status: number) => providerRejection(status, false, { error: { type: 'rate_limit', message: 'busy' } })
const chat = () => command({ kind: 'chat', text: '读一下新的一段' })

describe('private assistant dispatch and recovery', () => {
  it.each([{}, 'gateway', { output: [] }, { content: null }, { choices: [] }, { usage: { total_tokens: 1 } },
    { error: 'failure', receipt: 1 }, { usage: { prompt_tokens: 0 } }, { error: {} }, { response: { text: 'hello' } }])(
    'requires a complete, uncontaminated refusal', payload => {
      const envelope = { error: { message: 'busy' }, ...(typeof payload === 'object' ? payload : {}) }
      const body = typeof payload !== 'object' || !Object.keys(payload).length ? payload : envelope
      expect(providerRejection(429, false, body)).toBeNull()
    })
  it('does not turn an ambiguous status into a rejection', () => {
    expect(providerRejection(401, true, { error: 'rejected' })).toBeNull()
    expect(reject(504)).toBeNull()
    expect(reject(200)).toBeNull()
    expect(reject(401)).toBeTruthy()
  })
  it('releases only explicit no-usage rejections and keeps the original request idempotent', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockRejectedValueOnce(reject(401))
    const cmd = chat()
    await f.service.execute('a', cmd)
    await f.boot().execute('a', cmd)
    expect(f.store.read().account.budget.hold).toBeUndefined()
    expect(f.store.read().charges).toHaveLength(0)
    expect(f.post).toHaveBeenCalledOnce()
    await f.say('后来的另一件事')
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('only retries a confirmed temporary refusal, once, and settles a single receipt', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockRejectedValueOnce(reject(429))
    const cmd = chat()
    expect((await f.service.execute('a', cmd)).text).toContain('盐痕')
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(1)
    expect(f.store.read().charges[0].request).toBe(cmd.id)
  })
  it('does not repeat the provider after timeout or after an inconclusive retry', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockRejectedValueOnce(reject(429)).mockRejectedValueOnce(Error('lost'))
    const cmd = chat()
    await f.service.execute('a', cmd)
    f.state.now += 365000
    await f.boot().review('a')
    await f.boot().execute('a', cmd)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().account.budget.hold?.request).toBe(cmd.id)
    await f.boot().reconcileModel('a', cmd.id, receipt('晚到的回音'))
    expect(f.store.read().charges).toHaveLength(1)
    expect((await f.view()).turns.at(-1)?.reply.text).toBe('晚到的回音')
  })
  it('lets the next message reach the model after an unlinked loss without replaying or narrating the loss', async () => {
    const f = fixture()
    await f.adopt()
    f.state.plan = 'free'
    const name = command({ kind: 'remember', label: '称呼', value: '青杏', scope: { kind: 'personal' }, version: 1 })
    const introduction = receipt('青杏，春天的味道。')
    f.post.mockResolvedValueOnce(introduction).mockRejectedValueOnce(Error('connection lost'))
    expect((await f.service.execute('a', name)).text).toBe(introduction.answer)
    expect((await f.boot().execute('a', name)).text).toBe(introduction.answer)
    const old = command({ kind: 'chat', text: '你会啥' })
    expect((await f.service.execute('a', old)).delivery).toBe('unanswered')
    const { inbox, turns } = await f.view()
    expect(inbox.received).toBe(3)
    expect(turns.at(-1)?.reply).toEqual({ text: '', delivery: 'unanswered' })
    const ceiling = f.store.read().account.budget.hold!.ceiling
    const next = receipt('我想用一枚邮戳开场。')
    f.post.mockResolvedValueOnce(next)
    expect((await f.say('给我个开场')).text).toBe(next.answer)
    const history = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
    expect(history).toContain('青杏')
    expect(history).not.toMatch(/你会啥|核对原来|未收到回复|未发送/u)
    const { budget } = f.store.read().account
    expect(budget.hold).toBeUndefined()
    expect(budget.unresolved?.[0].request).toBe(old.id)
    expect(allowance(budget, 'free', f.policy, f.state.now).free).toBe(f.policy.trial - ceiling - 1400)
    expect((await f.boot().execute('a', old)).delivery).toBe('unanswered')
    await f.service.status('a', old.id)
    expect(f.post).toHaveBeenCalledTimes(3)
    expect(f.store.read().charges).toHaveLength(2)
  })
  it('does not restore a forgotten preference when the original acknowledgement could not fit', async () => {
    const f = fixture()
    await f.adopt()
    f.state.plan = 'free'
    f.policy.trial = minimumChat - 1
    await f.say('叫我阿夏')
    expect(f.post).not.toHaveBeenCalled()
    expect(f.store.read().account.notes).toHaveLength(0)
    const first = command({ kind: 'chat', text: '叫我阿夏' })
    f.policy.trial = 5_000_000
    f.identity({ user_address: '阿夏' })
    queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })]])
    f.post.mockRejectedValueOnce(reject(403))
    const saved = await f.service.execute('a', first)
    expect(f.store.read().account.notes[0].value).toBe('阿夏')
    expect(saved).toMatchObject({ delivery: 'not-sent', memoryChanged: true })
    const id = f.store.read().account.notes[0].id
    memoryReview(f, eraseItem('author_private', '称呼'))
    queueTools(f, [[discover('assistant_memory_forget')], [nativeCall('assistant_memory_forget', { id })]])
    await f.say('忘掉我的称呼')
    expect(f.store.read().account.notes).toHaveLength(0)
    f.state.plan = 'plus'
    expect(await f.boot().execute('a', first)).toEqual(saved)
    expect(f.store.read().account.notes).toHaveLength(0)
    expect(f.post).toHaveBeenCalledTimes(5)
  })
  it.each([
    '记住：称呼：阿夏，不要发给模型', '以后回复简短，这句话不要发给模型', '这句话不要发给模型，灯塔下藏着红伞。', '下面这段只在本地保存：山雀。',
    '核对第一章原文‘灯塔下藏着红伞’，别把原文发给模型。',
    '检查第一章\n灯塔下藏着红伞，不要将正文发给模型。',
    '请读第3章灯塔下藏着红伞，别把章节交给AI。',
    '帮我看“藏着红伞”这部作品，别把内容发给模型。',
  ])(
    'does not forward a private preference now or on a future turn (%s)', async text => {
      const f = fixture()
      await f.adopt()
      expect((await f.say(text)).delivery).toBe('not-sent')
      expect(f.store.read().account.notes).toEqual([])
      expect(f.post).not.toHaveBeenCalled()
      await f.say('今天过得怎么样？')
      const requests = JSON.stringify(f.model.prepare.mock.calls)
      expect(requests).not.toContain(text)
      expect(requests).not.toContain('藏着红伞')
    })
  it('keeps two older receipts separate from each other and an in-flight reply', async () => {
    const f = fixture()
    await f.adopt()
    const a = chat(), b = chat(), current = chat()
    f.post.mockRejectedValueOnce(Error('lost A')).mockRejectedValueOnce(Error('lost B'))
    await f.service.execute('a', a)
    await f.service.execute('a', b)
    const answer = receipt('当前的答复')
    const lateA = receipt('迟到的第一条'), lateB = receipt('迟到的第二条')
    const observed: string[] = []
    f.post.mockImplementationOnce(async () => {
      await f.boot().reconcileModel('a', b.id, lateB)
      observed.push(f.store.read().account.budget.hold!.request)
      await Promise.all([f.service.reconcileModel('a', a.id, lateA), f.boot().reconcileModel('a', a.id, lateA)])
      observed.push(f.store.read().account.budget.hold!.request)
      return answer
    })
    expect((await f.service.execute('a', current)).text).toBe(answer.answer)
    expect(observed).toEqual([current.id, current.id])
    const state = f.store.read()
    expect(state.account.budget.hold).toBeUndefined()
    expect(state.account.budget.unresolved).toBeUndefined()
    expect(state.charges.map(item => item.request)).toEqual([b.id, a.id, current.id])
    expect(f.post).toHaveBeenCalledTimes(3)
    const { turns, inbox } = await f.view()
    for (const [id, expected] of [[a.id, lateA.answer], [b.id, lateB.answer], [current.id, answer.answer]]) {
      expect(turns.filter(t => t.reply.text === expected && (t.resultOf ?? t.id) === id)).toHaveLength(1)
    }
    expect(inbox.received).toBe(5)
  })
  it('closes a stale reservation before dispatch and fences the late sender', async () => {
    const f = fixture()
    await f.adopt()
    f.model.prepare.mockImplementationOnce(async () => {
      f.state.now += 170000
      await f.boot().review('a')
      return f.post
    })
    await f.service.execute('a', chat())
    expect(f.post).not.toHaveBeenCalled()
    expect(f.store.read().account.budget.hold).toBeUndefined()
    expect((await f.view()).turns.at(-1)?.pending).not.toBe(true)
  })
  it('recovers a committed receipt after failure of the charges ledger, without traffic', async () => {
    const f = fixture()
    await f.adopt()
    f.store.failures = 1
    await f.service.execute('a', chat())
    f.state.now += 135000
    await Promise.all([f.boot().review('a'), f.boot().review('a')])
    expect(f.store.read().charges).toHaveLength(1)
    expect(f.post).toHaveBeenCalledOnce()
  })
})
