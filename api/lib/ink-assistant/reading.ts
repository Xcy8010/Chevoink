import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { privateAttachment } from '../../../shared/ink-work-intent.js'
import type { Prisma } from '@prisma/client'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { readRules, restriction } from './read-policy.js'

export type Passage = { novelId: string; novelTitle: string; chapterId: string; savedAt: number; text: string; chapterTitle?: string; readTools?: string[] }
export type Reading = { title?: string; index?: number; volume?: number; zone: string; day?: string; start: boolean; titleOnly?: boolean }
export type TaskQuery = { keyword?: string; session?: string; novelId?: string; title?: string; page?: number; running?: boolean; files?: boolean; details?: boolean; titles?: string[]; titleIds?: string[] }
export type TaskBrief = { target: InkTarget; status: string; completedRun?: string }

// Never render markup or actions coming from a stored title.
function plain(title: string) {
  return title.replace(/[\n\r]/gu, ' ').replace(/[\\[\]*_~<>`]/gu, ch => '\\' + ch)
}
function localDay(t: number, zone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short' }).format(t)
}

// “请看第一章，别改正文” permits reading for feedback. Remove only a
// complete no-edit or no-drafting clause, never a restriction on reading
// or disclosure. The author’s actual message still governs any write.
function readingScope(text: string) {
  return text
    // These complete clauses choose a task window and its model, or
    // decline an additional token cap. Preserve restrictions on sources,
    // quoted material, disclosure and every other clause.
    .replace(/(^|[，,。；;！!？?\n])\s*(?:只|仅)用当前会话(?:与|和)(?:默认|当前)模型(?:分配)?(?=[，,。；;！!？?\n]|$)/gu, '$1')
    .replace(/(^|[，,。；;！!？?\n])\s*(?:不要|无需|不用)另设\s*tokens?\s*(?:上限|限额)(?=[，,。；;！!？?\n]|$)/giu, '$1')
    .replace(/(^|[，,。；;！!？?\n])\s*(?:不要|不用|别|无需)(?:交给|委派给?|转交给?)写作(?:助手|Agent)(?:(?:或|也不要)(?:开启|启动)托管)?(?=[，,。；;！!？?\n]|$)/giu, '$1')
    // A no-edit clause followed by a separate output-format clause does not
    // forbid reading. Keep the entire restriction (including any other
    // verbs) in scope. Ignore only the standalone positive format suffix.
    .replace(/(^|[，,。；;！!？?\n])([ \t]*(?:请)?(?:别|不要|不用|无需)(?:换掉|替换|修改|改动|改变|更换|改写)[^别不勿禁无没，,。；;！!？?\n]{1,28})[，,。；;][ \t]*(?:(?:只要|只给|只发|只输出)正文(?:就好|即可|就行)?|正文(?:就好|即可|就行))(?=[。！! \t]*$)/u, '$1$2')
    .replace(/(^|[，,。；;！!？?\n])([ \t]*)(?:请)?(?:别|不要|不用|无需|不许|禁止|不需要)(?:(?:帮我|替我)(?:直接)?写|(?:帮我|替我)?(?:直接)?(?:代写|续写))(?:我的)?(?:正文|稿子?|手稿)(?=$|[，,。；;！!？?\s])/gu, '$1$2')
    .replace(/(?:请)?(?:别|不要|不用|无需|不许|禁止|不需要)(?:替我|帮我)?(?:直接)?(?:覆盖|修改|改动|重写|改写|改|动)(?:我的)?(?:原文|原稿|正文|稿子?|手稿)(?:内容)?(?:了|哈|哦)?(?=$|[，,。；;！!？?\s])/gu, '')
}

// A disclosure limit narrows the data projected into chat. It never
// selects a tool, a work, or a record on the author's behalf.
export function metadataOnly(text: string) {
  return /(?:只|仅)(?:列出|列|看|显示|告诉我|查看|要).{0,80}(?:标题|名称|书名|章名)/u.test(maskAuthorQuotations(text).masked)
}

// A prohibition on reading takes precedence over a narrower projection.
// Neither scope authorizes an operation or supplies a target.
export function disclosureScope(text: string) {
  return withoutWorkspace(text) ? 'none' : metadataOnly(text) ? 'titles' : 'normal'
}

export function localText(text: string) {
  const plain = text.normalize('NFKC').replace(/[\p{Cf}\s]/gu, '')
  // A bare reference can be answered without retrieving its chapter.
  // Do not allow quoted or pasted text through a wildcard in this exception.
  const [question, restriction, extra] = plain.split(',', 3)
  if (extra === undefined && restriction && !/[\r\n\u2028\u2029]/u.test(text.trim()) &&
      /^(?:别|不要|不用)(?:把|将)(?:里面的)?(?:内容|正文|稿子|章节|原文)(?:发|传|交)给(?:大?模型|AI)[。!]*$/iu.test(restriction) &&
      /^(?:请|帮我)?(?:检查|核对|查|看|读)(?:一下)?(?:第[0-9一二三四五六七八九十百千万零两〇]{1,8}章|正文|作品|稿子)(?:的|里|中)?(?:有没有|是否有|有无)?(?:伏笔|错别字|标题|矛盾|问题|漏洞|时间线|进度|字数|设定|大纲)?[吗呢?]*$/u.test(question) &&
      withoutWorkspace(text)) return false
  return privateAttachment(plain) && /(?:发|传|给|交|提交|调用|提供)(?:给|到|向)?(?:外部|任何)?(?:大?模型|AI)|仅限?本地|只在本地|只存本地|外传|上云/iu.test(plain)
}

export function withoutWorkspace(text: string) {
  // A restriction also covers indirect copies of a passage in a note, an
  // older reply or its quotation. Resolve it before selecting any material.
  const { masked, quoted } = maskAuthorQuotations(text)
  const direct = masked.trim() && quoted.every(q => q.closed) ? masked : text
  // At a clause boundary, 分别 and 请分别 can distribute one request.
  // Resolve it before removing whitespace. Keep 这部分别读, 分 别查 and
  // every separate restriction in the request intact.
  const request = readingScope(direct).normalize('NFKC')
    .replace(/(^|[。！？，；：,.!?;:\n])([ \t]*请?)分别(?=\p{Script=Han})/gu, '$1$2各自')
    .replace(/分别是/gu, '各自是').replace(/\s+/gu, '')
    .replace(/^(?:请)?(?:只|仅)看(?=(?:这本书|这部作品|当前(?:创作|任务)?会话|这个(?:任务|会话)|当前作品))/u, '查看')
  // Do not let a self-contained “don't portray X as Y” instruction
  // negate an independent preservation request. A restriction inside that
  // same clause, or anywhere else in the message, continues to win.
  const scoped = request.replace(/(^|[，,。；;！？!?])((?:别|不要)把[^，,。；;！？!?]{1,18}写成[^，,。；;！？!?]{1,8}[。,;])(?=保留|沿用)/gu,
    (whole, boundary: string, clause: string) => restrictedRead(clause) ? whole : boundary)
  return restrictedRead(scoped)
}

function restrictedRead(request: string) {
  return /(?:别|勿|禁止|不许|无需|不想|不希望|不允许|不必|不用|不要|不得|没让|不准|不需要|用不上).{0,32}(?:原文|正文|稿|作品|设定|记忆|章节|书|内容|资料|笔记|历史|记录|之前|以前|过去|读|查|看第|上传|发给|发去|传给|转发|提交|发送|外传|泄露)/u.test(request)
    || /不(?:查|读|看|翻|参考|提取|调用|使用|依赖|访问|检索|回顾|结合|上传|发送|传给|外传)/u.test(request)
    || /(?:只|仅|单)(?:根据|凭|看|用|读|参考|基于)(?:我|当前|本次|这|眼前|以下|下[面边])/u.test(request)
}

export async function readChapter(db: Prisma.TransactionClient, owner: string, novelId: string | undefined, focus: Reading):
  Promise<Passage | { problem: string } | undefined> {
  if ([focus.index, focus.volume].some(n => n !== undefined && (!Number.isInteger(n) || n < 1 || n > 5000))) {
    return { problem: '章节或卷序号超出范围。' }
  }
  try { localDay(0, focus.zone) } catch { return { problem: '时区无效。' } }
  const readTools = [focus.titleOnly ? 'chapter_list_summaries' : 'chapter_read']
  if (focus.title || !novelId) readTools.push('account_novels')
  const problem = restriction(await readRules(db, owner), readTools)
  if (problem) return { problem }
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
  if (matches && matches.length > 1) return { problem: '多个分卷中存在同名章节，请指定第几卷、第几章。' }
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
    readTools, chapterId: row.id, novelId: row.novelId, novelTitle: row.novel.title, savedAt, text: '', chapterTitle: plain(row.title),
  }
  const snippet = focus.start ? row.content.slice(0, 1850) : row.content.slice(-1850)
  if (!snippet.trim()) return { problem: '这章还没有保存正文。想看哪一章？' }
  return { readTools, chapterId: row.id, novelId: row.novelId, novelTitle: row.novel.title, savedAt, chapterTitle: plain(row.title),
    text: JSON.stringify({ 作品: row.novel.title, 卷号: row.volume.orderIndex, 章号: row.orderInVolume, 章节: row.title, 保存日期: date,
      范围: row.content.length <= 1850 ? '本章正文' : focus.start ? '仅开头' : '仅末尾', 正文: snippet }) }
}
