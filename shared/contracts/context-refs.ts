import { z } from 'zod'
import { publicWebQuestionSchema } from './public-web-research.js'

export const contextKind = z.enum(['chapter', 'catalog', 'plan', 'memory', 'novel', 'published', 'skill', 'style', 'subagent', 'tool', 'web', 'create_skill', 'create_style'])
const id = z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const index = z.number().int().min(0).max(2000000)
export const contextRefSchema = z.strictObject({
  kind: contextKind, id, offset: index, novelId: id.optional(),
  version: z.string().min(1).max(128).optional(), start: index.optional(), end: index.optional(),
})
export type ContextRef = z.infer<typeof contextRefSchema>
export type ContextRefOption = Omit<ContextRef, 'offset' | 'start' | 'end'> & { name: string; description?: string }
export type ContextRefPage = { items: ContextRefOption[]; hasMore: boolean }
export const contextRefsSchema = z.array(contextRefSchema).min(1).max(12).refine(refs =>
  (['style', 'subagent', 'web', 'create_skill', 'create_style'] as const).every(kind => refs.filter(r => r.kind === kind).length <= 1) &&
  refs.filter(r => r.kind === 'skill').length <= 3 &&
  refs.every(r => (r.start === undefined) === (r.end === undefined) &&
    (r.start === undefined || r.start < r.end!) &&
    (r.kind === 'web' ? !r.version && !r.novelId && (r.start === undefined ? r.id === 'web-task' : r.id === 'web') :
      r.kind === 'create_skill' || r.kind === 'create_style' ? r.id === r.kind && !r.version && r.start === undefined :
      !!r.version && (r.start === undefined || ['chapter', 'memory', 'plan', 'catalog'].includes(r.kind)))))
export const contextRefQuery = z.strictObject({
  kind: contextKind.exclude(['web', 'create_skill', 'create_style']), novelId: id.optional(), q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).max(500).default(1),
})
export const contextRefSearch = contextRefQuery.extend({
  kind: contextRefQuery.shape.kind.optional(), assistant: z.boolean().optional(), q: z.string().trim().min(1).max(100),
})
export type ContextRefSearch = z.infer<typeof contextRefSearch>
export type ContextRefQuery = z.infer<typeof contextRefQuery>

export function validOffset(text: string, at: number) {
  return at <= text.length && !(at && /[\uD800-\uDBFF]/u.test(text[at - 1]) && /[\uDC00-\uDFFF]/u.test(text[at]))
}

// Offsets refer only to the submitted text. An atom cannot silently
// authorize a search for its label, its source data or the entire draft.
export function validContextRefs(text: string, refs: ContextRef[]) {
  if (!contextRefsSchema.safeParse(refs).success || refs.some(r => !validOffset(text, r.offset))) return false
  const web = refs.find(r => r.kind === 'web')
  if (!web || web.id === 'web-task') return true
  const { start, end } = web
  return start !== undefined && end !== undefined && validOffset(text, start) && validOffset(text, end) &&
    publicWebQuestionSchema.safeParse(text.slice(start, end)).success &&
    !refs.some(r => r !== web && start < r.offset && r.offset < end)
}
