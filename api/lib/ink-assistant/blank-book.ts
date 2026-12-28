import type { Prisma } from '@prisma/client'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { PrivateContext } from './private-actions.js'
import type { RecordEntry } from './store.js'
import { creationRequest } from './writing-admission.js'

type Book = { novelId: string; title: string }
export type CreatedBook = { kind: 'created'; book: Book } | { kind: 'denied' | 'confirm' | 'duplicate' }
const clean = (name: string) => name && name.length <= 160 && !/[\p{Cc}\p{Cf}《》]/u.test(name) &&
  !['未命名作品', '我的第一部作品'].includes(name) ? name : undefined

// The UI creates its one blank local conversation when the book has no tasks.
// Never enqueue a paid writing task just to make that window appear.
export function blankBook(text: string, previous?: RecordEntry): { title?: string } | undefined {
  const phrase = text.trim().replace(/[。！!~～\s]+$/u, '')
  if (previous?.askingBookTitle) {
    const named = /^(?:就叫|叫做?|名字叫|书名(?:是|叫|定为)?[：:]?)?\s*(?:《([^《》]+)》|“([^“”]+)”|「([^「」]+)」)$/u.exec(phrase)
    const bare = /^(?:就叫|书名(?:叫|是|定为)|名字叫|叫做?)\s*([^，,。！？?!；;《》“”\n]{1,80})$/u.exec(phrase)
    if (named || bare) return { title: clean((named?.slice(1).find(Boolean) ?? bare?.[1] ?? '').trim()) }
  }
  // A writing brief, plan, editing instruction or tool request takes the
  // normal Studio route. Only a complete, direct create-only request enters here.
  const direct = phrase.replace(/^(?:(?:请你?|麻烦你?|帮我|给我|为我|替我|我想|我需要|现在|直接|先|只需要|只要|只|在(?:我的)?(?:墨域|创作区)(?:里|中)?)[，,\s]*){0,6}/u, '')
  if (!/^(?:新建|创建|建立|建|开|初始化)/u.test(direct) || /[\n\r?？]|假如|如果|举例|示例|测试语句|取消|不要建|不用建|先别建|先不建|的简介|的封面/u.test(direct)) return
  const normalized = direct.replace(/(?:就好|就行|吧|即可)$/u, '').replace(/[，,\s]*(?:(?:只|就)建书|不要写(?:正文|内容|章节)?|先不写(?:正文|章节)?|不用写(?:正文|内容)?|不要生成正文|留空|不要开任务|保持空白|空白就好)$/u, '').trim()
  const create = /^(?:新建|创建|建立|建|开|初始化)(?:一[本部个篇]|个|本|部|篇)?(?:全新的?|新的?|空白的?)?/.exec(normalized)
  if (!create) return
  const noun = /^(?:作品|小说(?:项目)?|故事|新书|书籍?|长篇|新作|创作项目|(?:科幻|悬疑|玄幻|奇幻|言情|武侠|短篇|长篇)小说)/u
  const subject = normalized.slice(create[0].length)
  const front = /^(?:名叫|叫做?|名为|取名为?)\s*(.{1,160}?)(?:的)?(?:作品|小说|新书|书)$/u.exec(subject)
  const tail = front ? front[1].trim() : subject.replace(noun, '').replace(/^[，,：:\s]+/u, '')
  if (!tail && noun.test(subject) && creationRequest(normalized, '小墨')) return {}
  const full = /^(?:(?:书名|作品名|名字|新书名)(?:是|叫|为|定为)?|叫做?|名叫|名为|取名为?|命名为)?[：:\s]*(?:《([^《》]+)》|“([^“”]+)”|「([^「」]+)」|"([^"]+)")$/u.exec(tail)
  const bare = /^(?:书名(?:是|叫|为|定为)?|名字叫|就叫|叫做?|名为|名叫|取名为?|命名为)[：:\s]*([^，,。！？?!；;《》“”\n]{1,80})$/u.exec(tail)
  const title = full?.slice(1).find(Boolean) ?? bare?.[1] ?? (front && !/[《》“”「」，,。！；;]|然后|并且|并写/u.test(tail) ? tail : undefined)
  if (title && (front || noun.test(subject) || /^《/u.test(subject))) return { title: clean(title.trim()) }
}

export async function createBlankBook(tx: Prisma.TransactionClient, owner: string, title: string, approved: boolean): Promise<CreatedBook> {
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
  return { kind: 'created', book: await insertPrivateStudioDraft(tx, owner, title) }
}

export async function openBlankBook({ studio, entry, owner }: PrivateContext, title?: string, approved = false): Promise<InkReply> {
  if (!title) {
    entry.askingBookTitle = true
    return { text: '新书叫什么名字？发我一个《书名》就好。' }
  }
  const denied = await studio.access(owner)
  if (denied) return denied
  const answer = await studio.createBlankBook!(owner, title, approved)
  if (answer.kind === 'confirm') {
    entry.confirmBookTitle = title
    return { text: '要建一本仅自己可见的《' + title + '》吗？', plain: true, component: { kind: 'draftBook' } }
  }
  if (answer.kind === 'duplicate') return { text: '你的作品里已有《' + title + '》。新书想换个什么名字？', plain: true }
  if (answer.kind !== 'created') return { text: '当前权限不允许我新建作品。', links: [{ kind: 'settings', page: 'permissions' }] }
  entry.createdBook = true
  entry.scope = answer.book.novelId
  entry.bookReference = answer.book
  return { text: '《' + answer.book.title + '》建好了，只有你能看到。', plain: true, settingsChanged: 'library',
    links: [{ kind: 'book', ...answer.book, label: '打开《' + answer.book.title + '》' }] }
}
