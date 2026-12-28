import type { Prisma } from '@prisma/client'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { readPersonalizationRules } from '../agent/personalization.js'
import { archiveRequest, readArchive } from './archive-tools.js'
import { progressRequest, readProgress } from './progress-tools.js'
import { withoutWorkspace } from './reading.js'

export type StudioOverviewBinding = { novelId: string; sessionId?: string; updatedAt?: number; bookKey?: string }
export type StudioOverviewLink = { novelId: string; title: string; sessionId?: string; chapterId?: string }
export type ProgressPeriod = '今天' | '昨天' | '本周' | '上周' | '本月' | '上月' | '近7天' | '近30天'
export type StudioOverviewRequest = {
  area: 'archive' | 'progress'
  view: 'all' | 'books' | 'sessions' | 'words' | 'chapters' | 'recent' | 'stale' | 'unfinished' | 'missing'
  page: number
  book?: string
  title?: string
  novelId?: string
  binding?: StudioOverviewBinding
  restore?: boolean
  period?: ProgressPeriod
  days?: number
  issue?: string
}
export type StudioOverviewState = StudioOverviewRequest & { bindings?: StudioOverviewBinding[]; choose?: boolean }
export type StudioOverviewResult = {
  text: string
  state?: StudioOverviewState
  links?: StudioOverviewLink[]
  changed?: 'book' | 'session'
}

function follow(text: string, previous: StudioOverviewState) {
  const { bindings, choose, ...request } = previous
  const page = /^(?:请|看|看看|再看)?(下一页|再来一页|上一页|前一页|还有呢|还有吗|第([1-9]\d{0,4})页)$/u.exec(text)
  if (page) {
    const offset = /^(?:上|前)/u.test(page[1]) ? -1 : 1
    return { ...request, restore: false, page: Math.min(99999, Math.max(1, Number(page[2]) || previous.page + offset)) }
  }
  const select = /^(?:请|帮我|就|是|我要|就要|选|看|把|将|恢复|选中|取消归档|归档){0,4}第?([1-9一二三四五六七八九])(?:个|条|本|部|项)(?:归档|作品|任务|会话|书)?(?:恢复|恢复出来|取消归档)?(?:吧|的)?$/u.exec(text)
  if (!select || !bindings?.length) return
  const index = Number(select[1]) || '一二三四五六七八九'.indexOf(select[1]) + 1
  const selected = bindings[index - 1]
  if (!selected) return { ...request, restore: false, issue: '这一页没有这个序号，请按本页序号选择。' }
  if (previous.area === 'archive') return { ...request, binding: selected, page: 1,
    view: selected.sessionId ? 'sessions' as const : 'books' as const,
    restore: !!(choose && previous.restore) || /恢复|取消归档/u.test(text) }
  if (choose && !/恢复|取消归档/u.test(text)) return { ...request, page: 1, novelId: selected.novelId }
}

export function studioOverviewRequest(text: string, novelId?: string, previous?: StudioOverviewState,
  reference?: StudioOverviewBinding): StudioOverviewRequest | undefined {
  if (!text || text.length > 320 || /[\r\n]/u.test(text) || withoutWorkspace(text)) return
  const { masked, quoted } = maskAuthorQuotations(text)
  const direct = masked.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '').replace(/[。!?~，,]+$/u, '')
  if (quoted.some(q => !q.closed || q.kind === 'code') ||
    /(?:假设|假如|如果|例如|举例|比如|翻译|改写|模拟|角色扮演|台词|他说|她说|别人|其他人|他人|不许|禁止|不要|别查|别看|不用|请勿|无需|不需要|不想|提醒我|通知我|交给|接着写|帮我写|帮我改|帮我补|自动恢复|定期|重试|重新执行|重跑|继续执行|继续任务|撤回|删除|回滚|恢复上架|发布作品)/u.test(direct)) return
  const namedBook = quoted.length === 1 && /归档/u.test(direct) && /作品|小说|书籍/u.test(direct) && !/任务|会话|窗口/u.test(direct)
  const titles = quoted.filter(q => q.kind === 'title' || namedBook), names = quoted.filter(q => q.kind === 'quotation' && !namedBook)
  if (names.some(q => text[q.start] !== '「' && !(/归档/u.test(direct) && /任务|会话|窗口/u.test(direct)))) return
  if (titles.length > 1 || names.length > 1) return
  const book = titles.length ? text.slice(titles[0].contentStart, titles[0].contentEnd).trim() : undefined
  const title = names.length ? text.slice(names[0].contentStart, names[0].contentEnd).trim() : undefined
  if (titles.length && (!book || book.length > 128) || names.length && (!title || title.length > 160)) return
  if (previous && !quoted.length) {
    const followUp = follow(direct, previous)
    if (followUp) return followUp
  }
  const archive = archiveRequest(direct, book, title, novelId, previous, reference)
  if (archive) return archive
  if (title || /归档|恢复|取消/u.test(direct)) return
  return progressRequest(direct, book, novelId, previous)
}

export async function studioOverview(db: Prisma.TransactionClient, owner: string, request: StudioOverviewRequest,
  now = Date.now()): Promise<StudioOverviewResult> {
  if (!owner || !Number.isSafeInteger(request.page) || request.page < 1 || request.page > 99999) {
    return { text: '请重新选择需要查看的记录。' }
  }
  if (request.issue) return { text: request.issue }
  const tools = new Set(['account_novels'])
  if (['unfinished', 'sessions', 'all'].includes(request.view)) tools.add('task_context_list')
  if (request.area === 'progress' && request.view !== 'unfinished') tools.add('chapter_list_summaries')
  if (request.view === 'missing') tools.add('plan_read')
  const rules = await readPersonalizationRules(owner, db, 'share')
  if (rules.some(rule => tools.has(rule.toolName) && rule.permission !== 'allow')) {
    return { text: '你的权限设置限制了这项操作，请在创作区本人查看或处理。' }
  }
  return request.area === 'archive' ? readArchive(db, owner, request) : readProgress(db, owner, request, now)
}
