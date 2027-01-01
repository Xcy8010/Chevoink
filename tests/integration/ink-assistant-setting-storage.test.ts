import { describe, expect, it } from 'vitest'
import { deleteStoryMemoryEntry, listStoryMemories, projectStoryMemoryAt, saveStoryMemory, updateStoryMemoryEntry } from '../../api/lib/agent/story-memory.js'
import { digest, memoryScope, readableAssets, sourceKey } from '../../api/lib/ink-assistant/catalog-access.js'
import { inJournal } from '../../api/lib/ink-assistant/read-scope.js'
import type { InkSettingDraft, InkStoredSetting } from '../../api/lib/ink-assistant/setting-storage.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { prisma } from '../../api/lib/prisma.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

const studio = studioBridge(prisma)
const card = { memoryType: 'characterCard', title: '阿舟', content: '## 身份\n\n灯塔看守。\n\n## 当前处境\n\n失联。',
  expectedBookTitle: '雾港来信', turnId: 'synthetic' } as const
const revision = (item: InkStoredSetting) => ({ memoryId: item.id, expectedVersion: item.version,
  expectedUpdatedAt: item.updatedAt, expectedContentHash: digest(item.content), expectedSourceHash: item.sourceHash })

describe.runIf(available)('小墨亲自保存创作记忆', () => {
  it('serializes same-name creation and uses the Studio card shelf without starting a run', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const save = () => studio.saveSetting!(owner, novelId, card)
    const saves = await Promise.allSettled([save(), save()])
    expect(saves.filter(s => s.status === 'fulfilled')).toHaveLength(1)
    expect(saves).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'CONTENT_REVISION_CONFLICT' }) }))
    const [item] = await studio.readSettings!(owner, novelId)
    expect(item).toMatchObject({ title: card.title, content: card.content, status: 'inferred', version: 1 })
    const rows = await listStoryMemories(owner, novelId, { page: 1, pageSize: 20 })
    expect(rows.items).toMatchObject([{ id: item.id, memoryType: 'characterCard', content: card.content }])
    expect(await prisma.memoryEvidence.findFirst({ where: { memoryId: item.id } })).toMatchObject({
      sourceType: 'artifact', sourceId: expect.stringMatching(/^ink-setting:/),
    })
    const ref = { asset: 'memory' as const, novelId, id: item.id, savedAt: Date.parse(item.updatedAt) }
    const setting = { ...ref, setting: true as const }
    expect(await readableAssets(prisma, owner, [ref, setting], new Map())).toEqual(new Set([sourceKey(setting)]))
    expect(await prisma.projectMemoryEntry.count({ where: await memoryScope(prisma, owner, novelId) })).toBe(0)
    expect(await prisma.agentRun.count({ where: { userId: owner } })).toBe(0)
    expect(await prisma.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
    expect(await prisma.aiUsageLog.count({ where: { userId: owner } })).toBe(0)
  }), 30_000)

  it('updates a writing assistant card in place, retaining identity and unchanged sections, and protects author edits and deletion', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const old = await saveStoryMemory({ userId: owner, novelId, title: card.title, memoryType: 'characterCard',
      content: card.content, aliases: ['船长'], layer: 'L1', importance: 92, confidence: 0.5, status: 'inferred',
      explicitSave: true, evidence: { sourceType: 'artifact', sourceId: 'other-writer', confidence: 0.5 } })
    const [item] = await studio.readSettings!(owner, novelId)
    expect(item.id).toBe(old.id)
    await expect(studio.saveSetting!(owner, novelId, { ...card, title: '船长' })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    const source = { id: first.id, orderIndex: 1, revision: first.revision, quote: '收报机' }
    const draft = { ...card, ...revision(item), section: '当前处境', content: '听到收报机的信号。', source }
    const saved = await studio.saveSetting!(owner, novelId, draft)
    expect(saved).toMatchObject({ id: old.id, importance: 92, aliases: ['船长'], version: item.version + 1,
      content: '## 身份\n\n灯塔看守。\n\n## 当前处境\n\n听到收报机的信号。' })
    expect(await prisma.memoryEvidence.findFirst({ where: { memoryId: item.id, sourceType: 'chapter' } })).toMatchObject({
      sourceId: first.id, revision: first.revision, spanStart: 0, spanEnd: 3,
    })
    await expect(studio.saveSetting!(owner, novelId, draft)).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    await updateStoryMemoryEntry(owner, old.id, { expectedVersion: saved.version, content: '作者定稿' })
    const [approved] = await studio.readSettings!(owner, novelId)
    await expect(studio.saveSetting!(owner, novelId, { ...draft, ...revision(approved) })).rejects.toMatchObject({ code: 'AUTHOR_SCOPE_PROTECTED' })
    await deleteStoryMemoryEntry(owner, old.id, approved.version)
    await expect(studio.saveSetting!(owner, novelId, card)).rejects.toMatchObject({ code: 'MEMORY_DELETED' })
    expect(await studio.readSettings!(owner, novelId)).toEqual([])
  }), 30_000)

  it('binds plot changes to active chapter evidence, projecting relationships and events into the same book', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const other = await manuscript(owner)
    const source = { id: first.id, revision: first.revision, orderIndex: 1 }
    const event: InkSettingDraft = { ...card, source, title: '港口收到信号', memoryType: 'timelineEvent', content: '收到信号。\n地点：港口',
      graph: { kind: 'event', description: '收到信号。', location: '港口', participants: [], causes: [], effects: [] } }
    const relation: InkSettingDraft = { ...card, source, title: '阿舟→秦叔:师徒', memoryType: 'relationshipState', content: '阿舟与秦叔的关系为师徒，当前状态：重逢',
      graph: { kind: 'relation', fromName: '阿舟', toName: '秦叔', relationType: '师徒', state: '重逢' } }
    for (const fields of [{ id: other.first.id }, { revision: first.revision + 1 }, { quote: '不存在的引文' }]) {
      await expect(studio.saveSetting!(owner, novelId, { ...event, source: { ...source, ...fields } })).rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
    }
    const savedEvent = await studio.saveSetting!(owner, novelId, event)
    const savedRelation = await studio.saveSetting!(owner, novelId, relation)
    expect(await prisma.storyEvent.findFirst({ where: { novelId, sourceId: savedEvent.id } })).toMatchObject({ title: event.title, location: '港口' })
    expect(await prisma.entityRelation.findFirst({ where: { sourceId: savedRelation.id } })).toMatchObject({ relationType: '师徒', state: '重逢' })
    for (const [memoryType, title] of [['foreshadowing', '旧电文'], ['worldbuilding', '潮汐历'], ['locationCard', '雾港'], ['chapterSummary', '收报']] as const) {
      await studio.saveSetting!(owner, novelId, { ...card, memoryType, title, source, content: '收报机传来不属于这个时代的讯号。' })
    }
    expect((await listStoryMemories(owner, novelId, { page: 1, pageSize: 20 })).total).toBe(6)
    expect(await studio.readSettings!(owner, other.novelId)).toEqual([])
  }), 30_000)

  it('protects structured cards from plain updates and graph permission bypass while still editing ordinary text cards', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const event: InkSettingDraft = { ...card, title: '归航', memoryType: 'timelineEvent', content: '船靠岸。',
      graph: { kind: 'event', description: '船靠岸。', participants: [], causes: [], effects: [] } }
    const relation: InkSettingDraft = { ...card, title: '阿舟→秦叔:师徒', memoryType: 'relationshipState',
      content: '阿舟与秦叔的关系为师徒，当前状态：重逢',
      graph: { kind: 'relation', fromName: '阿舟', toName: '秦叔', relationType: '师徒', state: '重逢' } }
    const save = (draft: InkSettingDraft) => studio.saveSetting!(owner, novelId, draft)
    const arrival = await save(event)
    const pair = await save(relation)
    const text = await save({ ...event, title: '清晨', content: '天亮。', graph: undefined })
    expect(arrival.graphRequired).toBe('event')
    expect(pair.graphRequired).toBe('relation')
    expect(text.graphRequired).toBeUndefined()
    await prisma.agentPersonalization.create({ data: { userId: owner, toolRules: [
      { toolName: 'memory_event_save', permission: 'deny' }, { toolName: 'memory_relation_save', permission: 'deny' },
    ] } })
    for (const [draft, original] of [[event, arrival], [relation, pair]] as const) {
      const edit = { ...draft, ...revision(original), content: '改写。' }
      await expect(save({ ...edit, graph: undefined })).rejects.toMatchObject({ code: 'MEMORY_GRAPH_REQUIRED' })
      await expect(save(edit)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    }
    expect(await save({ ...event, ...revision(text), title: text.title, content: '天亮了。', graph: undefined }))
      .toMatchObject({ id: text.id, content: '天亮了。' })
    expect(await studio.readSettings!(owner, novelId)).toEqual(expect.arrayContaining([arrival, pair]))
    expect(await prisma.storyEvent.findFirst({ where: { novelId, sourceId: arrival.id } })).toMatchObject({ status: 'confirmed', description: '船靠岸。' })
    expect(await prisma.entityRelation.findFirst({ where: { sourceId: pair.id } })).toMatchObject({ state: '重逢' })
    await prisma.agentPersonalization.update({ where: { userId: owner }, data: { toolRules: [] } })
    const edited = await save({ ...relation, ...revision(pair), content: '阿舟与秦叔的关系为师徒，当前状态：和解',
      graph: { kind: 'relation', fromName: '阿舟', toName: '秦叔', relationType: '师徒', state: '和解' } })
    expect(edited).toMatchObject({ id: pair.id, version: pair.version + 1, graphRequired: 'relation' })
    expect(await prisma.entityRelation.findFirst({ where: { sourceId: pair.id } })).toMatchObject({ state: '和解' })
  }), 30_000)

  it('fences chapter-backed profiles even when their projected text and card version have not changed', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const save = (draft: InkSettingDraft) => studio.saveSetting!(owner, novelId, draft)
    const source = { id: second.id, revision: second.revision, orderIndex: 2, quote: '灯塔没有回音' }
    const original = await save({ ...card, source })
    expect(original).toMatchObject({ sourceChapterId: null, sourceOrderIndex: 2, staleSources: [] })
    const edit = { ...card, ...revision(original), section: '当前处境', content: '恢复联系。' }
    await expect(save(edit)).rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
    await expect(save({ ...edit, source: { id: first.id, revision: first.revision, orderIndex: 1 } }))
      .rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
    const changed = await prisma.chapter.update({ where: { id: second.id }, data: { content: '灯塔传来新信号。', revision: { increment: 1 } } })
    const current = { ...source, revision: changed.revision, quote: '新信号' }
    await expect(save({ ...edit, source: current })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    const [reread] = await studio.readSettings!(owner, novelId)
    expect(reread).toMatchObject({ version: original.version, content: original.content, staleSources: [second.id] })
    await expect(save({ ...edit, ...revision(reread), source: { ...current, quote: undefined } })).rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
    const saved = await save({ ...edit, ...revision(reread), source: current })
    expect(saved).toMatchObject({ id: original.id, sourceOrderIndex: 2, staleSources: [], content: expect.stringContaining('恢复联系。') })
    expect(await prisma.memoryEvidence.findMany({ where: { memoryId: saved.id, sourceType: 'chapter' } })).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: second.id, revision: second.revision }),
      expect.objectContaining({ sourceId: second.id, revision: changed.revision }),
    ]))
  }), 30_000)

  it('repairs a stale early section without backdating a later state or relaxing the source and version checks', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const save = (draft: InkSettingDraft) => studio.saveSetting!(owner, novelId, draft)
    const one = { id: first.id, orderIndex: 1, revision: first.revision, quote: '收报机' }
    const two = { id: second.id, orderIndex: 2, revision: second.revision, quote: '灯塔没有回音' }
    const initial = await save({ ...card, content: '## 身份\n\n灯塔看守。', source: one })
    const latest = await save({ ...card, ...revision(initial), section: '当前处境', content: '失联。', source: two })
    const chapter = await prisma.chapter.update({ where: { id: first.id }, data: { content: '阿舟是领航员。', revision: { increment: 1 } } })
    const current = { ...one, revision: chapter.revision, quote: '领航员' }
    const [stale] = await studio.readSettings!(owner, novelId)
    expect(stale).toMatchObject({ sourceOrderIndex: 2, staleSourceOrders: [1], staleSources: [first.id] })
    const patch = { ...card, ...revision(stale), source: current, section: '身份', content: '港口领航员。' }
    await expect(save({ ...patch, ...revision(latest) })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    for (const change of [{ source: one }, { source: two }, { source: { ...current, quote: undefined } },
      { section: '当前处境' }, { section: undefined }, { content: '灯塔看守。' }]) {
      await expect(save({ ...patch, ...change })).rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
    }
    const repaired = await save(patch)
    expect(repaired).toMatchObject({ id: initial.id, sourceOrderIndex: 2, staleSources: [],
      content: '## 身份\n\n港口领航员。\n\n## 当前处境\n\n失联。' })
    const [earlier] = await projectStoryMemoryAt(prisma, novelId, [repaired], { atChapterId: first.id })
    expect(earlier.content).toBe('## 身份\n\n港口领航员。')
    await expect(save({ ...patch, ...revision(repaired), content: '再次倒写。' })).rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
  }), 30_000)

  it('keeps the revision receipt readable when the system bible is superseded, retaining ordinary setting collections', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const save = (draft: InkSettingDraft) => studio.saveSetting!(owner, novelId, draft)
    const person = await save(card)
    const normal = await save({ ...card, memoryType: 'storyBible', title: '港区条例', content: '退潮时关闭航道。' })
    const title = '故事圣经（系统增量）'
    const rollup = await saveStoryMemory({ userId: owner, novelId, memoryType: 'storyBible', title, layer: 'L3',
      content: '灯塔看守。', importance: 95, confidence: 1, status: 'inferred', systemDerived: true,
      evidence: { sourceType: 'artifact', sourceId: 'story-bible:' + novelId, confidence: 1 } })
    const read = await studio.readSettings!(owner, novelId)
    expect(read.map(c => c.id).sort()).toEqual([normal.id, person.id].sort())
    const saved = await save({ ...card, ...revision(person), section: '当前处境', content: '归航。' })
    expect(await prisma.projectMemoryEntry.findUnique({ where: { id: rollup.id } })).toMatchObject({ status: 'superseded' })
    const refs = read.map(item => ({ asset: 'memory' as const, setting: true as const, novelId, id: item.id,
      savedAt: Date.parse(item.id === saved.id ? saved.updatedAt : item.updatedAt) }))
    expect(await readableAssets(prisma, owner, refs, new Map())).toEqual(new Set(refs.map(sourceKey)))
    await expect(save({ ...card, memoryType: 'storyBible', title })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
  }), 30_000)

  it('honors the journal rollback, read-only session, changed title, review and tool policy', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    await expect(prisma.$transaction(tx => inJournal(prisma, tx, async () => {
      await studio.saveSetting!(owner, novelId, card)
      throw Error('rollback receipt')
    }))).rejects.toThrow('rollback receipt')
    expect(await studio.readSettings!(owner, novelId)).toEqual([])
    const session = await prisma.agentSession.create({ data: { userId: owner, novelId, title: '只读', sandboxMode: 'read_only' } })
    await expect(studio.saveSetting!(owner, novelId, card, session.id)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    await expect(studio.saveSetting!(owner, novelId, { ...card, expectedBookTitle: '另一部' })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    const item = await studio.saveSetting!(owner, novelId, card)
    await prisma.projectMemoryEntry.update({ where: { id: item.id }, data: { reviewStatus: 'pending' } })
    expect(await studio.readSettings!(owner, novelId)).toEqual([])
    await expect(studio.saveSetting!(owner, novelId, card)).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    await prisma.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'memory_save', permission: 'ask' }] } })
    await expect(studio.saveSetting!(owner, novelId, card)).rejects.toMatchObject({ code: 'CONTENT_APPROVAL_REQUIRED' })
    await prisma.agentPersonalization.update({ where: { userId: owner }, data: { toolRules: [{ toolName: 'memory_search', permission: 'deny' }] } })
    await expect(studio.readSettings!(owner, novelId)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    await expect(studio.saveSetting!(owner, novelId, card)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
  }), 30_000)
})
