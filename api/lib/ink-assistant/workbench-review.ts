import type { Prisma, PrismaClient } from '@prisma/client'
import { activeChapterScope, activeVolumeWhere } from '../data/internal.js'
import { getStructureReportData, mergeChaptersData } from '../data/volume.js'
import { digest, materialScope } from './catalog-access.js'
import { contentAccess, inTransaction } from './content-access.js'
import { reviewReads, takeDecision, type Review, type ReviewRequest, type WorkbenchAction } from './workbench-approval.js'
import { reviewChanges } from './workbench-changes.js'
import { browse, confirm, conflict, type Saved } from './workbench-input.js'
import { observe } from './workbench-read.js'
import { adjustStructure } from './workbench-structure.js'

type Db = Prisma.TransactionClient
type Check = { detail: string; baseline: unknown; save: () => Promise<Saved> }
const labels = {
  publication: '确认发布', publication_cancel: '取消待发布计划',
  chapter_merge: '合并章节', chapter_split: '拆分章节', volume_delete: '删除空卷', plan_delete: '移除计划',
  changeset_apply: '应用批量修改', changeset_rollback: '回滚批量修改',
}
async function prepare(tx: Db, owner: string, request: ReviewRequest, targets: string[]): Promise<Check> {
  const { target, change: c, source } = request
  const { query: q, novelId } = target
  if (!('view' in q) || q.intent !== 'edit') conflict()
  if (c.action === 'publication' || c.action === 'publication_cancel') {
    if (q.view !== 'publication') conflict()
    const { preparePublication } = await import('./publication-plan.js')
    return preparePublication(tx, owner, target, c)
  }
  if ('changeSetId' in c) {
    if (q.view !== 'changesets' || !targets.includes(c.changeSetId)) conflict()
    return reviewChanges(tx, owner, target, c)
  }
  if (c.action === 'plan_delete') {
    if (q.view !== 'plans' || !targets.includes(c.planId)) conflict()
    const scope = materialScope(owner, novelId, 'plans')
    const row = await tx.agentArtifact.findFirst({ where: { ...scope, id: c.planId } })
    if (!row || !row.metadata || typeof row.metadata !== 'object' || Array.isArray(row.metadata) ||
        await tx.agentArtifact.count({ where: { ...scope, AND: { metadata: { path: ['parentPlanId'], equals: c.planId } } } })) conflict()
    const metadata = { ...row.metadata, savedAsPlan: false }
    return { detail: '从计划文件夹移除《' + row.title + '》，保留对话记录。', baseline: [row.id, row.updatedAt],
      save: async () => {
        const result = await tx.agentArtifact.updateMany({ where: { ...scope, id: row.id, updatedAt: row.updatedAt }, data: { metadata } })
        if (result.count !== 1) conflict()
        return { data: { removed: true }, planId: c.planId }
      } }
  }
  if (q.view !== 'structure') conflict()
  if (c.action === 'volume_delete') {
    const v = await tx.volume.findFirst({ where: { ...activeVolumeWhere, novelId, orderIndex: c.volumeOrder, title: c.originalTitle } })
    if (!v || !targets.includes(v.id) || await tx.chapter.count({ where: { volumeId: v.id } })) conflict()
    return { detail: '删除第 ' + c.volumeOrder + ' 卷《' + v.title + '》，该卷没有章节。', baseline: v.revision,
      save: () => adjustStructure(tx, owner, novelId, { change: c }, targets) }
  }
  const chapter = async (orderIndex: number) => {
    const row = await tx.chapter.findFirst({ where: { ...activeChapterScope(novelId), authorId: owner, orderIndex },
      select: { id: true, title: true, revision: true, content: true, orderIndex: true } })
    if (!row || !targets.includes(row.id)) conflict()
    return row
  }
  const first = await chapter(c.chapterOrder)
  const title = (row: typeof first) => '第 ' + row.orderIndex + ' 章《' + row.title + '》'
  if (c.action === 'chapter_split') {
    const offset = first.content.indexOf(c.secondStartsWith)
    if (source?.id !== first.id || first.revision !== source.revision || first.orderIndex !== source.order ||
        offset <= 0 || first.content.lastIndexOf(c.secondStartsWith) !== offset) conflict()
    return { detail: '将' + title(first) + '从' + JSON.stringify(c.secondStartsWith) + '开始拆成后续新章《' + c.title + '》，保留两部分原文。',
      baseline: first, save: () => adjustStructure(tx, owner, novelId, { change: c, source }, targets) }
  }
  const other = await chapter(c.sourceOrder)
  if (first.id === other.id) conflict()
  return { detail: '把' + title(other) + '的全部正文接到' + title(first) + '末尾，以空行分隔。删除来源章' + title(other) + '并重新排列章序。',
    baseline: [first, other], save: async () => {
      const item = await mergeChaptersData(owner, novelId, first.id, { sourceChapterId: other.id, separator: '\n\n',
        expectedTargetRevision: first.revision, expectedSourceRevision: other.revision }, tx)
      if (!item || item.content !== first.content + '\n\n' + other.content) conflict()
      return { chapterId: first.id, data: { merged: true } }
    } }
}

async function inspect(tx: Db, owner: string, request: ReviewRequest) {
  // PostgreSQL JSONB may reorder object keys in the journal. Recreate the
  // strict server representation before comparing either immutable stamp.
  const query = browse.safeParse(request.target.query)
  const args = confirm.safeParse({ book: request.target.book, change: request.change })
  if (!query.success || !args.success) conflict()
  const target = { ...request.target, query: query.data }
  const { novelId, sessionId, book } = target
  const { change } = args.data
  const reviewTool = change.action === 'publication' ? 'novel_publish' : change.action
  const tools = [...reviewReads({ ...request, target, change }), ...(change.action === 'publication_cancel' ? [] : [reviewTool])]
  await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools, review: reviewTool, draft: { expectedBookTitle: book } })
  const current = await observe(tx, owner, target)
  if (target.stamp !== current.stamp || change.action !== 'plan_delete' && change.action !== 'publication_cancel' && !(await getStructureReportData(owner, novelId, tx)).valid) conflict()
  const { detail, baseline, save } = await prepare(tx, owner, { ...request, target, change }, current.targets)
  const review: Review = { label: change.action === 'publication' && change.visibilityOnly ? '调整可见范围' : labels[change.action], detail: '《' + book + '》' + detail,
    fingerprint: digest([owner, novelId, sessionId, book, current.stamp, change, baseline]) }
  return { review, save }
}
export function reviewWorkbench(db: PrismaClient, owner: string, request: ReviewRequest) {
  return inTransaction(db, false, async tx => (await inspect(tx, owner, request)).review)
}
export function commitWorkbench(db: PrismaClient, owner: string, action: WorkbenchAction) {
  return inTransaction(db, true, async tx => {
    if (!takeDecision(action) || action.owner !== owner) conflict()
    const { review, save } = await inspect(tx, owner, action)
    if (review.fingerprint !== action.fingerprint || review.label !== action.label || review.detail !== action.detail) conflict()
    const result = await save()
    if (action.change.action !== 'plan_delete' && action.change.action !== 'publication_cancel' && !(await getStructureReportData(owner, action.target.novelId, tx)).valid) conflict()
    return result
  })
}
