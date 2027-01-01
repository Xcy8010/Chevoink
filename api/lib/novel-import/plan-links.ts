import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { NovelImportPlanDto, NovelImportPreview } from '../../../shared/contracts/novel-import.js'
import type { PlanTarget } from '../../../shared/contracts/novel-plans.js'
import { chapterTitleOrdinal, plainChapterTitle } from '../../../shared/structure/chapter-title.js'
import { novelPlanHash, planKind, planMetadata } from '../agent/novel-plan-contract.js'
import { importTitleAllocator } from './append.js'

type Existing = { id: string; title: string; metadata: unknown }
type Chapter = { id: string; orderIndex: number; title: string; content: string }
type Plan = Pick<NovelImportPlanDto, 'title' | 'content'>
const detail = /细纲|章纲|分章规划|分章计划|分章大纲|章节大纲|章节计划|chapter\s+(?:outline|plan)/iu

// Resolve only unambiguous source ordinals. An appended "第一章" may now be
// chapter 40. Its plan must follow that chapter, never overwrite chapter 1.
function targetFor(plan: Plan, sources: NovelImportPreview['volumes'][number]['chapters'], imported: Chapter[], active: Pick<Chapter, 'id' | 'orderIndex'>[]): PlanTarget | null {
  const label = plan.title + '\n' + (/^目标章(?:节)?[：:]\s*(.+)$/mu.exec(plan.content)?.[1] ?? '')
  const numbers = new Set([...label.matchAll(/第\s*[0-9０-９零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+\s*[章回节集]/gu)]
    .map(m => chapterTitleOrdinal(m[0])))
  if (numbers.size !== 1) return null
  const [order] = numbers
  if (!order || order > 2147483647) return null
  const original = sources.filter(c => chapterTitleOrdinal(c.sourceTitle ?? c.title) === order)
  if (original.length > 1) return null
  if (original.length) {
    const source = original[0]
    const matches = imported.filter(item => item.title === plainChapterTitle(source.title) && item.content === source.content)
    return matches.length === 1 ? { kind: 'chapter', chapterId: matches[0].id } : null
  }
  const saved = active.find(chapter => chapter.orderIndex === order)
  if (saved) {
    if (sources.length && !imported.some(c => c.id === saved.id)) return null
    return { kind: 'chapter', chapterId: saved.id }
  }
  return { kind: 'future', targetOrderIndex: order }
}

// Metadata is reconstructed from the confirmed preview and server-generated
// IDs. No foreign plan IDs, revisions or instructions are taken from files.
export function importPlans(jobId: string, plans: Plan[], existing: Existing[], direct: boolean,
  volumes: NovelImportPreview['volumes'], imported: Chapter[], active: Pick<Chapter, 'id' | 'orderIndex'>[]) {
  const allocate = importTitleAllocator(existing.map(row => row.title))
  const sources = volumes.flatMap(volume => volume.chapters)
  let order = existing.reduce((max, row) => {
    const n = planMetadata(row.metadata).planOrder
    return typeof n === 'number' && Number.isSafeInteger(n) ? Math.max(max, n) : max
  }, existing.length)
  const rows = plans.map(plan => {
    const base = plan.title.trim().slice(0, 160) || '导入计划'
    // Preserve the old explicitly approved merge only for a unique legacy
    // file. A same-named typed file has its own optimistic version contract.
    const matches = existing.filter(row => row.title.trim() === base)
    const old = !direct && matches.length === 1 && planKind(matches[0].metadata) === 'legacy' &&
      plans.filter(p => p.title.trim() === base).length === 1 ? matches[0] : undefined
    const title = old ? base : allocate(base)
    const planKindValue = detail.test(plan.title) ? 'detail' : 'outline'
    const metadata = { savedAsPlan: true, importSource: true, importJobId: jobId, planOrder: ++order,
      planKind: planKindValue, parentPlanId: null as string | null, parentPlanHash: null as string | null,
      target: planKindValue === 'detail' ? targetFor(plan, sources, imported, active) : null } satisfies Prisma.InputJsonObject
    return { id: old?.id ?? randomUUID(), replace: !!old, base, title, content: plan.content, metadata }
  })
  const outlines = rows.filter(row => row.metadata.planKind === 'outline')
  for (const row of rows) {
    if (row.metadata.planKind !== 'detail') continue
    const specified = /^父大纲[：:][ \t]*(.+)$/mu.exec(row.content)?.[1].trim()
    const parents = specified ? outlines.filter(p => p.base === specified) : outlines
    if (parents.length !== 1) continue
    row.metadata.parentPlanId = parents[0].id
    row.metadata.parentPlanHash = novelPlanHash(parents[0])
  }
  return rows
}
