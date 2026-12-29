import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { publish } from '../../api/lib/ink-assistant/inbox.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { cardDecision } from '../../api/lib/ink-assistant/workspace.js'
import { command, credit, fixture, iso, origin, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

type Fixture = ReturnType<typeof fixture>
async function tasks(f: Fixture) {
  queueTools(f, [[discover('assistant_tasks')], [nativeCall('assistant_tasks')]], '我核对了当前可见的记录。')
  await f.boot().execute('a', command({ kind: 'chat', text: '我刚才交办的事现在怎么样了？' }))
  const message = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!
  expect(message.role).toBe('tool')
  expect(JSON.parse(message.content).status).toBe('ok')
  return message.content
}

function row(phase: RecordEntry['phase'] = 'done'): RecordEntry {
  return { phase, version: 1, epoch: 0, fingerprint: 'isolated',
    turn: { id: randomUUID(), at: iso(-100), message: '未授权的原文', reply: { text: '' } } }
}

it('resolves a late image preview once by its original request and verifies both sides after restart', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '请帮我画一幅江景图。' })
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: 'wide' })]])
  f.post.mockImplementationOnce(async () => {
    await f.say('今天怎么样？')
    return receipt('请核对。')
  })
  await f.service.execute('a', input)
  const source = f.store.read().entries.get(input.id)!
  const tail = f.store.read().entries.get(source.answeredBy!)!
  expect(tail.turn.resultOf).toBe(input.id)
  expect(tail.actionOffer).toEqual(source.actionOffer)
  expect(source.actionOffer?.action.kind).toBe('draw')
  const first = await tasks(f)
  expect(first.match(/等待确认/gu)).toHaveLength(1)
  expect(first).not.toMatch(/江景|原文|traceIndex|deadline/u)
  expect(first).not.toContain(input.id)
  expect(first).not.toContain(tail.turn.id)
  for (const invalid of [{ ...tail, hidden: true }, { ...tail, version: 0 },
    { ...tail, turn: { ...tail.turn, resultOf: randomUUID() } }, { ...tail, actionOffer: undefined }]) {
    await f.store.locked('a', tx => tx.save(invalid))
    expect(await tasks(f)).not.toContain('等待确认')
  }
  await f.store.locked('a', async tx => {
    await tx.save(tail)
    await tx.save({ ...source, actionConsumedBy: randomUUID() })
  })
  expect(await tasks(f)).not.toContain('等待确认')
  expect(f.pictures.draw).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
})

it.each(['live', 'late', 'implicit', 'used', 'expired', 'future', 'replaced', 'denied', 'stale', 'noButton'] as const)(
  'rechecks the original reset preview without redeeming or revealing it (%s)', async mode => {
    const f = fixture()
    await f.adopt()
    const limit = cardDecision(credit(), origin, mode !== 'implicit')!
    f.state.limit = limit
    const source = row()
    source.offer = { ...limit.offer!, ...(mode === 'used' && { usedBy: randomUUID() }),
      ...(mode === 'expired' && { deadline: origin }), ...(mode === 'future' && { deadline: origin + 300001 }),
      ...(mode === 'replaced' && { cycle: 'previous' }) }
    source.turn.reply = mode === 'noButton' ? { text: '', component: { kind: 'studio-limit', next: ['usage'] } } : limit.reply
    await f.store.locked('a', async tx => {
      await tx.save(source)
      if (mode === 'late') {
        await tx.save(row())
        await publish(tx, source, origin)
        expect(source.answeredBy).toBeTruthy()
      }
      if (mode === 'stale') await tx.save(row())
    })
    if (mode === 'denied') f.studio.accountAllowed.mockImplementation(async (_, tools) => !tools.includes('account_credits'))
    const report = await tasks(f)
    if (['live', 'late', 'implicit'].includes(mode)) {
      expect(report).toContain('重置卡')
      expect(report.match(/等待确认/gu)).toHaveLength(1)
    } else expect(report).not.toMatch(/等待确认|重置卡/u)
    expect(report).not.toMatch(/fixture-card|deadline|usedBy|previous|cycle|未授权的原文/u)
    if (mode === 'denied') expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.studio.redeem).not.toHaveBeenCalled()
    expect(f.store.read().entries.get(source.turn.id)?.offer).toEqual(source.offer)
  })

it.each(['live', 'used', 'expired', 'wrongTarget', 'imageLost', 'denied'] as const)(
  'only reports a current cover picker matching a readable original and selected book (%s)', async mode => {
    const f = fixture()
    await f.adopt()
    const draw = command({ kind: 'draw', shape: 'wide', prompt: '图像原文' })
    await f.service.execute('a', draw)
    const picker = command({ kind: 'choose-book', imageId: draw.id })
    await f.service.execute('a', picker)
    await f.store.locked('a', async tx => {
      const saved = (await tx.entry(picker.id))!
      expect(saved.choice?.books).toHaveLength(1)
      if (mode === 'used') saved.choice!.used = true
      if (mode === 'wrongTarget') saved.choice!.books[0].id = 'other'
      if (mode === 'expired') saved.choice!.deadline = origin
      if (mode === 'imageLost') saved.choice!.source = randomUUID()
      await tx.save(saved)
    })
    if (mode === 'denied') f.state.allowed = false
    const result = await tasks(f)
    if (mode === 'live') expect(result).toContain('等待确认')
    else expect(result).not.toContain('等待确认')
    expect(result).not.toMatch(/图像原文|雾港来信|pictures|old-cover/u)
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })

it('prioritizes live work, counts only visible results and discloses bounded coverage', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async tx => {
    tx.account.assistantMemoryDisabled = true
    await tx.save({ ...row('pending'), work: 'organizing' })
    await tx.save(row('unknown'))
    for (let i = 0; i < 45; i++) {
      await tx.save({ ...row('pending'), chatBubbles: true })
      await tx.save({ ...row(), redemption: { cardId: 'old', cycle: 'old', deadline: origin } })
    }
  })
  const data = JSON.parse(await tasks(f)).data
  expect(data.truncated).toBe(true)
  expect(data.items).toHaveLength(8)
  expect(data.items.slice(0, 2)).toMatchObject([{ step: 'organizing' }, { status: 'unknown' }])
  expect(JSON.stringify(data)).not.toMatch(/额度操作|未授权的原文|old/u)
})
