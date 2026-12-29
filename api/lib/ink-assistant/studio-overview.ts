import type { Prisma } from '@prisma/client'
import { readPersonalizationRules } from '../agent/personalization.js'
import { readArchive } from './archive-tools.js'
import { readProgress } from './progress-tools.js'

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
  unique?: boolean
  period?: ProgressPeriod
  days?: number
  issue?: string
}
export type StudioOverviewState = StudioOverviewRequest & { bindings?: StudioOverviewBinding[]; choose?: boolean }
export type StudioOverviewResult = {
  text: string
  state?: StudioOverviewState
  links?: StudioOverviewLink[]
  archiveLabel?: string
  changed?: 'book' | 'session'
}

export function overviewReadTools(request: StudioOverviewRequest) {
  const tools = new Set(['account_novels'])
  if (['unfinished', 'sessions', 'all'].includes(request.view)) tools.add('task_context_list')
  if (request.area === 'progress' && request.view !== 'unfinished') tools.add('chapter_list_summaries')
  if (request.view === 'missing') tools.add('plan_read')
  return tools
}

export async function studioOverview(db: Prisma.TransactionClient, owner: string, request: StudioOverviewRequest,
  now = Date.now()): Promise<StudioOverviewResult> {
  if (!owner || !Number.isSafeInteger(request.page) || request.page < 1 || request.page > 99999) {
    return { text: '请重新选择需要查看的记录。' }
  }
  if (request.issue) return { text: request.issue }
  const archiveView = ['all', 'books', 'sessions'].includes(request.view)
  if (archiveView !== (request.area === 'archive') || request.area !== 'archive' && request.restore) {
    return { text: '请选择对应的归档或进度分类。' }
  }
  const tools = overviewReadTools(request)
  const rules = await readPersonalizationRules(owner, db, 'share')
  if (rules.some(rule => tools.has(rule.toolName) && rule.permission !== 'allow')) {
    return { text: '你的权限设置限制了这项操作，请在创作区本人查看或处理。' }
  }
  return request.area === 'archive' ? readArchive(db, owner, request) : readProgress(db, owner, request, now)
}
