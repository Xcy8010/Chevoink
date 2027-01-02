import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { getMissingNovelPublishFields } from '../../../shared/contracts/novel-publish.js'
import { activeChapterScope, ensureNovelOwner } from '../data/internal.js'
import { changeAudience, chapterAudience, edition, invalidatePublication, publishInTransaction } from '../data/publication.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { requireNovelPublishMetadata } from '../novel-publish.js'
import { digest } from './catalog-access.js'
import { conflict, type Selection, type WorkbenchWindow } from './workbench-input.js'

type Db = Prisma.TransactionClient
type Publication = Extract<Selection, { action: 'publication' | 'publication_cancel' }>
const labels = { public: '公开', followers: '关注可见', private: '仅自己' }
const scope = z.enum(['public', 'followers', 'private'])
export const scheduleDetails = z.object({
  book: z.string(), order: z.number(), visibility: scope.optional(), bookVisibility: scope,
  previousAudience: scope, chapterVisibility: scope, revision: z.number().optional(), sessionId: z.string().optional(),
  expiresAt: z.string().optional(), intervalMinutes: z.number().optional(), approval: z.string(),
})
const pending = ['queued', 'reviewing', 'paused']
const displayTime = (date: Date) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium' }).format(date)
export function scheduleDates(now: number, count: number, startsAt?: string, interval?: number, expiresAt?: string) {
  if (!startsAt && (interval || expiresAt)) conflict()
  if (!startsAt) return []
  const start = Date.parse(startsAt)
  const dates = Array.from({ length: count }, (_, index) => new Date(start + index * (interval ?? 0) * 60000))
  if (start <= now || !dates.every(d => Number.isFinite(+d)) || (expiresAt && +dates[count-1] >= Date.parse(expiresAt))) conflict()
  return dates
}

export async function publicationView(tx: Db, owner: string, novelId: string, page: number) {
  const book = await ensureNovelOwner(owner, novelId, tx)
  const chapters = await tx.chapter.findMany({ where: activeChapterScope(novelId), orderBy: { orderIndex: 'asc' },
    select: { title: true, orderIndex: true, status: true, visibility: true, publicationScope: true, revision: true, publishedRevision: true },
    skip: (page-1)*12, take: 12 })
  const plans = await tx.publicationJob.findMany({ where: { novelId, owner }, skip: (page-1)*10, take: 10,
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] })
  return { visibility: book.visibility, status: book.status,
    missing: getMissingNovelPublishFields({ ...book, tags: book.tagNames }), chapters, page,
    plans: plans.map(({ planId, state, details, generation, dueAt, receipt }) => {
      const { order, revision, visibility, bookVisibility, intervalMinutes, expiresAt } = scheduleDetails.parse(details)
      return { planId, state, generation, dueAt, order, revision, visibility, bookVisibility, intervalMinutes, expiresAt, receipt }
    }) }
}

export async function preparePublication(tx: Db, owner: string, target: WorkbenchWindow, c: Publication) {
  const { novelId, sessionId } = target
  const book = await ensureNovelOwner(owner, novelId, tx)
  const previous = c.action === 'publication_cancel' ? c.planId : c.replacePlanId
  const rows = previous ? await tx.publicationJob.findMany({ where: { owner, novelId, planId: previous, state: { in: pending } },
    orderBy: { id: 'asc' } }) : []
  const replace = rows.filter(row => c.action !== 'publication_cancel' || !c.chapterOrders ||
    c.chapterOrders.includes(scheduleDetails.parse(row.details).order))
  if (previous && !replace.length) conflict()
  const cancel = async () => {
    if (!replace.length) return
    const result = await tx.publicationJob.updateMany({ where: { owner, novelId, state: { in: pending },
      OR: replace.map(({ id, generation }) => ({ id, generation })) }, data: { state: 'cancelled', generation: { increment: 1 } } })
    if (result.count !== replace.length) conflict()
  }
  const orders = replace.map(r => scheduleDetails.parse(r.details).order).join('、')
  if (c.action === 'publication_cancel') return { detail: '取消第' + orders + '章的待发布安排，已发布内容保持不变。',
    baseline: replace, save: async () => { await cancel(); return { data: { cancelled: replace.length } } } }
  if (c.visibilityOnly) {
    if (previous || c.startsAt || c.intervalMinutes || c.expiresAt || (!c.bookVisibility && !c.chapters.length)) conflict()
    const selected = await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner,
      status: 'published', orderIndex: { in: c.chapters.map(ch => ch.order) } },
      select: { id: true, orderIndex: true, publishedTitle: true, revision: true, visibility: true } })
    const audience = c.bookVisibility ?? book.visibility
    if (selected.length !== c.chapters.length || !['published', 'completed'].includes(book.status)) conflict()
    if (audience !== 'private') await assertGovernanceAllowed(owner, 'novel_publish', tx)
    const changes = c.chapters.map(ch => {
      const row = selected.find(r => r.orderIndex === ch.order)
      if (!row || !ch.visibility || ch.revision || (audience === 'private' && ch.visibility !== 'private')) conflict()
      return { ...row, next: ch.visibility }
    })
    const detail = '仅调整可见范围，保留已发布稿。整书' + labels[audience] +
      (audience !== book.visibility ? '，取消原排期' : '，所选章节取消原排期') +
      (audience === 'private' ? '，关闭全部试读' : '') + '。' +
      changes.map(ch => '第' + ch.orderIndex + '章《' + (ch.publishedTitle ?? '') + '》' + labels[ch.next]).join('；')
    return { detail, baseline: [book.visibility, book.status, changes], save: async () => {
      if (audience !== book.visibility) {
        await changeAudience(tx, novelId, audience)
        await tx.novel.update({ where: { id: novelId, authorId: owner }, data: { visibility: audience } })
      }
      for (const ch of changes) {
        await invalidatePublication(tx, novelId, ch.id)
        const saved = await tx.chapter.updateMany({ where: { id: ch.id, novelId, authorId: owner, revision: ch.revision },
          data: { visibility: ch.next, publicationScope: ch.next } })
        if (saved.count !== 1) conflict()
      }
      return { data: { adjustedVisibility: true, bookVisibility: audience, chapters: changes.length } }
    } }
  }
  if (!c.chapters.length) conflict()
  requireNovelPublishMetadata(book)
  await assertGovernanceAllowed(owner, 'novel_publish', tx)
  const audience = c.bookVisibility ?? book.visibility
  const dates = scheduleDates(Date.now(), c.chapters.length, c.startsAt, c.intervalMinutes, c.expiresAt)
  const selected = await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner,
    orderIndex: { in: c.chapters.map(ch => ch.order) } } })
  if (selected.length !== c.chapters.length || book.status === 'archived') conflict()
  const chapters = await Promise.all(c.chapters.map(async choice => {
    const ch = selected.find(row => row.orderIndex === choice.order)
    if (!ch || (audience === 'private' && choice.visibility && choice.visibility !== 'private')) conflict()
    const draft = await edition(tx, owner, novelId, ch, choice.revision)
    if (!draft.content.trim()) conflict()
    const effective = chapterAudience(ch, audience, choice.visibility)
    const actual = audience === 'followers' && effective.visibility === 'public' && effective.publicationScope !== 'public'
      ? 'followers' : effective.visibility
    return { choice, actual, id: ch.id, title: draft.title, draft: digest(draft), currentRevision: ch.revision, chapterVisibility: ch.visibility }
  }))
  if (await tx.publicationJob.count({ where: { owner, novelId, chapterId: { in: chapters.map(ch => ch.id) },
    state: { in: pending }, ...(previous && { planId: { not: previous } }) } })) conflict()
  const baseline = [book.title, book.visibility, book.status, book.coverAssetId, book.summary, book.tagNames, chapters, replace]
  const detail = (previous ? '替换第' + orders + '章原安排。' : '') +
    (c.intervalMinutes ? '持续发布，每隔' + c.intervalMinutes + '分钟一章，仅限以下章节。' : '本次发布。') +
    '整书' + labels[audience] + (audience === 'private' ? '，整书转为私密会关闭所有例外' : '') +
    (dates.length ? '，按北京时间，到期由小墨使用聊天额度检查后发布' : '，确认后立即发布') +
    (c.expiresAt ? '，授权至' + displayTime(new Date(c.expiresAt)) : '') + '。' +
    chapters.map(({ choice: ch, title, actual }, i) => '第' + ch.order + '章《' + title + '》' +
      (ch.revision ? '版本' + ch.revision : '最新保存稿') + '，' + labels[actual] +
      (dates[i] ? '，' + displayTime(dates[i]) : '')).join('；')
  return { detail, baseline, save: async () => {
    await cancel()
    if (!dates.length) {
      await publishInTransaction(tx, owner, novelId, chapters.map(({ id, choice }) =>
        ({ id, revision: choice.revision, visibility: choice.visibility })), audience)
      return { data: { published: chapters.length }, chapterId: chapters[0].id }
    }
    const planId = randomUUID()
    const approval = digest([owner, novelId, c, baseline])
    await tx.publicationJob.createMany({ data: chapters.map(({ choice, id, chapterVisibility }, i) => ({
      id: randomUUID(), owner, novelId, planId, chapterId: id, state: 'queued', dueAt: dates[i],
      details: { ...choice, book: book.title, sessionId, chapterVisibility, bookVisibility: audience, previousAudience: book.visibility,
        intervalMinutes: c.intervalMinutes, expiresAt: c.expiresAt, approval },
    })) })
    return { data: { scheduled: chapters.length, planId } }
  } }
}
