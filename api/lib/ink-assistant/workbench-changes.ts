import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { applyChangeSetData, changeSetBaselineHash, changeSetFieldHash, getChangeSetData, rollbackChangeSetData } from '../data/changeset.js'
import { activeChapterScope } from '../data/internal.js'
import { digest } from './catalog-access.js'
import { conflict, type Selection, type WorkbenchWindow } from './workbench-input.js'

type Db = Prisma.TransactionClient
type Choice = Extract<Selection, { changeSetId: string }>

// Keep adhoc previews separate from task-owned changesets and from another
// session with different tool restrictions. There is no writing run.
export const previewScope = (owner: string, novelId: string, session?: string) =>
  'adhoc-ink-' + digest([owner, novelId, session]).slice(0, 16) + '-'

const operation = z.object({
  query: z.string().min(1).max(256), replacement: z.string().max(256), caseSensitive: z.boolean(), preserveQuotedText: z.boolean(),
})
function metadata(data: Prisma.JsonValue) {
  const record = z.array(z.object({ code: z.string(), message: z.string() })).safeParse(data)
  const text = record.data?.find(v => v.code === 'INTERNAL_BULK_REPLACE_OPERATION')?.message
  if (!text) return
  try { return operation.safeParse(JSON.parse(text)).data } catch { return }
}
export async function listPreviews(tx: Db, owner: string, novelId: string, sessionId?: string, id?: string) {
  const rows = await tx.changeSet.findMany({
    where: { userId: owner, novelId, taskSpecId: { startsWith: previewScope(owner, novelId, sessionId) }, id, status: { in: ['draft', 'applied'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100,
    select: { id: true, status: true, createdAt: true, updatedAt: true, validations: true,
      _count: { select: { patches: { where: { selected: true } } } } },
  })
  return rows.map(row => ({ changeSetId: row.id, operation: metadata(row.validations), status: row.status,
    fields: row._count.patches, createdAt: row.createdAt, updatedAt: row.updatedAt }))
}

const names = { content: '正文', title: '标题', summary: '摘要' }
export async function reviewChanges(tx: Db, owner: string, target: WorkbenchWindow, choice: Choice) {
  const { novelId, sessionId } = target
  const id = choice.changeSetId
  const [row] = await listPreviews(tx, owner, novelId, sessionId, id)
  const applying = choice.action === 'changeset_apply'
  if (!row || row.status !== (applying ? 'draft' : 'applied') || applying && !row.operation) conflict()
  const set = await getChangeSetData(owner, id, tx)
  if (!set || set.novelId !== novelId || set.status !== row.status) conflict()
  const ids = applying && choice.selectedPatchIds
  const selected = set.patches.filter(p => ids ? ids.includes(p.id) : p.selected)
  if (!selected.length || ids && ids.length !== selected.length) conflict()
  const chapterIds = [...new Set(selected.map(p => p.targetId))]
  const chapters = await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner, id: { in: chapterIds } },
    orderBy: { orderIndex: 'asc' }, select: { id: true, orderIndex: true, title: true, summary: true, content: true, revision: true } })
  const byId = new Map(chapters.map(ch => [ch.id, ch]))
  const fields = new Set<string>()
  for (const p of selected) {
    const ch = byId.get(p.targetId)
    const field = p.field
    if (!ch || p.targetType !== 'chapter' || (field !== 'title' && field !== 'content' && field !== 'summary') ||
        ch.revision !== (applying ? p.expectedRevision : p.appliedRevision) || ch[field] !== (applying ? p.before : p.after) ||
        changeSetFieldHash(p.before) !== p.beforeHash) conflict()
    fields.add(names[field])
  }
  const op = row.operation
  const change = applying && op ? '将' + JSON.stringify(op.query) + '替换为' + JSON.stringify(op.replacement) +
    (op.caseSensitive ? '，区分大小写' : '，忽略大小写') + (op.preserveQuotedText ? '，保留引号内原文' : '，含引号内文字') : '整体恢复应用前的原稿'
  const scope = chapters.length > 40 ? chapters.length + ' 章' : '第 ' + chapters.map(ch => ch.orderIndex).join('、') + ' 章'
  const detail = change + '。涉及' + scope + '的' + [...fields].sort().join('、') + '，共 ' + selected.length + ' 个字段。变更集 ' + id
  return {
    detail, baseline: [row, changeSetBaselineHash(set), chapters.map(ch => [ch.id, ch.revision, ch.orderIndex])],
    save: async () => {
      const check = async (_tx: Db, book: string, targets: string[]) => {
        if (novelId !== book || chapterIds.length !== targets.length || targets.some(ch => !byId.has(ch))) conflict()
      }
      const result = applying
        ? await applyChangeSetData(owner, id, { selectedPatchIds: selected.map(p => p.id) }, check, tx, true)
        : await rollbackChangeSetData(owner, id, check, tx)
      if (!result || result.status !== (applying ? 'applied' : 'rolled_back') ||
          result.validations.some(v => v.code === 'CONCURRENT_CHANGES_REBASED')) conflict()
      return { data: { fields: selected.length, status: result.status } }
    },
  }
}
