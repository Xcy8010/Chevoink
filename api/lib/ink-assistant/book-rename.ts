import type { Prisma } from '@prisma/client'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { RecordEntry } from './store.js'

export type RenameSnapshot = { novelId: string; title: string; displayTitle: string | null; updatedAt: string }
export type RenameBookOffer = { kind: 'renameBook'; owner: string; origin: string; before: RenameSnapshot; title: string }
export type RenamedBook = { kind: 'renamed' | 'unchanged'; book: { novelId: string; title: string } }
  | { kind: 'confirm'; before: RenameSnapshot }
  | { kind: 'denied' | 'stale' | 'not_private' }

/** A zero-Studio-cost metadata edit, using the same title/displayTitle pair as
 * the writing engine. The confirmation snapshot can only come from a saved
 * owner-bound action card, not a model argument. */
export async function renamePrivateBook(tx: Prisma.TransactionClient, owner: string, novelId: string,
  title: string, expected?: RenameSnapshot): Promise<RenamedBook> {
  if (!title.trim() || title !== title.trim() || title.length > 120 || /[\p{Cc}\p{Cf}]/u.test(title)) return { kind: 'denied' }
  const { assertGovernanceAllowed } = await import('../governance-access.js')
  const { readPersonalizationRules } = await import('../agent/personalization.js')
  await assertGovernanceAllowed(owner, 'agent', tx)
  const rule = (await readPersonalizationRules(owner, tx, 'share')).find(item => item.toolName === 'novel_rename')?.permission
  if (rule === 'deny') return { kind: 'denied' }
  const row = await tx.novel.findFirst({ where: { id: novelId, authorId: owner, status: { not: 'archived' } },
    select: { id: true, title: true, displayTitle: true, updatedAt: true, status: true, visibility: true } })
  if (!row) return { kind: 'denied' }
  if (row.status !== 'draft' || row.visibility !== 'private') return { kind: 'not_private' }
  const before = { novelId, title: row.title, displayTitle: row.displayTitle, updatedAt: row.updatedAt.toISOString() }
  if (expected && (expected.novelId !== novelId || expected.title !== before.title ||
      expected.displayTitle !== before.displayTitle || expected.updatedAt !== before.updatedAt)) return { kind: 'stale' }
  if (row.title === title && row.displayTitle === title) return { kind: 'unchanged', book: { novelId, title } }
  if (rule === 'ask' && !expected) return { kind: 'confirm', before }
  const changed = await tx.novel.updateMany({ where: { id: novelId, authorId: owner, status: 'draft', visibility: 'private',
    title: before.title, displayTitle: before.displayTitle, updatedAt: row.updatedAt }, data: { title, displayTitle: title } })
  return changed.count === 1 ? { kind: 'renamed', book: { novelId, title } } : { kind: 'stale' }
}

export function renameBookReceipt(entry: RecordEntry, result: Extract<RenamedBook, { book: object }>): InkReply {
  const { book } = result
  entry.scope = book.novelId
  entry.bookReference = book
  return { text: result.kind === 'renamed' ? '书名已改为《' + book.title + '》。' : '这本作品已经叫《' + book.title + '》。',
    plain: true, ...(result.kind === 'renamed' && { settingsChanged: 'library' as const }),
    links: [{ kind: 'book', novelId: book.novelId, title: book.title, label: '打开《' + book.title + '》' }] }
}
