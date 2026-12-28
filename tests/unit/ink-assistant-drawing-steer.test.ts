import { describe, expect, it } from 'vitest'
import { command, fixture } from './ink-assistant.fixture.js'
import { imageRequest } from '../../shared/ink-image-request.js'
import type { ArtState } from '../../api/lib/ink-assistant/pictures.js'

const first = '你帮我生成一张宇宙的图片'
const moon = '算了给我生成月亮的图片吧'
const sun = '算了改成太阳吧'
const stars = '算了改成星星吧'
const say = (text: string) => command({ kind: 'chat', text })
const revise = (original: ReturnType<typeof say>, text: string, rank: number) =>
  command({ kind: 'chat', text, drawing: { root: original.id, rank } })
const ready: ArtState = { state: 'ready', asset: { id: '6381117c-884d-4c7e-9871-e2fa78626cc6',
  url: '/api/ink-assistant/pictures/6381117c-884d-4c7e-9871-e2fa78626cc6' } }

describe('steering a live image request', () => {
  it('recognizes the original command but does not infer a purchase from a bare change of mind', () => {
    expect(imageRequest(first)).toMatchObject({ kind: 'draw' })
    expect(imageRequest('你帮我画过这只猫吗？')).toBeNull()
    for (const text of [moon, sun, stars, '改成太阳要多久？']) expect(imageRequest(text)).toBeNull()
  })
  it('takes the latest explicit direction without replaying the original or any intermediate sketch', async () => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    const last = revise(original, stars, 3)
    const alternative = revise(original, moon, 1)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.boot().execute('a', alternative)
      await f.service.execute('a', revise(original, sun, 2))
      await f.boot().execute('a', last)
      await f.service.execute('a', alternative)
      await f.boot().execute('a', last)
      await f.service.status('a', last.id)
      await f.service.status('a', original.id)
      await f.say('这时我还能问件别的事吗？')
      return ready
    })
    await f.service.execute('a', original)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
    const [a, b] = f.pictures.draw.mock.calls.map(([, p]) => p)
    expect(a.prompt).toContain('宇宙')
    expect(b.prompt).toContain('星星')
    expect(b.prompt).not.toMatch(/月亮|太阳|算了/u)
    expect(b.operation).not.toBe(a.operation)
    const saved = await f.boot().view('a')
    expect(saved.turns.filter(t => t.message).map(t => t.message)).toEqual([first, moon, sun, stars, '这时我还能问件别的事吗？'])
    expect(saved.turns.filter(t => t.pending)).toHaveLength(0)
    expect(saved.turns.at(-1)).toMatchObject({ resultOf: last.id, reply: { component: { kind: 'picture' } } })
    expect(f.store.read().account.drawing).toBeUndefined()
    await f.boot().execute('a', original)
    await f.boot().execute('a', last)
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it('replaces a drawing before dispatch with no second debit', async () => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    f.studio.check.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      await f.boot().execute('a', revise(original, moon, 1))
      return null
    })
    await f.service.execute('a', original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.draw.mock.calls[0][1].prompt).toContain('月亮')
    expect((await f.view()).turns.filter(t => t.pending)).toHaveLength(0)
  })
  it.each(['cancel', 'lost', 'reset', 'access', 'blocked', 'uncertain'] as const)('does not send a superseded or unverified change: %s', async mode => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    const direction = revise(original, moon, 1)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.boot().execute('a', direction)
      if (mode === 'cancel') await f.say('先别画了')
      if (mode === 'lost') throw new Error('disconnected')
      if (mode === 'uncertain') return { state: 'pending' }
      if (mode === 'reset') await f.act({ kind: 'reset', confirm: '确认重置', version: 1, agreements: 'cancel' })
      if (mode === 'access') f.studio.access.mockResolvedValue({ text: '暂时不可用' })
      if (mode === 'blocked') f.studio.check.mockResolvedValue({ reply: { text: '额度不足' } })
      return ready
    })
    await f.service.execute('a', original)
    f.pictures.inspect.mockResolvedValue(ready)
    await f.boot().status('a', original.id)
    await f.boot().status('a', direction.id)
    await f.boot().execute('a', direction)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    const saved = await f.view()
    expect(saved.turns.some(t => t.pending)).toBe(false)
    if (mode === 'reset') expect(saved.turns).toHaveLength(0)
  })
  it('uses sender order, including when the latest change reaches the API first', async () => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    f.pictures.draw.mockImplementationOnce(async () => {
      for (const change of [revise(original, stars, 3), revise(original, moon, 1), revise(original, sun, 2)]) {
        await f.boot().execute('a', change)
      }
      return ready
    })
    await f.service.execute('a', original)
    expect(f.pictures.draw.mock.calls.map(([, p]) => p.prompt)).toEqual([first, expect.stringContaining('星星')])
  })
  it('does not bind a failed request or unbound shorthand to a different drawing', async () => {
    const f = fixture()
    await f.adopt()
    const other = say(first)
    await f.service.execute('a', other)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.service.execute('a', revise(other, moon, 1))
      await f.say(stars)
      return ready
    })
    await f.say('画一张白色的灯塔')
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it.each(['先别画了', '算了改成太阳吧，先别画', '取消画图', '图片先不用生成了'])('cancels across a different topic and even when access changes: %s', async text => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.boot().execute('a', revise(original, moon, 1))
      await f.say('今天有什么安排？')
      f.state.plan = null
      await f.say(text)
      f.state.plan = 'plus'
      return ready
    })
    await f.service.execute('a', original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect((await f.view()).turns.some(t => t.pending)).toBe(false)
  })
  it('does not revive an earlier change arriving after a cancellation', async () => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.boot().execute('a', revise(original, '先别画了', 2))
      await f.boot().execute('a', revise(original, moon, 1))
      return ready
    })
    await f.service.execute('a', original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('retires an unsent brief after sender loss even if the original is still uncertain', async () => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    const next = revise(original, stars, 1)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.boot().execute('a', next)
      f.state.now += 86_400_000
      await f.boot().status('a', next.id)
      await f.boot().status('a', original.id)
      return ready
    })
    await f.service.execute('a', original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect((await f.view()).turns.find(t => t.id === next.id)?.reply.text).toContain('没提交')
  })
  it.each(['改成英文回复我吧', '换成深色模式吧', '改成简洁点', '改成小墨', '改成楷体', '改成星星，明天再画', '算了改成星星会好看吗？', '算了改成太阳吧，先别画', '算了改成太阳吧，不要扣费', '这段对话是“算了改成太阳吧”',
    '把昵称改成月亮', '如果改成星星呢', '提醒我明天改成月亮', '把字号改成18号', '改成太阳要花多少额度？'])('never treats %s as a paid revision', async text => {
    const f = fixture()
    await f.adopt()
    const original = say(first)
    f.pictures.draw.mockImplementationOnce(async () => {
      await f.service.execute('a', revise(original, text, 1))
      return ready
    })
    await f.service.execute('a', original)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
})
