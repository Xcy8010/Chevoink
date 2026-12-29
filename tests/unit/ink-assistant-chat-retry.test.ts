import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { inkRetry } from '../../shared/contracts/ink-assistant.js'
import { command, fixture, receipt, tariff } from './ink-assistant.fixture.js'

const chat = () => command({ kind: 'chat', text: 'hi', surface: 'web' })
const failure = (request: string, attempt = request) => ({ request, epoch: 0, attempt })
const gateway = '1'.repeat(23) + 'x'.repeat(16)

describe('retrying only the failed private assistant message', () => {
  it('resends after a paid lookup without replaying the first call or replacing the last question', async () => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text: '我在写的故事是不是有一个跟信件有关的？' })
    const data = { facts: { 作品: ['雾港来信'] }, novelId: 'book', dependencies: [{ book: true as const, novelId: 'book' }] }
    f.studio.library.mockResolvedValue(data)
    const search = { id: 'first', type: 'function' as const,
      function: { name: 'ink_find', arguments: JSON.stringify({ area: 'books', keyword: '信' }) } }
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [search] }).mockRejectedValueOnce(new ProviderRefusal(403))
    await f.service.execute('a', request)
    expect(f.store.read().charges).toHaveLength(1)
    const failed = await f.boot().status('a', request.id, 0)
    expect(failed.retryAttempt).toBeTruthy()
    expect(failed.retryAttempt).not.toBe(request.id)
    const previous = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(previous.at(-1)?.role).toBe('tool')
    expect(JSON.stringify(f.store.read().entries.get(request.id)?.chatRetry)).not.toContain('雾港来信')
    await f.say('周日去散步')
    const before = await f.view()
    const input = failure(request.id, failed.retryAttempt)
    f.studio.library.mockResolvedValueOnce({ ...data, facts: { 作品: ['已经改名'] } })
    expect((await f.service.retry('a', input)).failure).toBe('stale')
    expect((await f.view()).turns).toEqual(before.turns)
    expect(f.post).toHaveBeenCalledTimes(3)
    const firstResponseMs = f.store.read().entries.get(request.id)?.trace?.firstResponseMs
    expect(firstResponseMs).toBe(0)
    f.state.now += 2500
    f.post.mockResolvedValueOnce(receipt('找到了，叫《雾港来信》。'))
    const reply = await f.boot().retry('a', input)
    expect(reply.text).toContain('雾港来信')
    const retried = f.model.prepare.mock.calls.at(-1)![0].messages
    const beforeFacts = JSON.parse(previous[1].content.slice('参考资料\n'.length))
    const afterFacts = JSON.parse(retried[1].content.slice('参考资料\n'.length))
    expect(afterFacts.墨域资料.当前时间).toBe(new Date(f.state.now).toISOString())
    expect(afterFacts.墨域资料.原请求时间).toBe(beforeFacts.墨域资料.当前时间)
    // Only the execution clock advances; the exact original history, model
    // tool pair and revalidated frozen business facts remain unchanged.
    delete afterFacts.墨域资料.原请求时间
    afterFacts.墨域资料.当前时间 = beforeFacts.墨域资料.当前时间
    expect(afterFacts).toEqual(beforeFacts)
    expect(retried.filter((_, i) => i !== 1)).toEqual(previous.filter((_, i) => i !== 1))
    expect(f.post).toHaveBeenCalledTimes(4)
    expect(f.store.read().charges).toHaveLength(3)
    expect(f.store.read().charges.filter(c => c.turnId === request.id)).toHaveLength(2)
    expect(f.store.read().entries.get(request.id)?.tools?.steps.map(s => s.name)).toEqual(['ink_find'])
    expect(f.studio.send).not.toHaveBeenCalled()
    const after = await f.view()
    expect(after.turns.slice(0, -1)).toEqual(before.turns.filter(item => item.id !== request.id))
    expect(after.turns.at(-1)).toMatchObject({ id: request.id, resentAt: new Date(f.state.now).toISOString() })
    expect(after.turns.at(-1)?.modelReadAt).toBe(new Date(f.state.now).toISOString())
    expect(f.store.read().entries.get(request.id)?.trace?.firstResponseMs).toBe(firstResponseMs)
    expect(after.turns.find(t => t.id === request.id)?.reply).toEqual(reply)
  })

  it.each(['name', 'text'] as const)('keeps private attachment %s out of retry inputs even when the model is unavailable', async key => {
    const f = fixture()
    await f.adopt()
    f.state.tariff = null
    const document = { name: '提纲.txt', text: '今天写什么', [key]: '验证码是 574239' }
    const request = command({ kind: 'chat', text: '帮我看看', document })
    const response = await f.service.execute('a', request)
    expect(response.text).toContain('隐私')
    expect(f.store.read().entries.has(request.id)).toBe(false)
    expect(f.model.prepare).not.toHaveBeenCalled()
  })

  it('never edits with no model and preserves one pending preview when final model commentary fails', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.account.mockResolvedValueOnce({ profileVersion: 'v1', facts: {} }).mockResolvedValueOnce({ changed: 'profile', facts: { 修改: '已修改' } })
    f.state.tariff = null
    const request = command({ kind: 'chat', text: '修改账号昵称为 Sol' })
    const result = await f.service.execute('a', request)
    expect(result).toMatchObject({ delivery: 'not-sent', failure: 'unavailable' })
    expect(f.studio.account).not.toHaveBeenCalled()
    f.state.tariff = tariff
    queueTools(f, [[discover('account_profile_update')], [nativeCall('account_profile_update', { nickname: 'Sol' })]])
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    const changed = await f.service.retry('a', failure(request.id))
    expect(changed.component).toMatchObject({ kind: 'action', detail: expect.stringContaining('Sol') })
    expect(changed.settingsChanged).toBeUndefined()
    expect(f.studio.account).toHaveBeenCalledOnce()
    expect((await f.service.retry('a', failure(request.id))).component).toEqual(changed.component)
    expect(f.post).toHaveBeenCalledTimes(3)
    const click = command({ kind: 'actionConfirm', offerId: request.id })
    const saved = await f.service.execute('a', click)
    expect(saved.settingsChanged).toBe('profile')
    expect(await f.boot().execute('a', click)).toEqual(saved)
    expect(f.studio.account).toHaveBeenCalledTimes(2)
    expect(f.studio.account.mock.calls[1][1]).toEqual({ settings: { profile: { nickname: 'Sol' }, expectedProfileVersion: 'v1' } })
    expect(f.post).toHaveBeenCalledTimes(3)
  })

  it('acknowledges a legacy committed profile receipt without replaying the edit', async () => {
    const f = fixture()
    await f.adopt()
    f.state.tariff = null
    const request = command({ kind: 'chat', text: '修改账号昵称为 Sol' })
    await f.service.execute('a', request)
    await f.store.locked('a', async tx => {
      const entry = (await tx.entry(request.id))!
      entry.chatRetry!.acknowledgeProfile = true
      entry.tools = { committed: true, steps: [{ name: 'account_profile_update', state: 'ok', at: f.state.now }] }
      entry.settingsChanged = 'profile'
      entry.turn.reply.settingsChanged = 'profile'
      entry.readTools = ['account_profile']
      await tx.save(entry)
    })
    f.state.tariff = tariff
    f.studio.accountAllowed.mockResolvedValueOnce(false)
    expect((await f.service.retry('a', failure(request.id))).failure).toBe('stale')
    expect(f.post).not.toHaveBeenCalled()
    const status = await f.boot().status('a', request.id, 0)
    expect(status.settingsChanged).toBe('profile')
    expect(status.retryAttempt).toBeTruthy()
    expect((await f.service.retry('a', failure(request.id, status.retryAttempt))).settingsChanged).toBe('profile')
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.model.prepare.mock.calls.at(-1)?.[0].tools).toBeUndefined()
    expect(f.post).toHaveBeenCalledOnce()
  })

  it('rotates the failed attempt and accepts one click across tabs and service restarts', async () => {
    const f = fixture()
    await f.adopt()
    const first = chat()
    f.model.prepare.mockResolvedValueOnce(null)
    await f.service.execute('a', first)
    const status = await f.boot().status('a', first.id, 0)
    expect(status).toMatchObject({ delivery: 'not-sent', retryAttempt: first.id })
    const before = await f.view()
    const row = before.turns.at(-1)!
    expect(row.reply).toEqual(status)
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    const click = failure(first.id)
    await Promise.all([f.service.retry('a', click), f.boot().retry('a', click)])
    expect(f.post).toHaveBeenCalledOnce()
    const updated = await f.service.status('a', first.id, 0)
    expect(updated).toMatchObject({ delivery: 'not-sent', failure: 'refused', retryAttempt: expect.any(String) })
    expect(updated.retryAttempt).not.toBe(first.id)
    expect(await f.service.retry('a', click)).toEqual(updated)
    expect((await f.service.retry('a', { epoch: 0, request: first.id }))).toEqual(updated)
    expect(f.post).toHaveBeenCalledOnce()
    f.post.mockResolvedValueOnce(receipt('今天想聊点什么？'))
    const next = failure(first.id, updated.retryAttempt!)
    f.state.now += 100
    await Promise.all([f.boot().retry('a', next), f.service.retry('a', next)])
    const after = await f.view()
    expect(after.turns).toHaveLength(before.turns.length)
    expect(after.turns.at(-1)).toMatchObject({ id: first.id, message: 'hi', at: row.at, resentAt: new Date(f.state.now).toISOString(), reply: { text: '今天想聊点什么？' } })
    expect((await f.boot().retry('a', next))).toEqual(after.turns.at(-1)?.reply)
    expect(await f.service.execute('a', first)).toEqual(after.turns.at(-1)?.reply)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(1)
    expect(f.store.read().charges[0].request).not.toBe(first.id)
    expect(f.store.read().entries.get(first.id)?.chatRetry).toBeUndefined()
    expect(after.inbox.received).toBe(before.inbox.received + 1)
  })

  it('keeps the original quote, document, surface and previous turns, not the later question', async () => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text: '那封信是谁寄来的？' })
    await f.service.execute('a', first)
    const document = { name: '提纲.txt', text: '鸟群飞过风力发电机。' }
    const second = command({ kind: 'chat', text: '帮我看看这段文字', document,
      replyTo: { turnId: first.id, side: 'ink' }, surface: 'windows' })
    f.model.prepare.mockResolvedValueOnce(null)
    await f.service.execute('a', second)
    const prompt = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(JSON.stringify(prompt)).toContain(document.text)
    await f.say('下一条讲的是柑橘和西瓜')
    const before = await f.view()
    expect(JSON.stringify(before)).not.toContain(document.text)
    const result = await f.boot().retry('a', failure(second.id))
    expect(result.text).toContain('盐痕')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(prompt)
    const after = await f.view()
    expect(after.turns.slice(0, -1)).toEqual(before.turns.filter(t => t.id !== second.id))
    expect(after.turns.at(-2)).toEqual(before.turns.at(-1))
    expect(after.turns.at(-1)).toMatchObject({ id: second.id, at: before.turns.at(-2)!.at, replyTo: { turnId: first.id, side: 'ink' } })
    expect(after.turns.find(t => t.id === second.id)?.reply).toEqual(result)
    expect(JSON.stringify(f.store.read().entries.get(second.id))).not.toContain(document.text)
  })

  it('distinguishes a missing command from a hidden, previously issued or reset command', async () => {
    const f = fixture()
    await f.adopt()
    const id = randomUUID()
    expect(await f.service.status('a', id, 0)).toEqual({ text: '', absent: true })
    expect((await f.service.status('a', id, 1)).absent).toBeUndefined()
    expect((await f.service.status('a', id)).absent).toBeUndefined()
    await f.store.locked('a', tx => tx.issue(id))
    expect((await f.service.status('a', id, 0)).absent).toBeUndefined()
    expect(inkRetry.safeParse({ ...failure(id), text: '代我执行新任务' }).success).toBe(false)
    expect((await f.service.retry('a', failure(id))).failure).toBe('stale')
    expect(f.post).not.toHaveBeenCalled()
  })

  it('preserves the old hold while a new greeting succeeds and reconciles a late response once', async () => {
    const f = fixture()
    await f.adopt()
    const lost = chat()
    f.post.mockRejectedValueOnce(Error('upstream timeout'))
    await f.service.execute('a', lost)
    const hold = f.store.read().account.budget.hold
    await f.boot().retry('a', failure(lost.id))
    f.state.now += 130_000
    expect((await f.service.status('a', lost.id, 0)).delivery).toBe('unanswered')
    expect((await f.say('你会啥')).text).toContain('盐痕')
    expect(f.store.read().account.budget.unresolved).toContainEqual(hold)
    await f.service.retry('a', failure(lost.id))
    const original = receipt('原问题的回复。')
    await f.boot().reconcileModel('a', lost.id, original)
    await f.service.reconcileModel('a', lost.id, original)
    expect((await f.service.retry('a', failure(lost.id))).text).toBe(original.answer)
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it.each(['refunded', 'usage'] as const)('checks the original receipt before deciding on %s', async kind => {
    const f = fixture()
    await f.adopt()
    const lost = chat()
    f.post.mockImplementationOnce(async link => { await link!(gateway); throw Error('lost body') })
    await f.service.execute('a', lost)
    f.state.now += 130_000
    f.model.recover.mockResolvedValueOnce({ id: gateway, quota: 91, kind, usage: receipt().usage })
    const status = await f.boot().status('a', lost.id, 0)
    expect(f.model.recover).toHaveBeenCalledOnce()
    expect(status.retryAttempt).toBe(kind === 'refunded' ? lost.id : undefined)
    expect(f.post).toHaveBeenCalledOnce()
    await f.service.retry('a', failure(lost.id))
    await f.boot().retry('a', failure(lost.id))
    expect(f.post).toHaveBeenCalledTimes(kind === 'refunded' ? 2 : 1)
    expect(f.store.read().charges.filter(r => r.price > 0)).toHaveLength(1)
  })

  it('rechecks the exact owner, epoch, membership and book access before spending', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'chat', text: '帮我读一下第一章', novelId: 'book' })
    f.state.tariff = null
    await f.service.execute('a', msg)
    f.state.tariff = tariff
    const input = failure(msg.id)
    await f.adopt('b')
    expect((await f.service.retry('b', input)).failure).toBe('stale')
    expect((await f.service.retry('a', { ...input, epoch: 1 })).failure).toBe('stale')
    f.state.plan = null
    expect((await f.service.retry('a', input)).failure).toBe('unavailable')
    f.state.plan = 'plus'
    f.state.allowed = false
    expect((await f.service.retry('a', input)).failure).toBe('stale')
    expect(f.post).not.toHaveBeenCalled()
    f.state.allowed = true
    expect((await f.service.retry('a', input)).text).toContain('盐痕')
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
