import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it } from 'vitest'
import { address, fixture, origin, receipt } from './ink-assistant.fixture.js'

const signal = { reason: 'revision', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 } as const
const finding = { quote: '圆窗却亮着一束灯光。', note: '灯光又出现了，正是你让我留意的线索。' }

async function beforeRevision() {
  const f = fixture()
  f.state.now = origin - 1000
  await f.adopt()
  return f
}

describe('only explicit commitments are eligible for result notifications', () => {
  it('does not inspect a manuscript for a request to follow an active task', async () => {
    const f = await beforeRevision()
    await f.store.locked('a', async tx => {
      tx.account.agreements.push({ id: 'follow', kind: 'watch', text: '写完提醒我', novelId: 'book',
        follow: { runId: 'live', sessionId: 'thread', next: origin, interval: 60_000 } })
    })
    f.state.now = origin
    expect(await f.service.observe('a', signal)).toBeNull()
    expect(await f.service.observe('a', { ...signal, reason: 'watched' })).toBeNull()
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(f.model.prepare).not.toHaveBeenCalled()
  })
  it('maps the retained, reordered topic to its original agreement without exposing identifiers in either direction', async () => {
    const f = await beforeRevision()
    f.policy.proactive = 85_000
    const topic = '灯光再次出现'
    for (let i = 0; i < 12; i++) await f.act({ kind: 'watch', novelId: 'book', text: i + '北'.repeat(140) })
    await f.act({ kind: 'watch', novelId: 'book', text: topic })
    const id = f.store.read().account.agreements.find(a => a.text === topic)!.id
    f.state.now = origin
    f.post.mockResolvedValueOnce(receipt(JSON.stringify({ ...finding, watch: 1 })))
    const result = await f.service.observe('a', signal)
    expect(result).toBeTruthy()
    const [draft] = f.model.prepare.mock.calls[0]
    expect(draft.messages[0].content).toMatch(/伏笔回收.*明确命中才加 watch/u)
    const { interests } = JSON.parse(draft.messages[1].content)
    expect(interests).toEqual([topic])
    expect(JSON.stringify(draft.messages)).not.toContain(id)
    expect(draft.ceiling).toBeLessThanOrEqual(f.policy.proactive)
    const turnId = result!.turnId
    const entry = f.store.read().entries.get(turnId)!
    expect(entry).toMatchObject({ watchId: id, notification: 'result', observation: { watchIds: [id] } })
    expect(JSON.stringify(entry.turn)).not.toContain(id)
    expect((await f.view()).turns.at(-1)?.reply).toEqual({ text: finding.note, component: expect.objectContaining({
      quote: finding.quote, kind: 'passage',
    }) })
    expect(await f.service.notification('a', turnId, false, false)).toEqual({ kind: 'result', turnId })
    expect(await f.service.notification('a', turnId, true, false)).toBeNull()
    expect(await f.service.notification('a', turnId, false, true)).toBeNull()
    expect(await f.service.notification('b', turnId, false, false)).toBeNull()
    directReview(f, { name: 'agreement_cancel', args: { kind: 'watch', text: '灯光再次出现' } })
    queueTools(f, [[discover('agreement_cancel')], [nativeCall('agreement_cancel', { agreementId: id })]])
    await f.say('停止关注灯光再次出现', 'book')
    expect(await f.boot().notification('a', turnId, false, false)).toBeNull()
    expect(f.post).toHaveBeenCalledTimes(4)
  })

  it.each([undefined, 2, 0, -1, 1.25, '1', null])('never promotes a suggestion with an absent or invalid index %j', async watch => {
    const f = await beforeRevision()
    await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
    f.state.now = origin
    f.post.mockResolvedValueOnce(receipt(JSON.stringify({ ...finding, watch })))
    const delivery = await f.service.observe('a', signal)
    const row = [...f.store.read().entries.values()].find(e => e.observation)!
    expect(row.notification).toBeUndefined()
    expect(row.watchId).toBeUndefined()
    if (delivery) expect(await f.service.notification('a', delivery.turnId, false, false)).toBeNull()
  })

  it('ignores a fabricated index without any watch and an outdated quotation with a valid index', async () => {
    for (const watched of [false, true]) {
      const f = fixture()
      await f.adopt()
      if (watched) await f.act({ kind: 'watch', novelId: 'book', text: '灯光' })
      f.post.mockImplementationOnce(async () => {
        if (watched) f.studio.chapter.mockResolvedValueOnce({ title: '新版本', text: '圆窗却亮着一束灯光。后来又灭了。' })
        return receipt(JSON.stringify({ ...finding, watch: 1 }))
      })
      const result = await f.service.observe('a', { ...signal, reason: 'continuity-conflict' })
      if (watched) expect(result).toBeNull()
      expect([...f.store.read().entries.values()].some(e => e.notification === 'result')).toBe(false)
    }
  })

  it('reports a delegated task only on verified completion and drops it when access, receipt or unread state changes', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'delegate', ...address, text: '检查第三章' })
    const id = (await f.view()).turns.at(-1)!.id
    const decision = () => f.service.notification('a', id, false, false)
    expect(await decision()).toBeNull()
    await f.say('我的提醒有哪些？')
    f.state.status = 'done'
    f.studio.result.mockResolvedValue({ summary: '第三章的私密结尾。' })
    await f.service.status('a', id)
    expect(await decision()).toEqual({ kind: 'result', turnId: id })
    f.state.status = 'changed'
    expect(await decision()).toBeNull()
    f.state.status = 'done'
    f.state.allowed = false
    expect(await decision()).toBeNull()
    f.state.allowed = true
    await f.service.seen('a', { through: (await f.view()).inbox.received, epoch: 0 })
    expect(await decision()).toBeNull()
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it('leaves an unsuccessful handoff in the private conversation without asking for a decision that does not exist', async () => {
    const f = fixture()
    await f.adopt()
    f.state.status = 'attention'
    await f.act({ kind: 'delegate', ...address, text: '核对天气和时间' })
    const turn = (await f.view()).turns.at(-1)!
    expect(turn.reply.component).toMatchObject({ kind: 'task', status: 'attention' })
    expect(await f.service.notification('a', turn.id, false, false)).toBeNull()
  })
})
