import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { inheritAccess, readableSource } from './history.js'
import { validPreview } from './private-art.js'
import type { Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

type CoverAction = Extract<InkAction, { kind: 'choose-book' | 'apply-cover' }>
type TitleAnswer = { kind: 'choose-book'; imageId: string; filter?: string; currentBook?: string; exactTitle?: boolean } | { text: string }

// Runs under the account lock, once for each accepted author turn. A push or
// a task completion has no authority to replace the author's current question.
export async function updateCoverQuestion(tx: Journal, entry: RecordEntry) {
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

export const declinesCover = (text: string) => /^(?:算了|不换了?|取消|先不换了?|先不用了?|不用了?)[。！!]?$/u.test(text.trim())

// A title or a reference to the open work can narrow a choice. Neither the
// model nor free text can authorize a change to a published cover.
export function answerCoverQuestion(text: string, offer: RecordEntry, now: number, currentBook?: string, quoted = false): TitleAnswer | undefined {
  if (offer.phase !== 'done') return
  if (offer.turn.reply.component?.kind === 'picture') {
    const use = /^(?:请|帮我)?(?:把|就用)?(?:这张图?|它)?(?:用作|作为|当作|设为|设成|换成|当)?(?:《([^《》\n]{1,100})》的)?(?:作品)?封面(?:吧)?[。！!]?$/u.exec(text)
    if (!use) return
    return { kind: 'choose-book', imageId: offer.turn.resultOf ?? offer.turn.id, filter: use[1]?.trim() }
  }
  const choice = offer.choice
  if (!choice) return
  // A quoted answer to a stale question is inert, even if the book is
  // literally called “画一只猫”. Never reinterpret that title as a paid order.
  const plain = text.replace(/[。！!]$/u, '').trim()
  if (choice.used || choice.deadline <= now) {
    if (quoted || choice.books.length !== 1 || choice.books.some(book => book.title === plain || book.title === text) || /^《[^《》\n]+》$/u.test(text)) {
      return closedSelection
    }
    return
  }
  if (declinesCover(text)) return { text: '好，先不换。图还在对话里。' }
  if (/^(?:就|用|选|给|换成)?(?:这本|当前这本)(?:书)?(?:吧)?[。！!]?$/u.test(text)) {
    return { kind: 'choose-book', imageId: choice.source, currentBook }
  }
  const named = /^(?:就用|用|给|选|换成|换到|是|书名是)?\s*《([^《》\n]{1,100})》(?:吧|的封面)?[。！!]?$/u.exec(text)
  const namedBook = choice.books.find(b => b.title === text) ?? choice.books.find(b => b.title === plain)
    ?? choice.books.find(b => ['就用', '用', '给', '选', '是', '换成', '换到'].some(w => text === w + b.title || text === w + b.title + '吧'))
  const title = named?.[1].trim() || namedBook?.title
  if (title) return { kind: 'choose-book', imageId: choice.source, filter: title, exactTitle: true }
  if (/^(?:好[的呀]?|就它|可以|换吧|确认更换)[。！!]?$/u.test(text)) {
    return { kind: 'choose-book', imageId: choice.source, currentBook: choice.books.length === 1 ? choice.books[0].id : undefined }
  }
  // The first page is only a preview. Look up the title across all owned
  // works. A reply to a picker never grants authority to buy a new drawing.
  if (quoted || choice.books.length !== 1) {
    if (plain && plain.length <= 100 && !plain.includes('\n') && choice.books.length) {
      return { kind: 'choose-book', imageId: choice.source, filter: plain, exactTitle: true }
    }
    return { text: '我先保留原封面。想换的话，点一下原图下的「用作封面」就好。' }
  }
}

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
  if (result !== 'set') return { text: result === 'changed'
    ? '这本书刚有变化，我没换封面。可以再对比一次。' : '这张图现在不能用在这本书上。原封面没变。' }
  return { text: '我把《' + book.title + '》的封面换好了，原图也给你留着。',
    component: { kind: 'applied', novelId: book.id, title: book.title, url: asset.url } }
}
