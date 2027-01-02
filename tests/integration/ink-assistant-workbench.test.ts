import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { inJournal } from '../../api/lib/ink-assistant/read-scope.js'
import type { Change, Query, WorkbenchWindow } from '../../api/lib/ink-assistant/workbench-input.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { command, fixture } from '../unit/ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'
import { sceneTaskInputSchema } from '../../shared/contracts/story-compiler-contracts.js'

const studio = studioBridge(prisma)
const book = '雾港来信'
const structure = { view: 'structure', intent: 'edit', book } as const
async function withDecision(owner: string, run: (decide: (text: string, change: object, query?: Query,
  before?: () => Promise<void>, split?: boolean) => Promise<string>, db: typeof prisma) => Promise<void>) {
  await temporaryJournal(owner, async db => {
    const f = fixture()
    const service = createInkService({ ...f, store: postgresInkStore(db), studio: { ...studioBridge(db), plan: f.studio.plan, check: f.studio.check },
      now: () => f.state.now })
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    await run(async (text, change, query = structure, before, split = false) => {
      queueTools(f, [[discover('workbench_read', 'workbench_confirm', 'prose_read')],
        ...(split ? [[nativeCall('prose_read', { book, orderIndex: 1 })]] : []),
        [nativeCall('workbench_read', query)], [nativeCall('workbench_confirm', { book, change })]], '请确认。')
      const request = command({ kind: 'chat', text })
      const proposal = await service.execute(owner, request)
      expect(proposal.component, proposal.text).toMatchObject({ kind: 'action' })
      await before?.()
      const decision = command({ kind: 'actionConfirm', offerId: request.id })
      const result = await service.execute(owner, decision)
      expect(await service.execute(owner, decision)).toEqual(result)
      return result.text
    }, db)
  })
}
function workspace(owner: string, novelId: string, sessionId?: string) {
  const read = async (query: Query = structure) => {
    const target = { book, novelId, sessionId, query }
    const observation = await studio.workbenchRead!(owner, target)
    return { window: { ...target, stamp: observation.stamp }, facts: observation.facts }
  }
  const write = (window: WorkbenchWindow, change: Change) => studio.workbenchSave!(owner, window, { change, turnId: 'synthetic' })
  const update = async (change: Change, query: Query = structure) => write((await read(query)).window, change)
  return { read, write, update }
}

describe.runIf(available)('小墨作品管理真实存储', () => {
  it('uses one owner confirmation for the selected schedule, returning only model speech', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const cover = await prisma.coverAsset.create({ data: { novelId, ownerUserId: owner, sourceType: 'upload', imageUrl: '/sample.png' } })
    try {
      await prisma.novel.update({ where: { id: novelId }, data: { coverAssetId: cover.id, tagNames: ['科幻'] } })
      const startsAt = new Date(Date.now() + 86400000).toISOString()
      await withDecision(owner, async decide => {
        const reply = await decide('帮我把雾港来信第一章安排到明天发布，整书仅关注者可见，第一章公开试读。',
          { action: 'publication', bookVisibility: 'followers', chapters: [{ order: 1, visibility: 'public' }], startsAt },
          { view: 'publication', intent: 'edit', book })
        expect(reply).not.toContain('planId')
        expect(reply).not.toContain('scheduled')
        expect(reply.length).toBeGreaterThan(0)
      })
      const jobs = await prisma.publicationJob.findMany({ where: { owner, novelId } })
      expect(jobs).toHaveLength(1)
      expect(jobs[0]).toMatchObject({ state: 'queued', dueAt: new Date(startsAt), details: { order: 1, visibility: 'public', bookVisibility: 'followers' } })
      expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
    } finally {
      await prisma.publicationJob.deleteMany({ where: { owner, novelId } })
      await prisma.novel.update({ where: { id: novelId }, data: { coverAssetId: null } })
      await prisma.coverAsset.delete({ where: { id: cover.id } })
    }
  }), 30000)
  it('round trips twelve distinct tags and preserves unedited legacy metadata', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const { updateNovelData } = await import('../../api/lib/data/novel.js')
    const { ALL_NOVEL_TAGS } = await import('../../shared/contracts/novel-tags.js')
    const extra = ALL_NOVEL_TAGS.slice(0, 13)
    const tags = extra.slice(0, 12)
    const current = async () => (await prisma.novel.findUniqueOrThrow({ where: { id: novelId } })).tagNames
    await prisma.novel.update({ where: { id: novelId }, data: { tagNames: extra } })
    await updateNovelData(owner, novelId, { summary: '修改简介', tags: extra })
    expect(await current()).toEqual(extra)
    await updateNovelData(owner, novelId, { tags: [...tags, tags[0]] })
    await expect(updateNovelData(owner, novelId, { tags: extra })).rejects.toMatchObject({ code: 'INVALID_ARGUMENTS' })
    expect(await current()).toEqual(tags)
  }), 30000)
  it('uses native volume ordering and guarded insertion, detects stale targets and rolls back with the journal', () => withWriter(async owner => {
    const { novelId, second } = await manuscript(owner)
    const { read, write, update } = workspace(owner, novelId)
    const initial = await read()
    await write(initial.window, { action: 'volume_create', title: '远海' })
    await expect(write(initial.window, { action: 'volume_move', volumeOrder: 1, position: 2 })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    await update({ action: 'volume_update', volumeOrder: 2, summary: '船入雾中。' })
    await update({ action: 'chapter_move', chapterOrder: 2, volumeOrder: 2, position: 1 })
    const renamed = await update({ action: 'chapter_rename', chapterOrder: 2, title: '风暴' })
    expect(renamed).toMatchObject({ chapterId: second.id, title: '风暴' })
    await update({ action: 'chapter_create', volumeOrder: 2, position: 1, title: '风暴之前' })
    await update({ action: 'volume_move', volumeOrder: 2, position: 1 })
    const rows = await prisma.chapter.findMany({ where: { novelId }, orderBy: { orderIndex: 'asc' } })
    expect(rows.map(c => [c.orderIndex, c.orderInVolume, c.title, c.content])).toEqual([
      [1, 1, '风暴之前', ''], [2, 2, '风暴', second.content], [3, 1, '收报', '收报机嗒了一声。'],
    ])
    expect((await read({ book, view: 'validate' })).facts).toMatchObject({ valid: true })
    await expect(prisma.$transaction(tx => inJournal(prisma, tx, async () => {
      await update({ action: 'volume_create', title: '撤销卷' })
      throw Error('rollback')
    }))).rejects.toThrow('rollback')
    expect(await prisma.volume.count({ where: { novelId } })).toBe(2)
    expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
  }), 30_000)

  it('splits only the current observed revision at a unique quote and preserves the entire body', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, '船靠岸。\n\n信号到达。')
    const { read } = workspace(owner, novelId)
    const { window } = await read()
    const split = (revision: number) => studio.workbenchSave!(owner, window, {
      change: { action: 'chapter_split', chapterOrder: 1, title: '收到电文', secondStartsWith: '信号到达' },
      source: { order: 1, revision, id: first.id }, turnId: 'synthetic',
    })
    await expect(split(first.revision)).rejects.toMatchObject({ code: 'CONTENT_APPROVAL_REQUIRED' })
    const change = { action: 'chapter_split', chapterOrder: 1, title: '收到电文', secondStartsWith: '信号到达' } as const
    await expect(studio.workbenchReview!(owner, { target: window, change, source: { order: 1, revision: first.revision + 1, id: first.id } }))
      .rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    await withDecision(owner, async decide => {
      expect(await decide('把雾港来信第一章从信号到达处拆分，后半章叫收到电文。', change, structure, async () => {
        expect(await prisma.chapter.count({ where: { novelId } })).toBe(2)
      }, true)).toContain('已完成')
    })
    const rows = await prisma.chapter.findMany({ where: { novelId }, orderBy: { orderIndex: 'asc' } })
    expect(rows).toHaveLength(3)
    expect(rows[0].content + rows[1].content).toBe(first.content)
    expect(rows[1].title).toBe('收到电文')
  }), 30_000)

  it('requires a real decision to merge and rejects a stale second chapter', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const change = { action: 'chapter_merge', chapterOrder: 1, sourceOrder: 2 } as const
    const target = (await workspace(owner, novelId).read()).window
    const review = await studio.workbenchReview!(owner, { target, change })
    await expect(studio.workbenchCommit!(owner, { ...review, target, change, kind: 'workbench', owner, origin: 'fabricated' }))
      .rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    await withDecision(owner, async decide => {
      const ask = '把雾港来信第二章合并到第一章，移除第二章。'
      expect(await decide(ask, change, structure, async () => {
        await prisma.chapter.update({ where: { id: second.id }, data: { revision: { increment: 1 } } })
      })).not.toContain('已完成')
      expect(await prisma.chapter.count({ where: { novelId } })).toBe(2)
      expect(await decide(ask, change)).toContain('已完成')
    })
    const rows = await prisma.chapter.findMany({ where: { novelId } })
    expect(rows).toMatchObject([{ id: first.id, content: first.content + '\n\n' + second.content }])
    expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
  }), 30_000)

  it('applies and rolls back only the reviewed changeset with separate real author decisions', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, '旧信号。')
    const { read } = workspace(owner, novelId)
    const { window } = await read({ book, query: '旧信号', purpose: 'preview', fields: ['content'] })
    await studio.workbenchSave!(owner, window, { preview: { book, query: '旧信号', replacement: '新信号' } })
    const { id: changeSetId } = await prisma.changeSet.findFirstOrThrow({ where: { userId: owner, novelId } })
    const query = { book, view: 'changesets', intent: 'edit', changeSetId } as const
    const body = async (db = prisma) => (await db.chapter.findUniqueOrThrow({ where: { id: first.id } })).content
    await withDecision(owner, async (decide, db) => {
      expect(await decide('将雾港来信的旧信号批量替换为新信号。', { action: 'changeset_apply', changeSetId }, query,
        async () => { expect(await body(db)).toBe(first.content) })).toContain('已完成')
      expect(await body(db)).toBe('新信号。')
      expect(await decide('回滚雾港来信上次批量替换。', { action: 'changeset_rollback', changeSetId }, query)).toContain('已完成')
      expect(await body(db)).toBe(first.content)
      expect((await db.changeSet.findUniqueOrThrow({ where: { id: changeSetId } })).status).toBe('rolled_back')
    })
    expect(await body()).toBe(first.content)
    expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
  }), 30_000)

  it('rechecks a new denial on the exact offer and removes a plan only after the author action', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const plan = await studio.savePlan!(owner, novelId, { expectedBookTitle: book, title: '旧线索', planKind: 'outline', content: '海图残页。' })
    const query = { book, view: 'plans', intent: 'edit' } as const
    const change = { action: 'plan_delete', planId: plan.id }
    await withDecision(owner, async (decide, db) => {
      const ask = '把雾港来信的旧线索从计划里移除。'
      expect(await decide(ask, change, query, async () => {
        await db.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'plan_delete', permission: 'deny' }] } })
      })).not.toContain('已完成')
      expect(await studioBridge(db).readPlans!(owner, novelId)).toMatchObject([{ title: '旧线索' }])
      await db.agentPersonalization.updateMany({ where: { userId: owner }, data: { toolRules: [] } })
      expect(await decide(ask, change, query)).toContain('已完成')
    })
    expect(await studio.readPlans!(owner, novelId)).toHaveLength(0)
    expect(await prisma.agentArtifact.findUniqueOrThrow({ where: { id: plan.id } })).toMatchObject({ content: plan.content })
  }), 30_000)

  it('saves a charter, reader promise, draft voice and chapter-backed experience without conferring author confirmation', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const { read, update } = workspace(owner, novelId)
    const charter = { book, view: 'charter', intent: 'edit' } as const
    await update({ action: 'story_charter_save', charter: {
      oneLinePromise: '寻找失联船只', targetAudience: '悬疑读者', protagonistDesire: '救人', protagonistFear: '迷失',
      protagonistMisbelief: '只能独自承担', protagonistNonNegotiable: '不抛下同伴', conflictEngine: '风暴逼近',
      relationshipEngine: '船员彼此依赖', emotionalBaseline: '克制', emotionalRange: '焦虑到释然',
    } }, charter)
    await update({ action: 'reader_promise_save', promise: { title: '归港', promise: '查明信号来源', payoffHorizon: '卷末', priority: 50 } }, charter)
    expect((await read(charter)).facts).toMatchObject({ charter: { oneLinePromise: '寻找失联船只' }, promises: { total: 1 } })
    const voices = { book, view: 'voices', intent: 'edit', characterName: '林舟' } as const
    await update({ action: 'character_voice_save', voice: {
      characterName: '林舟', vocabularyLevel: '朴素', sentenceLength: { short: 5, long: 25 }, addressSystem: [],
      pressureResponse: '只说短句', avoidedTopics: [], attentionBias: [], voiceSamples: [{ text: '停船。' }],
      forbiddenKnowledge: [], evolutionNotes: '',
    } }, voices)
    expect((await read(voices)).facts).toMatchObject({ items: [{ status: 'draft' }] })
    const anchors = { book, view: 'anchors', intent: 'edit', characterName: '林舟' } as const
    const { window } = await read(anchors)
    const anchor = (concreteDetail: string) => studio.workbenchSave!(owner, window, {
      change: { action: 'experience_anchor_save', chapterOrder: 1, anchor: { characterName: '林舟', title: '收到信号',
        triggerEvent: '收报', concreteDetail, sensoryCue: '电台声', habitualResponse: '停下来听', emotionalMeaning: '有希望' } },
      turnId: 'synthetic', source: { id: first.id, revision: first.revision, order: 1 },
    })
    await expect(anchor('与章节无关的细节。')).rejects.toMatchObject({ code: 'ANCHOR_EVIDENCE_INVALID' })
    await anchor(first.content)
    expect((await read(anchors)).facts).toMatchObject({ items: [{ title: '收到信号' }] })
  }), 30_000)

  it('renames a real plan and searches across text, plans and settings without changing the manuscript', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, '旧信号。')
    const { read, update } = workspace(owner, novelId)
    const outline = await studio.savePlan!(owner, novelId, { expectedBookTitle: book, title: '总纲', planKind: 'outline', content: '寻找旧信号。' })
    const renamed = await update({ action: 'plan_rename', planId: outline.id, title: '航线大纲' }, { book, view: 'plans', intent: 'edit' })
    expect(renamed.planId).toBe(outline.id)
    expect(await studio.readPlans!(owner, novelId)).toMatchObject([{ title: '航线大纲', content: outline.content }])
    await studio.saveSetting!(owner, novelId, { expectedBookTitle: book, turnId: 'synthetic', title: '电台', memoryType: 'itemCard', content: '旧信号的来源。' })
    const { window, facts } = await read({ book, query: '旧信号', purpose: 'preview', fields: ['content'], scope: 'all' })
    expect(facts).toMatchObject({ matched: 3, chapters: 1 })
    const preview = { book, query: '旧信号', replacement: '新信号' }
    const saved = await studio.workbenchSave!(owner, window, { preview })
    expect(saved.data).toMatchObject({ applied: false, total: 1, status: 'draft' })
    expect(await prisma.changeSet.count({ where: { novelId, userId: owner } })).toBe(1)
    expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toMatchObject({ content: first.content, revision: first.revision })
    await prisma.chapter.update({ where: { id: first.id }, data: { revision: { increment: 1 } } })
    await expect(studio.workbenchSave!(owner, window, { preview })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
  }), 30_000)

  it('prepares versioned scenes with no task identity, batches chapter checks and preserves both bodies', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const { read } = workspace(owner, novelId)
    const batch = await read({ book, view: 'batch', chapterOrder: 1, count: 2 })
    expect(batch.facts).toMatchObject({ chapters: [{ orderIndex: 1 }, { orderIndex: 2 }] })
    const query = { book, view: 'scene', chapterOrder: 2, intent: 'edit' } as const
    const { window } = await read(query)
    const task = sceneTaskInputSchema.parse({ purpose: '识别电台', goal: '上船', obstacle: '停航', choice: '走陆路', cost: '耽搁',
      turn: '海面起雾', entryState: {}, exitState: {}, styleBudget: {} })
    const save = (target: WorkbenchWindow) => studio.workbenchSave!(owner, target, {
      change: { action: 'scene_task_build', chapterOrder: 2, tasks: [task] }, intentHash: '1'.repeat(64), turnId: 'synthetic',
    })
    await save(window)
    await expect(save(window)).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    expect((await read(query)).facts).toMatchObject({ existingScenes: 1, scene: { goal: '上船' } })
    expect(await prisma.storyCompilation.findMany({ where: { novelId } })).toMatchObject([{ runId: null, chapterId: second.id, stage: 'beat' }])
    const bodies = await prisma.chapter.findMany({ where: { novelId }, orderBy: { orderIndex: 'asc' } })
    expect(bodies.map(c => c.content)).toEqual([first.content, second.content])
    expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
    expect(await prisma.aiUsageLog.count({ where: { userId: owner } })).toBe(0)
  }), 30_000)

  it('requires current research and an actual charter before building an unselected three-chapter prototype', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const { read, update } = workspace(owner, novelId)
    const query = { book, view: 'prototype', intent: 'edit' } as const
    const blueprint = { genreRisks: ['套路化'], volumeSpine: ['失联', '搜救', '归航'],
      directions: ['陆路', '水路'].map(id => ({ id, title: id, readerPromise: '救人', conflictEngine: '风暴', differentiation: id, risk: '延迟' })),
      chapterBlueprints: [1, 2, 3].map(orderIndex => ({ orderIndex, title: '远海' + orderIndex, chapterJob: '动员',
        concreteEvent: '停电', protagonistChoice: '出航', cost: '缺油', newInformation: '起风', exitHook: '风暴逼近', qualityRisks: [] })),
    }
    const create = () => update({ action: 'first_three_prototype_build', blueprint }, query)
    await expect(create()).rejects.toMatchObject({ code: 'RESEARCH_DOSSIER_REQUIRED' })
    await prisma.researchDossier.create({ data: {
      userId: owner, novelId, version: 1, status: 'ready', triggerReason: 'new_book', triggerSignals: ['测试'],
      topic: '航海', genre: '悬疑', targetAudience: '悬疑读者', readerPromise: '救人', abandonmentRisks: [],
      marketPatterns: [], differentiation: [], factCards: [], languageRisks: [], recommendations: [], rejectedIdeas: [],
      queryPlan: [], sources: [], sourceHash: 'a'.repeat(64), cacheKey: 'b'.repeat(64), expiresAt: new Date(Date.now() + 60_000),
    } })
    expect((await read({ book, view: 'dossier' })).facts).toMatchObject({ research: { topic: '航海', usable: true } })
    await expect(create()).rejects.toMatchObject({ code: 'STORY_CHARTER_REQUIRED' })
    await update({ action: 'story_charter_save', charter: {
      oneLinePromise: '搜救', targetAudience: '悬疑读者', protagonistDesire: '救人', protagonistFear: '迷失',
      protagonistMisbelief: '只能独自承担', protagonistNonNegotiable: '不抛下同伴', conflictEngine: '风暴逼近',
      relationshipEngine: '船员彼此依赖', emotionalBaseline: '克制', emotionalRange: '焦虑到释然',
    } }, { book, view: 'charter', intent: 'edit' })
    await create()
    expect((await read(query)).facts).toMatchObject({ prototype: { version: 1, chapter: { title: '远海1' } } })
    expect(await prisma.firstThreePrototype.findFirstOrThrow({ where: { novelId } })).toMatchObject({ selectedDirection: null })
    expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
  }), 30_000)

  it('preserves the chosen session, rechecks policy, prevents cross-book edits and saves supported author settings', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const other = await manuscript(owner)
    const session = await prisma.agentSession.create({ data: { userId: owner, novelId, title: '原窗口', sandboxMode: 'read_only' } })
    const { read, write, update } = workspace(owner, novelId, session.id)
    await expect(workspace(owner, other.novelId, session.id).read()).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const { window } = await read()
    const create = { action: 'volume_create', title: '夜潮' } as const
    await expect(write(window, create)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    await prisma.agentSession.update({ where: { id: session.id }, data: { sandboxMode: 'workspace', toolPolicy: { contentWrite: 'ask' } } })
    await expect(write(window, create)).rejects.toMatchObject({ code: 'CONTENT_APPROVAL_REQUIRED' })
    await prisma.agentSession.update({ where: { id: session.id }, data: { toolPolicy: { contentWrite: 'allow' } } })
    await expect(write({ ...window, book: '错书' }, create)).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    await update({ action: 'session_rename', title: '夜潮讨论' }, { book, view: 'session', intent: 'edit' })
    await update({ action: 'novel_update_meta', summary: '灯塔等待归船。' }, { book, view: 'metadata', intent: 'edit' })
    await update({ action: 'cover_prompt_set', prompt: '以灯塔和雾港为背景' }, { book, view: 'metadata', intent: 'edit' })
    const novel = await prisma.novel.findUniqueOrThrow({ where: { id: novelId } })
    expect(novel.summary).toBe('灯塔等待归船。')
    expect(novel.coverPrompt).toContain('灯塔和雾港')
    expect((await prisma.agentSession.findUniqueOrThrow({ where: { id: session.id } })).title).toBe('夜潮讨论')
    await update({ action: 'directive_save', kind: 'must', text: '人物经历按时间排序' }, { book, view: 'directives', intent: 'edit', chapterOrder: 1 })
    expect((await read({ book, view: 'directives', chapterOrder: 1 })).facts).toMatchObject({ total: 1 })
    expect((await read({ book, view: 'directives', chapterOrder: 2 })).facts).toMatchObject({ total: 0 })
    await prisma.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'volume_create', permission: 'deny' }] } })
    await expect(write(window, create)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    expect(await prisma.agentRun.count({ where: { userId: owner } })).toBe(0)
    expect(await prisma.aiUsageLog.count({ where: { userId: owner } })).toBe(0)
  }), 30_000)
})
