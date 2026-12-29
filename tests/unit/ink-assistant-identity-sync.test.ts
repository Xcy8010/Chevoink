import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { syncTicket } from '../../api/lib/ink-assistant/run-trace.js'
import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { closeMemory, memoryReview } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall as call, queueTools } from './ink-assistant-native.fixture.js'

const name = () => call('assistant_profile_update', { name: '南枝' })
const address = () => call('user_address_preference_update', { name: '小雪' })
const request = () => command({ kind: 'chat', text: '你以后叫南枝，私下叫我小雪。' })
const answer = '两件事都改好了：以后我叫南枝，私下称呼你「小雪」。'

async function setup() {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: '南枝', user_address: '小雪' })
  return f
}

// Only the provider's calls are scripted. Read back both public surfaces
// and the actual journal, including the intermediate revision if present.
it.each(['same', 'reverse', 'name first', 'address first'])('binds both effects in %s order', async order => {
  const f = await setup()
  const input = request()
  const split = order.endsWith('first')
  const calls = order === 'reverse' || order === 'address first' ? [address(), name()] : [name(), address()]
  let oldTicket: string | undefined
  const surface = order === 'name first' ? 'profile' : 'memory'
  if (split) {
    queueTools(f, [[calls[0]]])
    f.post.mockImplementationOnce(async () => {
      const old = f.store.read().account
      expect(old.version).toBe(2)
      oldTicket = syncTicket(old, surface, origin)
      expect(oldTicket).toBeTruthy()
      // Simulate a successful application of v2 before v3 is committed.
      await f.store.locked('a', async tx => {
        const row = (await tx.entry(input.id))!
        if (surface === 'profile') row.trace!.appliedAt = origin
        else row.trace!.memorySync = 'ok'
        await tx.save(row)
      })
      f.state.now += 100
      return { ...receipt(''), calls: [calls[1]] }
    })
    f.post.mockResolvedValueOnce(receipt(answer))
  } else queueTools(f, [calls], answer)
  const reply = await f.service.execute('a', input)
  const { account, entries, charges } = f.store.read()
  const row = entries.get(input.id)!
  const boot = f.boot()
  const page = await boot.view('a')
  const notebook = await boot.memories('a')
  expect(account.version).toBe(3)
  expect(account.syncReceipt).toMatchObject({ request: input.id, version: 3, until: origin + 86_400_000 })
  expect(page.profile?.name).toBe('南枝')
  expect(notebook.items).toMatchObject([{ value: '小雪' }])
  expect(page.profileTicket).toBeTruthy()
  expect(notebook.memoryTicket).toBeTruthy()
  expect(page.profileTicket).toBe(account.syncReceipt?.profile)
  expect(notebook.memoryTicket).toBe(account.syncReceipt?.memory)
  expect(page.profileTicket).not.toBe(notebook.memoryTicket)
  expect(row.trace?.appliedAt).toBeUndefined()
  expect(row.trace?.memorySync).toBe('pending')
  expect(row.tools?.steps.map(s => s.commit)).toEqual(['ok', 'ok'])
  expect(row.trace?.replySource).toBe('model')
  expect(reply.text).toBe(answer)
  expect(page.turns.find(t => t.id === input.id)?.reply.text).toBe(answer)
  expect(f.review).toHaveBeenCalledOnce()
  expect(charges).toHaveLength(split ? 4 : 3)
  expect(await boot.execute('a', input)).toEqual(reply)
  expect(f.store.read().charges).toEqual(charges)
  const exposed = JSON.stringify([row.trace, row.tools, f.model.prepare.mock.calls])
  expect(exposed).not.toMatch(/addressProof|beforeName/)
  for (const ticket of [page.profileTicket, notebook.memoryTicket]) {
    expect(ticket).not.toBe(oldTicket)
    expect(exposed).not.toContain(ticket!)
  }
  if (split) expect(syncTicket({ ...account, version: 2 }, surface, f.state.now)).toBeUndefined()
  f.state.now = origin + 86_400_000
  expect((await boot.view('a')).profileTicket).toBeUndefined()
  expect((await boot.memories('a')).memoryTicket).toBeUndefined()
})

it.each(['missing', 'other request', 'other epoch', 'expired', 'substituted', 'overwritten', 'address overwritten',
  'address origin', 'address id', 'address removed'] as const)('does not transfer %s evidence to a later independent write', async reason => {
  const f = await setup()
  const input = request()
  const personal = reason.startsWith('address')
  queueTools(f, [[personal ? address() : name()]])
  f.post.mockImplementationOnce(async () => {
    // Fault injection under the owner lock, even for corruption without
    // a version increment. Do not use the mutation as the asserted result.
    await f.store.locked('a', async ({ account }) => {
      const prior = account.syncReceipt!
      switch (reason) {
        case 'missing': delete account.syncReceipt; break
        case 'other request': prior.request = randomUUID(); break
        case 'other epoch': prior.epoch++; break
        case 'expired': prior.until = origin; break
        case 'substituted': prior.profile = randomUUID(); break
        case 'overwritten': account.profile!.name = '飞白'; break
        case 'address overwritten': account.notes[0].value = '白露'; break
        case 'address origin': account.notes[0].origin = randomUUID(); break
        case 'address id': account.notes[0].id = randomUUID(); break
        case 'address removed': account.notes = []; break
      }
    })
    return { ...receipt(''), calls: [personal ? name() : address()] }
  })
  f.post.mockResolvedValueOnce(receipt(answer))
  const reply = await f.service.execute('a', input)
  const { account, entries } = f.store.read()
  expect(account.version).toBe(3)
  expect(entries.get(input.id)?.tools?.steps.map(s => s.commit)).toEqual(['ok', 'ok'])
  expect(account.syncReceipt?.[personal ? 'profile' : 'memory']).toBeTruthy()
  expect(account.syncReceipt?.[personal ? 'memory' : 'profile']).toBeUndefined()
  expect(reply.text).not.toContain('都改好了')
  if (personal) expect(reply.text).not.toContain('小雪')
  expect(entries.get(input.id)?.trace?.replySource).toBe('mixed')
})

it('keeps a read or no-op from rotating a prior ticket or clearing a valid acknowledgement', async () => {
  const f = await setup()
  const input = request()
  queueTools(f, [[name()]])
  let ticket: string | undefined
  f.post.mockImplementationOnce(async () => {
    ticket = f.store.read().account.syncReceipt?.profile
    await f.store.locked('a', async tx => {
      const row = (await tx.entry(input.id))!
      row.trace!.appliedAt = origin
      await tx.save(row)
    })
    f.state.now += 700
    return { ...receipt(''), calls: [call('assistant_profile_get'), name()] }
  })
  f.post.mockResolvedValueOnce(receipt('我的名字已改为南枝。'))
  await f.service.execute('a', input)
  const { account, entries } = f.store.read()
  expect(ticket).toBeTruthy()
  expect(account.syncReceipt).toMatchObject({ profile: ticket, version: 2, until: origin + 86_400_000 })
  expect(account.syncReceipt?.memory).toBeUndefined()
  expect(entries.get(input.id)?.trace?.appliedAt).toBe(origin)
  expect(entries.get(input.id)?.tools?.steps.filter(s => s.commit)).toHaveLength(1)
})

it('does not renew a different owner’s ticket even at the same turn ID, epoch and version', async () => {
  const f = await setup()
  const input = request()
  await f.adopt('b')
  queueTools(f, [[name()]], '我叫南枝。')
  await f.service.execute('b', input)
  const other = f.store.read('b').account
  expect(other.syncReceipt?.request).toBe(input.id)
  f.identity({ assistant_name: '南枝', user_address: '小雪' })
  queueTools(f, [[name()]])
  f.post.mockImplementationOnce(async () => {
    await f.store.locked('a', async ({ account }) => {
      expect(account.syncReceipt?.version).toBe(other.syncReceipt!.version)
      account.syncReceipt = other.syncReceipt
    })
    return { ...receipt(''), calls: [address()] }
  })
  f.post.mockResolvedValueOnce(receipt(answer))
  const reply = await f.service.execute('a', input)
  expect(reply.text).not.toContain('都改好了')
  expect(f.store.read().account.syncReceipt?.profile).toBeUndefined()
  expect(f.store.read().account.syncReceipt?.memory).toBeTruthy()
  expect(f.store.read('b').account).toEqual(other)
})

it('honors a newer profile saved from another window instead of refreshing the older projection', async () => {
  const f = await setup()
  const input = request()
  queueTools(f, [[name()]])
  f.post.mockImplementationOnce(async () => {
    await f.act({ kind: 'profile', version: 2, name: '后来的名字', look: 'fish' })
    return { ...receipt(''), calls: [address()] }
  })
  f.post.mockResolvedValueOnce(receipt(answer))
  const reply = await f.service.execute('a', input)
  const { account } = f.store.read()
  expect(account.profile).toEqual({ name: '后来的名字', look: 'fish' })
  expect(account.syncReceipt?.request).not.toBe(input.id)
  expect(account.notes).toEqual([])
  expect(reply.text).not.toContain('都改好了')
})

it.each(['profile', 'memory'] as const)('rechecks the %s ticket after the last provider request', async surface => {
  const f = await setup()
  const input = request()
  queueTools(f, [[name()], [address()]])
  f.post.mockImplementationOnce(async () => {
    await f.store.locked('a', async ({ account }) => { account.syncReceipt![surface] = randomUUID() })
    return receipt(answer)
  })
  const reply = await f.service.execute('a', input)
  expect(reply.text).not.toContain('都改好了')
  expect(reply.text).toContain('结果待核对')
  expect(f.store.read().entries.get(input.id)?.trace?.replySource).toBe('mixed')
})

it('carries name and appearance separately and keeps the corrected address tied to this turn', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '称呼', value: '旧称呼', version: 1 })
  f.identity({ assistant_name: '南枝', assistant_look: 'fish', user_address: '小雪' })
  const input = command({ kind: 'chat', text: '你叫南枝，形象换成小鱼，私下改叫我小雪。' })
  const message = '我的名字已改为南枝。我的形象已换成小鱼。以后我私下称呼你小雪。'
  queueTools(f, [[name()], [call('assistant_look_update', { look: 'fish' })], [address()]], message)
  const reply = await f.service.execute('a', input)
  const { account, entries } = f.store.read()
  expect(account.profile).toEqual({ name: '南枝', look: 'fish' })
  expect(account.notes).toMatchObject([{ value: '小雪', origin: input.id }])
  expect(account.syncReceipt).toMatchObject({ version: 5, profile: expect.any(String), memory: expect.any(String) })
  expect(entries.get(input.id)?.tools?.steps.map(s => s.commit)).toEqual(['ok', 'ok', 'ok'])
  expect(reply.text).toBe(message)
  expect(reply.text).not.toContain('旧称呼')
})

it('does not transfer an address proof after withdrawal even with a new live memory ticket', async () => {
  const f = fixture()
  await f.adopt()
  memoryReview(f, { target: 'user_address', subject: 'author_private', value: '小雪' }, closeMemory)
  const input = command({ kind: 'chat', text: '私下叫我小雪，再关闭小墨记忆。' })
  queueTools(f, [[address()], [discover('assistant_memory_toggle')], [call('assistant_memory_toggle', { enabled: false })]],
    '以后我私下称呼你小雪。')
  const reply = await f.service.execute('a', input)
  const { account, entries } = f.store.read()
  expect(account.assistantMemoryDisabled).toBe(true)
  expect(account.syncReceipt?.memory).toBeTruthy()
  expect(entries.get(input.id)?.tools?.memoryState).toMatchObject({ enabled: false, superseded: [0] })
  expect(reply.text).not.toContain('小雪')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toContain('addressProof')
})
