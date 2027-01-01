import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { ALL_NOVEL_TAGS, MAX_NOVEL_TAGS } from '../../../shared/contracts/novel-tags.js'
import { enforceCoverTitleInPrompt } from '../agent/tools/cover-prompt.js'
import { coverByline, withCoverByline } from '../cover-design.js'
import { updateNovelPlanArtifact } from '../agent/plan-artifacts.js'
import { saveDirective, supersedeDirective } from '../agent/context-engine.js'
import { saveReaderPromise, updateReaderPromise, upsertStoryCharter } from '../agent/story-compiler.js'
import { saveCharacterVoiceProfile, saveExperienceAnchor } from '../agent/humanity-quality.js'
import { previewBulkReplaceData } from '../data/changeset.js'
import { getStructureReportData } from '../data/volume.js'
import { previewScope } from './workbench-changes.js'
import { saveBlueprint, saveScenes } from './workbench-planning.js'
import { activeChapterScope } from '../data/internal.js'
import { materialScope, owned, visible } from './catalog-access.js'
import { contentAccess, inTransaction } from './content-access.js'
import { containsCredential } from './disclosure.js'
import { chapterIndex, observe, type Target } from './workbench-read.js'
import { adjustStructure } from './workbench-structure.js'
import { browse, conflict, requiredReads, type Command, type Observation, type Saved, type WorkbenchWindow } from './workbench-input.js'

type Db = Prisma.TransactionClient
type Edit = Extract<Command, { change: unknown }>

export function workbenchRead(db: PrismaClient, owner: string, target: Target): Promise<Observation> {
  return inTransaction(db, false, async tx => {
    const title = await contentAccess(tx, owner, target.novelId, target.sessionId, { mode: 'build', tools: requiredReads(target.query) })
    if (title !== target.book) conflict()
    const { facts, refs, stamp } = await observe(tx, owner, { ...target, query: 'view' in target.query ? browse.parse(target.query) : target.query })
    return { facts, refs, stamp }
  })
}

async function changePreview(tx: Db, owner: string, target: WorkbenchWindow,
  { preview }: Extract<Command, { preview: unknown }>): Promise<Saved> {
  const { query: q, novelId } = target
  if (!('query' in q) || q.purpose !== 'preview' || q.query !== preview.query || preview.book !== target.book ||
      q.mode && q.mode !== 'exact' || q.scope && q.scope !== 'chapters' && q.scope !== 'all') conflict()
  const chapters = await chapterIndex(tx, owner, novelId)
  const excludeChapterIds = [...new Set(preview.excludeOrders)].map(order => chapters.find(c => c.orderIndex === order)?.id ?? conflict())
  const change = await previewBulkReplaceData(owner, novelId, {
    taskSpecId: previewScope(owner, novelId, target.sessionId) + randomUUID(),
    query: q.query, replacement: preview.replacement, fields: [...new Set(q.fields ?? ['content'] as const)],
    preserveQuotedText: preview.preserveQuotedText ?? !!preview.entityRename, caseSensitive: q.caseSensitive ?? true,
    excludeChapterIds, reason: preview.entityRename ? '实体改名' : '全书批量替换',
  }, tx)
  const byId = new Map(chapters.map(ch => [ch.id, ch.orderIndex]))
  return { preview: true, data: { changeSetId: change.id, status: change.status, applied: false, total: change.patches.length,
    warnings: change.validations.map(item => item.message), patches: change.patches.slice(0, 8).map(p => ({
      patchId: p.id, chapterOrder: byId.get(p.targetId), field: p.field, anchor: p.anchor && !containsCredential(p.anchor) ? p.anchor.slice(0, 160) : undefined,
    })), note: '仅保存变更预览，未写入正文。应用和回滚先 workbench_read(view=changesets, intent=edit, changeSetId)，再 workbench_confirm 请作者确认。' } }
}

async function edit(tx: Db, owner: string, target: WorkbenchWindow, command: Edit, targets: string[]): Promise<Saved> {
  const { query: q, novelId, sessionId } = target
  if (!('view' in q) || q.intent !== 'edit') conflict()
  const { change: c, source } = command
  if (source && !await tx.chapter.findFirst({ where: { ...activeChapterScope(novelId), authorId: owner, id: source.id,
    revision: source.revision, orderIndex: source.order }, select: { id: true } })) conflict()
  switch (c.action) {
    case 'first_three_prototype_build': {
      if (q.view !== 'prototype') conflict()
      return saveBlueprint(tx, owner, novelId, c.blueprint)
    }
    case 'scene_task_build': {
      if (q.view !== 'scene' || q.chapterOrder !== c.chapterOrder || !command.intentHash) conflict()
      return saveScenes(tx, owner, novelId, sessionId, c, command.intentHash)
    }
    case 'novel_update_meta': {
      const tags = c.tags && [...new Set(c.tags)]
      if (q.view !== 'metadata' || !c.summary && !tags || tags && (tags.length > MAX_NOVEL_TAGS || tags.some(t => !ALL_NOVEL_TAGS.includes(t)))) conflict()
      await tx.novel.update({ where: { id: novelId, ...owned(owner) }, data: { summary: c.summary, tagNames: tags } })
      return { data: { fields: [...(tags ? ['标签'] : []), ...(c.summary ? ['简介'] : [])] } }
    }
    case 'cover_prompt_set': {
      if (q.view !== 'metadata') conflict()
      const novel = await tx.novel.findFirstOrThrow({ where: { id: novelId, ...owned(owner) },
        select: { title: true, displayTitle: true, author: { select: { nickname: true } } } })
      const coverPrompt = withCoverByline(enforceCoverTitleInPrompt(c.prompt, novel.title, novel.displayTitle), coverByline(novel.author.nickname))
      await tx.novel.update({ where: { id: novelId }, data: { coverPrompt } })
      return { data: { promptSaved: true, imageGenerated: false } }
    }
    case 'session_rename': {
      if (q.view !== 'session' || !sessionId) conflict()
      const item = await tx.agentSession.updateMany({ where: { id: sessionId, novelId, ...visible(owner) }, data: { title: c.title } })
      if (item.count !== 1) conflict()
      return { data: { title: c.title } }
    }
    case 'plan_rename': {
      if (q.view !== 'plans' || !targets.includes(c.planId)) conflict()
      const scope = materialScope(owner, novelId, 'plans')
      const plan = await tx.agentArtifact.findFirst({ where: { ...scope, id: c.planId }, select: { title: true, updatedAt: true } })
      if (!plan || await tx.agentArtifact.count({ where: { ...scope, title: c.title, id: { not: c.planId } } })) conflict()
      const { item } = await updateNovelPlanArtifact(owner, c.planId, { title: c.title, expectedTitle: plan.title,
        expectedUpdatedAt: plan.updatedAt.toISOString() }, tx)
      return { data: { title: item.title, planId: item.id }, planId: item.id, title: item.title, savedAt: Date.parse(item.updatedAt) }
    }
    case 'directive_save': {
      if (q.view !== 'directives' || !sessionId) conflict()
      const item = await saveDirective({ userId: owner, novelId, sessionId, scope: q.chapterOrder ? 'chapter' : 'global',
        chapterId: q.chapterOrder ? targets[0] : null, sourceMessageId: command.turnId, kind: c.kind, text: c.text }, tx)
      return { data: { directiveId: item.id, scope: item.scope } }
    }
    case 'directive_supersede': {
      if (q.view !== 'directives' || !sessionId || !targets.includes(c.directiveId)) conflict()
      const item = await supersedeDirective(owner, novelId, c.directiveId, c.replacementText, tx)
      return { data: { directiveId: item.id, cancelled: !c.replacementText } }
    }
    case 'story_charter_save': {
      if (q.view !== 'charter' || !Object.keys(c.charter).length) conflict()
      const item = await upsertStoryCharter(owner, novelId, c.charter, tx)
      return { data: { revision: item.revision } }
    }
    case 'reader_promise_save': {
      if (q.view !== 'charter') conflict()
      const existing = await tx.readerPromise.findMany({ where: { userId: owner, novelId, title: c.promise.title,
        status: { in: ['open', 'deferred'] } }, select: { id: true } })
      if (existing.length > 1 || existing.some(p => !targets.includes(p.id))) conflict()
      const item = await saveReaderPromise(owner, novelId, c.promise, tx)
      return { data: { promiseId: item.id, title: item.title, status: item.status } }
    }
    case 'reader_promise_update': {
      if (q.view !== 'charter' || !targets.includes(c.promiseId) || c.status === 'paid' && (!source || source.order !== c.paidAtChapter)) conflict()
      const item = await updateReaderPromise({ userId: owner, novelId, promiseId: c.promiseId, status: c.status, paidAtChapter: c.paidAtChapter }, tx)
      return { data: { promiseId: item.id, title: item.title, status: item.status } }
    }
    case 'character_voice_save': {
      if (q.view !== 'voices' || q.characterName && c.voice.characterName !== q.characterName) conflict()
      const existing = await tx.characterVoiceProfile.findUnique({ where: { novelId_characterName: { novelId, characterName: c.voice.characterName } } })
      if (existing && (existing.status !== 'draft' || !targets.includes(existing.id))) conflict()
      const item = await saveCharacterVoiceProfile(owner, novelId, { ...c.voice, confirmed: false }, tx)
      return { data: { characterName: item.characterName, status: item.status, revision: item.revision } }
    }
    case 'experience_anchor_save': {
      if (q.view !== 'anchors' || q.characterName !== c.anchor.characterName || !source || source.order !== c.chapterOrder) conflict()
      const existing = await tx.experienceAnchor.findFirst({ where: { novelId, characterName: c.anchor.characterName, title: c.anchor.title, sourceId: source.id } })
      if (existing) conflict()
      const item = await saveExperienceAnchor(owner, novelId, { ...c.anchor, sourceType: 'chapter', sourceId: source.id, sourceRevision: source.revision }, tx)
      return { data: { title: item.title, characterName: item.characterName } }
    }
    default: {
      if (q.view !== 'structure') conflict()
      if (c.action === 'chapter_split' || c.action === 'volume_delete') conflict()
      if (c.action === 'volume_update' && c.summary !== undefined && !q.volumeOrder) {
        const v = await tx.volume.findFirst({ where: { novelId, id: { in: targets }, orderIndex: c.volumeOrder }, select: { summary: true } })
        if (!v || (v.summary?.length ?? 0) > 80) conflict()
      }
      const result = await adjustStructure(tx, owner, novelId, command, targets)
      if (!(await getStructureReportData(owner, novelId, tx)).valid) conflict()
      return result
    }
  }
}

export function workbenchSave(db: PrismaClient, owner: string, target: WorkbenchWindow, command: Command): Promise<Saved> {
  return inTransaction(db, true, async tx => {
    const action = 'change' in command ? command.change.action : command.preview.entityRename ? 'entity_rename_preview' : 'bulk_replace_preview'
    const tools = [...requiredReads(target.query), action]
    if (action === 'chapter_move') tools.push('chapter_move_to_volume')
    if (action === 'scene_task_build') tools.push('story_compiler_prepare')
    if ('source' in command && command.source) tools.push('chapter_read')
    await contentAccess(tx, owner, target.novelId, target.sessionId, { mode: 'build', tools, draft: { expectedBookTitle: target.book } })
    const current = await observe(tx, owner, { ...target, query: 'view' in target.query ? browse.parse(target.query) : target.query })
    if (current.stamp !== target.stamp) conflict()
    return 'preview' in command ? changePreview(tx, owner, target, command) : edit(tx, owner, target, command, current.targets)
  })
}
