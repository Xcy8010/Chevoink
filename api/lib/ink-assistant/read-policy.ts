import type { Prisma } from '@prisma/client'
import type { LibraryQuery } from './catalog-query.js'
import type { RecordEntry } from './store.js'

// Public capabilities of the writing tools whose data the companion projects.
// Keep this module safe to import when displaying history, before loading Studio.
export const catalogTools = [
  'account_novels', 'chapter_read', 'chapter_list_summaries', 'memory_search', 'plan_read',
  'research_report_read', 'task_context_list', 'task_context_read', 'read_file',
  'volume_list', 'structure_outline', 'structure_validate', 'entity_resolve', 'impact_analyze', 'directive_list',
  'story_charter_get', 'character_voice_get', 'experience_anchor_get',
  'project_search', 'novel_get_context', 'memory_review_list', 'chapter_bridge_get', 'view_image',
  'platform_novel_search', 'platform_novel_read', 'skill_catalog', 'skill_load', 'style_profile_get', 'research_dossier_get', 'first_three_prototype_get', 'chapter_review_batch', 'quality_analyze', 'quality_report_get',
] as const

export function queryReadTools(query: LibraryQuery) {
  const tools = new Set<string>()
  if (query.books || query.titles?.length || !query.novelId) tools.add('account_novels')
  if (query.tasks || query.taskHistory || query.title || query.session) tools.add('task_context_list')
  if (query.taskHistory || query.details || query.files) tools.add('task_context_read')
  if (query.taskHistory?.attachmentText) tools.add('read_file')
  if (query.chapters) tools.add(query.titleOnly || !query.chapters.index && !query.keyword ? 'chapter_list_summaries' : 'chapter_read')
  if (query.chapters && query.keyword) tools.add('project_search')
  if (query.settings) tools.add('memory_search')
  if (query.materials && query.materials !== 'reports') tools.add('plan_read')
  if (query.materials && query.materials !== 'plans') tools.add('research_report_read')
  return [...tools]
}

export async function readRules(db: Prisma.TransactionClient, owner: string) {
  const { readPersonalizationRules } = await import('../agent/personalization.js')
  const rules = await readPersonalizationRules(owner, db, 'share')
  return new Map(rules.filter(rule => rule.permission !== 'allow').map(rule => [rule.toolName, rule.permission]))
}

export function restriction(rules: Awaited<ReturnType<typeof readRules>>, tools: string[]) {
  if (tools.some(name => rules.get(name) === 'deny')) return '这项读取已在你的创作区权限设置里关闭。'
  if (tools.some(name => rules.has(name))) return '这项读取需要你本人授权。请到创作区核对权限。'
}

export type ShelfRead = 'skill_catalog' | 'style_profile_get'

function shelfRead(row: RecordEntry): ShelfRead | undefined {
  const offer = row.craftOffer
  if (offer?.stage === 'page' && offer.command.kind === 'shelf') {
    return offer.command.shelf === 'skill' ? 'skill_catalog' : 'style_profile_get'
  }
}

// A confirmed list is visible to its owner under ask. Recheck deny once per
// type of shelf, never let this exception cover a different source or turn.
export async function confirmedShelfReads(owner: string, rows: ReadonlyMap<RecordEntry, readonly string[]>,
  blocked: ReadonlySet<string>, verify: (tool: ShelfRead) => Promise<boolean> | undefined) {
  const allowed = new Set<RecordEntry>()
  const checked = new Map<ShelfRead, boolean>()
  for (const [row, tools] of rows) {
    const offer = row.craftOffer
    const tool = shelfRead(row)
    if (!tool || !blocked.has(tool) || !offer?.readApproved || offer.owner !== owner || offer.turnId !== row.turn.id ||
        offer.novelId !== row.scope || row.phase !== 'done' || tools.some(other => other !== tool && blocked.has(other))) continue
    if (!checked.has(tool)) checked.set(tool, Boolean(await verify(tool)))
    if (checked.get(tool)) allowed.add(row)
  }
  return allowed
}

// Earlier journal rows predate readTools. Never infer a grant from a saved
// answer. Rebuild its guard from the stored scope and source references.
export function recordReadTools(row: RecordEntry): string[] {
  const shelf = shelfRead(row)
  if (shelf) {
    const required = new Set(row.readTools)
    required.add(shelf)
    if (row.craftOffer?.command.bookTitle) required.add('account_novels')
    return [...required]
  }
  if (row.readTools?.length) return row.readTools
  const tools = new Set(row.library && queryReadTools(row.library))
  if (row.library?.books && !row.library.titleOnly) {
    tools.add('chapter_list_summaries')
    tools.add('task_context_list')
  }
  if (row.passage || row.observation) tools.add('chapter_read')
  if (row.completedRun || !row.delivery && row.dependencies?.some(ref => 'sessionId' in ref)) {
    tools.add('task_context_list')
  }
  for (const ref of row.dependencies ?? []) {
    if ('chapterId' in ref) {
      if (!row.library?.books && !row.library?.titleOnly) tools.add('chapter_read')
      else tools.add('chapter_list_summaries')
    }
    if (!('asset' in ref)) continue
    if (ref.asset === 'memory') tools.add('memory_search')
    else if (ref.asset === 'material') {
      tools.add('task_context_list')
      if (row.library?.materials !== 'reports') tools.add('plan_read')
      if (row.library?.materials !== 'plans') tools.add('research_report_read')
    } else {
      tools.add('task_context_list')
      tools.add('task_context_read')
      if (ref.asset === 'task-history' && ref.document) tools.add('read_file')
    }
  }
  return [...tools]
}
