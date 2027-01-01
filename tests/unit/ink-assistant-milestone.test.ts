import { expect, it } from 'vitest'
import { directReview } from './ink-assistant-direct.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'
import { fixture, target } from './ink-assistant.fixture.js'

const milestone = { metric: 'chapters', threshold: 17 } as const
const action = { kind: 'watch', novelId: 'book', text: '记得整理人物小传', milestone } as const

it('delivers the reviewed condition once after restart without reading prose or purchasing another inference', async () => {
  const f = fixture()
  await f.adopt()
  const args = { book: target.novelTitle, text: action.text, milestone }
  directReview(f, { name: 'book_watch', args })
  queue(f, 'book_watch', args)
  await f.say('《雾港来信》写够十七个非空章节时提醒我整理人物小传。', 'book')
  expect(f.store.read().account.agreements).toMatchObject([{ milestone }])
  f.post.mockClear()
  f.studio.chapter.mockClear()
  f.studio.progress.mockResolvedValueOnce({ chapters: 16, words: 21000 })
  expect(await f.boot().due()).toEqual([])
  f.state.now += 300001
  f.studio.progress.mockResolvedValue({ chapters: 18, words: 25000 })
  expect((await Promise.all([f.boot().due(), f.boot().due()])).flat()).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.reply.status).toBe(true)
  expect((await f.view()).turns.at(-1)?.reply.text).toContain('17 个非空章节')
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(await f.boot().due()).toEqual([])
  expect(f.post).not.toHaveBeenCalled()
  expect(f.studio.chapter).not.toHaveBeenCalled()
})

it('rejects a threshold the author did not confirm', async () => {
  const f = fixture()
  await f.adopt()
  const args = { book: target.novelTitle, text: action.text, milestone }
  directReview(f, { name: 'book_watch', args })
  queue(f, 'book_watch', { ...args, milestone: { ...milestone, threshold: 12 } })
  await f.say('《雾港来信》写够十七个非空章节时提醒我整理人物小传。', 'book')
  expect(f.store.read().account.agreements).toHaveLength(0)
})

it('cancels during a suspended count and never sends the late result', async () => {
  const f = fixture()
  await f.adopt()
  await f.act(action)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<{ chapters: number; words: number }>()
  f.studio.progress.mockImplementationOnce(async () => { started.resolve(); return finish.promise })
  const tick = f.boot().due()
  try {
    await Promise.race([started.promise, tick.then(() => { throw Error('not scheduled') })])
    const a = f.store.read().account
    await f.act({ kind: 'cancel', agreementId: a.agreements[0].id, version: a.version })
  } finally {
    finish.resolve({ chapters: 17, words: 19000 })
  }
  expect(await tick).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(0)
})

it('does not substitute prose analysis, unpaid credits or revoked access for a word count', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ ...action, milestone: { metric: 'words', threshold: 20300 } })
  f.state.plan = 'free'
  f.post.mockClear()
  f.studio.progress.mockResolvedValue({ chapters: 13, words: 20301 })
  f.studio.accountAllowed.mockResolvedValue(false)
  expect(await f.boot().due()).toEqual([])
  expect(f.post).not.toHaveBeenCalled()
})

it('does not confuse muted editorial suggestions with the authors explicit appointment', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async tx => { tx.account.bookAttention = [{ novelId: 'book', muted: true, since: f.state.now }] })
  await f.act(action)
  f.studio.progress.mockResolvedValue({ chapters: 19, words: 21000 })
  const [message] = await f.boot().due()
  expect(f.store.read().entries.get(message.turnId)?.milestoneEvidence).toMatchObject({ threshold: 17, measured: 19 })
  expect(await f.boot().due()).toEqual([])
})

it('rechecks governance after reading counts and only consumes the promise on delivery', async () => {
  const f = fixture()
  await f.adopt()
  await f.act(action)
  f.studio.progress.mockResolvedValue({ chapters: 20, words: 24100 })
  f.studio.assertBackgroundAllowed.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('restricted'))
  expect(await f.boot().due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(1)
  f.state.now += 300001
  expect(await f.boot().due()).toHaveLength(1)
})

it('allows later reminders to run while a background worker holds an unresolved count', async () => {
  const f = fixture()
  await f.adopt()
  await f.act(action)
  const finish = Promise.withResolvers<null>()
  f.studio.progress.mockImplementationOnce(() => finish.promise)
  let work: Promise<void> | undefined
  const workers = { free: () => !work, start: (_kind: string, run: () => Promise<void>) => { work = run() } }
  await f.boot().due(undefined, undefined, workers)
  expect(work).toBeDefined()
  try {
    await f.store.locked('a', async tx => {
      tx.account.agreements.push({ id: 'other', kind: 'remind', text: '核对人名', due: f.state.now, zone: 'Asia/Shanghai' })
    })
    expect(await f.boot().due(undefined, undefined, workers)).toHaveLength(1)
  } finally {
    finish.resolve(null)
    await work
  }
})
