import { expect, it, vi } from 'vitest'
import { fixture, receipt } from './ink-assistant.fixture.js'
import { groupNotes, organized, wakeDream, dreamContext } from '../../api/lib/ink-assistant/dream.js'
import { dreamSources, evidenceCurrent } from '../../api/lib/ink-assistant/dream-sources.js'
import type { Note } from '../../api/lib/ink-assistant/store.js'

const wait = 45 * 60000
const result = JSON.stringify({ links: [{ turn: 2, kind: '纠正', note: 0, method: '对话' }] })
it('retains the platform reservation on disconnect without replaying or blocking chat', async () => {
  const f = await pair()
  f.post.mockRejectedValueOnce(new Error('connection lost after dispatch'))
  await f.service.due()
  const budget = f.store.read().account.platform.budget
  const hold = budget.hold ?? budget.unresolved?.[0]
  expect(hold?.phase).toBe('unresolved')
  expect(hold?.ceiling).toBeGreaterThan(0)
  expect(hold!.ceiling).toBeLessThanOrEqual(hold!.cap / 2)
  await f.boot().due()
  expect(f.post).toHaveBeenCalledOnce()
  await f.say('聊聊新的构思。')
  expect(f.post).toHaveBeenCalledTimes(2)
  const after = f.store.read().account.platform.budget
  expect((after.hold ?? after.unresolved?.[0])?.request).toBe(hold?.request)
})

it('holds fresh reflections until cooldown expires, then processes only the new material', async () => {
  const f = await pair()
  f.post.mockResolvedValueOnce(receipt(result))
  await f.service.due()
  const start = f.state.now
  await f.say('场景如何衔接？')
  await f.say('希望不同场景有共同的意象。')
  f.post.mockClear()
  f.state.now += wait
  await f.boot().due()
  expect(f.post).not.toHaveBeenCalled()
  f.state.now = start + 18 * 3600000
  f.post.mockResolvedValueOnce(receipt('{"links":[]}'))
  await f.boot().due()
  expect(f.post).toHaveBeenCalledOnce()
  expect(f.store.read().account.dreams?.seen).toHaveLength(4)
})

async function pair() {
  const f = fixture()
  await f.adopt()
  await f.say('对话的留白应该怎样安排？')
  await f.say('对话要自然，留白不能影响理解。')
  f.post.mockClear()
  f.state.now += wait
  return f
}

it('groups only equal notes within one book, keeps disagreements and preserves all originals', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async ({ account: a }) => {
    const note = (id: string, value: string, novelId: string): Note =>
      ({ id, scope: { kind: 'work', novelId }, value, label: '港口', updated: f.state.now })
    a.notes = [note('1', '北', 'a'), note('2', '北', 'a'), note('3', '南', 'b'), note('4', '西', 'b')]
    wakeDream(a, f.state.now)
    a.dreams!.revision = a.memoryRevision ?? a.version
    a.dreams!.groups = groupNotes(a.notes)
    expect(organized(a).map(n => n.id)).toEqual(['2', '3', '4'])
    expect(a.notes).toHaveLength(4)
    a.assistantMemoryDisabled = true
    wakeDream(a, f.state.now)
    expect(a.dreams).toBeUndefined()
  })
})

it('runs once across concurrent ticks, never publishes or charges chat, recalls abstract clues only', async () => {
  const f = await pair()
  const before = await f.view()
  f.post.mockResolvedValueOnce(receipt(result))
  await Promise.all([f.boot().due(), f.boot().due()])
  const a = f.store.read('a').account
  expect(f.post).toHaveBeenCalledOnce()
  expect(a.dreams?.result).toBe('complete')
  expect(a.dreams?.links?.[0]?.kind).toBe('纠正')
  expect(JSON.stringify(a.dreams)).not.toContain('留白')
  expect(await f.view()).toEqual(before)
  await f.store.locked('a', async tx => {
    const [row] = await tx.recent(1)
    const info = await dreamContext(f.studio, 'a', tx, row, f.state.now, '对话留白', undefined, [])
    expect(JSON.stringify(info)).toContain('纠正')
    expect(JSON.stringify(info)).not.toContain('不能影响理解')
    expect(await dreamContext(f.studio, 'a', tx, row, f.state.now + 31 * 86400000, '对话留白', undefined, [])).toEqual({})
  })
  await f.service.due()
  expect(f.post).toHaveBeenCalledOnce()
})

it('ignores an old inference after a new foreground turn and does not block that turn', async () => {
  const f = await pair()
  let finish!: () => void
  const blocked = new Promise<void>(resolve => { finish = resolve })
  f.post.mockImplementationOnce(async () => { await blocked; return receipt(result) })
  const reviewing = f.service.due()
  try {
    await vi.waitFor(() => expect(f.post).toHaveBeenCalledOnce())
    await f.say('新的对话，暂停刚才的想法')
    expect(f.post).toHaveBeenCalledTimes(2)
  } finally { finish(); await reviewing }
  expect(f.store.read('a').account.dreams?.links ?? []).toHaveLength(0)
})

it.each(['disabled', 'free', 'stopped', 'no-budget'] as const)('no model on %s', async mode => {
  const f = await pair()
  await f.store.locked('a', async tx => {
    if (mode === 'disabled') tx.account.assistantMemoryDisabled = true
    if (mode === 'free') f.state.plan = 'free'
    if (mode === 'stopped') tx.account.contact = { mode: 'paused', since: f.state.now, days: [] }
    if (mode === 'no-budget') f.policy.proactive = 0
  })
  await f.service.due()
  expect(f.post).not.toHaveBeenCalled()
})

it('rejects untrusted reflection output and never executes a proposed action', async () => {
  const f = await pair()
  f.post.mockResolvedValueOnce(receipt('{"links":[],"publish":true}'))
  await f.service.due()
  expect(f.store.read('a').account.dreams?.result).toBe('invalid')
  expect(f.post).toHaveBeenCalledOnce()
})

it('resolves a chapter plan and revalidates its version before a suggestion', async () => {
  const f = fixture()
  const plan = { id: 'p', title: '港口', content: '港口在西侧', planKind: 'detail' as const, target: { kind: 'chapter' as const, chapterId: 'c' },
    runId: 'r', orderIndex: 1, planHash: 'hash', parentPlanId: null, parentPlanHash: null, reviewState: 'current' as const,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
  const studio = { ...f.studio, readPlans: async () => [plan] }
  const resources = await dreamSources(studio, 'a', 'book', 'c', '港口在北侧')
  expect(resources).toHaveLength(1)
  plan.planHash = 'changed'
  expect(await evidenceCurrent(studio, 'a', { novelId: 'book', chapterId: 'c', savedAt: 1, digest: '', sources: [resources[0].stamp] }, '港口在北侧')).toBe(false)
})


it('cross-book inspiration carries a method only, and loses that link immediately on withdrawal', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('把星沙港的人物动机留到对话里。', 'book')
  await f.say('总结下来，我的创作经验是紧张场面用短对话加快节奏，星沙港也这样写。', 'book')
  f.state.now += wait
  f.post.mockResolvedValueOnce(receipt(JSON.stringify({ links: [{ turn: 2, kind: '创作经验', note: 0, method: '对话', technique: '短句提速' }] })))
  await f.service.due()
  await f.store.locked('a', async tx => {
    const [row] = await tx.recent(1)
    const target = { ...row, scope: 'another' }
    const query = () => dreamContext(f.studio, 'a', tx, target, f.state.now, '人物动机和对话', 'another', [])
    const info = JSON.stringify(await query())
    expect(info).toContain('对话·短句提速')
    expect(info).not.toContain('星沙港')
    expect(target.dependencies).toContainEqual({ novelId: 'book', book: true })
    f.state.allowed = false
    expect(await query()).toEqual({})
  })
})

it('an unrelated newer book does not replace a different queued book', async () => {
  const f = fixture()
  await f.adopt()
  for (const novelId of ['first', 'book']) {
    await f.service.queueObservation('a', { novelId, chapterId: novelId, reason: 'revision', epoch: 0, savedAt: ++f.state.now })
  }
  const a = f.store.read().account
  expect(a.queuedObservation?.signal.novelId).toBe('first')
  expect(a.observationBacklog?.[0].signal.novelId).toBe('book')
})

it('keeps chapter watches independent of a denied card lookup', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
  Object.assign(f.studio, { readSettings: async () => { throw Error('denied') } })
  f.post.mockClear()
  f.post.mockResolvedValueOnce(receipt('null'))
  await f.service.observe('a', { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', epoch: 0, savedAt: f.state.now })
  expect(f.post).toHaveBeenCalledOnce()
})
