import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { activeChapterScope } from '../data/internal.js'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { analyzeDeterministicQuality } from '../agent/quality-signals.js'
import { qualityReportCheckedCurrentContent } from '../agent/quality-report-contract.js'
import { qualityReportHasDroppedFindings } from '../agent/quality-evidence.js'
import { readWritingContinuityReference } from '../agent/writing-continuity-reference.js'
import { visible } from './catalog-access.js'

type Db = Prisma.TransactionClient
const fields = { id: true, orderIndex: true, revision: true, title: true, updatedAt: true, content: true } as const
type Chapter = Prisma.ChapterGetPayload<{ select: typeof fields }>
const stamp = (item: Pick<Chapter, 'id' | 'updatedAt'>) => ({ chapterId: item.id, savedAt: item.updatedAt.getTime() })
const part = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '')
const ending = (text: string) => text.slice(-460).replace(/^[\uDC00-\uDFFF]/u, '')

export async function reviewChapter(tx: Db, userId: string, novelId: string, orderIndex: number, page: number, analyze: boolean) {
  const chapter = await tx.chapter.findFirst({ where: { ...activeChapterScope(novelId), authorId: userId, orderIndex }, select: fields })
  if (!chapter) return
  const report = await tx.chapterQualityReport.findFirst({
    where: { userId, novelId, chapterId: chapter.id, chapterRevision: chapter.revision,
      OR: [{ runId: null }, { run: { ...MAIN_RUN_FILTER, userId, novelId, status: 'completed', session: { ...visible(userId), novelId } } }] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { status: true, chapterRevision: true, deterministicMetrics: true,
      findings: { where: { userId, novelId }, orderBy: [{ startOffset: 'asc' }, { id: 'asc' }],
        select: { signal: true, severity: true, disposition: true, authorFeedback: true, evidenceExcerpt: true, evidenceHash: true,
          startOffset: true, endOffset: true, explanation: true, suggestion: true } } },
  })
  const checked = report && qualityReportCheckedCurrentContent(report, chapter.revision, chapter.content) &&
    !qualityReportHasDroppedFindings(report.deterministicMetrics) &&
    report.findings.every(f => f.startOffset >= 0 && f.endOffset > f.startOffset && f.endOffset <= chapter.content.length &&
      f.evidenceExcerpt === chapter.content.slice(f.startOffset, f.endOffset) &&
      createHash('sha256').update(f.evidenceExcerpt).digest('hex') === f.evidenceHash)
  const independent = checked && report ? report : null
  const rules = analyze && chapter.content.trim() ? analyzeDeterministicQuality(chapter.content) : undefined
  const findings = [...(independent?.findings ?? []).map(item => ({
    source: 'report', signal: item.signal, severity: item.severity, start: item.startOffset, end: item.endOffset,
    evidence: part(item.evidenceExcerpt, 140), explanation: part(item.explanation, 220), suggestion: part(item.suggestion, 220),
    disposition: item.disposition, authorFeedback: item.authorFeedback,
  })), ...(rules?.findings ?? []).map(item => ({
    source: 'local', signal: item.signal, severity: item.severity, start: item.start, end: item.end,
    evidence: part(item.evidence, 140), explanation: part(item.explanation, 220), suggestion: part(item.suggestion, 220),
  }))]
  const start = (page - 1) * 3
  return { refs: [stamp(chapter)], data: { orderIndex, title: chapter.title, revision: chapter.revision,
    currentReport: independent?.status ?? null, localMetrics: rules?.metrics,
    findings: findings.slice(start, start + 3), ...(start + 3 < findings.length && { nextPage: page + 1 }),
    guidance: '仅已有报告核对本章同版证据，未重新独立审稿。局部统计只提示核对方向，请用 prose_read 亲自读稿再评阅。未修改正文。' } }
}

export async function prepareChapter(tx: Db, userId: string, novelId: string, orderIndex: number, page: number) {
  const scope = { ...activeChapterScope(novelId), authorId: userId }
  const rows = await tx.chapter.findMany({ where: { ...scope, orderIndex: { in: [orderIndex - 1, orderIndex, orderIndex + 1] } },
    select: fields, orderBy: { orderIndex: 'asc' } })
  const previous = rows.find(c => c.orderIndex === orderIndex - 1)
  const current = rows.find(c => c.orderIndex === orderIndex)
  const next = rows.find(c => c.orderIndex === orderIndex + 1)
  if (!current && (orderIndex > 1 && !previous || next)) return
  const reference = await readWritingContinuityReference(tx, { userId, novelId }, orderIndex, previous ?? null)
  const facts = reference?.facts ?? []
  const start = (page - 1) * 5
  const selected = facts.slice(start, start + 5)
  const ids = [...new Set(selected.flatMap(f => f.sources.map(s => s.chapterId)))]
  const sources = ids.length ? await tx.chapter.findMany({ where: { ...scope, id: { in: ids } },
    select: { id: true, orderIndex: true, revision: true, updatedAt: true } }) : []
  const source = new Map(sources.map(c => [c.id, c]))
  if (selected.some(f => f.sources.some(s => source.get(s.chapterId)?.revision !== s.revision))) return
  return { refs: [...rows, ...sources].map(stamp), data: {
    orderIndex, previous: previous && { title: previous.title, ending: ending(previous.content) },
    current: current ? { title: current.title, opening: part(current.content, 340), ending: ending(current.content) } : null,
    next: next && { title: next.title, opening: part(next.content, 260) },
    carriedFacts: selected.map(f => ({ field: f.field, claim: part(f.claim, 180), preserved: f.preserved,
      sourceOrders: [...new Set(f.sources.map(s => source.get(s.chapterId)?.orderIndex))] })),
    ...(start + 5 < facts.length && { nextPage: page + 1 }),
    guidance: '按前章结尾准备场景，核对行动、知情、伤势、持有物、时空和后文。保留继承项仍需查证，无证据时不推断。按需用 prose_read 核对原文和提纲。未提交章节或进行独立审稿。' } }
}
