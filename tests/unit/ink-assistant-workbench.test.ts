import { describe, expect, it, vi } from 'vitest'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { workbenchTools } from '../../api/lib/ink-assistant/workbench-tools.js'
import { command, fixture, origin } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const book = '雾港来信'
const view = (name = 'structure', intent = 'edit') => nativeCall('workbench_read', { book, view: name, intent })
const change = (action: string, args = {}) => nativeCall('workbench_save', { book, change: { action, ...args } })
const rename = () => change('chapter_rename', { chapterOrder: 2, title: '海潮' })
const find = (purpose = 'preview') => nativeCall('project_search', { book, purpose, query: '潮声', fields: ['content'] })
const preview = (query = '潮声') => nativeCall('changeset_preview', { book, query, replacement: '汽笛' })

async function setup() {
  const f = fixture()
  await f.adopt()
  const readable = f.studio.readable.getMockImplementation()!
  f.studio.readable.mockImplementation(async (owner, batch) => ({ ...await readable(owner, batch), names: new Map([['book', book]]) }))
  const workbenchRead = vi.fn<NonNullable<StudioBridge['workbenchRead']>>(async () => ({ facts: { text: '潮声' }, refs: [], stamp: 'verified' }))
  const workbenchSave = vi.fn<NonNullable<StudioBridge['workbenchSave']>>(async () =>
    ({ data: { title: '海潮' }, title: '海潮', chapterId: 'chapter-2', savedAt: origin }))
  Object.assign(f.studio, { workbenchRead, workbenchSave })
  queueTools(f, [[discover('workbench_read', 'project_search')]])
  return { f, workbenchRead, workbenchSave }
}

describe('小墨作品管理与全书检索', () => {
  it('renames the observed chapter without authoring a run and replays the receipt once', async () => {
    const { f, workbenchSave } = await setup()
    const cmd = command({ kind: 'chat', text: '把雾港来信第二章改名为海潮，不要委派。' })
    queueTools(f, [[view()], [rename()]], '已将第二章改名为《海潮》。')
    const reply = await f.service.execute('a', cmd)
    expect(reply.links).toContainEqual({ kind: 'chapter', novelId: 'book', title: '海潮', chapterId: 'chapter-2' })
    await f.boot().execute('a', cmd)
    expect(workbenchSave).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ book, novelId: 'book', stamp: 'verified' }),
      expect.objectContaining({ change: { action: 'chapter_rename', chapterOrder: 2, title: '海潮' } }))
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('previews a replacement without reporting a manuscript write', async () => {
    const { f, workbenchSave } = await setup()
    workbenchSave.mockResolvedValue({ data: { applied: false, changeSetId: 'draft' }, preview: true })
    queueTools(f, [[find()], [preview()]], '仅生成了替换预览。')
    const reply = await f.say('雾港来信全书的潮声换成汽笛，先给预览。')
    expect(workbenchSave).toHaveBeenCalledOnce()
    expect(reply.contentSaved).toBeUndefined()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each([
    ['discussion', view('structure', 'read'), rename()],
    ['spoofed version', view(), change('chapter_rename', { chapterOrder: 2, title: '海潮', revision: 1 })],
    ['unread chapter', view(), change('chapter_split', { chapterOrder: 2, title: '海潮', secondStartsWith: '夜里' })],
    ['different word', find(), preview('雷声')],
    ['ordinary search', find('search'), preview()],
    ['invented directive', view('directives'), change('directive_save', { kind: 'must', text: '捏造的长期要求' })],
  ] as const)('does not save on %s', async (_, read, write) => {
    const { f, workbenchSave } = await setup()
    queueTools(f, [[read], [write]], '先核对原稿。')
    await f.say('查雾港来信的材料。')
    expect(workbenchSave).not.toHaveBeenCalled()
  })

  it('offers no self-approval, fabricated target or author confirmation field', () => {
    const save = workbenchTools[1]
    for (const action of ['changeset_apply', 'changeset_rollback', 'plan_delete', 'novel_publish', 'task_spawn']) {
      expect(save.normalize({ book, change: { action } })).toBeUndefined()
    }
    expect(save.normalize({ book, change: { action: 'chapter_rename', chapterId: 'foreign', chapterOrder: 2, title: '无效' } })).toBeUndefined()
    expect(save.normalize({ book, change: { action: 'cover_prompt_set', prompt: '月色下的旧港口' } })).toBeDefined()
  })

  it.each(['actionConfirm', 'actionCancel'] as const)('honours the publication card on %s and sends only a model-generated receipt', async kind => {
    const { f } = await setup()
    const review = { label: '确认发布', detail: '第一章，关注可见，北京时间 8 点。', fingerprint: 'observed' }
    const workbenchCommit = vi.fn(async () => ({ data: { scheduled: 1, planId: 'private-id' } }))
    Object.assign(f.studio, { workbenchReview: vi.fn(async () => review), workbenchCommit })
    const request = command({ kind: 'chat', text: '第一章明早八点给关注我的人看。' })
    const publication = { action: 'publication', chapters: [{ order: 1, visibility: 'followers' }], startsAt: '2030-01-02T08:00:00+08:00' }
    queueTools(f, [[view('publication')], [nativeCall('workbench_confirm', { book, change: publication })]], '按这个时间发吗？')
    const proposal = await f.service.execute('a', request)
    expect(proposal.component, proposal.text).toMatchObject({ kind: 'action', detail: review.detail })
    expect(workbenchCommit).not.toHaveBeenCalled()
    const decision = command({ kind, offerId: request.id })
    queueTools(f, [], '已经排好，明早八点发布第一章。')
    const result = await f.service.execute('a', decision)
    expect(await f.boot().execute('a', decision)).toEqual(result)
    if (kind === 'actionConfirm') {
      expect(workbenchCommit).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ ...review, change: publication, origin: request.id }))
      expect(result.text).toContain('明早八点发布第一章')
      expect(result.text).not.toContain('private-id')
    } else expect(workbenchCommit).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['actionConfirm', 'actionCancel'] as const)('only commits the displayed action on %s', async kind => {
    const { f, workbenchSave } = await setup()
    const review = { label: '合并章节', detail: '把第二章追加到第一章，删除原第二章。', fingerprint: 'observed' }
    const workbenchReview = vi.fn(async () => review)
    const workbenchCommit = vi.fn(async () => ({ data: { merged: true }, chapterId: 'chapter-1' }))
    Object.assign(f.studio, { workbenchReview, workbenchCommit })
    const request = command({ kind: 'chat', text: '把雾港来信第二章合并到第一章，移除第二章。' })
    const merge = { action: 'chapter_merge', chapterOrder: 1, sourceOrder: 2 }
    queueTools(f, [[view()], [nativeCall('workbench_confirm', { book, change: merge })]], '请确认。')
    const proposal = await f.service.execute('a', request)
    expect(proposal.component, proposal.text).toMatchObject({ kind: 'action', detail: review.detail })
    expect(workbenchCommit).not.toHaveBeenCalled()
    const decision = command({ kind, offerId: request.id })
    const result = await f.service.execute('a', decision)
    expect(await f.boot().execute('a', decision)).toEqual(result)
    if (kind === 'actionConfirm') {
      expect(workbenchCommit).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ ...review, change: merge, origin: request.id }))
      expect(result.text).toContain('已完成')
    } else expect(workbenchCommit).not.toHaveBeenCalled()
    expect(workbenchSave).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
