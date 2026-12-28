import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import type { LibraryQuery } from './catalog-query.js'
import { withoutWorkspace } from './reading.js'

export const taskViews = ['summary', 'messages', 'instructions', 'attachments', 'tools', 'changes', 'failures', 'todos', 'pending'] as const
export type TaskHistoryView = typeof taskViews[number]
export type TaskChoice = { novelId: string; session?: string }
export type TaskHistory = {
  view: TaskHistoryView
  item?: number
  attachmentText?: boolean
  // These pins are issued by the catalog. Neither tool parameters nor free
  // text can specify a database identity or select an unseen same-name row.
  choices?: TaskChoice[]
  picked?: boolean
  pins?: { index: number; key: string }[]
}

const current = /(?:当前|这个|本)(?:的)?(?:创作|任务|写作)?(?:会话|窗口|任务)/u
const bookHere = /这本(?:书|小说)|这部作品|当前作品|本书/u
const session = /会话|任务窗口|任务记录|创作任务|写作任务|写作助手|任务历史|对话记录|执行记录/u
const action = /(?:新建|创建|开启|启动|重启|继续执行|恢复执行|转交|交给|吩咐|发给|下达|追加|接着做|替我写|帮我写|请你写|提醒我|批准|同意执行|撤销|回滚到|删除会话)/u

function viewFor(text: string): TaskHistoryView | undefined {
  if (/待确认|需要我(?:确认|决定|答复|回答)|等我(?:确认|决定|答复|回答)|待审批|待授权|等待授权|待回复|没回答的|待处理的提问/u.test(text)) return 'pending'
  if (/待办|待做|还有什么没做|还有哪些没做|todo/iu.test(text)) return 'todos'
  if (/失败|报错|错误原因|为何中断|为什么.{0,6}(?:中断|停|没完成)|暂停原因/u.test(text)) return 'failures'
  if (/修改记录|改动记录|变更记录|修改前后|改[动了过]了?什么|改了哪些|修改了哪些|改动了哪些|修改了什么|修改历史|改动历史|变更历史|差异|diff/iu.test(text)) return 'changes'
  if (/工具(?:调用|结果|记录|列表|执行)|调用(?:过|了|的)?.{0,8}工具|用过.{0,5}工具|执行过程/u.test(text)) return 'tools'
  if (/附件|上传的?(?:文件|文档)|上传了哪些文件|发过.{0,5}文件/u.test(text)) return 'attachments'
  if (/用户(?:指令|消息|要求)|作者(?:指令|消息|要求)|我的?(?:原话|指令|要求)|我.{0,10}(?:说了什么|说过什么|提过什么|发过什么|发了什么|下过什么|下达|交代)|(?:发给|给)写作助手.{0,8}(?:要求|指令|消息)/u.test(text)) return 'instructions'
  if (/摘要|概括|总结|梳理|概述|主要内容|回顾/u.test(text)) return 'summary'
  if (/历史|原文|原话|对话记录|聊天记录|消息记录|任务记录|执行记录|所有消息|完整对话|所有对话|之前聊|之前说|每一轮|来往消息/u.test(text)) return 'messages'
}

// A quoted search phrase is data only when the surrounding sentence asks
// to locate it in task history. Do not interpret commands inside that phrase.
export function taskHistoryRequest(raw: string, novelId?: string, sessionId?: string, previous?: LibraryQuery): LibraryQuery | undefined {
  if (/\r|\n/u.test(raw)) return
  const { masked, quoted } = maskAuthorQuotations(raw)
  const text = masked.replace(/\s+/gu, '').replace(/[，,。？！?!~～]+$/u, '')
  if (!text && !previous?.taskHistory?.choices?.length || quoted.some(span => !span.closed || span.kind === 'code') || withoutWorkspace(text) ||
    /假设|假如|比如|举例|翻译|改写|润色|别查|别读|不许|不要|不用|禁止|别看|模拟|他人|别人的|其他人|只列.{0,8}(?:会话名|标题)|只看.{0,8}标题/u.test(text) || action.test(text)) return
  const titles = [...new Set(quoted.filter(s => s.kind === 'title').map(s => raw.slice(s.contentStart, s.contentEnd).trim()))]
  const names = quoted.filter(s => s.kind === 'quotation' && raw[s.start] === '「')
  const terms = quoted.filter(s => s.kind === 'quotation' && raw[s.start] !== '「')
  if (titles.length > 8 || titles.some(t => !t || t.length > 160) || names.length > 1 || terms.length > 1) return
  const title = names[0] && raw.slice(names[0].contentStart, names[0].contentEnd).trim()
  const keyword = terms[0] && raw.slice(terms[0].contentStart, terms[0].contentEnd).trim()
  const readFile = /(?:附件|文件|文档).{0,16}(?:正文|内容|原文|写了什么|写的什么|说了什么)|(?:阅读|读一下|读一读|读取|读下|读|总结|概括|提取|打开).{0,16}(?:附件|文档|文件)/u.test(text)
  if (names.length && (!title || title.length > 160) || terms.length && (!keyword || keyword.length > 160 ||
    !readFile && !/查找|检索|搜索|搜一?下|搜过|搜|找|提到|提过|出现|包含|含有|说过|关键词/u.test(text))) return
  const prior = previous?.taskHistory
  if (previous?.files && readFile && !title && !titles.length && !current.test(text)) {
    return { page: 1, title: previous.title, titles: previous.titles, novelId: previous.novelId, session: previous.session,
      titleIds: previous.titleIds, keyword, taskHistory: { view: 'attachments', attachmentText: true } }
  }
  if (prior?.choices?.length) {
    const ordinal = /^(?:选|是|就|我要看|看)?第?([1-9]\d?|[一二三四五六七八九])(?:个|本|部|条)(?:会话|作品|任务)?(?:的)?$/u.exec(text)?.[1]
    const index = ordinal ? Number(ordinal) || '一二三四五六七八九'.indexOf(ordinal) + 1 : 0
    const choice = prior.choices[index - 1]
    if (choice && !quoted.length) return { ...previous, page: 1, novelId: choice.novelId, session: choice.session,
      taskHistory: { view: prior.view, picked: true, attachmentText: prior.attachmentText } }
    if (!title && titles.length === 1 && /^(?:是|就|看|指|选|指的是|我说的是)?(?:里|中)?(?:那本|那部)?的?(?:会话|任务)?$/u.test(text)) {
      return { ...previous, page: 1, titles, titleIds: undefined, taskHistory: { view: prior.view, attachmentText: prior.attachmentText } }
    }
  }
  const item = /第([1-9]\d{0,7})(?:条|项|个附件|份附件)(?:消息|记录|原文|指令|的原文)?/u.exec(text)
  const page = Number(/第([1-9]\d{0,4})页/u.exec(text)?.[1] ?? 1)
  const active = current.test(text)
  const mentions = !!title || session.test(text) || active
  const follow = !!prior && !prior.choices?.length && !title && !titles.length && !active && !/所有|其他|别的|跨作品|全部作品/u.test(text)
    && (item || /^(?:那|再|然后|还有|看下|看看|给我看|查一下|它|这个会话|那(?:个|次)任务|刚才的?|之前的?)?(?:的)?(?:原文|原话|待办|附件|用户指令|待确认|失败原因|工具调用|修改记录|摘要|历史|完整对话)/u.test(text))
  if (!mentions && !follow) return
  if (/^(?:你|小墨)?(?:能|能不能|可以|会)(?:看见|看到|访问|读取).{0,35}吗$|(?:怎么|如何)(?:打开|查看|读取|查询)/u.test(text)) return
  const view = item && prior && follow ? prior.view : viewFor(text) ?? (keyword || item ? 'messages' : undefined)
  if (!view) return
  // Preserve the established filename listing when only the inventory is asked for.
  if (view === 'attachments' && !follow && !keyword && !readFile && !/所有|全部|历史|原文|详情|记录|文件大小|哪天|什么时候|第\d+页/u.test(text)) return
  const attachmentText = view === 'attachments' && (readFile || !!item && (prior?.attachmentText || /正文|原文|内容/u.test(text)))
  const history: TaskHistory = { view, ...(attachmentText && { attachmentText }), ...(item && { item: Number(item[1]) }) }
  if (follow && previous) return { ...previous, page, keyword: keyword ?? (view === prior.view ? previous.keyword : undefined),
    taskHistory: { ...history, ...(item && { pins: prior.pins }), ...(prior.picked && { picked: true }) } }
  const query: LibraryQuery = { page, taskHistory: history }
  if (titles.length) query.titles = titles
  if (keyword) query.keyword = keyword
  if (title) query.title = title
  else if (active) {
    if (!sessionId || titles.length) return { page: 1, missing: 'session' }
    query.session = sessionId
    query.novelId = novelId
  }
  if (!titles.length && bookHere.test(text)) {
    if (!novelId) return { page: 1, missing: 'book' }
    query.novelId = novelId
  }
  if (!title && !active && !titles.length && !query.novelId && !/跨作品|全部|所有|各个|我的|我在|我之前|我给|我发|最近|哪些|哪个|哪次|创作区|写作助手|查找|检索|搜索/u.test(text) && !keyword) {
    return { page: 1, missing: 'session' }
  }
  return query
}
