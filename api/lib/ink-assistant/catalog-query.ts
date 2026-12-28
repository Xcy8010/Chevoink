import { withoutWorkspace } from './reading.js'
import { taskHistoryRequest, type TaskHistory } from './task-history-query.js'

export type LibraryQuery = {
  page: number
  taskHistory?: TaskHistory
  missing?: 'book' | 'session'
  books?: boolean
  tasks?: boolean
  materials?: 'all' | 'plans' | 'reports'
  settings?: 'characters' | 'world' | 'all'
  session?: string
  title?: string
  details?: boolean
  titleOnly?: boolean
  files?: boolean
  running?: boolean
  novelId?: string
  titles?: string[]
  titleIds?: string[]
  keyword?: string
  chapters?: { index?: number; volume?: number }
}

// A short literal inside an explicit location question is search data.
// Quoted commands, pasted dialogue and translations never become actions.
export function quotedLocation(raw: string, novelId?: string): LibraryQuery | undefined {
  if (!/[“"]/u.test(raw) || /[\r\n]/u.test(raw)) return
  const text = raw.trim().replace(/[，,。？！?!~～\s]+$/u, '').replace(/^(?:请你?|能不能|麻烦你)?(?:帮我|帮忙|给我)?/u, '').trim()
  const quoted = /^([^“”"]*)[“"]([^“”"]{2,160})[”"]([^“”"]*)$/u.exec(text)
  if (!quoted || !quoted[2].trim() || /[《》]/u.test(quoted[2])) return
  if (withoutWorkspace(quoted[1] + quoted[3])) return
  const start = quoted[1].replace(/\s+/gu, ''), tail = quoted[3].replace(/\s+/gu, '')
  const prefix = /^(?:找一下|搜索一下|找找|查一下|查找|搜一下|搜搜|搜|找)?(?:在|从)?(《([^《》]{1,160})》|这本书|这部作品|我的作品|所有作品|全部作品|正文|原文)?(?:里|中|里面)?(?:找一下|查一下|搜一下|搜索一下|搜索|查找|搜|找)?$/u.exec(start)
  if (!prefix) return
  const keyword = quoted[2].trim()
  if (!prefix[1] && /^(?:这本(?:书|小说)|这部(?:作品|小说))(?:在哪[里儿]?)?$/u.test(tail)) return { page: 1, titles: [keyword], books: true }
  if (!/^(?:这句话|这句|这段话|这段|这个词|第一次|最早)?(?:出现在|写在|在|是在)?哪(?:一|几)?(?:章|本书|部作品|篇|段|里|儿)(?:里|出现过|写过|出现|说的|提到过|提到)?$/u.test(tail)
      && !(prefix[1] && /查|找|搜/u.test(start) && !tail)) return
  const here = prefix[1] === '这本书' || prefix[1] === '这部作品'
  if (here && !novelId) return { page: 1, missing: 'book' }
  const title = /《([^《》]+)》/u.exec(quoted[1])?.[1]
  return { page: 1, chapters: {}, keyword, ...(title ? { titles: [title] } : here ? { novelId } : {}) }
}

// In “找一下第七站这本书” the classifier delimits a title. Its words
// can also be pronouns, tool names, punctuation or narrative instructions.
const markedTitle = /^(.+?)(这本(?:书|小说)|这部(?:作品|小说)|这篇(?:小说|作品))(?=$|的|里|第|最新|最近|在哪|在吗|找|有|写|，|,|怎么样|能|可以|进度)/u
const placeholder = /^(?:(?:我|我们|咱们|你)?(?:自己)?(?:当前|最近|刚才|上次|昨天|今天|现在)?(?:正?在)?(?:写|创作|更新|读|看|打开|讨论|找到|说|提到|说起|发|编辑|选中|改)?(?:过|着)?的?|(?:当前|这个|目前|刚才|上次|前面|之前|最近|最新|手头|刚刚|说的|提到的|作者|书架上|列表里|里面)|第[0-9一二三四五六七八九十]+章)$/u
const actionPrefix = /^(?:整理|核对|查|看|翻|读|说|检查|列|总结|梳理|介绍|回顾|对比|比较|盘点|更新|帮|关于|告诉|请|如果|我想|我觉得|我在写|我说|记住|记一下|改一下|改个|更正|提醒|交给|发给|让|通知|留意|盯着|关注|决定|忘记|忘掉|别管|取消)/u
const location = /^(?:[，,\s]*(?:在哪(?:里|儿)?|在吗|在哪里能看到|能找到吗|能看到吗|可以吗|给我|吧|呢))?$/u

const currentSession = /^(?:(?:请你?|帮我|替我|麻烦你)[，,\s]*)?(?:让|交给|发给|请|通知|转给|给|向)?(?:当前|现在|这个)(?:的)?(?:创作|任务|写作)?(?:会话|窗口)/u
const bookPronoun = /[这那](?:本(?:书|小说)|[部篇](?:作品|小说))/u

// Resolve the destination before inferring an unquoted title. A comparison
// can name another book while "this book" still refers to the previous one.
export function discussedBook(text: string) {
  if (!bookPronoun.test(text) || !/记[住一下]|设定|决定|更正|改一下|忘掉|忘记|提醒|通知|留意|关注|盯着|盯一下|会话|窗口/u.test(text)) return
  if (currentSession.test(text)) {
    const unnamed = text.replace(/《[^《》\n]+》\s*(?:这本书|这本小说|这部作品|这部小说|这篇作品|这篇小说)?/gu, '')
    return bookPronoun.test(unnamed) ? 'current-session' : undefined
  }
  if (!/[《》]/u.test(text) && !titleLookup(text)) return 'previous-book'
}

// Studio accepts book names without punctuation. Keep the spelling and
// spaces of the title, and distinguish it from "this book" in the editor.
export function titleLookup(raw: string) {
  if (raw.length > 240 || withoutWorkspace(raw) || /[\n\r“”"「」]|(?:例如|假设|假如|举例|翻译|不要|不用|不许|禁止|别去|别看|模拟|别查|网上|上网|联网|全网|站外|公开资料)/u.test(raw)) return
  const text = raw.trim().replace(/[，,。？！?!~～\s]+$/u, '')
  if (currentSession.test(text)) return
  const direct = text.replace(/^(?:请你?|能不能|可以|麻烦你|你能不能|你能|你可以)?(?:帮我|帮忙|替我|给我)?[，,\s]*/u, '')
    .replace(/^(?:在|去|从|到)(?:我的?)?(?:启创墨域|墨域|站内|创作区|作品库|作品列表|书架)(?:里|内|中)?[，,\s]*/u, '')
  const match = /^(?:找找看|找一找|找一下|找找|找出|找到|找下|找|搜一搜|搜一下|搜索一下|搜索|搜搜|搜下|搜|查找|查询|查一查|查一下|查看|打开|定位到|定位|翻出|看看|看一下|看下)\s*(.+)$/u.exec(direct)
  const body = match?.[1] ?? direct
  const marked = markedTitle.exec(body)
  if (marked && !/[《》]/u.test(marked[1])) {
    const name = marked[1].trim().replace(/^(?:我(?:自己)?(?:正在|在)?(?:墨域里?)?(?:写|创作)的|我名下的|站内的|启创墨域里的|墨域里的)\s*/u, '')
    const rest = body.slice(marked[0].length)
    if (!name || name.length > 160 || placeholder.test(name) || !match && (!rest || actionPrefix.test(name))) return
    return { title: name, locate: location.test(rest) }
  }
  const title = body
    .replace(/^(?:我(?:自己)?(?:正在|在)?(?:墨域里?)?(?:写|创作)?的|我名下的?|站内的?|启创墨域里的?|墨域里的?)\s*/u, '')
    .replace(/^(?:那[一]?本|一本)?(?:书名|作品|小说|书)(?:是|叫做?|为|[：:])?\s*/u, '')
  const named = markedTitle.exec(title)
  const quoted = /^《([^《》]{1,160})》/u.exec(title)
  const plain = (quoted?.[1] ?? named?.[1] ?? title).trim()
  if (!plain || plain.length > 160 || /[《》\r\n]/u.test(plain)) return
  if (!quoted && (/^(?:本书|你|他|她|我|这|那|当前|最近|上次|所有|全部|几本|哪|现在|第|多少|有|过|刚才|今天|昨天|明天|以前|还能|一下|叫什么|一[个本部篇]|一共|关于)/u.test(plain)
    || /[，。？！?,!]|(?:有哪些|写到|任务|会话|章节|原文|正文|最新|资料|设定|角色卡|附件|报告|计划|章纲|世界观|小说|作品|书单|进度|书架|什么|怎么|在哪|能否|是否|多少|标题|状态|的书|图片|生成)/u.test(plain))) return
  const rest = title.slice((named?.[0] ?? quoted?.[0] ?? title).length)
  const locate = location.test(rest)
  const explicit = match && !/^(?:看看|看一下|看下|查一下|查看)/u.test(match[0])
  if (!named && !quoted && (!explicit || /^(?:找出|找到)/u.test(match[0])) && !/^(?:我写的|我的|作品|小说|书)/u.test(match?.[1] ?? '')) return
  if (!match && (!named && !quoted || !rest || actionPrefix.test(plain))) return
  if (!named && quoted && match && /^(?:看看|看一下|看下|查看)/u.test(match[0])) return
  return { title: plain, locate }
}

// Preserve an unquoted author address when the catalog hands the question
// over to the chapter reader. The reader still resolves the exact title
// against the owner's current works, never falling through to the editor.
export function addressedReading(raw: string) {
  if (raw.includes('《') || raw.length > 240) return raw
  const marker = raw.search(/这本(?:书|小说)|这部(?:作品|小说)|这篇(?:小说|作品)/u)
  if (marker < 0) {
    // “听潮人写到哪儿了” addresses a title. A time, chapter or personal
    // pronoun on its own still follows the usual progress rules.
    const progress = /^(?:请你?|麻烦你)?(?:帮我|给我)?(?:看看|查一下|看一下|告诉我)?(?:我(?:自己)?(?:正在|在)?(?:写|创作)的)?([^《》「」“”"‘’，,。！？!?：:\r\n]{2,80}?)(写到哪[里儿一段章卷]*|写到第几章|更新到哪[里儿]*)(?:了|呢|来着)?[。？！?!]*$/u.exec(raw)
    const name = progress?.[1].trim()
    if (!progress || !name || placeholder.test(name) || actionPrefix.test(name) || /(?:本书|这章|稿件|这部作品|这段|当前作品|这篇|那本|我自己|咱们|我们|哪本|几本|文中|会话|第.+[卷章]|例如|假设|假如|翻译|上网|联网|不要|不用|禁止|不许|别去|别看)/u.test(name)) return raw
    return '《' + name + '》' + progress[2]
  }
  const name = titleLookup(raw)?.title
  if (!name) return raw
  const start = raw.lastIndexOf(name, marker)
  const tail = raw.slice(start + name.length)
  const suffix = /^(?:这本(?:书|小说)|这部(?:作品|小说)|这篇(?:小说|作品))/u.exec(tail)
  if (!suffix) return raw
  return raw.slice(0, start) + '《' + name + '》' + tail.slice(suffix[0].length)
}

export const accountClarification = (text: string) => text.length < 100 && !withoutWorkspace(text) &&
  !/[《》「」“”"\n]|(?:不要|不用|不许|别看|禁止|假设|假如|例如|翻译)/u.test(text) &&
  /(?:我的|我自己的|我(?:在|正在)?写的|我创作的|我名下|我的?账号|站内|创作区|墨域|作品库|书架)/u.test(text) &&
  /(?:刚才|说的|指的|这是|那是|是我|看到|看见|能看|能查|能找|找找|再找|再搜|再查|有吗|里面的|里的|内的)/u.test(text)

export const pageRequest = (text: string) =>
  /^(?:请|看看|还有|再看)?(?:下一页|再来一页|上一页|前一页|还有呢|还有吗|第[1-9]\d{0,4}页)$/u.test(text.trim().replace(/[，,。？！?!~～\s]+$/u, ''))

// This chooses read-only evidence, never an action. A selection in Studio is
// just a hint for "this book". It is not a filter on the author's whole account.
export function libraryRequest(raw: string, novelId?: string, sessionId?: string, previous?: LibraryQuery): LibraryQuery | undefined {
  const history = taskHistoryRequest(raw, novelId, sessionId, previous)
  if (history) return history
  const literal = quotedLocation(raw, novelId)
  if (literal) return literal
  if (withoutWorkspace(raw) || /「[^」]*「|[\n\r“”"]|(?:例如|假设|假如|举例|翻译|不要|不用|不许|禁止|别去|别看|模拟|别查)/u.test(raw)) return
  const text = raw.trim().replace(/[，,。？！?!~～\s]+$/u, '')
  if (previous && pageRequest(text)) {
    const number = /第(\d+)页/u.exec(text)
    return { ...previous, page: number ? Number(number[1]) : Math.max(1, previous.page + (/[上前]一?页/u.test(text) ? -1 : 1)) }
  }
  const titles = [...new Set(Array.from(text.matchAll(/《([^《》]{1,160})》/gu), m => m[1]))]
  const lookup = titleLookup(text)
  if (lookup?.locate) return { page: 1, books: true, titles: [lookup.title] }
  if (!titles.length && lookup) titles.push(lookup.title)
  const title = /「([^「」]{1,160})」/u.exec(text)?.[1]
  const addressed = lookup && !text.includes('《') ? text.replace(lookup.title, '《书》') : text
  const s = addressed.replace(/《[^《》]+》/gu, '《书》').replace(/「[^「」]+」/gu, '「会话」').replace(/\s+/gu, '')
  const here = /^(?:本书)|这部作品|这本(?:书|小说)|当前(?:打开的)?(?:作品|小说|书)/u.test(s) && !/几本书|多少本书|哪[一几]本书/u.test(s)
  if (!title && titles.length < 2 && !/任务|会话|类型|背景|结构|写法|怎么写|怎么列|拟[定个]|设计|生成|创建|编写|起草|规划/u.test(s) &&
      /(?:章节(?:列表|标题|目录|名称)|有哪些章(?:节)?|全部章节|列出.{0,16}章节|查看.{0,12}目录|的目录)/u.test(s)) {
    if (!titles.length && !novelId) return { page: 1, missing: 'book' }
    return { page: 1, chapters: {}, titleOnly: true, ...(titles.length ? { titles } : { novelId }) }
  }
  const active = /(?:当前|这个|刚才的?)(?:创作|任务)?(?:会话|任务)/u.test(s)
  const sessions = /会话|任务/u.test(s)
  const progress = /进度|状态|做到哪|怎么样了|完成了|做完|结束了|在跑|在做|在处理|进行中|执行中|排队|结果|聊[到的了过]|说了|回复|最后一条/u.test(s)
  const owns = /我(?:的|名下|有|在|都|一共|最近|上次|写了|上传|之前|目前)|墨域|创作区|所有|全部|各[本个部]|每[本个部]|账号|最近|目前|上次|手头/u.test(s)
  const list = /哪[些几]|有多少|有几|有啥|有什么|多少[本个部]|几[本个部]|有几部|清单|名单|列表|盘点|列[出个一]|一览|还有什么|分别|汇总|对比/u.test(s)
  const inspect = /^(?:请你?|帮我|替我|给我|麻烦你|能不能|可以)?(?:帮我)?(?:看[一看下]|查[一下查]|找[一找下]|搜索一下|搜一搜|搜一下|整理|梳理|列|盘点|总结|回顾|告诉我|对比|汇总)/u.test(s)
  if (/怎么(?:写|建|创建|设计|取|做)|如何(?:写|创建|设计)|(?:能|可以|会)(?:帮我)?(?:查看|读取|访问)|是什么(?:意思)?$/u.test(s) && !titles.length && !title && !here && !active) return
  const scope = titles.length || here || active || title
  if (!sessions && !/资料|附件|报告|计划|设定|角色卡|人物卡/u.test(s) &&
      /第.{1,7}[章节卷]|原文|正文|最近一章|最新一章|写到哪/u.test(s) && titles.length <= 1 && !list) return
  const taskRequest = sessions && (list || progress || active || inspect || /(?:最近|上次|刚才|目前)的?(?:创作|任务)?(?:会话|任务)$/u.test(s) || /^(?:我的?)?(?:创作区)?(?:最近|刚才|上次|现在|当前)?的?(?:创作|任务)?(?:任务|会话)$/u.test(s))
  const materialRequest = /资料|素材|调研报告|研究报告|章节计划|章纲|创作计划|资料库/u.test(s)
    && (list || inspect || progress || /找|读|看看|查|整理|总结|讲了|内容/u.test(s))
  const files = /附件|上传的?文件/u.test(s) && !!(scope || owns || inspect)
  const setting = /人物设定|角色设定|设定集|世界观|角色卡|人物卡|设定|人物关系|有哪些(?:人物|角色)/u.test(s)
    && (scope || owns) && (list || inspect || /谁|是什么|讲了|怎么设定|什么关系|说说|介绍/u.test(s))
  const books = /作品|小说|[本部](?:书|小说)|书单|[几少]本|书架|我(?:的)?书|写了哪些书|我(?:最近|目前)?(?:正在|在)?写的书/u.test(s)
    && (list || inspect || progress) && (!taskRequest && !materialRequest && !setting && !files || /(?:作品|小说)(?:和|与|以及|、|，)/u.test(s))
    && (!titles.length || titles.length > 1 || !/第.+[章节卷]|原文|正文/u.test(s))
  if (!scope && !owns && !inspect && !/^(?:创作|任务)?(?:会话|任务)(?:进度|状态|有哪些|列表)?$/u.test(s)) return
  if (!books && !taskRequest && !materialRequest && !setting && !files) return
  const query: LibraryQuery = { page: 1 }
  if (active && !title && !sessionId) return { page: 1, missing: 'session' }
  if (here && !titles.length && !novelId) return { page: 1, missing: 'book' }
  if (titles.length) query.titles = titles
  else if (here || active) query.novelId = novelId
  if (/标题|(?:只|仅).{0,30}(?:名字|名称|书名|文件名|目录|清单)/u.test(s)) query.titleOnly = true
  if (books && !title && !active) query.books = true
  if (title) query.title = title
  else if (active) query.session = sessionId
  if (taskRequest || files) {
    query.tasks = true
    if (!query.titleOnly && /聊[到的了过]|说了|回复|最后一条|结果|做了什么|完成了什么/u.test(s)) query.details = true
    if (files) query.files = true
    if (!title && !active && /哪些.{0,10}(?:还在|进行中|在跑|在处理|执行)|(?:进行中|在跑|在处理|执行中)的/u.test(s)) query.running = true
  }
  if (materialRequest) query.materials = /计划|章纲/u.test(s) ? 'plans' : /报告/u.test(s) ? 'reports' : 'all'
  if (setting && !title && !active) query.settings = /人物|角色/u.test(s) ? 'characters' : /世界观/u.test(s) ? 'world' : 'all'
  return query
}
