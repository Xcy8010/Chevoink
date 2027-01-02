import { MAX_NOVEL_TAGS, uniqueNovelTags } from '../../../shared/contracts/novel-tags.js'
import { z } from 'zod'
import { storyCharterSaveInputSchema, readerPromiseInputSchema, sceneTaskInputSchema } from '../../../shared/contracts/story-compiler-contracts.js'
import { firstThreePrototypeBuildSchema } from '../../../shared/contracts/research-dossier-contracts.js'
import { characterVoiceProfileInputSchema, experienceAnchorInputSchema } from '../../../shared/contracts/humanity-quality-contracts.js'
import { projectSearchFieldSchema, projectSearchModeSchema } from '../../../shared/contracts/search-contracts.js'
import type { Dependency } from './catalog-access.js'
import { DataAccessError } from '../prisma.js'

export function conflict(): never {
  throw new DataAccessError(409, 'CONTENT_REVISION_CONFLICT', '目标、范围或版本已变化，请重新核对。')
}

export const bookName = z.string().trim().min(1).max(120)
export const target = { book: bookName.optional(), current: z.literal(true).optional() }
const order = z.int().positive().max(2147483647)
const ref = z.string().trim().min(1).max(100)
const name = z.string().trim().min(1).max(128)
export const panels = {
  publication: ['novel_get_context', 'chapter_list_summaries', 'chapter_read'],
  structure: ['volume_list', 'chapter_list_summaries', 'structure_outline'],
  validate: ['structure_validate'], metadata: ['novel_get_context'], session: ['task_context_list'],
  plans: ['plan_read'], directives: ['directive_list'], charter: ['story_charter_get'],
  voices: ['character_voice_get'], anchors: ['experience_anchor_get'],
  changesets: ['project_search', 'chapter_read', 'structure_validate'],
  dossier: ['research_dossier_get'], prototype: ['research_dossier_get', 'first_three_prototype_get', 'story_charter_get'],
  batch: ['chapter_review_batch', 'quality_report_get', 'quality_analyze', 'chapter_read'],
  scene: ['chapter_bridge_get', 'chapter_read', 'story_charter_get'],
}
export const browse = z.strictObject({
  ...target, view: z.enum(Object.keys(panels) as [keyof typeof panels, ...(keyof typeof panels)[]]),
  intent: z.enum(['read', 'edit']).optional(), page: order.optional(),
  chapterOrder: order.optional(), volumeOrder: order.optional(), characterName: name.optional(), changeSetId: ref.optional(),
  sourceOrder: order.optional(), count: z.int().min(1).max(6).optional(),
})

const split = z.strictObject({ action: z.literal('chapter_split'), chapterOrder: order, title: bookName, secondStartsWith: z.string().min(1).max(1000) })
const emptyVolume = z.strictObject({ action: z.literal('volume_delete'), volumeOrder: order, originalTitle: name })
export const confirm = z.strictObject({ book: bookName, change: z.discriminatedUnion('action', [
  split, emptyVolume,
  z.strictObject({ action: z.literal('publication_cancel'), planId: ref, chapterOrders: z.array(order).min(1).optional() }),
  z.strictObject({ action: z.literal('publication'), visibilityOnly: z.literal(true).optional(), bookVisibility: z.enum(['public', 'followers', 'private']).optional(),
    chapters: z.array(z.strictObject({ order, revision: order.optional(),
      visibility: z.enum(['public', 'followers', 'private']).optional() })),
    startsAt: z.iso.datetime({ offset: true }).optional(), intervalMinutes: order.optional(),
    expiresAt: z.iso.datetime({ offset: true }).optional(), replacePlanId: ref.optional() }),
  z.strictObject({ action: z.literal('chapter_merge'), chapterOrder: order, sourceOrder: order }),
  z.strictObject({ action: z.literal('plan_delete'), planId: ref }),
  z.strictObject({ action: z.literal('changeset_apply'), changeSetId: ref, selectedPatchIds: z.array(ref).min(1).max(100).optional() }),
  z.strictObject({ action: z.literal('changeset_rollback'), changeSetId: ref }),
]) })
export type Selection = z.infer<typeof confirm>['change']
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('volume_create'), title: name, summary: z.string().max(2000).optional(), position: order.optional() }),
  z.strictObject({ action: z.literal('volume_update'), volumeOrder: order, title: name.optional(), summary: z.string().max(2000).nullable().optional() }),
  z.strictObject({ action: z.literal('volume_move'), volumeOrder: order, position: order }),
  z.strictObject({ action: z.literal('chapter_create'), title: bookName, volumeOrder: order, position: order }),
  z.strictObject({ action: z.literal('chapter_rename'), chapterOrder: order, title: bookName }),
  z.strictObject({ action: z.literal('chapter_move'), chapterOrder: order, volumeOrder: order, position: order }),
  z.strictObject({ action: z.literal('session_rename'), title: z.string().trim().min(1).max(160) }),
  z.strictObject({ action: z.literal('plan_rename'), planId: ref, title: z.string().trim().min(2).max(60) }),
  z.strictObject({ action: z.literal('novel_update_meta'), summary: z.string().trim().min(1).max(1000).optional(),
    tags: z.array(z.string().trim().min(1).max(24)).refine(tags => uniqueNovelTags(tags).length <= MAX_NOVEL_TAGS, `标签最多 ${MAX_NOVEL_TAGS} 个`).optional() }),
  z.strictObject({ action: z.literal('cover_prompt_set'), prompt: z.string().trim().min(4).max(2000) }),
  z.strictObject({ action: z.literal('directive_save'), kind: z.enum(['goal', 'must', 'must_not', 'preference', 'decision']),
    text: z.string().trim().min(1).max(500) }),
  z.strictObject({ action: z.literal('directive_supersede'), directiveId: ref, replacementText: z.string().trim().min(1).max(500).optional() }),
  z.strictObject({ action: z.literal('story_charter_save'), charter: storyCharterSaveInputSchema.strict() }),
  z.strictObject({ action: z.literal('first_three_prototype_build'),
    blueprint: firstThreePrototypeBuildSchema.omit({ dossierId: true, selectedDirectionId: true }).strict() }),
  z.strictObject({ action: z.literal('scene_task_build'), chapterOrder: order,
    tasks: z.array(sceneTaskInputSchema.extend({
      entryState: sceneTaskInputSchema.shape.entryState.prefault({}), exitState: sceneTaskInputSchema.shape.exitState.prefault({}),
      styleBudget: sceneTaskInputSchema.shape.styleBudget.prefault({}),
    }).strict()).min(1).max(12) }),
  z.strictObject({ action: z.literal('reader_promise_save'), promise: readerPromiseInputSchema.strict() }),
  z.strictObject({ action: z.literal('reader_promise_update'), promiseId: ref, status: z.enum(['open', 'paid', 'deferred', 'abandoned']), paidAtChapter: order.optional() }),
  z.strictObject({ action: z.literal('character_voice_save'), voice: z.strictObject({
    ...characterVoiceProfileInputSchema.shape, confirmed: z.literal(false).optional(),
    voiceSamples: z.array(z.strictObject({ text: z.string().trim().min(1).max(240) })).min(1).max(10),
  }) }),
  z.strictObject({ action: z.literal('experience_anchor_save'), chapterOrder: order,
    anchor: experienceAnchorInputSchema.omit({ sourceType: true, sourceId: true, sourceRevision: true }).strict() }),
])
export const edit = z.strictObject({ book: bookName, change })
export const search = z.strictObject({
  ...target, query: z.string().min(1).max(256), mode: projectSearchModeSchema.optional(),
  scope: z.enum(['chapters', 'plans', 'settings', 'all']).optional(),
  purpose: z.enum(['search', 'entity', 'impact', 'preview']).optional(), page: order.optional(),
  fields: z.array(projectSearchFieldSchema).min(1).max(3).optional(), caseSensitive: z.boolean().optional(),
})
export const preview = z.strictObject({
  book: bookName, query: z.string().min(1).max(256), replacement: z.string().max(256),
  entityRename: z.boolean().optional(), preserveQuotedText: z.boolean().optional(), excludeOrders: z.array(order).optional(),
})

export type Query = z.infer<typeof browse> | z.infer<typeof search>
export type Change = z.infer<typeof change> | z.infer<typeof split> | z.infer<typeof emptyVolume>
export type Preview = z.infer<typeof preview>
export type WorkbenchWindow = { book: string; novelId: string; sessionId?: string; query: Query; stamp: string }
export type Command = { change: Change; turnId: string; intentHash?: string; source?: { id: string; revision: number; order: number } } | { preview: Preview }
export type Observation = { facts: unknown; refs: Dependency[]; stamp: string }
export type Saved = { data: unknown; chapterId?: string; planId?: string; savedAt?: number; title?: string; preview?: boolean }

export function requiredReads(query: Query) {
  if ('view' in query) return [...panels[query.view], ...(query.view === 'directives' && query.chapterOrder ? ['chapter_list_summaries'] : [])]
  const scope = query.scope ?? 'chapters'
  return ['project_search', ...(scope === 'chapters' || scope === 'all' ? ['chapter_read'] : []),
    ...(scope === 'plans' || scope === 'all' ? ['plan_read'] : []), ...(scope === 'settings' || scope === 'all' ? ['memory_search'] : []),
    ...(query.purpose === 'entity' ? ['entity_resolve'] : query.purpose === 'impact' ? ['impact_analyze'] : [])]
}
