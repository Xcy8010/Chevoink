import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { addressedText, asksAboutWorkCost, recallsWork, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import type { Delivery } from './store.js'

const bootstrap = '未命名作品'
// Legacy journal verification only. Native orders always require a bound confirmation.
const create = /^(?:(?:请你?|麻烦你|你可以|你来|给我|帮我|替我|为我|现在|先|直接|在(?:我的)?(?:墨域|创作区)(?:里|中)?)[，,\s]*){0,4}(?:(?:从零|重新|从头)?(?:新建|创建|建立|开|开个|建|建个|创作|写|构思并创建|初始化)(?:一[部本个篇]|个|本|部|篇)?(?:全新的?|新的?)?(?:(?:[末都悬奇仙玄科历现古武推恐言恋战童短长][\p{Script=Han}]{0,7})?(?:小说|故事|长篇)|作品|书籍?|新书|新作|创作项目|小说项目|《[^《》\n]+》)|从零开始(?:写作|写书|创作)|开书)/u

// Only the author's own current instruction can create the private draft
// required by novel_create. A title, an example or a model/tool argument
// never identifies a writable book on its own.
export function creationRequest(prompt: string, sender: string) {
  const text = addressedText(prompt.trim(), sender)
  const start = create.exec(text)
  // Short, conversational writing and continuing an existing named book
  // don't imply creating a second work in the author's library.
  if (start && /(?:写|创作)(?:一[部本篇个]|个|篇|本|部)?(?:《|故事)/u.test(start[0]) &&
      !/从零|新建|创建|开书|开本|全新/u.test(start[0])) return
  if (!start || /[?？]|(?:可不可以|可以吗|行吗|会吗|能吗|行不行|能不能|再决定|想知道|是否|打算|只想|只要讨论|别创建|不要创建|不要新建|不用创建|不建书|先不|先别|只讨论|示例|举例|翻译这句|这句指令)/u.test(text) ||
      /^(?:名(?:称|字)?(?:的|备选|建议|生成器)|单|评|架|签|库|籍推荐|目|籍列表|籍封面|封面|的大纲|的(?:角色|人物|书名|世界观)|大纲|简介|目录|章纲|细纲|片段|开头|梗概|设定|思路|文案|续集|草稿|结尾|预告|宣传|标题|插画|配图|笔记|对话|台词|示范|[的地得])/u.test(text.slice(start[0].length)) ||
      asksAboutWorkCost(text) || refusesSpending(text) || recallsWork(text) || workOnHold(text)) return
  const titles = [...text.matchAll(/《([^《》\n]{1,160})》/gu)].map(m => m[1].trim())
  if (titles.length > 1 || text.includes('《') && !titles.length) return
  return { title: titles[0] }
}

export function initializeDraft(prompt: string, sender: string): Delivery {
  const request = creationRequest(prompt, sender)
  if (!request) throw new Error('Missing book creation request')
  return initialization(prompt, sender, request.title)
}

// A structured proposal only becomes an order on the author's explicit confirmation.
export function initialization(prompt: string, sender: string, name?: string): Delivery {
  const title = name ? '新建《' + name + '》' : '新建作品'
  return { mode: 'delegate', prompt, sender, ...(name && { initializeTitle: name }), newSession: true, initialize: true, protocol: 1,
    queueId: randomUUID(), target: { novelId: randomUUID(), novelTitle: bootstrap, sessionId: randomUUID(),
      title: Array.from(title.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ')).slice(0, 160).join('').trim() } }
}

// Called inside the same author-bound transaction as the session and
// queue row. There is no detached draft if admission loses a race or fails.
export async function initializePrivateNovel(tx: Prisma.TransactionClient, owner: string, delivery: Delivery, confirmed = false) {
  const request = confirmed ? { title: delivery.initializeTitle } : creationRequest(delivery.prompt, delivery.sender)
  if (!request) return false
  if (delivery.target.novelTitle !== bootstrap) return false
  const id = delivery.target.novelId
  if (await tx.novel.findFirst({ where: { OR: [{ id }, ...(request.title ? [{
    authorId: owner, status: { not: 'archived' as const }, OR: [{ title: request.title }, { displayTitle: request.title }],
  }] : [])] }, select: { id: true } })) return false
  const { insertPrivateStudioDraft } = await import('../data-access.js')
  await insertPrivateStudioDraft(tx, owner, bootstrap, id)
  return true
}
