import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it } from 'vitest'
import { command, fixture } from './ink-assistant.fixture.js'
import { imageApproval, noImagePurchase } from './ink-assistant-image.fixture.js'
import type { ArtState } from '../../api/lib/ink-assistant/pictures.js'

const first = '你帮我生成一张宇宙的图片'
const moon = '算了给我生成月亮的图片吧'
const sun = '算了改成太阳吧'
const stars = '算了改成星星吧'
const say = (text: string) => command({ kind: 'chat', text })
const revise = (original: ReturnType<typeof say>, text: string, rank: number) =>
  command({ kind: 'chat', text, drawing: { root: original.id, rank } })
type Test = ReturnType<typeof fixture>
const approval = (offer: ReturnType<typeof say>) => command({ kind: 'actionConfirm', offerId: offer.id })
async function draw(f: Test, req: ReturnType<typeof say>, accepted = approval(req)) {
  const source = req.action.kind === 'chat' && req.action.drawing ? 'replace_pending' : 'new'
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source, shape: 'square' })]], '请确认。')
  const card = await f.boot().execute('a', req)
  if (card.component?.kind === 'action') await f.service.execute('a', accepted)
  return accepted
}
const ready: ArtState = { state: 'ready', asset: { id: '6381117c-884d-4c7e-9871-e2fa78626cc6',
  url: '/api/ink-assistant/pictures/6381117c-884d-4c7e-9871-e2fa78626cc6' } }

describe('steering a live image request', () => {
  it('recognizes the original command but does not infer a purchase from a bare change of mind', async () => {
    await imageApproval(first, 'square')
    for (const text of ['你帮我画过这只猫吗？', moon, sun, stars, '改成太阳要多久？']) await noImagePurchase(text)
  })
  it('takes the latest explicit direction without replaying the original or any intermediate sketch', async () => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    const last = revise(original, stars, 3)
    const alternative = revise(original, moon, 1)
    f.pictures.draw.mockImplementationOnce(async () => {
      await draw(f, alternative)
      await draw(f, revise(original, sun, 2))
      await draw(f, last)
      await f.service.execute('a', alternative)
      await f.boot().execute('a', last)
      await f.service.status('a', last.id)
      await f.service.status('a', original.id)
      await f.say('这时我还能问件别的事吗？')
      return ready
    })
    await draw(f, brief, original)
    expect(f.post).toHaveBeenCalledTimes(13)
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
    const [a, b] = f.pictures.draw.mock.calls.map(([, p]) => p)
    expect(a.prompt).toContain('宇宙')
    expect(b.prompt).toContain('星星')
    expect(b.prompt).not.toMatch(/月亮|太阳/u)
    expect(b.operation).not.toBe(a.operation)
    const saved = await f.boot().view('a')
    expect(saved.turns.filter(t => t.message).map(t => t.message)).toEqual([first, moon, sun, stars, '这时我还能问件别的事吗？'])
    expect(saved.turns.filter(t => t.pending)).toHaveLength(0)
    expect(saved.turns.at(-2)).toMatchObject({ resultOf: original.id,
      reply: { component: { kind: 'picture', url: ready.asset.url } } })
    expect(saved.turns.at(-2)?.replyTo).toBeUndefined()
    expect(saved.turns.find(t => t.id === original.id)?.answeredBy).toBe(saved.turns.at(-2)?.id)
    expect(saved.turns.filter(t => t.reply.component?.kind === 'picture')).toHaveLength(2)
    expect(saved.turns.at(-1)).toMatchObject({ resultOf: f.store.read().entries.get(last.id)?.actionConsumedBy, reply: { component: { kind: 'picture' } } })
    expect(f.store.read().account.drawing).toBeUndefined()
    await f.boot().execute('a', original)
    await f.boot().execute('a', last)
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it('replaces a drawing before dispatch with no second debit', async () => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    f.studio.check.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      await draw(f, revise(original, moon, 1))
      return null
    })
    await draw(f, brief, original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.draw.mock.calls[0][1].prompt).toContain('月亮')
    expect((await f.view()).turns.filter(t => t.pending)).toHaveLength(0)
  })
  it.each(['cancel', 'lost', 'reset', 'access', 'blocked', 'uncertain'] as const)('does not send a superseded or unverified change: %s', async mode => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    const direction = revise(original, moon, 1)
    f.pictures.draw.mockImplementationOnce(async () => {
      await draw(f, direction)
      if (mode === 'cancel') await f.act({ kind: 'actionCancel', offerId: direction.id })
      if (mode === 'lost') throw new Error('disconnected')
      if (mode === 'uncertain') return { state: 'pending' }
      if (mode === 'reset') await f.act({ kind: 'reset', confirm: '确认重置', version: 1, agreements: 'cancel' })
      if (mode === 'access') f.studio.access.mockResolvedValue({ text: '暂时不可用' })
      if (mode === 'blocked') f.studio.check.mockResolvedValue({ reply: { text: '额度不足' } })
      return ready
    })
    await draw(f, brief, original)
    f.pictures.inspect.mockResolvedValue(ready)
    await f.boot().status('a', original.id)
    await f.boot().status('a', direction.id)
    await f.boot().execute('a', direction)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    const saved = await f.view()
    expect(saved.turns.some(t => t.pending)).toBe(false)
    if (mode === 'reset') expect(saved.turns).toMatchObject([{ reply: { component: { kind: 'greeting' } } }])
  })
  it('uses sender order, including when the latest change reaches the API first', async () => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    f.pictures.draw.mockImplementationOnce(async () => {
      for (const change of [revise(original, stars, 3), revise(original, moon, 1), revise(original, sun, 2)]) {
        await draw(f, change)
      }
      return ready
    })
    await draw(f, brief, original)
    expect(f.pictures.draw.mock.calls.map(([, p]) => p.prompt)).toEqual([first, expect.stringContaining('星星')])
  })
  it('does not bind a failed request or unbound shorthand to a different drawing', async () => {
    const f = fixture()
    await f.adopt()
    const other = say(first)
    await draw(f, other)
    f.pictures.draw.mockImplementationOnce(async () => {
      await draw(f, revise(other, moon, 1))
      await f.say(stars)
      return ready
    })
    await draw(f, say('画一张白色的灯塔'))
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it.each(['先别画了', '算了改成太阳吧，先别画', '取消画图', '图片先不用生成了'])('cancels across a different topic and even when access changes: %s', async text => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    f.pictures.draw.mockImplementationOnce(async () => {
      const update = revise(original, moon, 1)
      await draw(f, update)
      expect(f.store.read().account.drawing?.replacement).toBeDefined()
      await f.say('今天有什么安排？')
      f.state.plan = null
      await f.say(text)
      await f.act({ kind: 'actionCancel', offerId: update.id })
      expect(f.store.read().account.drawing?.replacement).toBeUndefined()
      f.state.plan = 'plus'
      return ready
    })
    await draw(f, brief, original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect((await f.view()).turns.some(t => t.pending)).toBe(false)
  })
  it('does not revive an earlier change arriving after a cancellation', async () => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    f.pictures.draw.mockImplementationOnce(async () => {
      directReview(f, { name: 'image_stop', args: {} })
      queueTools(f, [[discover('image_stop')], [nativeCall('image_stop')]], '不再开图。')
      await f.boot().execute('a', revise(original, '先别画了', 2))
      await draw(f, revise(original, moon, 1))
      return ready
    })
    await draw(f, brief, original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('retires an unsent brief after sender loss even if the original is still uncertain', async () => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    const update = revise(original, stars, 1)
    const next = approval(update)
    f.pictures.draw.mockImplementationOnce(async () => {
      await draw(f, update, next)
      f.state.now += 86_400_000
      await f.boot().status('a', next.id)
      await f.boot().status('a', original.id)
      return ready
    })
    await draw(f, brief, original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect((await f.view()).turns.find(t => t.id === next.id)?.reply.text).toContain('未提交')
  })
  it.each(['改成英文回复我吧', '换成深色模式吧', '改成简洁点', '改成小墨', '改成楷体', '改成星星，明天再画', '算了改成星星会好看吗？', '算了改成太阳吧，先别画', '算了改成太阳吧，不要扣费', '这段对话是“算了改成太阳吧”',
    '把昵称改成月亮', '如果改成星星呢', '提醒我明天改成月亮', '把字号改成18号', '改成太阳要花多少额度？'])('never treats %s as a paid revision', async text => {
    const f = fixture()
    await f.adopt()
    const brief = say(first)
    const original = approval(brief)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.service.execute('a', revise(original, text, 1))
      return ready
    })
    await draw(f, brief, original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
})

it('only exposes the latest unsubmitted replacement, with one cancellation even after reconnect', async () => {
  const f = fixture()
  await f.adopt()
  const brief = say(first)
  const original = approval(brief)
  const previous = revise(original, moon, 1)
  const latest = revise(original, sun, 2)
  const cancel = (offerId: string) => command({ kind: 'actionCancel', offerId })
  let feeNotice: string | undefined
  let cancelled: string | undefined
  f.pictures.draw.mockImplementationOnce(async () => {
    await draw(f, previous)
    queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'replace_pending', shape: 'square' })]], '请确认。')
    const card = await f.boot().execute('a', latest)
    if (card.component?.kind !== 'action') throw Error('Missing replacement approval')
    feeNotice = card.component.detail
    const next = approval(latest)
    await f.service.execute('a', next)
    await f.boot().execute('a', cancel(previous.id))
    const snapshot = await f.boot().view('a')
    expect(snapshot.pendingReplacement).toEqual({ turnId: next.id, offerId: latest.id })
    expect(snapshot.turns.find(t => t.id === next.id)?.acknowledgement).toBeUndefined()
    expect(snapshot.turns.find(t => t.id === latest.id)?.reply.component).toBeUndefined()
    expect((await f.boot().view('b')).pendingReplacement).toBeUndefined()
    const stop = cancel(latest.id)
    const [one, replay] = await Promise.all([f.service.execute('a', stop), f.boot().execute('a', stop)])
    expect(one).toEqual(replay)
    expect((await f.view()).pendingReplacement).toBeUndefined()
    await f.boot().execute('a', approval(latest))
    cancelled = one.text
    return ready
  })
  await draw(f, brief, original)
  expect(feeNotice).toContain('另用创作区额度')
  expect(cancelled).toBe('上一张图片的生成请求已提交，无法撤回。待提交的新请求已取消。')
  expect(f.pictures.draw).toHaveBeenCalledOnce()
  expect(f.store.read().account.drawing).toBeUndefined()
})

it('rejects a late cancellation immediately after promotion and never cancels the submitted replacement', async () => {
  const f = fixture()
  await f.adopt()
  const brief = say(first)
  const original = approval(brief)
  const latest = revise(original, stars, 1)
  let accepted = ''
  let response: string | undefined
  f.pictures.draw.mockImplementationOnce(async () => {
    accepted = (await draw(f, latest)).id
    expect((await f.view()).pendingReplacement?.offerId).toBe(latest.id)
    return ready
  }).mockImplementationOnce(async () => {
    expect((await f.boot().view('a')).pendingReplacement).toBeUndefined()
    const reply = await f.act({ kind: 'actionCancel', offerId: latest.id })
    expect(f.store.read().account.drawing?.request).toBe(accepted)
    response = reply.text
    return ready
  })
  await draw(f, brief, original)
  expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  expect(response).toBeDefined()
  expect(response).not.toContain('待提交的新请求已取消')
  expect((await f.boot().view('a')).pendingReplacement).toBeUndefined()
})
