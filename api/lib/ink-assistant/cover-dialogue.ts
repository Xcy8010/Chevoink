import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { inheritAccess, readableSource } from './history.js'
import { validPreview } from './private-art.js'
import { actionFailure, actionReceipt } from './run-trace.js'
import type { Book } from './pictures.js'
import type { ControlJournal, Journal, RecordEntry } from './store.js'
import { currentCoverTarget } from './cover-proposal.js'
import type { StudioBridge } from './workspace.js'

type CoverAction = Extract<InkAction, { kind: 'choose-book' | 'apply-cover' }>
// Runs under the account lock, once for each accepted author turn. A push or
// a task completion has no authority to replace the author's current question.
export async function updateCoverQuestion(tx: ControlJournal, entry: RecordEntry) {
  const id = tx.account.coverQuestionId
  if (id && id !== entry.turn.id) {
    const previous = await tx.entry(id)
    if (previous?.choice && !previous.choice.used) {
      previous.choice.used = true
      await tx.save(previous)
    }
  }
  if (entry.choice) tx.account.coverQuestionId = entry.turn.id
  else delete tx.account.coverQuestionId
}

export const closedSelection = { text: '选书已结束。可在原图下点击「用作封面」重新选择。' }

export async function coverDialogue(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  action: CoverAction & { currentBook?: string; exactTitle?: boolean; direct?: boolean }, now: number): Promise<InkReply | undefined> {
  const offer = action.kind === 'apply-cover' ? await tx.entry(action.offerId) : null
  const choice = offer?.choice
  const imageId = action.kind === 'choose-book' ? action.imageId : choice?.source
  if (!imageId) return
  const visible = await tx.entry(imageId)
  const source = visible?.turn.resultOf ? await tx.entry(visible.turn.resultOf) : visible
  if (!visible || visible.hidden || visible.epoch !== tx.account.epoch ||
      visible !== source && (source?.answeredBy !== imageId || visible.turn.reply.component?.kind !== 'picture' ||
        visible.turn.reply.component.url !== source.picture?.asset?.url || !await readableSource(studio, owner, visible))) return
  const asset = source?.picture?.asset
  if (!source || !asset || source.phase !== 'done' || source.epoch !== tx.account.epoch || !validPreview(asset)) return
  if (!await readableSource(studio, owner, source)) return
  entry.scope = source.scope
  inheritAccess(entry, [source])
  const target = source.picture?.coverTarget
  const permissions = await tx.gallery.permissions?.()
  if (permissions?.apply === 'deny') return { status: true, text: '当前权限不允许更换封面。' }
  if (target && source.picture?.applied === target.id) return { text: '' }
  if (target) {
    const changed = { text: '原作品、署名或权限已变更，封面未更换。' }
    if (source.scope !== target.id || !await studio.accountAllowed(owner, ['account_novels'])) return changed
    if (!await currentCoverTarget(tx.gallery, target)) {
      await closeCover(tx, source)
      return changed
    }
  }
  if (action.kind === 'choose-book') {
    if (target && (action.filter && action.filter !== target.title || action.currentBook && action.currentBook !== target.id)) {
      return { text: '该候选仅适用于原作品，封面未更换。' }
    }
    const matches = (await tx.gallery.books(target?.title ?? action.filter, target?.id ?? action.currentBook, target ? true : action.exactTitle))
      .filter(b => !target || b.id === target.id && b.title === target.title && b.revision === target.revision)
      .filter(b => !action.currentBook || b.id === action.currentBook)
    const exact = action.filter ? matches.filter(b => b.title === action.filter) : []
    const books = action.exactTitle || exact.length ? exact : matches
    if (!books.length) {
      if (!action.filter && !action.currentBook) return { text: '未找到可应用该图片的作品。原图已保留。' }
      entry.choice = { source: imageId, books: [], deadline: now + 15 * 60000 }
      return { text: '未找到该作品。请输入完整书名。' }
    }
    const book = books[0]
    if (action.direct && books.length === 1 && (target || action.exactTitle && action.filter) &&
        (entry.trace?.kind === 'choose-book' || permissions?.apply !== 'ask')) {
      return assignCover(tx, studio, owner, entry, source, book)
    }
    const selectable = books.length > 1 && new Set(books.map(b => b.title)).size === books.length
    entry.choice = { source: imageId, books, deadline: now + 15 * 60000, ...(selectable && { selectable: true }) }
    const text = books.length === 1
      ? '《' + book.title + '》' + (book.public ? '作品已公开，确认后读者将看到新封面。' : '')
      : exact.length > 1 ? '存在同名作品。请先打开目标作品，再选择当前作品。'
      : '请选择作品或输入完整书名。'
    return { text, status: true, plain: true, component: { kind: 'books', url: asset.url, ...(books.length > 1 && !selectable && { askTitle: true }),
      options: books.map(b => ({ id: b.id, title: b.title, public: b.public, current: b.url })) } }
  }

  if (!offer || tx.account.coverQuestionId !== offer.turn.id || offer.epoch !== tx.account.epoch ||
      !choice || (choice.books.length !== 1 && !choice.selectable) || choice.used ||
      choice.deadline <= now || !await readableSource(studio, owner, offer)) return
  const book = choice.books.find(b => b.id === action.novelId)
  if (!book || target && (book.id !== target.id || book.title !== target.title || book.revision !== target.revision)) return
  return assignCover(tx, studio, owner, entry, source, book)
}

async function closeCover(tx: ControlJournal, source: RecordEntry, book?: Book) {
  // Unbound artwork must not acquire the target book's private metadata.
  // Record consumption on both the purchase and its independently paged copy.
  const card = source.turn.reply.component
  if (card?.kind === 'picture') {
    if (book) card.applied = { novelId: book.id, title: book.title }
    else card.coverClosed = true
    if (source.answeredBy) {
      const mirror = await tx.entry(source.answeredBy)
      const copy = mirror?.turn.reply.component
      if (mirror?.turn.resultOf === source.turn.id && copy?.kind === 'picture' && copy.url === card.url) {
        if (card.applied) copy.applied = card.applied
        else copy.coverClosed = true
        await tx.save(mirror)
      }
    }
  }
  if (book || card?.kind === 'picture') await tx.save(source)
}

async function assignCover(tx: ControlJournal, studio: StudioBridge, owner: string, entry: RecordEntry, source: RecordEntry, book: Book): Promise<InkReply> {
  const picture = source.picture
  const asset = picture?.asset
  if (!asset || !await studio.hasBook(owner, book.id) || !await studio.accountAllowed(owner, ['account_novels']) ||
      await studio.access(owner)) return { status: true, text: '作品或权限已变更，封面未更换。' }
  const result = await tx.gallery.assign(asset, book)
  // A combined turn still owns the charged picture receipt. Its application
  // is recorded separately on the picture, including when replacement fails.
  if (entry !== source) {
    if (result === 'set') actionReceipt(entry, 'cover-applied')
    else actionFailure(entry, result === 'changed' ? 'conflict' : 'unavailable')
  }
  if (result === 'changed' && picture.coverTarget) await closeCover(tx, source)
  if (result !== 'set') return { text: result === 'changed'
    ? '作品已更新，封面未更换。请重新对比。' : '图片不可用，封面未更换。' }
  if (picture.coverTarget) picture.applied = book.id
  await closeCover(tx, source, picture.coverTarget ? book : undefined)
  tx.studioChanged?.({ novelId: book.id, library: true })
  return { text: '', status: true,
    component: { kind: 'applied', novelId: book.id, title: book.title, url: asset.url } }
}

export async function applyGeneratedCover(tx: ControlJournal, studio: StudioBridge, owner: string, entry: RecordEntry) {
  const target = entry.picture?.coverTarget
  const failed = '图片已保留，目标或权限变更，封面未更换。'
  if (!target || target.id !== entry.scope || entry.version !== tx.account.version) return failed
  if (!await currentCoverTarget(tx.gallery, target)) {
    await closeCover(tx, entry)
    return failed
  }
  if (!await readableSource(studio, owner, entry)) return failed
  const matches = (await tx.gallery.books(target.title, target.id, true)).filter(b =>
    b.id === target.id && b.title === target.title && b.revision === target.revision)
  if (matches.length !== 1) return failed
  const result = await assignCover(tx, studio, owner, entry, entry, matches[0])
  return result.component?.kind === 'applied' ? undefined : result.text || failed
}
