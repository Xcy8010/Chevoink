import type { Prisma } from '@prisma/client'
import { ALL_NOVEL_TAGS, MAX_NOVEL_TAGS } from '../../../shared/contracts/novel-tags.js'
import { getStoryCharterBundle } from '../agent/story-compiler.js'
import { listCharacterVoiceProfiles, listExperienceAnchors } from '../agent/humanity-quality.js'
import { listActiveDirectives } from '../agent/context-engine.js'
import { activeChapterScope, activeVolumeWhere } from '../data/internal.js'
import { getStructureReportData } from '../data/volume.js'
import { searchProjectData } from '../data/changeset.js'
import { digest, materialScope, owned, visible, type Dependency } from './catalog-access.js'
import { savedSettings } from './setting-storage.js'
import { listPreviews } from './workbench-changes.js'
import { planningView } from './workbench-planning.js'
import { conflict, type Query, type WorkbenchWindow } from './workbench-input.js'

type Db = Prisma.TransactionClient
export type Target = Omit<WorkbenchWindow, 'stamp'>
export async function chapterIndex(tx: Db, owner: string, novelId: string) {
  const rows = await tx.chapter.findMany({
    where: activeChapterScope(novelId), orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }],
    select: { id: true, authorId: true, volumeId: true, orderIndex: true, orderInVolume: true, title: true,
      wordCount: true, revision: true, updatedAt: true },
  })
  if (rows.some(row => row.authorId !== owner)) conflict()
  return rows
}
function pageOf<T>(items: T[], page = 1, size = 10) {
  const start = (page - 1) * size
  return { total: items.length, page, items: items.slice(start, start + size), ...(start + size < items.length && { nextPage: page + 1 }) }
}
const planRows = (tx: Db, owner: string, novelId: string) => tx.agentArtifact.findMany({
  where: { AND: [materialScope(owner, novelId, 'plans'), { run: { session: { novelId } } }] },
  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  select: { id: true, title: true, content: true, metadata: true, updatedAt: true },
})

type Hit = { location: string; title: string; excerpt: string; offset: number; field: string; chapterOrder?: number; volume?: string; ref: Dependency }
async function search(tx: Db, owner: string, novelId: string, args: Extract<Query, { query: string }>) {
  const { query, mode = 'exact', scope = 'chapters', caseSensitive = true } = args
  const fields: ('title' | 'summary' | 'content')[] = args.fields ?? (args.purpose === 'preview' ? ['content'] : ['title', 'summary', 'content'])
  if (mode !== 'exact' && (scope !== 'chapters' || args.purpose === 'preview')) conflict()
  const hits: Hit[] = []
  let total = 0
  const chapters = scope === 'all' || scope === 'chapters' ? await chapterIndex(tx, owner, novelId) : []
  const byId = new Map(chapters.map(c => [c.id, c]))
  if (chapters.length) {
    const result = await searchProjectData(owner, novelId, { query, mode, caseSensitive, fields: [...new Set(fields)], limit: 1000 }, tx)
    total = result.total
    for (const match of result.matches) {
      const chapter = byId.get(match.chapterId)
      if (!chapter || chapter.revision !== match.revision) conflict()
      hits.push({ location: '章节', title: chapter.title, volume: match.volumeTitle, chapterOrder: chapter.orderIndex,
        excerpt: match.contextBefore + match.match.slice(0, 256) + match.contextAfter, field: match.field, offset: match.offset,
        ref: { novelId, chapterId: chapter.id, savedAt: chapter.updatedAt.getTime() } })
    }
  }
  const normalized = (s: string) => caseSensitive ? s : s.toLowerCase()
  const needle = normalized(query)
  const add = (title: string, field: string, text: string, ref: Dependency, location: string) => {
    const offset = normalized(text).indexOf(needle)
    if (offset < 0) return
    total++
    hits.push({ location, title, field, offset, excerpt: text.slice(Math.max(0, offset - 60), offset + query.length + 60), ref })
  }
  if (scope === 'all' || scope === 'plans') {
    for (const plan of await planRows(tx, owner, novelId)) {
      const ref = { asset: 'material' as const, id: plan.id, novelId, savedAt: plan.updatedAt.getTime() }
      for (const field of ['title', 'content'] as const) if (fields.includes(field)) add(plan.title, field, plan[field], ref, '计划')
    }
  }
  if (scope === 'all' || scope === 'settings') {
    for (const card of await savedSettings(tx, owner, novelId)) {
      const ref = { asset: 'memory' as const, setting: true as const, id: card.id, novelId, savedAt: Date.parse(card.updatedAt) }
      for (const field of ['title', 'content'] as const) if (fields.includes(field)) add(card.title, field, card[field], ref, card.memoryType)
      if (fields.includes('title')) for (const alias of card.aliases) add(card.title, 'alias', alias, ref, card.memoryType)
    }
  }
  const page = pageOf(hits, args.page, 5)
  const facts = { ...page, items: page.items.map(({ ref, ...item }) => ({ ...item, ...('asset' in ref && { id: ref.id }) })),
    matched: total, truncated: hits.length < total, chapters: new Set(hits.flatMap(h => h.chapterOrder ? [h.chapterOrder] : [])).size,
    fields: [...new Set(hits.map(h => h.field))], note: '正文按命中计，计划和资料每字段列首处。同名或别名仅是文本证据，不能据此认定同一人物。' }
  return { facts, refs: page.items.map(h => h.ref), stamp: digest([args, chapters, hits]), targets: [] as string[] }
}

// Keep opaque baselines on the server. A page may authorize only the exact
// objects shown on it, even if the model gets another ID from elsewhere.
export async function observe(tx: Db, owner: string, target: Target) {
  const { novelId, sessionId, query: q } = target
  if ('query' in q) {
    const found = await search(tx, owner, novelId, q)
    return { ...found, stamp: digest([owner, novelId, sessionId, target.book, found.stamp]) }
  }
  const refs: Dependency[] = []
  const targets: string[] = []
  function result(facts: unknown, baseline: unknown = facts) {
    return { facts, refs, targets, stamp: digest([owner, novelId, sessionId, target.book, q, baseline]) }
  }
  switch (q.view) {
    case 'batch':
    case 'scene':
    case 'dossier':
    case 'prototype': {
      const prepared = await planningView(tx, owner, novelId, sessionId, q)
      refs.push(...prepared.refs)
      return result(prepared.facts, prepared.baseline)
    }
    case 'changesets': {
      const rows = await listPreviews(tx, owner, novelId, sessionId, q.changeSetId)
      const page = pageOf(rows, q.page, 3)
      for (const row of page.items) targets.push(row.changeSetId)
      return result(page, rows)
    }
    case 'structure': {
      const volumes = await tx.volume.findMany({ where: { novelId, ...activeVolumeWhere }, orderBy: { orderIndex: 'asc' },
        select: { id: true, orderIndex: true, title: true, summary: true, revision: true } })
      const chapters = await chapterIndex(tx, owner, novelId)
      const displayed = pageOf(q.volumeOrder ? volumes.filter(v => v.orderIndex === q.volumeOrder) : volumes, q.volumeOrder ? 1 : q.page, 8)
      const selected = pageOf(q.chapterOrder ? chapters.filter(c => c.orderIndex === q.chapterOrder || c.orderIndex === q.sourceOrder) : chapters,
        q.chapterOrder ? 1 : q.page, 15)
      const volumeMap = new Map(volumes.map(v => [v.id, v.orderIndex]))
      const counts = new Map<string, number>()
      for (const c of chapters) counts.set(c.volumeId, (counts.get(c.volumeId) ?? 0) + 1)
      for (const row of [...displayed.items, ...selected.items]) targets.push(row.id)
      return result({ volumes: { ...displayed, items: displayed.items.map(v => ({
        volumeOrder: v.orderIndex, title: v.title, summary: q.volumeOrder ? v.summary : v.summary?.slice(0, 80),
        chapters: counts.get(v.id) ?? 0,
      })) }, chapters: { ...selected, items: selected.items.map(c => ({ chapterOrder: c.orderIndex, volumeOrder: volumeMap.get(c.volumeId),
        title: c.title, position: c.orderInVolume, wordCount: c.wordCount })) },
      }, [volumes, chapters])
    }
    case 'validate': {
      const report = await getStructureReportData(owner, novelId, tx)
      return result({ valid: report.valid, issues: pageOf(report.issues.map(({ code, message }) => ({ code, message })), q.page) })
    }
    case 'publication': {
      const { publicationView } = await import('./publication-plan.js')
      return result(await publicationView(tx, owner, novelId, q.page ?? 1))
    }
    case 'metadata': {
      const novel = await tx.novel.findFirstOrThrow({ where: { id: novelId, ...owned(owner) },
        select: { summary: true, categoryName: true, tagNames: true, coverPrompt: true, displayTitle: true, updatedAt: true } })
      return result({ ...novel, tagsAvailable: ALL_NOVEL_TAGS, maxTags: MAX_NOVEL_TAGS })
    }
    case 'session': {
      if (!sessionId) conflict()
      return result(await tx.agentSession.findFirstOrThrow({ where: { ...visible(owner), id: sessionId, novelId },
        select: { title: true, updatedAt: true } }))
    }
    case 'plans': {
      const rows = await planRows(tx, owner, novelId)
      const page = pageOf(rows, q.page)
      const items = page.items.map(({ id, title, updatedAt, metadata }) => {
        targets.push(id)
        refs.push({ asset: 'material', novelId, id, savedAt: updatedAt.getTime() })
        const parent = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata.parentPlanId : undefined
        return { planId: id, title, ...(typeof parent === 'string' && { parentPlanId: parent }) }
      })
      return result({ ...page, items }, rows)
    }
    case 'directives': {
      if (!sessionId) conflict()
      const chapter = q.chapterOrder && await tx.chapter.findFirst({ where: { ...activeChapterScope(novelId), authorId: owner, orderIndex: q.chapterOrder },
        select: { id: true, revision: true } })
      if (q.chapterOrder && !chapter) conflict()
      if (chapter) targets.push(chapter.id)
      const rows = await listActiveDirectives(owner, novelId, { sessionId, chapterId: chapter ? chapter.id : null }, tx)
      const page = pageOf(rows, q.page, 4)
      const items = page.items.map(({ id, scope, kind, text }) => {
        targets.push(id)
        return { directiveId: id, scope, kind, text }
      })
      return result({ ...page, items }, [chapter, rows])
    }
    case 'charter': {
      const { charter, promises } = await getStoryCharterBundle(owner, novelId, tx, true)
      const page = pageOf(promises, q.page, 2)
      const items = page.items.map(({ id, title, promise, payoffHorizon, status, paidAtChapter, priority }) => {
        targets.push(id)
        return { promiseId: id, title, promise, payoffHorizon, priority, status, paidAtChapter }
      })
      const fields = charter && Object.fromEntries(Object.entries(charter).filter(([k]) => !['userId', 'novelId', 'id'].includes(k)))
      return result({ charter: fields, promises: { ...page, items } }, [charter, promises])
    }
    case 'voices': {
      const rows = (await listCharacterVoiceProfiles(owner, novelId, tx)).filter(p => !q.characterName || q.characterName === p.characterName)
      const page = pageOf(rows, q.page, 1)
      const items = page.items.map(p => {
        const editable = p.status === 'draft' && Array.isArray(p.voiceSamples) && p.voiceSamples.every(s =>
          !!s && typeof s === 'object' && !Array.isArray(s) && typeof s.text === 'string' && Object.keys(s).length === 1)
        if (editable) targets.push(p.id)
        return { characterName: p.characterName, status: p.status, editable, ...(editable && { voiceSamples: p.voiceSamples }),
          vocabularyLevel: p.vocabularyLevel, sentenceLength: p.sentenceLength,
          addressSystem: p.addressSystem, pressureResponse: p.pressureResponse, attentionBias: p.attentionBias, avoidedTopics: p.avoidedTopics,
          forbiddenKnowledge: p.forbiddenKnowledge, evolutionNotes: p.evolutionNotes }
      })
      return result({ ...page, items }, rows)
    }
    case 'anchors': {
      const rows = await listExperienceAnchors(owner, novelId, q.characterName, tx)
      const page = pageOf(rows, q.page, 1)
      const items = page.items.map(({ characterName, title, triggerEvent, habitualResponse, emotionalMeaning, sensoryCue }) =>
        ({ characterName, title, triggerEvent, habitualResponse, emotionalMeaning, sensoryCue }))
      return result({ ...page, items }, rows)
    }
  }
}
