import { z } from 'zod'
import { DataAccessError, prisma } from '../prisma.js'
import {
  assertNovelImportHuman, commitDirectImport,
  editNovelImportStructure, getNovelImportPreview, getNovelImportStatus, novelImportCapabilities,
  reviewNovelImportSources, type NovelImportHuman,
} from '../novel-import-service.js'
import { applyDirectoryDecision } from './automatic-structure.js'
import { recognizeDirectory } from './suggestions.js'
import { importSourceContains } from './pipeline.js'
import type { NovelImportEvidencePreview } from '../../../shared/contracts/novel-import-preview.js'

export const directImportSchema = z.object({
  targetHash: z.string().regex(/^[0-9a-f]{64}$/),
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  manifestHash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()

// Only resolve the conversion check for pages whose extracted text survived
// parsing. Missing content, unreadable scans and unsupported objects stay blocked.
export function verifiedTextSources(preview: NovelImportEvidencePreview) {
  const report = preview.report
  if (!report || report.items.some(item => item.status === 'failed')) return []
  const supported = new Set(['DOC_CONVERSION_REQUIRES_DOCX_PARSER', 'IMPORT_DOC_FIDELITY_REVIEW', 'IMPORT_DOC_CONVERSION_REVIEW', 'DOC_FIDELITY_REVIEW_REQUIRED',
    'IMPORT_NATIVE_PAGE_BOUNDARIES_REVIEW', 'IMPORT_PDF_COMPLETENESS_UNVERIFIED'])
  const issues = report.issues.filter(i => i.blocking && !['IMPORT_NATIVE_COVERAGE', 'IMPORT_NATIVE_INCOMPLETE_CONTENT', 'IMPORT_PDF_COVERAGE'].includes(i.code))
  if (issues.some(i => !supported.has(i.code) || i.resolution !== 'review' || !i.itemIds.length)) return []
  const sources = [...preview.volumes.flatMap(v => v.chapters), ...(preview.plans ?? []), ...(preview.memories ?? [])]
    .filter(c => c.content.trim() && !c.content.includes('\uFFFD')).map(c => c.source?.memberPath)
  const items = new Map(report.items.map(item => [item.id, item]))
  const ids = new Set(issues.flatMap(i => i.itemIds))
  for (const id of ids) {
    const item = items.get(id)
    if (!item || !sources.some(path => path && importSourceContains(item.source, path))) return []
  }
  return Array.from(ids, itemId => ({ itemId, action: 'review' as const, reason: '系统核验：转换后的文字已按来源保留。' }))
}

/** A single author-initiated operation, scoped to the original upload and work.
 * A preview/history GET or a model tool call cannot invoke this route. */
export async function directNovelImport(human: NovelImportHuman, jobId: string, input: z.infer<typeof directImportSchema>) {
  assertNovelImportHuman(human)
  if (!novelImportCapabilities().enabled) throw new DataAccessError(503, 'IMPORT_DISABLED', '导入暂不可用。')
  const job = await prisma.novelImportJob.findFirstOrThrow({ where: { id: jobId, userId: human.userId, novelId: human.novelId } })
  if (job.status === 'succeeded') return (await getNovelImportStatus(human, jobId)).receipt
  if (job.targetHash !== input.targetHash || job.manifestHash !== input.manifestHash || job.expiresAt <= new Date()
    || !['ready', 'needs_review'].includes(job.status)) throw new DataAccessError(409, 'IMPORT_PREVIEW_CHANGED', '导入内容已变化。')
  let preview = await getNovelImportPreview(human, jobId)
  if (preview.sourceHash !== input.sourceHash || preview.manifestHash !== input.manifestHash || preview.partialImport) {
    throw new DataAccessError(409, 'IMPORT_SOURCE_CHANGED', '原文件已变化或不完整。')
  }
  if (preview.warnings.some(w => w.blocking && w.code === 'IMPORT_PDF_IMAGE_REVIEW'))
    throw new DataAccessError(409, 'IMPORT_PDF_IMAGE_REVIEW', 'PDF 中的图片可能含有正文，请先转成可复制文字的文档再导入。')
  const { candidates, ids } = await recognizeDirectory(human, jobId, preview)
  const edit = applyDirectoryDecision(preview, candidates, ids)
  if (edit) {
    const updated = await editNovelImportStructure(human, jobId, edit)
    preview = await getNovelImportPreview(human, jobId)
    if (preview.manifestHash !== updated.manifestHash) throw new DataAccessError(409, 'IMPORT_PREVIEW_CHANGED', '导入内容已变化。')
  }
  const decisions = verifiedTextSources(preview)
  const final = decisions.length ? await reviewNovelImportSources(human, jobId, {
    expectedManifestRevision: preview.manifestRevision, manifestHash: preview.manifestHash,
    reportHash: preview.reportHash, decisions,
  }) : preview
  return commitDirectImport(human, jobId, { ...input, manifestHash: final.manifestHash, manifestRevision: final.manifestRevision })
}
