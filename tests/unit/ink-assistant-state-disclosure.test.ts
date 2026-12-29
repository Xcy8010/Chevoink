import { describe, expect, it, vi } from 'vitest'
import { disclosureScope } from '../../api/lib/ink-assistant/reading.js'
import { permitsProjection } from '../../api/lib/ink-assistant/tool-contract.js'
import { command, fixture, target } from './ink-assistant.fixture.js'
import { discover, nativeCall as call, queueTools } from './ink-assistant-native.fixture.js'

const mute = 'book_attention_set'
const restricted = '先别主动通知这本作品'
const sent = (f: ReturnType<typeof fixture>) => JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages))
const blockedReads = ['assistant_memory_find', 'chapter_read', 'community_read', 'assistant_tasks']

describe('content disclosure limits are not state-action authorization', () => {
  it('does not reject an explicitly muted current work merely because the scope is restricted', async () => {
    const f = fixture()
    await f.adopt()
    f.model.prepare.mockClear()
    expect(disclosureScope(restricted)).toBe('none')
    queueTools(f, [[discover(mute, ...blockedReads)], [
      call(mute, { current: true, muted: true }),
      ...blockedReads.map(name => call(name, {})),
      call('ink_find', { area: 'books' }),
    ]], '好的，已暂停这本作品的主动通知。')
    const input = command({ kind: 'chat', text: restricted, novelId: target.novelId })
    await f.service.execute('a', input)
    const result = f.store.read()
    const row = result.entries.get(input.id)!
    expect(result.account.bookAttention).toMatchObject([{ novelId: target.novelId, muted: true }])
    expect(row.noArchive).toBe(true)
    expect(row.tools?.steps.filter(step => step.name !== 'ink_tools').map(step => step.state)).toEqual(['ok','failed','failed','failed','failed','failed'])
    expect(f.review).not.toHaveBeenCalled()
    expect(f.studio.hasBook).toHaveBeenCalledWith('a', target.novelId)
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(sent(f)).not.toContain(target.novelTitle)
    await f.boot().execute('a', input)
    expect(f.store.read().account.bookAttention).toEqual(result.account.bookAttention)
    expect(f.store.read().charges).toEqual(result.charges)
  })

  it.each(['foreign-current','foreign-named','denied'] as const)('does not turn a state operation into owner access (%s)', async mode => {
    const f = fixture()
    await f.adopt()
    if (mode === 'denied') f.studio.accountAllowed.mockResolvedValue(false)
    if (mode === 'foreign-named') f.studio.booksNamed.mockResolvedValue(['foreign'])
    const text = mode === 'foreign-named' ? '先别主动通知《其他书》这本作品' : restricted
    expect(disclosureScope(text)).toBe('none')
    const args = mode === 'foreign-named' ? { book: '其他书', muted: true } : { current: true, muted: true }
    queueTools(f, [[discover(mute)], [call(mute, args)]], '收到。')
    const input = command({ kind: 'chat', text, novelId: mode === 'foreign-current' ? 'foreign' : target.novelId })
    await f.service.execute('a', input)
    const result = f.store.read()
    expect(result.account.bookAttention).toBeUndefined()
    expect(result.entries.get(input.id)?.tools?.steps.at(-1)?.state).toBe('failed')
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(f.studio.library).not.toHaveBeenCalled()
  })

  it('allows exact own cancellation without disclosing the existing agreement subject', async () => {
    const f = fixture()
    await f.adopt()
    const privateSubject = '隐秘的候鸟设定'
    await f.act({ kind: 'watch', novelId: target.novelId, text: privateSubject })
    const agreementId = f.store.read().account.agreements[0].id
    f.model.prepare.mockClear()
    const text = '不要读作品正文，取消这个关注'
    expect(disclosureScope(text)).toBe('none')
    queueTools(f, [[discover('agreement_cancel')], [call('agreement_cancel', { agreementId })]], '已取消。')
    await f.service.execute('a', command({ kind: 'chat', text, novelId: target.novelId }))
    expect(f.store.read().account.agreements).toEqual([])
    expect(sent(f)).not.toContain(privateSubject)
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(f.studio.library).not.toHaveBeenCalled()
  })

  it('tracks a confirmed current task without reading its manuscript or disclosing its stored titles to the model', async () => {
    const f = fixture()
    await f.adopt()
    f.model.prepare.mockClear()
    const text = '不要读正文，只跟踪这个任务完成时通知我'
    expect(disclosureScope(text)).toBe('none')
    queueTools(f, [[discover('studio_task_manage')], [call('studio_task_manage', { action: 'watch', current: true })]], '任务完成时我会通知你。')
    const input = command({ kind: 'chat', text, novelId: target.novelId, sessionId: target.sessionId })
    await f.service.execute('a', input)
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: target.novelId, follow: { sessionId: target.sessionId, runId: 'live' } }])
    expect(f.studio.taskState).toHaveBeenCalledWith('a', target.novelId, target.sessionId, undefined)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(sent(f)).not.toContain(target.novelTitle)
    expect(sent(f)).not.toContain(target.title)
  })

  it('keeps a pause action behind its existing real confirmation even when reading is forbidden', async () => {
    const f = fixture()
    await f.adopt()
    const pauseRun = vi.fn()
    Object.assign(f.studio, { pauseRun })
    f.model.prepare.mockClear()
    const text = '不要读作品正文，先暂停当前任务'
    expect(disclosureScope(text)).toBe('none')
    queueTools(f, [[discover('studio_task_manage')], [call('studio_task_manage', { action: 'pause', current: true })]], '请确认暂停。')
    const input = command({ kind: 'chat', text, novelId: target.novelId, sessionId: target.sessionId })
    await f.service.execute('a', input)
    expect(f.store.read().entries.get(input.id)?.actionOffer?.action).toMatchObject({ kind: 'pause', runId: 'live' })
    expect(pauseRun).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(sent(f)).not.toContain(target.title)
  })

  it('retains the title-only chapter projection even when a non-reading control is also selected', async () => {
    const f = fixture()
    await f.adopt()
    const text = '第一章只看标题，关闭本书主动建议'
    expect(disclosureScope(text)).toBe('titles')
    f.studio.excerpt.mockResolvedValue({ novelId: 'book', novelTitle: target.novelTitle, chapterId: 'ch',
      chapterTitle: '港口', savedAt: f.state.now, text: '隐去的原文' })
    queueTools(f, [[discover(mute, 'chapter_read')], [
      call(mute, { current: true, muted: true }),
      call('chapter_read', { current: true, index: 1, titleOnly: false }),
    ]], '已关闭主动建议，章节标题是港口。')
    await f.service.execute('a', command({ kind: 'chat', text, novelId: 'book' }))
    expect(f.store.read().account.bookAttention).toMatchObject([{ novelId: 'book', muted: true }])
    expect(f.studio.excerpt).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({ titleOnly: true }))
    expect(sent(f)).not.toContain('隐去的原文')
  })

  it('permits only precise non-content states, not reading, old ordinal, arbitrary creation or forwarding', () => {
    for (const scope of ['none', 'titles'] as const) {
      expect(permitsProjection(scope,mute,'workspace',{ current:true, muted:true })).toBe(true)
      expect(permitsProjection(scope,'agreement_cancel','workspace',{ agreementId:'known' })).toBe(true)
      expect(permitsProjection(scope,'agreement_cancel','workspace',{ agreementId:'known', index:1 })).toBe(false)
      expect(permitsProjection(scope,'assistant_silence','workspace',{ target:'daily', apply:true, silence:null })).toBe(true)
      expect(permitsProjection(scope,'assistant_silence','workspace',{ target:'all', silence:null })).toBe(false)
      expect(permitsProjection(scope,'studio_task_manage','workspace',{ action:'resume', current:true })).toBe(false)
      expect(permitsProjection(scope,'studio_task_manage','workspace',{ action:'supplement', current:true })).toBe(false)
      expect(permitsProjection(scope,'studio_delegate','workspace',{ current:true })).toBe(false)
      expect(permitsProjection(scope,'novel_blank_create','workspace',{ titleSource:'suggested' })).toBe(false)
      expect(permitsProjection(scope,'assistant_tasks','workspace',{})).toBe(false)
      expect(permitsProjection(scope,'community_read','community',{})).toBe(false)
      expect(permitsProjection(scope,'assistant_memory_find','memory',{})).toBe(false)
    }
  })
})
