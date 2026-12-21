import JSZip from 'jszip'
import { scanArchive, readArchiveEntry } from './parsers/archive.js'
import { checkStructure, limit, NOVEL_IMPORT_LIMITS, type ParseContext } from './parsers/limits.js'
import { emptyImport, NovelImportParseError, type ParsedNovelImport } from './parsers/types.js'

export const batchFilename = 'Chevoink-attachments-v1.zip'

// Keep original bytes and separate identically named files by their upload index.
export async function packAttachmentBatch(files: { name: string; bytes: Buffer }[]) {
  const archive = new JSZip()
  for (const [i, file] of files.entries()) {
    archive.file('attachment-' + i + '/' + file.name, file.bytes, { createFolders: false, date: new Date('2000-01-01T00:00:00Z') })
  }
  return archive.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
}

// Only the outer envelope is unpacked here. Each original ZIP still rejects nested archives.
// All resources, including decompression and chapter limits, share one worker budget.
export async function parseAttachmentBatch(bytes: Buffer, context: ParseContext, parse: (data: Buffer, source: string) => Promise<ParsedNovelImport>) {
  const entries = scanArchive(bytes, context)
  if (entries.length < 2 || entries.length > 3 || entries.some((e, i) => e.directory || e.method !== 0
    || !e.path.startsWith('attachment-' + i + '/') || e.path.split('/').length !== 2)) {
    throw new NovelImportParseError('IMPORT_SOURCE_INVALID', '附件列表不完整，请重新上传。')
  }
  const result = emptyImport()
  for (const entry of entries) {
    const child = await parse(await readArchiveEntry(bytes, entry, context), batchFilename + '!/' + entry.path)
    result.volumes.push(...child.volumes)
    result.sourceChars += child.sourceChars
    result.warnings.push(...child.warnings)
    if (child.images) (result.images ??= []).push(...child.images)
    if (child.evidence) (result.evidence ??= { items: [] }).items.push(...child.evidence.items)
    if (child.plans) (result.plans ??= []).push(...child.plans)
    if (child.memories) (result.memories ??= []).push(...child.memories)
    if (child.metadata.summary && result.metadata.summary && child.metadata.summary !== result.metadata.summary) {
      throw new NovelImportParseError('IMPORT_SOURCE_INVALID', '多份附件包含不同的作品简介，请分别导入。')
    }
    const tags = [...new Set([...(result.metadata.tags ?? []), ...(child.metadata.tags ?? [])])]
    result.metadata = { ...child.metadata, ...result.metadata, ...(tags.length ? { tags } : {}) }
    limit(result.warnings.length <= NOVEL_IMPORT_LIMITS.warnings, '附件过多，请分批导入。')
    checkStructure(result)
  }
  return result
}
