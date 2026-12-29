import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { inheritAccess, readableSource } from './history.js'
import { validPreview } from './private-art.js'
import { actionFailure, actionReceipt } from './run-trace.js'
import type { ControlJournal, Journal, RecordEntry } from './store.js'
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

export const closedSelection = { text: '这次选书已经结束了。想换封面的话，请在原图下点「用作封面」重新选。' }

export async function coverDialogue(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  action: CoverAction & { currentBook?: string; exactTitle?: boolean }, now: number): Promise<InkReply | undefined> {
  const offer = action.kind === 'apply-cover' ? await tx.entry(action.offerId) : null
  const choice = offer?.choice
  const imageId = action.kind === 'choose-book' ? action.imageId : choice?.source
  if (!imageId) return
  const source = await tx.entry(imageId)
  const asset = source?.picture?.asset
  if (!source || !asset || source.phase !== 'done' || source.epoch !== tx.account.epoch || !validPreview(asset)) return
  if (!await readableSource(studio, owner, source)) return
  entry.scope = source.scope
  inheritAccess(entry, [source])
  if (action.kind === 'choose-book') {
    const matches = (await tx.gallery.books(action.filter, action.currentBook, action.exactTitle))
      .filter(b => !action.currentBook || b.id === action.currentBook)
    const exact = action.filter ? matches.filter(b => b.title === action.filter) : []
    const books = action.exactTitle || exact.length ? exact : matches
    if (!books.length) {
      if (!action.filter && !action.currentBook) return { text: '没找到能使用这张图的作品。图片还在这里。' }
      entry.choice = { source: imageId, books: [], deadline: now + 15 * 60000 }
      return { text: '我没找到这本书。把完整书名放在《》里发给我吧。' }
    }
    entry.choice = { source: imageId, books, deadline: now + 15 * 60000 }
    const book = books[0]
    const text = books.length === 1
      ? '要把这张图设为《' + book.title + '》的封面吗？' + (book.public ? '这本书已公开，读者也会看到新封面。' : '')
      : exact.length > 1 ? '有几本书同名。打开要换封面的那一本，再告诉我「就这本」吧。'
      : '想给哪本书换封面？把书名发给我就好。'
    return { text, component: { kind: 'books', url: asset.url, ...(books.length > 1 && { askTitle: true }),
      options: books.map(b => ({ id: b.id, title: b.title, public: b.public, current: b.url })) } }
  }

  if (!offer || tx.account.coverQuestionId !== offer.turn.id || offer.epoch !== tx.account.epoch ||
      !choice || choice.books.length !== 1 || choice.used ||
      choice.deadline <= now || !await readableSource(studio, owner, offer)) return
  const book = choice.books[0]
  if (book.id !== action.novelId) return
  const result = await tx.gallery.assign(asset, book)
  entry.turn.acknowledgement = '我来换封面。'
  if (result === 'set') actionReceipt(entry, 'cover-applied')
  else actionFailure(entry, result === 'changed' ? 'conflict' : 'unavailable')
  if (result !== 'set') return { text: result === 'changed'
    ? '这本书刚有变化，我没换封面。可以再对比一次。' : '这张图现在不能用在这本书上。原封面没变。' }
  return { text: '我把《' + book.title + '》的封面换好了，原图也给你留着。',
    component: { kind: 'applied', novelId: book.id, title: book.title, url: asset.url } }
}
