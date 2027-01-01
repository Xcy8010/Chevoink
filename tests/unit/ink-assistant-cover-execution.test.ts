import { describe, expect, it, vi } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'

const book = '雾港来信'
const text = '现在给《雾港来信》画一张封面'
async function scenario(permission?: 'allow' | 'ask' | 'deny') {
  const f = fixture()
  await f.adopt()
  const identity = { id: 'book', title: book, revision: 'version', byline: '听风 著' }
  const permissions = vi.fn(async () => ({ generate: permission, apply: undefined as typeof permission }))
  Object.assign(f.store.gallery, { coverIdentity: async () => identity, permissions })
  f.store.gallery.books.mockResolvedValue([{ ...identity, public: false, previous: null }])
  function prepare(intent = 'generate', input = text, verified = true) {
    queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', {
      shape: 'jacket', source: 'new', intent, cover: { book, design: '渡船隐在晨雾中' },
    })]])
    directReview(f, ...verified ? [{ name: 'image_prepare', args: { book, intent } }] : [])
    return command({ kind: 'chat', text: input })
  }
  return { ...f, identity, prepare, permissions }
}
describe('scoped cover execution', () => {
  it('keeps read-only references apart when a provider merges adjacent user messages', async () => {
    const f = await scenario('allow')
    const input = f.prepare()
    await f.service.execute('a', input)
    const review = f.model.prepare.mock.calls.map(([draft]) => draft)
      .find(draft => draft.tools?.[0].function.name === 'report_identity_requests')!
    expect(review.messages.at(-1)).toEqual({ role: 'user', content: text })
    expect(review.messages.at(-2)?.role).not.toBe('user')
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it.each(['empty', 'private', 'populated'])('checks preceding memory results before forwarding a cover: %s', async mode => {
    const f = await scenario('allow')
    const scoped = mode !== 'private'
    if (mode === 'populated') {
      await f.act({ kind: 'remember', scope: { kind: 'work', novelId: 'book' }, label: '画面', value: '画面有一片星光', version: 1 })
      expect(f.store.read().account.notes).toHaveLength(1)
    }
    const intent = 'generate'
    queueTools(f, [[discover('image_prepare', 'assistant_memory_find')],
      [nativeCall('assistant_memory_find', { ...(scoped && { book }), query: '画面' })],
      [nativeCall('image_prepare', { intent, source: 'new', shape: 'jacket', instruction: text,
        cover: { book, design: '近景只留红邮筒' } })]])
    directReview(f, { name: 'image_prepare', args: { book, intent } })
    const req = command({ kind: 'chat', text })
    await f.service.execute('a', req)
    await f.boot().execute('a', req)
    expect(f.pictures.draw).toHaveBeenCalledTimes(mode === 'empty' ? 1 : 0)
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it.each(['button', 'combined'])('delivers a model-authored message only after commit, once: %s', async mode => {
    const f = await scenario('allow')
    const combined = mode === 'combined'
    const input = combined ? f.prepare('generate_apply', text + '，画好就换上') : f.prepare()
    if (!combined) await f.service.execute('a', input)
    const click = combined ? input : command({ kind: 'choose-book', applyBound: true, imageId: input.id })
    const words = '已经换上你挑的那张了。'
    const order: boolean[] = []
    f.post.mockImplementationOnce(async () => {
      order.push(f.store.read().entries.get(input.id)?.picture?.applied === 'book')
      return receipt(words)
    })
    const result = await f.service.execute('a', click)
    await f.boot().execute('a', click)
    await f.boot().status('a', click.id)
    expect(order).toEqual([true])
    expect(result.statusText).toBeUndefined()
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    expect(draft.tools).toBeUndefined()
    expect(JSON.stringify(draft.messages)).toContain(book)
    const turns = (await f.boot().view('a')).turns
    expect(turns.filter(t => t.reply.component?.kind !== 'greeting' && t.reply.text)).toHaveLength(1)
    expect(turns.at(-1)?.reply).toEqual({ text: words,
      links: [{ kind: 'book', novelId: 'book', title: book, label: '查看《' + book + '》', below: true }] })
    expect(turns.filter(t => t.message)).toHaveLength(1)
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('keeps the committed operation silent if its text provider fails, without replaying', async () => {
    const f = await scenario('allow')
    const input = f.prepare()
    await f.service.execute('a', input)
    const click = command({ kind: 'choose-book', applyBound: true, imageId: input.id })
    const before = f.post.mock.calls.length
    f.post.mockRejectedValueOnce(Error('transport lost'))
    await f.service.execute('a', click)
    await f.boot().execute('a', click)
    expect(f.post.mock.calls.length).toBe(before + 1)
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect((await f.view()).turns.some(t => t.reply.component?.kind !== 'greeting' && (t.reply.text || t.reply.delivery))).toBe(false)
  })
  it('does not present a legacy button receipt as speech or regenerate it on history reads', async () => {
    const f = await scenario()
    await f.store.locked('a', async tx => {
      await tx.save({ epoch: tx.account.epoch, version: tx.account.version, phase: 'done', fingerprint: 'legacy',
        trace: { v: 1, kind: 'apply-cover', startedAt: f.state.now, duplicates: 0 },
        turn: { id: 'old', at: new Date(f.state.now).toISOString(), reply: { text: '旧版系统确认', plain: true,
          component: { kind: 'applied', novelId: 'book', title: book, url: '' } } } })
    })
    expect((await f.view()).turns.at(-1)?.reply.text).toBe('')
    expect(f.store.read().entries.get('old')?.turn.reply.text).toBe('旧版系统确认')
    expect(f.post).not.toHaveBeenCalled()
  })
  it('leaves the application intact and silent when no text model is available', async () => {
    const f = await scenario('allow')
    const req = f.prepare()
    await f.service.execute('a', req)
    const calls = f.post.mock.calls.length
    f.model.current.mockResolvedValueOnce(null)
    const click = command({ kind: 'choose-book', applyBound: true, imageId: req.id })
    expect((await f.service.execute('a', click)).component?.kind).toBe('applied')
    await f.boot().execute('a', click)
    expect(f.post).toHaveBeenCalledTimes(calls)
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect((await f.view()).turns.at(-1)?.reply.text).toBe('')
  })
  it('uses existing spending permission, persists a standalone picture, applies once across devices', async () => {
    const f = await scenario('allow')
    const input = f.prepare()
    const reply = await f.service.execute('a', input)
    expect(reply).toMatchObject({ text: '', component: { kind: 'picture' } })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    await f.boot().execute('a', input)
    const apply = () => f.boot().execute('a', command({ kind: 'choose-book', applyBound: true, imageId: input.id }))
    const [first] = await Promise.all([apply(), apply()])
    expect(first).toMatchObject({ text: '', component: { kind: 'applied', novelId: 'book' } })
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    const turns = (await f.boot().view('a')).turns
    expect(turns.filter(t => t.message).map(t => t.message)).toEqual([text])
    expect(turns.find(t => t.id === input.id)?.reply.component).toMatchObject({ applied: { novelId: 'book' } })
  })
  it.each([[true, true], [false, true], [true, false], [false, false]])(
    'requires verified intent to apply the prior candidate, verified=%s quoted=%s', async (verified, quoted) => {
    const f = await scenario('allow')
    const req = f.prepare()
    await f.service.execute('a', req)
    const name = 'cover_preview'
    const args = { apply: true }
    queueTools(f, [[discover(name)], [nativeCall(name, args)]], '我把你选的那张换上了。')
    directReview(f, ...verified ? [{ name, args }] : [])
    const reply = await f.service.execute('a', command({ kind: 'chat', text: verified ? '这张直接换上吧' : '先别换，我还想再看看',
      replyTo: quoted ? { turnId: req.id, side: 'ink' } : undefined }))
    expect(f.store.gallery.assign).toHaveBeenCalledTimes(verified ? 1 : 0)
    if (verified) expect(reply).toMatchObject({ text: '我把你选的那张换上了。', component: { kind: 'applied', novelId: 'book' } })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('lets a new topic proceed with an open book picker, without changing a cover', async () => {
    const f = await scenario('allow')
    const input = f.prepare()
    await f.service.execute('a', input)
    const picker = command({ kind: 'choose-book', imageId: input.id })
    await f.service.execute('a', picker)
    const coverQuestionId = (await f.view()).coverQuestionId
    expect(coverQuestionId).toBe(picker.id)
    f.post.mockResolvedValueOnce(receipt('可以从一场大雾写起。'))
    const reply = await f.act({ kind: 'chat', text: '先不换了，聊聊下一章怎么开头', coverQuestionId })
    expect(reply.text).toContain('大雾')
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect((await f.view()).coverQuestionId).toBeUndefined()
  })
  it('keeps a legacy choose-book preview read-only for an already bound public book', async () => {
    const f = await scenario('allow')
    const input = f.prepare()
    await f.service.execute('a', input)
    f.permissions.mockResolvedValue({ generate: 'allow', apply: 'ask' })
    f.store.gallery.books.mockResolvedValue([{ ...f.identity, public: true, previous: null }])
    const preview = command({ kind: 'choose-book', imageId: input.id })
    const result = await f.service.execute('a', preview)
    expect(result.component).toMatchObject({ kind: 'books', options: [{ id: 'book', public: true }] })
    expect(result.text).toContain('确认后读者将看到新封面')
    await f.boot().execute('a', preview)
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    const words = '我给《雾港来信》换上你挑的那张了。'
    const calls = f.post.mock.calls.length
    f.post.mockResolvedValueOnce(receipt(words))
    const apply = command({ kind: 'apply-cover', offerId: preview.id, novelId: 'book', confirm: '设为作品封面' })
    await f.service.execute('a', apply)
    await f.boot().execute('a', apply)
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(calls + 1)
    const delivered = (await f.boot().view('a')).turns.filter(t => t.reply.text === words)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].reply.status).toBeUndefined()
    expect(delivered[0].message).toBeUndefined()
  })
  it('reconciles an applied picture without buying a new response on status reads', async () => {
    const f = await scenario('allow')
    const draw = f.pictures.draw.getMockImplementation()!
    f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
    const input = f.prepare('generate_apply', text + '并直接换上')
    expect((await f.service.execute('a', input)).component?.kind).toBe('recheck')
    const picture = f.pictures.draw.mock.calls[0][1]
    f.pictures.inspect.mockResolvedValue(await draw('a', picture))
    const before = f.store.read().account.budget
    const calls = f.post.mock.calls.length
    for (let i = 0; i < 2; i++) {
      const result = await f.boot().status('a', input.id)
      expect(result.component).toMatchObject({ kind: 'picture', applied: { novelId: 'book' } })
    }
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(calls)
    expect(f.store.read().account.budget).toEqual(before)
  })
  it('applies only on a verified combined request', async () => {
    const f = await scenario('allow')
    const reply = await f.service.execute('a', f.prepare('generate_apply', text + '并直接换上'))
    expect(reply.component).toMatchObject({ kind: 'picture', applied: { novelId: 'book' } })
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    const result = [...f.store.read().entries.values()].find(e => e.picture)
    expect(result?.trace?.effect).toBe('drawn')
    expect(result?.tools?.steps.find(step => step.name === 'image_prepare')?.state).toBe('ok')
  })
  it.each(['如果给《雾港来信》做张封面呢', '她说：“给《雾港来信》画一张。”', text + '，算了先别画'])('does not purchase on %s', async input => {
    const f = await scenario('allow')
    await f.service.execute('a', f.prepare('generate', input, false))
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })
  it.each([true, false])('resolves an unnamed book only in a bound window, local=%s', async local => {
    const f = await scenario('allow')
    const intent = 'generate'
    queueTools(f, [[discover('image_prepare', 'workspace_context', 'platform_help')],
      [nativeCall('workspace_context', { source: 'current' }), nativeCall('platform_help', { topic: 'writing' })],
      [nativeCall('image_prepare', { intent, source: 'new', shape: 'jacket', cover: { book, design: '雾中栈桥' } })]])
    directReview(f, { name: 'image_prepare', args: { intent } })
    await f.service.execute('a', command({ kind: 'chat', text: '现在给这本画张封面。',
      ...(local && { novelId: 'book', sessionId: 'thread' }) }))
    expect(f.pictures.draw).toHaveBeenCalledTimes(local ? 1 : 0)
  })
  it('never transfers a grant to a new subscription or a different title owner', async () => {
    const f = await scenario()
    const input = f.prepare()
    await f.service.execute('a', input)
    await f.act({ kind: 'actionConfirm', offerId: input.id, remember: true })
    f.state.plan = 'pro69'
    expect((await f.boot().execute('a', f.prepare())).component?.kind).toBe('action')
    f.state.plan = 'plus'
    f.identity.id = 'different'
    await f.boot().execute('a', f.prepare())
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('binds an ongoing grant to the account, plan, action and book without storing model text as authority', async () => {
    const f = await scenario()
    const input = f.prepare()
    const preview = await f.service.execute('a', input)
    expect(preview.component).toMatchObject({ kind: 'action', remember: expect.stringContaining('始终') })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    const click = command({ kind: 'actionConfirm', offerId: input.id, remember: true })
    const result = await f.boot().execute('a', click)
    expect(result.component).toMatchObject({ kind: 'picture', revokeGrant: click.id })
    await f.boot().execute('a', click)
    await f.act({ kind: 'actionConfirm', offerId: input.id, remember: true })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.store.read('b').account.pictureGrants).toBeUndefined()
    const second = await f.boot().execute('a', f.prepare('generate', text + '，这次改成蓝色'))
    expect(second.component).toMatchObject({ kind: 'picture', revokeGrant: click.id })
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
    expect(await f.act({ kind: 'revokePictureGrant', grantId: click.id })).toMatchObject({ status: true })
    expect(JSON.stringify(await f.view())).not.toContain('revokeGrant')
    const third = await f.boot().execute('a', f.prepare())
    expect(third.component?.kind).toBe('action')
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it.each(['ask', 'deny'] as const)('respects explicit %s even with enough budget', async rule => {
    const f = await scenario(rule)
    const input = f.prepare()
    const reply = await f.service.execute('a', input)
    if (rule === 'ask') expect(reply.component).toMatchObject({ kind: 'action' })
    else expect(reply.component?.kind).not.toBe('action')
    await f.act({ kind: 'actionConfirm', offerId: input.id, remember: true })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().account.pictureGrants).toBeUndefined()
  })
  it('retains a paid candidate on version conflict, never applies it to another revision', async () => {
    const f = await scenario('allow')
    const draw = f.pictures.draw.getMockImplementation()!
    f.pictures.draw.mockImplementationOnce(async (...args) => {
      f.identity.revision = 'edited'
      return draw(...args)
    })
    const input = f.prepare('generate_apply', text + '并设为封面')
    const reply = await f.service.execute('a', input)
    expect(reply.component?.kind).toBe('picture')
    expect(reply.statusText).toContain('未更换')
    expect(reply.component).toMatchObject({ kind: 'picture', coverClosed: true })
    const progress = (await f.boot().view('a')).turns.find(t => t.id === input.id)?.activity
    expect(progress).toMatchObject({ state: 'attention', summary: '封面未更换' })
    expect(progress?.steps.at(-1)?.state).toBe('attention')
    expect(progress?.steps.some(s => s.title === '已设为作品封面')).toBe(false)
    await f.act({ kind: 'choose-book', applyBound: true, imageId: input.id })
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('recovers the original unknown result after reopening and never retries the purchase', async () => {
    const f = await scenario('allow')
    const draw = f.pictures.draw.getMockImplementation()!
    f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
    const input = f.prepare()
    expect((await f.service.execute('a', input)).component?.kind).toBe('recheck')
    const picture = f.pictures.draw.mock.calls[0][1]
    f.pictures.inspect.mockResolvedValue(await draw('a', picture))
    await f.boot().execute('a', input)
    expect((await f.boot().status('a', input.id)).component?.kind).toBe('picture')
    expect(f.pictures.inspect.mock.calls[0][1].operation).toBe(picture.operation)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it.each(['refused', 'pending', 'unavailable'] as const)('does not leave invisible permission after %s', async state => {
    const f = await scenario()
    const input = f.prepare()
    await f.service.execute('a', input)
    f.pictures.draw.mockResolvedValueOnce({ state })
    await f.act({ kind: 'actionConfirm', offerId: input.id, remember: true })
    expect(f.store.read().account.pictureGrants).toBeUndefined()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('retains the explicit grant if a second client observes success before the live sender returns', async () => {
    const f = await scenario()
    const input = f.prepare()
    await f.service.execute('a', input)
    const click = command({ kind: 'actionConfirm', offerId: input.id, remember: true })
    const draw = f.pictures.draw.getMockImplementation()!
    const release = Promise.withResolvers<void>()
    const saved = Promise.withResolvers<void>()
    f.pictures.draw.mockImplementationOnce(async (...args) => {
      const ready = await draw(...args)
      f.pictures.inspect.mockResolvedValueOnce(ready)
      saved.resolve()
      await release.promise
      return ready
    })
    const sending = f.service.execute('a', click)
    await saved.promise
    const first = await f.boot().status('a', click.id)
    release.resolve()
    const last = await sending
    expect(first.component).toMatchObject({ kind: 'picture', revokeGrant: click.id })
    expect(last.component).toEqual(first.component)
    expect(f.store.read().account.pictureGrants).toHaveLength(1)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('honors a one-time combined approval with future generation only, even when application requires a click', async () => {
    const f = await scenario()
    f.permissions.mockResolvedValue({ generate: undefined, apply: 'ask' })
    const input = f.prepare('generate_apply', text + '并换上')
    expect((await f.service.execute('a', input)).component?.kind).toBe('action')
    const result = await f.act({ kind: 'actionConfirm', offerId: input.id, remember: true })
    expect(result.component).toMatchObject({ kind: 'picture', applied: { novelId: 'book' }, revokeGrant: expect.any(String) })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
  })
  it('preserves read evidence while drawing and cancels outstanding application after a global correction', async () => {
    const f = await scenario('allow')
    const input = f.prepare('generate_apply', text + '并换上')
    const draw = f.pictures.draw.getMockImplementation()!
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    f.pictures.draw.mockImplementationOnce(async (...args) => {
      started.resolve()
      await resume.promise
      return draw(...args)
    })
    const job = f.service.execute('a', input)
    await started.promise
    try {
      const other = f.boot()
      const view = await other.view('a')
      expect(view.latestUserTurnId).toBe(input.id)
      expect(view.turns.at(-1)).toMatchObject({ id: input.id, pending: true, modelReadAt: expect.any(String), activity: { kind: 'cover' } })
      queueTools(f, [[discover('image_stop')], [nativeCall('image_stop')]], '只保留这张候选。')
      await other.execute('a', command({ kind: 'chat', text: '先别换，等我看完' }))
      expect(f.store.read().entries.get(input.id)?.picture?.apply).toBeUndefined()
    } finally { resume.resolve() }
    expect((await job).component?.kind).toBe('picture')
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    const late = (await f.view()).turns.at(-1)!
    expect(late).toMatchObject({ resultOf: input.id, reply: { component: { kind: 'picture' } } })
    await f.act({ kind: 'choose-book', applyBound: true, imageId: late.id })
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
  })
  it('checks for a newer admitted command after the credit check and before purchase', async () => {
    const f = await scenario('allow')
    const input = f.prepare()
    f.studio.check.mockImplementationOnce(async () => {
      await f.boot().execute('a', command({ kind: 'chat', text: '先不要出图' }))
      return null
    })
    await f.service.execute('a', input)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().account.drawing).toBeUndefined()
  })
  it.each(['allow', 'stale', 'deny', 'different', 'unverified', 'ask'])('binds a revision to the actual private cover and its purchase scope: %s', async mode => {
    const f = await scenario('allow')
    const original = f.prepare()
    await f.service.execute('a', original)
    if (mode === 'stale') f.identity.revision = 'newer'
    if (mode === 'deny' || mode === 'ask') f.permissions.mockResolvedValue({ generate: mode, apply: undefined })
    const request = command({ kind: 'chat', text: '把上一张的船帆改成黑色，其他不动，不换上去。' })
    queueTools(f, [[nativeCall('assistant_message_send', { text: '只改船帆的颜色。' }), discover('image_prepare')],
      [nativeCall('image_prepare', { source: 'previous', shape: 'jacket', intent: 'generate',
        cover: { book: mode === 'different' ? '另一部' : book, design: '不应覆盖原画面' } })]])
    directReview(f, { name: 'image_prepare', args: { intent: 'generate', ...(mode !== 'unverified' && { source: 'previous' }) } })
    await f.service.execute('a', request)
    await f.boot().execute('a', request)
    expect(f.pictures.draw).toHaveBeenCalledTimes(mode === 'allow' ? 2 : 1)
    if (mode === 'ask') {
      expect(f.store.read().entries.get(request.id)?.actionOffer?.action.kind).toBe('draw')
      const card = (await f.view()).turns.find(t => t.reply.component?.kind === 'action')!
      await f.act({ kind: 'actionConfirm', offerId: card.id })
      expect(f.pictures.draw).toHaveBeenCalledTimes(2)
    }
    if (mode === 'allow' || mode === 'ask') {
      const pictures = [...f.store.read().entries.values()].filter(r => r.picture)
      expect(pictures.at(-1)?.picture?.sources).toEqual([pictures[0].picture!.asset!.url])
      expect(pictures.at(-1)?.picture?.coverTarget).toEqual(f.identity)
      expect(pictures.at(-1)?.picture?.prompt).not.toContain('不应覆盖原画面')
    }
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it('never spends a book grant on an unrelated illustration even with redundant intent', async () => {
    const f = await scenario('allow')
    queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: 'wide', intent: 'generate' })]])
    const request = command({ kind: 'chat', text: '画一张横版插图，两只白鹭。' })
    await f.service.execute('a', request)
    expect(f.store.read().entries.get(request.id)?.actionOffer?.action.kind).toBe('draw')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    await f.act({ kind: 'actionConfirm', offerId: request.id })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it('stops at the illustration card only for a full request with a delivered opening', async () => {
    for (const mixed of [false, true]) {
      const f = await scenario('allow')
      const instruction = '画一张雨中的海报'
      const lead = '海报的主角我想用雨里的那把伞。'
      const extra = '配文可以用《避雨》。'
      queueTools(f, [[nativeCall('assistant_message_send', { text: lead }), discover('image_prepare')],
        [nativeCall('image_prepare', { instruction, source: 'new', shape: 'wide' })]], extra)
      await f.say(mixed ? instruction + '，另外帮我拟一个标题。' : instruction)
      const turns = (await f.boot().view('a')).turns
      expect(turns.filter(t => t.reply.text === lead)).toHaveLength(1)
      expect(turns.some(t => t.reply.component?.kind === 'action')).toBe(true)
      expect(f.post).toHaveBeenCalledTimes(mixed ? 3 : 2)
      expect(f.pictures.draw).not.toHaveBeenCalled()
    }
  })
  it('preserves a complete review order after a current workspace lookup', async () => {
    const f = await scenario()
    const order = '交给当前会话核对这章的时间顺序，别改写正文，也别往后续写。'
    const request = command({ kind: 'chat', text: order, novelId: 'book', sessionId: 'thread' })
    queueTools(f, [[discover('workspace_context')], [nativeCall('workspace_context', { source: 'current' }),
      nativeCall('studio_delegate', { current: true, mode: 'review', instruction: order })]])
    await f.service.execute('a', request)
    expect(f.store.read().entries.get(request.id)?.actionOffer?.action.kind).toBe('submit')
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.act({ kind: 'actionConfirm', offerId: request.id })
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.studio.send.mock.calls)).toContain(order)
  })
})
