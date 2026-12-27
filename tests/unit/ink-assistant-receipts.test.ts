import { describe, expect, it } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { providerRejection } from '../../api/lib/ink-assistant/model.js'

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
