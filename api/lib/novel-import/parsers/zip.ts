import { nativeMetadata } from '../content-routing.js'
import { chapterTitleOrdinal } from '../../../../shared/structure/chapter-title.js'
import { scanArchive, readArchiveEntry, naturalCompare } from './archive.js'
import { checkStructure, isFatal, limit, NOVEL_IMPORT_LIMITS, ParseContext } from './limits.js'
import { decodeText, fileStem, headingKind } from './text.js'
import { emptyImport, NovelImportParseError, type ParsedNovelImport } from './types.js'
import { checkImportImages, imageExtension, sanitizeImportImage, stableImportId } from './images.js'

type MemberParser = (buffer: Buffer, source: string) => Promise<ParsedNovelImport>
const SECTIONS = new Set(['正文', '规划', '创作记忆', '目录', '作品信息以及发布建议'])
const ARCHIVE_EXTENSION = /\.(?:zip|7z|rar|tar|gz|bz2|xz|tgz)$/i

function exportSection(path: string): { root: string; section: string; rest: string[] } | undefined {
  const parts = path.split('/')
  const index = parts.findIndex((part, i) => i < 2 && SECTIONS.has(part))
  return index >= 0 ? { root: parts.slice(0, index).join('/'), section: parts[index], rest: parts.slice(index + 1) } : undefined
}

const memoryFile = /^\d{4,}-(characterCard|worldbuilding|storyBible) (.+)\.txt$/

function orderKey(path: string) {
  return path.split('/').map(part => {
    const normalized = part.normalize('NFC').replace(/[０-９]/gu, digit => String(digit.charCodeAt(0) - 0xff10))
    const match = /^(?:第\s*([零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟\d]+)\s*([卷部篇章回节集])|卷([零〇一二两三四五六七八九十百千\d]+))/.exec(normalized)
    if (!match) return normalized
    const value = chapterTitleOrdinal('第' + (match[1] ?? match[3]) + '章')
    return value === null ? normalized : '第' + value + (match[2] ?? '卷') + normalized.slice(match[0].length)
  }).join('/')
}

function exportMarker(path: string): string | undefined {
  const section = exportSection(path)
  if (!section) return undefined
  const { root, rest } = section
  if (section.section === '正文' && rest.length === 2 && /^第\d+章\s+.+\.txt$/i.test(rest[1])) return root
  if (section.section === '创作记忆' && rest.length === 1 && memoryFile.test(rest[0])) return root
  if (section.section === '目录' && rest.join('/') === '目录.txt') return root
  if (section.section === '作品信息以及发布建议' && ['作品信息.txt', '发布建议.txt'].includes(rest.join('/'))) return root
  return undefined
}

export async function parseZip(buffer: Buffer, source: string, context: ParseContext, parseMember: MemberParser, encoding?: string, resources = false) {
  const entries = scanArchive(buffer, context).map(entry => ({ entry, key: orderKey(entry.path) }))
    .sort((a, b) => naturalCompare(a.key, b.key) || naturalCompare(a.entry.path, b.entry.path)).map(row => row.entry)
  const files = entries.filter((entry) => !entry.directory)
  // A directory named 规划/目录 alone is not an export marker. Recognize the actual exporter
  // layout/filenames, at root or under exactly one book folder, never arbitrary deep matches.
  const nativeRoots = new Set(files.map((entry) => exportMarker(entry.path)).filter((root): root is string => root !== undefined))
  const native = nativeRoots.size > 0
  const result = emptyImport()
  if (resources) { result.images = []; result.evidence = { items: [] } }
  const singleRoot = nativeRoots.size === 1 ? [...nativeRoots][0] : undefined
  if (singleRoot) result.metadata.title = singleRoot
  const paths = files.filter((entry) => !entry.path.startsWith('__MACOSX/')).map((entry) => entry.path.split('/'))
  const commonRoot = paths.length > 0 && headingKind(paths[0][0]) !== 'volume' && paths.every((parts) => parts.length > 1 && parts[0] === paths[0][0]) ? paths[0][0] : undefined
  const possibleRoots = new Set(paths.filter((parts) => parts.length > 1).map((parts) => parts[0]))
  const multipleBooks = nativeRoots.size > 1 || (!native && possibleRoots.size > 1 && [...possibleRoots].some((root) => headingKind(root) !== 'volume'))
  if (multipleBooks) result.warnings.push({ code: 'IMPORT_ARCHIVE_ROOT_AMBIGUOUS', message: 'ZIP 含多个可能的作品根目录；请选择一本作品后重新打包，不自动合并。', source, blocking: true })
  const volumeMap = new Map<string, ParsedNovelImport['volumes'][number]>()
  const append = (key: string, title: string, chapters: ParsedNovelImport['volumes'][number]['chapters']) => {
    let volume = volumeMap.get(key)
    if (!volume) { volume = { title, chapters: [] }; volumeMap.set(key, volume); result.volumes.push(volume) }
    volume.chapters.push(...chapters)
    checkStructure(result)
  }
  for (const entry of entries) {
    const memberSource = `${source}!/${entry.path}`
    const item = { id: stableImportId('file', memberSource), kind: 'file' as const, source: memberSource,
      status: 'native' as 'native' | 'failed' | 'needs_review' | 'excluded', excludable: true }
    if (resources && !entry.directory) result.evidence!.items.push(item)
    try {
      // Even excluded/unsupported members are integrity-checked and charged to decompression limits.
      const data = await readArchiveEntry(buffer, entry, context)
      if (entry.directory) continue
      if (ARCHIVE_EXTENSION.test(entry.path) || (data.length >= 4 && [0x04034b50, 0x06054b50].includes(data.readUInt32LE(0)) && !/\.docx$/i.test(entry.path))) {
        throw new NovelImportParseError('IMPORT_ARCHIVE_UNSAFE', '不支持嵌套压缩包。', memberSource)
      }
      if (entry.path.split('/').some((part) => part === '__MACOSX' || part === '.DS_Store' || part.startsWith('._'))) {
        item.status = 'excluded'
        result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_EXCLUDED', message: '系统辅助文件不作为正文导入。', source: memberSource, blocking: false })
        continue
      }
      if (multipleBooks) {
        item.status = 'needs_review'
        result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_UNSELECTED', message: '尚未选择作品，此成员未导入。', source: memberSource, blocking: true })
        continue
      }
      const section = exportSection(entry.path)
      if (native && section && section.root !== singleRoot) {
        item.status = 'needs_review'
        result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_UNSELECTED', message: '此成员位于已识别作品根目录以外，未合并导入，请单独选择作品。', source: memberSource, blocking: true })
        continue
      }
      // Exact exporter layout declares this image to be an optional cover, not a
      // scanned body page. Still decode/re-encode it; never run OCR on cover art.
      if (native && section?.section === '作品信息以及发布建议' && section.rest.length === 1 && /^封面\.(?:png|jpe?g|webp)$/i.test(section.rest[0])) {
        if (resources) {
          const image = await sanitizeImportImage(data, memberSource, context)
          result.images!.push(image); checkImportImages(result.images!)
          result.evidence!.items.push({ id: image.id, kind: 'image', source: memberSource, status: 'native', excludable: true, artifactId: image.id })
        } else item.status = 'excluded'
        result.warnings.push({ code: 'IMPORT_ARCHIVE_COVER_OPTIONAL', message: '本站导出封面保留为可选图片，不作为正文或 OCR 页面。', source: memberSource, blocking: false })
        continue
      }
      const memory = native && section?.section === '创作记忆' && section.rest.length === 1 && memoryFile.exec(section.rest[0])
      if (memory) {
        const decoded = decodeText(data, memberSource, encoding)
        context.addChars(decoded.text.length); result.sourceChars += decoded.text.length
        result.warnings.push(...decoded.warnings)
        result.memories ??= []
        limit(result.memories.length < 500, '创作记忆超过 500 条，请拆分文件。')
        const memoryType = memory[1] === 'characterCard' || memory[1] === 'worldbuilding' ? memory[1] : 'storyBible'
        result.memories.push({ memoryType, title: memory[2], content: decoded.text, source: memberSource })
        if (!decoded.text.trim()) result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_EMPTY', message: '这条记忆没有内容。', source: memberSource, blocking: true })
        continue
      }
      if (native && section?.section === '规划' && section.rest.length === 1 && /\.txt$/i.test(section.rest[0])) {
        const decoded = decodeText(data, memberSource, encoding)
        context.addChars(decoded.text.length); result.sourceChars += decoded.text.length
        result.warnings.push(...decoded.warnings)
        result.plans ??= []
        limit(result.plans.length < 200, '导出规划超过 200 个，请拆分文件。')
        result.plans.push({ title: fileStem(entry.path), content: decoded.text, source: memberSource })
        if (!decoded.text.trim()) result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_EMPTY', message: '规划成员没有非空内容。', source: memberSource, blocking: true })
        continue
      }
      if (resources && imageExtension.test(entry.path)) {
        const parsed = await parseMember(data, memberSource)
        result.images!.push(...(parsed.images ?? [])); checkImportImages(result.images!)
        result.evidence!.items.push(...(parsed.evidence?.items ?? []))
        result.sourceChars += parsed.sourceChars
        result.warnings.push(...parsed.warnings)
        for (const [index, volume] of parsed.volumes.entries()) append(`image:${entry.path}:${index}`, volume.title, volume.chapters)
        item.status = 'needs_review'
        continue
      }
      if (!native && section && section.section !== '正文') {
        result.warnings.push({ code: 'IMPORT_ARCHIVE_STRUCTURE_AMBIGUOUS', message: '目录名类似辅助资料，但没有本站导出标记；原文保留预览，请确认是否属于正文。', source: memberSource, blocking: true })
      }
      if (native && section?.section !== '正文') {
        const known = section?.section === '目录' && section.rest.join('/') === '目录.txt'
          || section?.section === '作品信息以及发布建议' && ['作品信息.txt', '发布建议.txt'].includes(section.rest.join('/'))
        item.status = known ? 'excluded' : 'needs_review'
        if (section?.section === '作品信息以及发布建议' && section.rest.join('/') === '作品信息.txt') {
          const decoded = decodeText(data, memberSource, encoding)
          context.addChars(decoded.text.length)
          result.sourceChars += decoded.text.length
          result.metadata = { ...result.metadata, ...nativeMetadata(decoded.text) }
          result.warnings.push(...decoded.warnings)
        }
        result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_EXCLUDED', message: known ? '本站导出中的目录及发布建议等辅助资料不作为正文。' : '正文目录以外的未知成员未导入，请确认。', source: memberSource, blocking: !known })
        continue
      }
      if (native && section && /\.txt$/i.test(entry.path)) {
        if (section.rest.length !== 2) {
          result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_FAILED', message: '本站正文成员不是预期的“卷/章节.txt”结构。', source: memberSource, blocking: true })
          continue
        }
        const decoded = decodeText(data, memberSource, encoding)
        context.addChars(decoded.text.length)
        result.sourceChars += decoded.text.length
        result.warnings.push(...decoded.warnings)
        const stem = fileStem(entry.path)
        const unnumbered = stem.replace(/^第\d+章\s+/, '')
        const first = /^([^\n]*)(?:\n\n|\n|$)/.exec(decoded.text)!
        const safeTitle = first[1].replace(/[/\\:*?"<>|\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/g, '')
        const duplicated = first[1] === stem || first[1] === unnumbered
          || (first[0].endsWith('\n\n') && first[1].length <= 128 && safeTitle === unnumbered)
        // Exporter writes title + exactly two newlines. Strip only a proven duplicate once.
        const title = duplicated ? first[1] : unnumbered
        const content = duplicated ? decoded.text.slice(first[0].length) : decoded.text
        append(`dir:${entry.path.split('/').slice(commonRoot ? 1 : 0, -1).join('/')}`, section.rest[0], [{ title, content, source: memberSource }])
        if (duplicated) result.warnings.push({ code: 'IMPORT_DUPLICATE_TITLE_REMOVED', message: '已将与文件章名一致的首行标题移至章名，仅去重一次；原文件仍是来源。', source: memberSource, blocking: false })
        if (!content.trim()) result.warnings.push({ code: 'IMPORT_ARCHIVE_MEMBER_EMPTY', message: '章节成员没有非空正文。', source: memberSource, blocking: true })
        continue
      }
      const parsed = await parseMember(data, memberSource)
      if (resources) {
        result.images!.push(...(parsed.images ?? [])); checkImportImages(result.images!)
        result.evidence!.items.push(...(parsed.evidence?.items ?? []).filter(child => child.id !== item.id))
        if (parsed.warnings.some(warning => warning.blocking)) item.status = 'needs_review'
      }
      result.sourceChars += parsed.sourceChars
      result.warnings.push(...parsed.warnings)
      const parts = entry.path.split('/')
      if (commonRoot) parts.shift()
      const folders = parts.slice(0, -1)
      const directory = folders.join('/')
      const volumeFolder = section?.section === '正文' && section.rest.length === 2 ? section.rest[0] : [...folders].reverse().find(part => headingKind(part) === 'volume')
      for (const [index, volume] of parsed.volumes.entries()) {
        const title = volume.title === '正文卷' ? volumeFolder || directory || '正文卷' : volume.title
        // Same-titled explicit volumes in distinct source files must not overwrite/merge.
        append(volume.title === '正文卷' || volume.title === volumeFolder ? `dir:${directory}` : `file:${entry.path}:${index}`, title, volume.chapters)
      }
    } catch (error) {
      item.status = 'failed'
      if (isFatal(error)) throw error
      result.warnings.push({ code: error instanceof NovelImportParseError ? error.code : 'IMPORT_ARCHIVE_MEMBER_FAILED', message: error instanceof NovelImportParseError ? error.message : 'ZIP 成员解析失败，请单独检查此文件。', source: memberSource, blocking: true })
    } finally {
      limit(result.warnings.length <= NOVEL_IMPORT_LIMITS.warnings, 'ZIP 警告数超过安全限制，请拆分文件。')
    }
  }
  return result
}
