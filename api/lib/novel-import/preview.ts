import type { z } from 'zod'
import { NOVEL_IMPORT_LIMITS, type NovelImportPreview } from '../../../shared/contracts/novel-import.js'
import type { NovelImportContentExclusion, NovelImportDocumentReport, NovelImportEvidencePreview, NovelImportReportDto, NovelImportReportItem, novelImportReviewSchema, novelImportStructureSchema, novelImportSelectionSchema } from '../../../shared/contracts/novel-import-preview.js'
import { DataAccessError } from '../prisma.js'
import { importBytesHash } from '../novel-import-storage.js'
import { plainChapterTitle } from '../../../shared/structure/chapter-title.js'
import { normalizeNovelImportTitles } from './placement.js'

const reject = (code: string, message: string): never => { throw new DataAccessError(409, code, message) }
/** 计划/创作记忆段落也算有效导入内容：仅导入设定或计划时不应被“至少一章正文”闸拒绝。 */
export const routedContentCount = (preview: { plans?: unknown[]; memories?: unknown[] }) => (preview.plans?.length ?? 0) + (preview.memories?.length ?? 0)
export const hasImportMetadataSelection = (preview: Pick<NovelImportPreview, 'metadataSelection'>) => Object.values(preview.metadataSelection).some(value => value !== undefined)
export const hasImportContent = (preview: NovelImportPreview) => preview.volumes.some(v => v.chapters.some(c => c.content.trim()))
  || [...(preview.plans ?? []), ...(preview.memories ?? [])].some(item => item.content.trim()) || hasImportMetadataSelection(preview)
export const reportHash = (report: NovelImportDocumentReport) => importBytesHash(JSON.stringify(report))
export const canonicalPreviewHash = (value: unknown) => importBytesHash(JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item))
// Keep old persisted reviews readable; new source-bearing routes bind every destination.
export const previewContentHash = (preview: NovelImportPreview) => canonicalPreviewHash(
  [...(preview.plans ?? []), ...(preview.memories ?? [])].some(item => item.source)
    ? { volumes: preview.volumes, plans: preview.plans ?? [], memories: preview.memories ?? [] }
    : preview.volumes)
export const chapterSource = (source: NovelImportPreview['volumes'][number]['chapters'][number]['source']) => (source.memberPath ?? source.filename ?? '').replace(/#char=\d+-\d+$/, '')
const withinSource = (child: string, parent: string) => child === parent || child.startsWith(`${parent}#`) || child.startsWith(`${parent}&`) || child.startsWith(`${parent}!/`)
const COVERAGE_SUMMARIES = new Set(['IMPORT_PDF_COVERAGE', 'IMPORT_NATIVE_COVERAGE', 'IMPORT_NATIVE_INCOMPLETE_CONTENT'])

function evidence(preview: NovelImportEvidencePreview) {
  if (!preview.report || !preview.reportHash || preview.reportHash !== reportHash(preview.report) || preview.report.sourceHash !== preview.sourceHash || preview.report.parserVersion !== preview.parserVersion) reject('IMPORT_REPORT_UNAVAILABLE', '来源报告缺失或校验失败，请重新解析。')
  const report = preview.report!
  const items = new Map(report.items.map(item => [item.id, item]))
  if (items.size !== report.items.length || new Set(report.issues.map(issue => issue.id)).size !== report.issues.length || report.issues.some(issue => issue.itemIds.some(id => !items.has(id)))) reject('IMPORT_REPORT_INVALID', '来源报告的项目引用无效。')
  for (const item of report.items) {
    const visited = new Set([item.id]); let parentId = item.parentId
    while (parentId) {
      if (visited.has(parentId) || !items.has(parentId)) reject('IMPORT_REPORT_INVALID', '来源报告的层级引用无效。')
      visited.add(parentId); parentId = items.get(parentId)!.parentId
    }
  }
  return { report, items }
}
function itemCovered(item: NovelImportReportItem, selected: NovelImportReportItem, items: Map<string, NovelImportReportItem>): boolean {
  if (item.id === selected.id) return true
  let parent = item.parentId
  while (parent) { if (parent === selected.id) return true; parent = items.get(parent)?.parentId }
  return ['file', 'page'].includes(selected.kind) && withinSource(item.source, selected.source)
}
function resolutionState(preview: NovelImportEvidencePreview, boundContentHash?: string) {
  const { report, items } = evidence(preview)
  const contentHash = boundContentHash ?? previewContentHash(preview)
  const decisions = preview.decisions ?? []
  const excludes = decisions.filter(d => d.action === 'exclude' && d.sourceHash === preview.sourceHash && d.reportHash === preview.reportHash && items.get(d.itemId)?.excludable).map(d => items.get(d.itemId)!)
  const excluded = (item: NovelImportReportItem) => excludes.some(selected => itemCovered(item, selected, items))
  const reviewed = (id: string) => decisions.some(d => d.action === 'review' && d.itemId === id && d.sourceHash === preview.sourceHash && d.reportHash === preview.reportHash && d.contentHash === contentHash)
  const issues = report.issues.map(issue => ({ ...issue, resolved: !issue.blocking || (issue.itemIds.length > 0 && issue.resolution !== 'none' && issue.itemIds.every(id => {
    const item = items.get(id)!
    return excluded(item) || (issue.resolution === 'review' && item.status !== 'failed' && reviewed(id))
  })) }))
  // Known aggregate coverage summaries are derived from EACH physical item.
  // Excluding a failed page must not also require excluding healthy pages.
  // Unknown summary/error codes never receive this derived resolution.
  for (const issue of issues) if (issue.blocking && COVERAGE_SUMMARIES.has(issue.code)) {
    issue.resolved = issue.itemIds.length > 0 && issue.itemIds.every(id => {
      const item = items.get(id)!
      if (excluded(item)) return true
      if (item.status === 'failed' || (item.status === 'needs_review' && !reviewed(id))) return false
      return issues.filter(other => other.blocking && !COVERAGE_SUMMARIES.has(other.code) && other.itemIds.includes(id)).every(other => other.resolved)
    })
  }
  return { report, items, excluded, reviewed, issues }
}

export function assertPreviewCoverSelection(preview: NovelImportEvidencePreview): void {
  const selected = preview.metadataSelection.coverArtifactId
  if (!selected) return
  const image = preview.artifacts?.find(artifact => artifact.id === selected && artifact.coverCandidate)
  const state = resolutionState(preview)
  const sourceItems = state.report.items.filter(item => item.artifactId === selected || (image && item.source === image.source))
  if (!image || !sourceItems.length || sourceItems.some(item => state.excluded(item))) reject('IMPORT_COVER_INVALID', '封面必须是当前预览中未排除的图片候选，请先取消封面选择再排除来源。')
}

/** Authoritative confirmation/commit gate. Warning DTOs are never the evidence. */
export function assertNovelImportPreviewComplete(input: NovelImportPreview, options: { verifiedImageStorage?: boolean } = {}): void {
  const preview: NovelImportEvidencePreview = input
  assertPreviewCoverSelection(preview)
  const state = resolutionState(preview)
  if (state.issues.some(issue => !issue.resolved)) reject('IMPORT_INCOMPLETE_CONTENT', '来源报告还有未解决项目，请复核或明确排除。')
  for (const item of state.report.items) {
    if (state.excluded(item)) continue
    if (item.status === 'failed' || (item.status === 'needs_review' && !state.reviewed(item.id) && !state.issues.some(issue => issue.resolved && issue.itemIds.includes(item.id)))) reject('IMPORT_INCOMPLETE_CONTENT', '来源仍有未处理或待核验内容。')
  }
  // Pipeline 2 previews created before the storage-completeness fix removed the
  // storage issue but retained complete=false. Only verified, fully native image
  // reports qualify; unknown coverage, OCR and missing sources remain blocked.
  const storedImageCompleteness = options.verifiedImageStorage === true && state.report.parserVersion.endsWith('+document-pipeline-2')
    && !!preview.artifacts?.length && !state.report.issues.some(issue => issue.blocking)
    && state.report.items.every(item => item.status === 'native' || item.status === 'excluded')
    && preview.artifacts.every(image => state.report.items.some(item => item.artifactId === image.id && item.source === image.source))
  if (!state.report.complete && !state.report.issues.some(issue => issue.blocking) && !storedImageCompleteness) reject('IMPORT_INCOMPLETE_CONTENT', '来源覆盖报告不完整，请重新解析。')
  if (!hasImportContent(preview)) reject('IMPORT_NO_BODY', '请至少选择一项非空章节、计划、记忆或作品信息。')
  if (preview.volumes.some(v => v.chapters.some(c => c.content.length > NOVEL_IMPORT_LIMITS.chapterCharacters))) reject('IMPORT_CHAPTER_TOO_LONG', '单章超过10万字符，请拆分。')
}

export function refreshPreviewWarnings(preview: NovelImportEvidencePreview): NovelImportEvidencePreview {
  assertPreviewCoverSelection(preview)
  const issues = resolutionState(preview).issues
  const warnings = issues.map(({ code, message, blocking, resolved }) => ({ code, message, blocking: blocking && !resolved }))
  if (preview.volumes.some(volume => volume.chapters.some(chapter => !plainChapterTitle(chapter.title)))) warnings.push({ code: 'IMPORT_TITLE_INVALID', message: '章节标题不能为空，请在目录中补全标题；正文和来源保持完整。', blocking: true })
  // Keep informational service notices, but never trust caller-provided blocking flags.
  warnings.push(...preview.warnings.filter(w => w.code === 'IMPORT_EMPTY_VOLUMES_RETAINED').map(w => ({ code: w.code, message: w.message, blocking: false })))
  if (preview.volumes.some(v => v.chapters.some(c => c.content.length > NOVEL_IMPORT_LIMITS.chapterCharacters))) warnings.push({ code: 'IMPORT_CHAPTER_TOO_LONG', message: '单章超过10万字符，请在预览中拆分。', blocking: true })
  return { ...preview, warnings, partialImport: (preview.decisions ?? []).some(d => d.action === 'exclude') || !!preview.contentExclusions?.length }
}

export function previewReportDto(preview: NovelImportEvidencePreview, boundContentHash?: string): NovelImportReportDto {
  const state = resolutionState(preview, boundContentHash)
  return { manifestRevision: preview.manifestRevision, manifestHash: preview.manifestHash, sourceHash: preview.sourceHash, reportHash: preview.reportHash!, partialImport: !!preview.partialImport,
    items: state.report.items.map(({ text, ...item }) => ({ ...item, ...(text === undefined ? {} : { textHash: importBytesHash(text), characters: text.length }) })),
    issues: state.issues, decisions: preview.decisions ?? [], artifacts: preview.artifacts ?? [], contentExclusions: preview.contentExclusions ?? [] }
}

const optionalExportCoverReason = '用户未选择本站导出封面；该图片与全部保留内容来源独立，不导入其图片或 OCR 内容。'
function unselectedExportCovers(preview: NovelImportEvidencePreview): z.infer<typeof novelImportReviewSchema>['decisions'] {
  const report = preview.report!
  const kept = [...preview.volumes.flatMap(volume => volume.chapters), ...(preview.plans ?? []), ...(preview.memories ?? [])]
  // A missing provenance on any retained entry prevents proving disjointness.
  if (kept.some(entry => !entry.source || !chapterSource(entry.source))) return []
  const decisions: z.infer<typeof novelImportReviewSchema>['decisions'] = []
  for (const artifact of preview.artifacts ?? []) {
    if (!artifact.coverCandidate || artifact.id === preview.metadataSelection.coverArtifactId) continue
    // Generic coverCandidate also includes scanned body images. Only the precise
    // native-export cover path, corroborated by another export marker, is optional.
    const match = /^(.+\.zip!\/(?:[^/]+\/)?)作品信息以及发布建议\/封面\.(?:png|jpe?g|webp)$/i.exec(artifact.source)
    if (!match || !report.items.some(item => item.source.startsWith(`${match[1]}正文/`) || [`${match[1]}目录/目录.txt`, `${match[1]}作品信息以及发布建议/作品信息.txt`, `${match[1]}作品信息以及发布建议/发布建议.txt`].includes(item.source))) continue
    if (!report.items.some(item => item.artifactId === artifact.id && item.source === artifact.source)) continue
    if (kept.some(entry => withinSource(chapterSource(entry.source!), artifact.source) || withinSource(artifact.source, chapterSource(entry.source!)))) continue
    const file = report.items.find(item => item.kind === 'file' && item.excludable && item.source === artifact.source)
    if (file?.status === 'native') continue // Optional native cover needs no source exclusion.
    if (!file || (preview.decisions ?? []).some(decision => decision.itemId === file.id && decision.action === 'exclude') || decisions.some(decision => decision.itemId === file.id)) continue
    decisions.push({ itemId: file.id, action: 'exclude', reason: optionalExportCoverReason })
  }
  return decisions
}

/** Selecting destinations never certifies missing/OCR source content or edits original text. */
export function applyContentSelection(preview: NovelImportEvidencePreview, input: z.infer<typeof novelImportSelectionSchema>): NovelImportEvidencePreview {
  if (input.expectedManifestRevision !== preview.manifestRevision || input.manifestHash !== preview.manifestHash) reject('IMPORT_PREVIEW_CHANGED', '预览已变化，请重新选择导入内容。')
  evidence(preview)
  const chapters = new Set(input.chapters.map(item => `${item.volumeIndex}:${item.chapterIndex}`))
  const plans = new Set(input.plans), memories = new Set(input.memories)
  if (chapters.size !== input.chapters.length || plans.size !== input.plans.length || memories.size !== input.memories.length) reject('IMPORT_INPUT_INVALID', '导入内容不能重复选择。')
  if (input.chapters.some(item => !preview.volumes[item.volumeIndex]?.chapters[item.chapterIndex]) || input.plans.some(index => !preview.plans?.[index]) || input.memories.some(index => !preview.memories?.[index])) reject('IMPORT_INPUT_INVALID', '所选内容不属于当前预览。')
  const contentExclusions = [...(preview.contentExclusions ?? [])]
  const exclude = (kind: NovelImportContentExclusion['kind'], item: { title: string; content: string; source?: NovelImportContentExclusion['source'] }) => {
    contentExclusions.push({ kind, title: item.title, contentHash: importBytesHash(item.content), ...(item.source ? { source: item.source } : {}),
      manifestRevision: preview.manifestRevision, manifestHash: preview.manifestHash, excludedAt: new Date().toISOString(), reason: '用户未选择此项导入；原文件保留，未声明来源已复核。' })
  }
  const next: NovelImportEvidencePreview = { ...preview,
    volumes: preview.volumes.map((volume, vi) => ({ ...volume, chapters: volume.chapters.filter((chapter, ci) => { if (chapters.has(`${vi}:${ci}`)) return true; exclude('chapter', chapter); return false }) })).filter(volume => volume.chapters.length),
    plans: preview.plans?.filter((item, index) => { if (plans.has(index)) return true; exclude('plan', item); return false }),
    memories: preview.memories?.filter((item, index) => { if (memories.has(index)) return true; exclude('memory', item); return false }),
    metadataSelection: input.metadataSelection ?? preview.metadataSelection, contentExclusions,
  }
  if (!hasImportContent(next)) reject('IMPORT_NO_BODY', '请至少选择一项非空章节、计划、记忆或作品信息。')
  // Existing source evidence and hashes stay authoritative. Selection is not review.
  const contentHash = previewContentHash(next)
  next.decisions = (preview.decisions ?? []).filter(decision => decision.action === 'exclude' || contentExclusions.length === (preview.contentExclusions?.length ?? 0) && decision.contentHash === contentHash)
  // Old selection previews excluded even native optional covers. An explicit new
  // cover selection supersedes ONLY that known automatic native-file exclusion;
  // failed/OCR files and genuine manual exclusions remain authoritative.
  const selectedCover = next.artifacts?.find(image => image.id === next.metadataSelection.coverArtifactId)
  if (selectedCover && /^.+\.zip!\/(?:[^/]+\/)?作品信息以及发布建议\/封面\.(?:png|jpe?g|webp)$/i.test(selectedCover.source)
    && next.report!.items.some(item => item.artifactId === selectedCover.id && item.source === selectedCover.source && item.status === 'native')) {
    next.decisions = next.decisions.filter(decision => !(decision.action === 'exclude' && decision.reason === optionalExportCoverReason
      && decision.sourceHash === next.sourceHash && decision.reportHash === next.reportHash
      && next.report!.items.some(item => item.id === decision.itemId && item.kind === 'file' && item.status === 'native' && item.source === selectedCover.source)))
  }
  const coverExclusions = unselectedExportCovers(next)
  if (coverExclusions.length) return applySourceReview(next, { expectedManifestRevision: next.manifestRevision, manifestHash: next.manifestHash, reportHash: next.reportHash!, decisions: coverExclusions })
  return refreshPreviewWarnings(next)
}

export function applySourceReview(preview: NovelImportEvidencePreview, input: z.infer<typeof novelImportReviewSchema>): NovelImportEvidencePreview {
  if (input.expectedManifestRevision !== preview.manifestRevision || input.manifestHash !== preview.manifestHash || input.reportHash !== preview.reportHash) reject('IMPORT_PREVIEW_CHANGED', '预览或来源报告已变化，请重新核对。')
  const { report, items } = evidence(preview)
  if (new Set(input.decisions.map(d => d.itemId)).size !== input.decisions.length) reject('IMPORT_INPUT_INVALID', '同一来源不能重复提交决定。')
  const decisions = new Map((preview.decisions ?? []).map(d => [d.itemId, d]))
  const selected: NovelImportReportItem[] = []
  for (const decision of input.decisions) {
    const item = items.get(decision.itemId)
    if (!item) reject('IMPORT_INPUT_INVALID', '来源项目不存在。')
    if (decision.action === 'exclude') {
      if (!item!.excludable) reject('IMPORT_EXCLUSION_INVALID', '此来源不能直接排除。')
      // Text blocks cannot be dropped without exact source mapping. Choose their page/file.
      const entries = [...preview.volumes.flatMap(v => v.chapters), ...(preview.plans ?? []), ...(preview.memories ?? [])]
      if (!['file', 'page'].includes(item!.kind) && item!.text?.length && entries.some(c => c.source && withinSource(item!.source, chapterSource(c.source)))) reject('IMPORT_EXCLUSION_INVALID', '此块无法独立定位正文，请选择所属整页或文件排除。')
      selected.push(item!)
    } else {
      if (decisions.get(item!.id)?.action === 'exclude') reject('IMPORT_EXCLUSION_INVALID', '已排除来源需要重新解析才能恢复。')
      const issues = report.issues.filter(issue => issue.blocking && !COVERAGE_SUMMARIES.has(issue.code) && issue.itemIds.includes(item!.id))
      if (item!.status === 'failed' || !issues.length || issues.some(issue => issue.resolution !== 'review')) reject('IMPORT_REVIEW_INVALID', '缺失或失败内容不能用已复核代替，请重新解析或明确排除。')
    }
    decisions.set(decision.itemId, { ...decision, sourceHash: preview.sourceHash, reportHash: preview.reportHash!, contentHash: '', reviewedAt: new Date().toISOString() })
  }
  const volumes = preview.volumes.map(v => ({ ...v, chapters: v.chapters.filter(c => !selected.some(item => withinSource(chapterSource(c.source), item.source))) }))
  // Legacy routed items did not retain provenance. Never silently keep those after
  // excluding an unknown source: reparsing rebuilds an auditable mapping.
  if (selected.length && [...(preview.plans ?? []), ...(preview.memories ?? [])].some(item => !item.source || !chapterSource(item.source))) reject('IMPORT_ROUTING_SOURCE_REQUIRED', '旧预览中的计划或记忆缺少来源定位，请重新解析后再排除，避免误导入。')
  const retained = (entry: { source?: NovelImportPreview['volumes'][number]['chapters'][number]['source'] }) => !entry.source || !selected.some(item => withinSource(chapterSource(entry.source!), item.source))
  const plans = preview.plans?.filter(retained)
  const memories = preview.memories?.filter(retained)
  if (!hasImportContent({ ...preview, volumes, plans, memories })) reject('IMPORT_NO_BODY', '排除后没有可导入内容，请重新解析或更换文件。')
  const next: NovelImportEvidencePreview = { ...preview, volumes, ...(plans ? { plans } : {}), ...(memories ? { memories } : {}), decisions: [...decisions.values()] }
  const contentHash = previewContentHash(next)
  // Old review decisions are invalidated by body exclusion; new choices bind the actual result.
  next.decisions = next.decisions!.filter(d => d.action === 'exclude' || input.decisions.some(choice => choice.itemId === d.itemId) || d.contentHash === contentHash).map(d => input.decisions.some(choice => choice.itemId === d.itemId) ? { ...d, contentHash } : d)
  return refreshPreviewWarnings(next)
}

/** Range edits are server-built and must partition EVERY current chapter exactly once. */
export function applyStructureEdit(preview: NovelImportEvidencePreview, input: z.infer<typeof novelImportStructureSchema>): NovelImportEvidencePreview {
  if (input.expectedManifestRevision !== preview.manifestRevision || input.manifestHash !== preview.manifestHash) reject('IMPORT_PREVIEW_CHANGED', '预览已变化，请刷新目录。')
  const ranges = new Map<string, Array<[number, number]>>()
  let segments = 0; let chapters = 0
  const volumes = input.volumes.map(volume => ({ title: volume.title, chapters: volume.chapters.map(chapter => {
    if (++chapters > NOVEL_IMPORT_LIMITS.chapters) reject('IMPORT_LIMIT_EXCEEDED', '章节数量超过上限。')
    let sourceKey: string | undefined
    const content = chapter.segments.map(segment => {
      if (++segments > 8000) reject('IMPORT_LIMIT_EXCEEDED', '结构片段过多，请分批保存。')
      const origin = preview.volumes[segment.volumeIndex]?.chapters[segment.chapterIndex]
      if (!origin || segment.start > segment.end || segment.end > origin.content.length) reject('IMPORT_STRUCTURE_INVALID', '正文范围不属于当前预览。')
      const source = chapterSource(origin!.source)
      if (sourceKey !== undefined && sourceKey !== source) reject('IMPORT_STRUCTURE_INVALID', '只能合并同一来源的正文。')
      sourceKey = source
      // Do not split a UTF-16 surrogate pair into separately unrenderable chapters.
      for (const offset of [segment.start, segment.end]) if (offset > 0 && offset < origin!.content.length && /[\uD800-\uDBFF]/.test(origin!.content[offset - 1]) && /[\uDC00-\uDFFF]/.test(origin!.content[offset])) reject('IMPORT_STRUCTURE_INVALID', '拆分位置不能位于一个字符内部。')
      const key = `${segment.volumeIndex}:${segment.chapterIndex}`
      ranges.set(key, [...(ranges.get(key) ?? []), [segment.start, segment.end]])
      return origin!.content.slice(segment.start, segment.end)
    }).join('')
    if (content.length > NOVEL_IMPORT_LIMITS.characters) reject('IMPORT_LIMIT_EXCEEDED', '正文超过上限。')
    const whole = chapter.segments.length === 1 ? chapter.segments[0] : null
    const origin = whole ? preview.volumes[whole.volumeIndex]?.chapters[whole.chapterIndex] : null
    const sourceTitle = whole && origin && whole.start === 0 && whole.end === origin.content.length ? origin.sourceTitle === undefined ? origin.title : origin.sourceTitle : null
    return { title: chapter.title, sourceTitle, content, source: { memberPath: sourceKey! } }
  }) }))
  preview.volumes.forEach((volume, vi) => volume.chapters.forEach((chapter, ci) => {
    const parts = ranges.get(`${vi}:${ci}`) ?? []
    parts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let end = 0
    for (const part of parts) { if (part[0] !== end) reject('IMPORT_CONTENT_NOT_CONSERVED', '结构编辑重复或遗漏了原文；请使用来源排除操作删除内容。'); end = part[1] }
    if (!parts.length || end !== chapter.content.length) reject('IMPORT_CONTENT_NOT_CONSERVED', '结构编辑遗漏原文；请使用来源排除操作删除内容。')
  }))
  return refreshPreviewWarnings({ ...preview, volumes: normalizeNovelImportTitles(volumes), metadataSelection: input.metadataSelection ?? preview.metadataSelection, decisions: (preview.decisions ?? []).filter(d => d.action === 'exclude') })
}

/** Compatibility guard for the old full-body PATCH. New clients should use ranges. */
export function assertLegacyContentConserved(before: NovelImportPreview, volumes: NovelImportPreview['volumes']): void {
  const group = (value: NovelImportPreview['volumes']) => {
    const map = new Map<string, string[]>()
    for (const volume of value) for (const chapter of volume.chapters) { const key = chapterSource(chapter.source); map.set(key, [...(map.get(key) ?? []), chapter.content]) }
    return map
  }
  const old = group(before.volumes); const next = group(volumes)
  if (old.size !== next.size) reject('IMPORT_CONTENT_NOT_CONSERVED', '来源正文不能由结构编辑添加或删除。')
  for (const [source, parts] of old) {
    const replacement = next.get(source)
    if (!replacement || (parts.join('') !== replacement.join('') && JSON.stringify([...parts].sort()) !== JSON.stringify([...replacement].sort()))) reject('IMPORT_CONTENT_NOT_CONSERVED', '结构编辑必须逐字保留原文；拆分重排请使用范围编辑。')
  }
}

/** Client labels cannot mint or change source identities. Split/merged bodies add only. */
export function retainLegacySourceIdentities(before: NovelImportPreview, volumes: NovelImportPreview['volumes']): NovelImportPreview['volumes'] {
  const originals = before.volumes.flatMap(volume => volume.chapters)
  return volumes.map(volume => ({ ...volume, chapters: volume.chapters.map(chapter => {
    const matches = originals.filter(origin => chapterSource(origin.source) === chapterSource(chapter.source) && origin.content === chapter.content)
    const origin = matches.length === 1 ? matches[0] : null
    const sourceTitle = origin ? origin.sourceTitle === undefined ? origin.title : origin.sourceTitle : null
    if (chapter.sourceTitle !== undefined && chapter.sourceTitle !== sourceTitle) reject('IMPORT_STRUCTURE_INVALID', '来源章序身份不能由编辑参数改写；请保留完整原章来源或使用范围编辑。')
    return { ...chapter, sourceTitle }
  }) }))
}
