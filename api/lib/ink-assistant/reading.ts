import type { Prisma } from '@prisma/client'
import type { InkReply, InkTarget } from '../../../shared/contracts/ink-assistant.js'

export type Passage = { novelId: string; novelTitle: string; chapterId: string; savedAt: number; text: string; chapterTitle?: string }
export type Reading = { title?: string; index?: number; volume?: number; zone: string; day?: string; start: boolean; titleOnly?: boolean }
export type TaskQuery = { session?: string; novelId?: string; title?: string }
export type TaskBrief = { target: InkTarget; status: string }

// Never render markup or actions coming from a stored title.
function plain(title: string) {
  return title.replace(/[\n\r]/gu, ' ').replace(/[\\[\]*_~<>`]/gu, ch => '\\' + ch)
}

export function taskBrief(tasks: TaskBrief[]): InkReply {
  const text = tasks.map(({ target, status }) =>
    '《' + plain(target.novelTitle) + '》的「' + plain(target.title) + '」' + status + '。').join('\n\n')
  if (tasks.length !== 1) return { text }
  const { sessionId, novelId } = tasks[0].target
  return { text, component: { kind: 'session', sessionId, novelId } }
}

function chapterNumber(input: string) {
  if (/^\d+$/u.test(input)) return Number(input)
  const match = /^(?:([一二三四五六七八九])百零?)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九])?$/u.exec(input)
  if (!match) return 0
  const digit = (s?: string) => s ? '零一二三四五六七八九'.indexOf(s) : 0
  return digit(match[1]) * 100 + (match[2] === '' ? 1 : digit(match[2])) * 10 + digit(match[3])
}

function localDay(t: number, zone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short' }).format(t)
}

// “请看第一章，别改正文” permits reading for feedback. Remove only a
// complete no-edit clause, never a restriction on reading or disclosure.
function readingScope(text: string) {
  return text.replace(/(?:请)?(?:别|不要|不用|无需|不许|禁止|不需要)(?:修改|改动|重写|改写|改|动)(?:我的)?(?:原文|正文|稿子|手稿)(?:内容)?(?:了|哈|哦)?(?=$|[，,。；;！!？?\s])/gu, '')
}

export function withoutWorkspace(text: string) {
  // A restriction also covers indirect copies of a passage in a note, an
  // older reply or its quotation. Resolve it before selecting any material.
  const request = readingScope(text).normalize('NFKC').replace(/\s+/gu, '')
  return /(?:别|勿|禁止|不许|无需|不想|不希望|不允许|不必|不用|不要|不得|没让|不准|不需要|用不上).{0,32}(?:原文|正文|稿|作品|设定|记忆|章节|书|内容|资料|笔记|历史|记录|之前|以前|过去|读|查|看第|上传|发给|发去|传给|转发|提交|发送|外传|泄露)/u.test(request)
    || /不(?:查|读|看|翻|参考|提取|调用|使用|依赖|访问|检索|回顾|结合|上传|发送|传给|外传)/u.test(request)
    || /(?:只|仅|单)(?:根据|凭|看|用|读|参考|基于)(?:我|当前|本次|这|眼前|以下|下[面边])/u.test(request)
}

// Only the author's current direct question can choose a book. An attachment,
// a quotation or a model response must not become a workspace query.
export function readingRequest(text: string, novelId: string | undefined, zone: string, now: number) {
  const s = readingScope(text).trim().replace(/^[，,。；;\s]+|[，,。？?！!~～；;\s]+$/gu, '')
  if (s.length > 240 || withoutWorkspace(s) || /[\n\r“”]|(?:例如|假设|假如|不要|不用|别去|别看|不许|禁止|不要读|不要查)/u.test(s)) return
  const direct = s.replace(/^(?:请你?|帮我|麻烦你|能不能|可以|你)?(?:帮我)?(?:看看|查一下|看一下|告诉我|说说)?[，,\s]*/u, '')
  const named = /^(?:我在)?(?:创作区的?)?(?:任务会话|创作会话|会话)?「([^「」]{1,160})」(?:的)?(?:任务)?(?:进度|做到哪[里儿]?了|怎么样了|完成了吗|结束了吗|还在跑吗)$/u.exec(direct)
  const current = /^(?:这个|当前|刚才的?)(?:任务|会话|创作会话|任务会话)(?:的)?(?:进度|做到哪[里儿]?了|怎么样了|完成了吗|结束了吗|还在跑吗)$/u.test(direct)
  if (named || current) return { tasks: { title: named?.[1], novelId }, current }
  if (/^(?:我|我的)?(?:创作区)?(?:最近|刚才|上次|现在|当前)?(?:的|有哪些|有什么|有几个)?(?:创作|任务)?(?:任务|会话)(?:的|都)?(?:进度|状态|怎么样了|做到哪[里儿]?了|有哪些|在做什么|完成了吗)?$/u.test(direct)) {
    return { tasks: { novelId: /这本书|当前作品/u.test(direct) ? novelId : undefined }, current: false }
  }

  const books = Array.from(s.matchAll(/《([^《》\n]{1,160})》/gu), m => m[1])
  const compact = s.replace(/《[^《》\n]+》/gu, '《书》').replace(/\s+/gu, '')
  const numbers = Array.from(compact.matchAll(/第([一二三四五六七八九十百零\d]{1,6})章/gu), m => m[1])
  const volumes = Array.from(compact.matchAll(/第([一二三四五六七八九十百零\d]{1,6})卷/gu), m => m[1])
  const global = /^(?:我)?(?:最近|上次|今天|昨天|刚才)(?:我)?(?:在|正|正在|还在)?(?:写|写的|更新|改|创作)(?:的是|了|的|过)?哪(?:本|部)(?:书|作品|小说)?(?:来着|了|呢)?$/u.test(direct)
  const progress = /^(?:我|咱们|我们|《[^《》]+》)?(?:最近|上次|今天|昨天|刚才|最后|现在)?(?:我|我们|《[^《》]+》)?(?:又|都|已经)?(?:写到哪[里儿一段章卷]*|写到第几章|写了什么|写了哪[一段章]*|写了多少|写的(?:内容|部分|段落)|创作进度|写作进度|更新到哪[里儿]*)(?:来着|了|呢|怎么样)?$/u.test(direct)
  const inspect = /^(?:请你?|你|麻烦你|能不能|可以|帮忙)?(?:帮我|给我|替我)?(?:核对|翻一下|检查|读读|读一下|看下|看一眼|回顾|总结|对照|比较|看看|看一下|看(?=第|《|这章|原文|正文)|查一下|梳理|复盘)/u.test(s)
  const titleOnly = /(?:标题|章名|章节名|章节的?名称|这一章叫|章叫什么)/u.test(compact)
  const addressed = /^(?:我(?:写的)?|《书》(?:的)?|这本书(?:的)?)?(?:第[一二三四五六七八九十百零\d]+卷)?(?:第[一二三四五六七八九十百零\d]+章|最近一章|最新一章|这章|《书》|原文|正文)/u.test(compact)
    && /(?:标题|章名|章叫什么|写了什么|写到哪|讲了什么|写得怎么样|进度如何|怎么样了|提前|暴露|伏笔|太早|有矛盾|有没有问题|哪里有问题|怎么改|发生了什么|怎么写的|帮我看看|帮我读一下)/u.test(compact)
  if (!global && !progress && !addressed &&
    !(inspect && /原文|章节|正文|这章|稿子|《书》|第.{1,8}[卷章]|作品进度|写作进度/u.test(compact))) return
  if (new Set(books).size > 1 || new Set(numbers).size > 1 || new Set(volumes).size > 1 ||
      /第[一二三四五六七八九十百零\d]+[到至、和与-]/u.test(compact)) {
    return { ask: '先看哪一章？告诉我书名和章节，我按原文核对。' }
  }
  const index = numbers.length ? chapterNumber(numbers[0]) : undefined
  const volume = volumes.length ? chapterNumber(volumes[0]) : undefined
  if ((/第.{1,8}章/u.test(compact) || index !== undefined) && (!index || index > 5000)) {
    return { ask: '没认出章节序号，想看的是第几章？' }
  }
  if ((/第.{1,8}卷/u.test(compact) || volume !== undefined) && (!volume || volume > 5000 || !index)) {
    return { ask: '请告诉我是第几卷、第几章。' }
  }
  const book = global || books.length ? undefined : novelId
  if (!book && !books.length && !global && !(progress && /(?:我|上次|最近|今天|昨天|刚才)/u.test(direct))) {
    return { ask: '想看哪本书？把书名和章节一起告诉我吧。' }
  }
  let day: string | undefined
  try {
    const today = localDay(now, zone)
    if (progress && s.includes('昨天')) day = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)
    else if (progress && s.includes('今天')) day = today
  } catch { return { ask: '我还没确认你的时区，想看哪本书的哪一章？' } }
  return { book, chapter: { title: books[0], index, volume, zone, day, ...(titleOnly && { titleOnly }), start: /开头|最初|第一段|开篇|前几段/u.test(s) } }
}

export async function readChapter(db: Prisma.TransactionClient, owner: string, novelId: string | undefined, focus: Reading):
  Promise<Passage | { problem: string } | undefined> {
  const own = { authorId: owner, status: { not: 'archived' as const } }
  if (focus.title) {
    const matches = await db.novel.findMany({ where: { ...own, title: focus.title }, select: { id: true }, take: 2 })
    if (matches.length !== 1) return { problem: matches.length
      ? '有两部同名作品。在想看的那本书里问我章节就好。' : '在你的作品里没找到这个书名，能再看一眼吗？' }
    novelId = matches[0].id
  }
  if (focus.index && !novelId) return
  const where = {
    authorId: owner, novelId, archivedAt: null, novel: { ...own, title: focus.title },
    orderInVolume: focus.index, volume: { novelId, archivedAt: null, orderIndex: focus.volume },
  }
  // Studio numbers each volume separately. A bare chapter number that
  // resolves to two volumes is not enough authority to read either text.
  const matches = focus.index ? await db.chapter.findMany({ where, take: 2, select: { id: true } }) : undefined
  if (matches && !matches.length) return
  if (matches && matches.length > 1) return { problem: '有几卷都有这一章。请告诉我是第几卷、第几章。' }
  const row = await db.chapter.findFirst({
    where: { ...where, id: matches?.[0].id },
    select: { id: true, novelId: true, updatedAt: true, title: true, content: !focus.titleOnly, orderInVolume: true,
      novel: { select: { title: true } }, volume: { select: { orderIndex: true, novelId: true } } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  })
  if (!row || row.volume.novelId !== row.novelId) return
  const savedAt = row.updatedAt.getTime()
  const date = localDay(savedAt, focus.zone)
  if (focus.day && focus.day !== date) {
    return { problem: '我能看到最近保存的版本，没法据此还原你问的那天写到了哪里。' }
  }
  if (focus.titleOnly) return {
    chapterId: row.id, novelId: row.novelId, novelTitle: row.novel.title, savedAt, text: '', chapterTitle: plain(row.title),
  }
  const snippet = focus.start ? row.content.slice(0, 1850) : row.content.slice(-1850)
  if (!snippet.trim()) return { problem: '这章还没有保存正文。想看哪一章？' }
  return { chapterId: row.id, novelId: row.novelId, novelTitle: row.novel.title, savedAt,
    text: JSON.stringify({ 作品: row.novel.title, 卷号: row.volume.orderIndex, 章号: row.orderInVolume, 章节: row.title, 保存日期: date,
      范围: row.content.length <= 1850 ? '本章正文' : focus.start ? '仅开头' : '仅末尾', 正文: snippet }) }
}
