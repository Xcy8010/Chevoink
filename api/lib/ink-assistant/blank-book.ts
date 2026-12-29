import type { Prisma } from '@prisma/client'
import { PRIMARY_CATEGORIES } from '../../../shared/contracts/novel-tags.js'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { PrivateContext } from './private-actions.js'
type Book = { novelId: string; title: string; genre?: string }
export type CreatedBook = { kind: 'created'; book: Book } | { kind: 'denied' | 'confirm' | 'duplicate' }
const clean = (name: string) => name && name.length <= 160 && !/[\p{Cc}\p{Cf}《》]/u.test(name) &&
  !['未命名作品', '我的第一部作品'].includes(name) ? name : undefined

export async function createBlankBook(tx: Prisma.TransactionClient, owner: string, title: string, approved: boolean, genre?: string): Promise<CreatedBook> {
  if (!clean(title)) return { kind: 'denied' }
  const { assertGovernanceAllowed } = await import('../governance-access.js')
  const { readPersonalizationRules } = await import('../agent/personalization.js')
  await assertGovernanceAllowed(owner, 'agent', tx)
  const rules = await readPersonalizationRules(owner, tx, 'share')
  const rule = rules.find(item => item.toolName === 'novel_create')?.permission
  if (rule === 'deny') return { kind: 'denied' }
  if (rule === 'ask' && !approved) return { kind: 'confirm' }
  if (await tx.novel.findFirst({ where: { authorId: owner, status: { not: 'archived' },
    OR: [{ title }, { displayTitle: title }] }, select: { id: true } })) return { kind: 'duplicate' }
  const { insertPrivateStudioDraft } = await import('../data-access.js')
  return { kind: 'created', book: await insertPrivateStudioDraft(tx, owner, title, undefined, genre) }
}

export async function openBlankBook({ studio, entry, owner }: PrivateContext, title?: string, approved = false, genre?: string): Promise<InkReply> {
  if (!title) {
    entry.askingBookTitle = true
    return { text: '新书叫什么名字？发我一个《书名》就好。' }
  }
  const denied = await studio.access(owner)
  if (denied) {
    if (approved && entry.trace) entry.trace.error = 'denied'
    return denied
  }
  const category = genre && PRIMARY_CATEGORIES.includes(genre) ? genre : undefined
  const answer = category ? await studio.createBlankBook!(owner, title, approved, category)
    : await studio.createBlankBook!(owner, title, approved)
  if (approved && entry.trace) {
    if (answer.kind === 'denied' || answer.kind === 'duplicate') entry.trace.error = answer.kind === 'denied' ? 'denied' : 'conflict'
    else entry.trace.choice = answer.kind === 'created' ? 'committed' : 'preview'
  }
  if (answer.kind === 'confirm') {
    entry.confirmBookTitle = title
    entry.confirmBookGenre = category
    const description = category ? '，分类为' + category : genre ? '，未找到对应分类，先不设置分类' : ''
    return { text: '要建一本仅自己可见的《' + title + '》' + description + '吗？', plain: true, component: { kind: 'draftBook' } }
  }
  if (answer.kind === 'duplicate') return { text: '你的作品里已有《' + title + '》。新书想换个什么名字？', plain: true }
  if (answer.kind !== 'created') return { text: '当前权限不允许我新建作品。', links: [{ kind: 'settings', page: 'permissions' }] }
  entry.createdBook = true
  entry.scope = answer.book.novelId
  entry.bookReference = answer.book
  const genreNote = answer.book.genre ? '，分类为' + answer.book.genre
    : genre ? '，暂未设置分类' : ''
  return { text: '《' + answer.book.title + '》建好了，只有你能看到' + genreNote + '。', plain: true, settingsChanged: 'library',
    links: [{ kind: 'book', novelId: answer.book.novelId, title: answer.book.title, label: '打开《' + answer.book.title + '》' }] }
}
