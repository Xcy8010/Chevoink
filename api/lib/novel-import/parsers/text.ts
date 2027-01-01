import iconv from 'iconv-lite'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { checkStructure, hasUnsafeControls, limit, NOVEL_IMPORT_LIMITS, ParseContext } from './limits.js'
import { emptyImport, NovelImportParseError, type ParsedNovelImport, type NovelImportWarning } from './types.js'

const NUMBER = '[0-9０-９零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+'
const VOLUME = new RegExp(`^第\\s*${NUMBER}\\s*[卷部篇](?:[ \\t\\u3000:：·、—-]+[^。！？!?；;]{0,100})?$`)
const CHAPTER = new RegExp(`^第\\s*${NUMBER}\\s*[章回节](?:[ \\t\\u3000:：·、—-]+[^。！？!?；;]{0,100}|[《〈][^。！？!?；;]{0,100}[》〉])?$`)
const SPECIAL = /^(?:序章|序言|前言|楔子|引子|尾声|终章|后记|番外)(?:[ \t\u3000:：·、—-]+[^。！？!?；;]{0,100})?$/
const DOCUMENT_SECTION = new RegExp(`^(?:(?:故事|主线|全书|作品|剧情)?大纲|第\\s*${NUMBER}\\s*[章回节](?:细纲|章纲)|(?:细纲|章纲)(?:[ ·：:、—-]*第\\s*${NUMBER}\\s*[章回节])?|(?:人物卡|角色卡|记忆卡|世界观设定|人物设定)(?:[:：][^。！？!?；;]{1,80})?)$`)

export function headingKind(title: string): 'volume' | 'chapter' | undefined {
  if (title.length > 120) return undefined
  if (VOLUME.test(title) || /^卷[零〇一二两三四五六七八九十百千０-９\d]+(?:[ ·：:、—-]+[^。！？!?；;]+)?$/u.test(title)) return 'volume'
  if (CHAPTER.test(title) || SPECIAL.test(title) || /^(?:chapter|prologue|epilogue)(?:\s+[\divxlcdm]+)?(?:\s*[:.—-]\s*[^.!?]+)?$/i.test(title)) return 'chapter'
  return undefined
}

export function fileStem(filename: string): string {
  return filename.replace(/\\/g, '/').split('/').pop()!.replace(/\.[^.]*$/, '') || '未命名章节'
}

export function decodeText(buffer: Buffer, source: string, encoding?: string): { text: string; warnings: NovelImportWarning[] } {
  const warnings: NovelImportWarning[] = []
  const bom = buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 'utf8'
    : buffer.subarray(0, 2).equals(Buffer.from([0xff, 0xfe])) ? 'utf16le'
      : buffer.subarray(0, 2).equals(Buffer.from([0xfe, 0xff])) ? 'utf16be' : undefined
  if (buffer.subarray(0, 4).equals(Buffer.from([0xff, 0xfe, 0, 0])) || buffer.subarray(0, 4).equals(Buffer.from([0, 0, 0xfe, 0xff]))) {
    throw new NovelImportParseError('IMPORT_ENCODING_AMBIGUOUS', '暂不支持 UTF-32，请另存为 UTF-8。', source)
  }
  const aliases: Record<string, string> = { utf8: 'utf8', utf16: 'utf16', utf16le: 'utf16le', utf16be: 'utf16be', gb18030: 'gb18030', gbk: 'gbk', gb2312: 'gbk', big5: 'big5' }
  let selected = encoding ? aliases[encoding.toLowerCase().replace(/[-_\s]/g, '')] : undefined
  if (encoding && !selected) throw new NovelImportParseError('IMPORT_ENCODING_AMBIGUOUS', '请选择 UTF-8、UTF-16LE/BE、GB18030、GBK 或 Big5 编码。', source)
  if (selected === 'utf16') selected = bom?.startsWith('utf16') ? bom : undefined
  if (encoding && !selected) throw new NovelImportParseError('IMPORT_ENCODING_AMBIGUOUS', '无 BOM 的 UTF-16 文件需要指定 LE 或 BE。', source)
  if (bom && selected && selected !== bom) throw new NovelImportParseError('IMPORT_ENCODING_AMBIGUOUS', '所选编码与文件 BOM 冲突。', source)
  selected ??= bom
  const payload = bom ? buffer.subarray(bom === 'utf8' ? 3 : 2) : buffer
  if (!selected) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(payload)
      selected = 'utf8'
    } catch {
      selected = 'gb18030'
      warnings.push({ code: 'IMPORT_ENCODING_AMBIGUOUS', message: '严格 UTF-8 校验失败，按 GB18030 生成预览；请确认编码或重新选择。', source, blocking: true })
    }
  }
  let text: string
  try {
    if (selected === 'utf8' || selected.startsWith('utf16')) {
      text = new TextDecoder(selected === 'utf8' ? 'utf-8' : selected === 'utf16le' ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(payload)
    } else {
      text = iconv.decode(payload, selected)
      if (!iconv.encode(text, selected).equals(payload) || text.includes('\ufffd')) throw new Error('Lossy decoding')
    }
  } catch {
    throw new NovelImportParseError('IMPORT_ENCODING_AMBIGUOUS', '无法无损解码文件，请检查编码或另存为 UTF-8。', source)
  }
  if (hasUnsafeControls(text, true)) throw new NovelImportParseError('FILE_TYPE_MISMATCH', '文件包含二进制控制字符或编码不匹配。', source)
  if (text.includes('\ufffd')) warnings.push({ code: 'IMPORT_ENCODING_AMBIGUOUS', message: '原文包含替换字符，请检查源文件是否已损坏。', source, blocking: true })
  return { text: text.replace(/\r\n?/g, '\n'), warnings }
}

export type Heading = { start: number; end: number; title: string; kind: 'volume' | 'chapter' | 'book' }

export function textHeadings(text: string): Heading[] {
  const headings: Heading[] = []
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    const title = match[0].trim()
    const kind = headingKind(title) ?? (DOCUMENT_SECTION.test(title) ? 'chapter' : undefined)
    if (kind) {
      headings.push({ start: match.index, end: match.index + match[0].length, title, kind })
      limit(headings.length <= NOVEL_IMPORT_LIMITS.chapters + NOVEL_IMPORT_LIMITS.volumes, '卷章标题数超过安全限制。')
    }
  }
  return headings
}

type OutlineLine = Omit<Heading, 'kind'> & { depth?: number }

// Use the same hierarchy for Markdown and Word. Lower headings within a
// chapter are part of the prose, even when the chapter has no number.
export function outlineHeadings(lines: OutlineLine[]): Heading[] {
  const entries = lines.map(line => ({ ...line, kind: headingKind(line.title) }))
  const first = entries[0]
  // A card's nested headings describe its fields, not chapters of a book.
  const standalone = first?.depth === 1 && /^(?:(?:作品|小说|内容)?简介$|(?:人物卡|角色卡|创作记忆(?:卡)?|记忆卡|世界观设定|人物设定)(?:片)?(?:[：: ·—-]|$))/.test(first.title)
    && !entries.slice(1).some(e => e.depth === 1 || e.kind)
  if (standalone) return [{ start: first.start, end: first.end, title: first.title, kind: 'chapter' }]
  const book = first?.depth === 1 && !first.kind && entries.some(e => e.depth && e.depth > 1)
    && !entries.slice(1).some(e => e.depth === 1) ? first : undefined
  const volumes = entries.filter(e => e.kind === 'volume' && e.depth)
  const level = volumes.length ? volumes.reduce((max, e) => Math.max(max, e.depth!), 0) : book ? 1 : 0
  const candidates = entries.filter(e => e.depth && e.depth > level && e !== book && e.kind !== 'volume')
  const chapterDepth = candidates.reduce((min, e) => Math.min(min, e.depth!), Infinity)
  const result: Heading[] = []
  for (const entry of entries) {
    const { title, start, end } = entry
    if (entry.depth && entry.depth > chapterDepth && entry.kind !== 'volume') continue
    const kind = entry === book ? 'book' : entry.kind ?? (entry.depth === chapterDepth ? 'chapter' : undefined)
    if (kind) result.push({ title, start, end, kind })
  }
  return result
}

export function markdownHeadings(text: string): Heading[] {
  const lines: OutlineLine[] = []
  for (const node of fromMarkdown(text).children) {
    // Never scan examples, blockquotes, lists, HTML or linked tables of contents.
    if (node.type !== 'heading' && node.type !== 'paragraph') continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) continue
    const raw = text.slice(start, end)
    const heading = node.type === 'heading'
    if (!heading) {
      // A soft break inside one Markdown paragraph is common in pasted manuscripts.
      // Only direct text children can contribute these extra source lines.
      if (!node.children.every(child => child.type === 'text' || child.type === 'strong' || child.type === 'break')) continue
      let position = start
      for (const line of raw.split('\n')) {
        const title = line.trim().replace(/^(\*\*|__)(.+)\1$/, '$2').trim()
        const next = position + line.length
        if (headingKind(title)) lines.push({ start: position, end: text[next] === '\n' ? next + 1 : next, title })
        position = next + 1
      }
      continue
    }
    const label = raw.replace(/^ {0,3}#{1,6}[ \t]+/, '').replace(/[ \t]+#+[ \t]*$/, '').replace(/\n[ \t]*[=-]+[ \t]*$/, '')
    const title = label.trim().replace(/^(\*\*|__)(.+)\1$/, '$2').trim()
    if (!title || title.length > 128 || title.includes('\n')) continue
    lines.push({ start, end: text[end] === '\n' ? end + 1 : end, title, depth: node.depth })
  }
  return outlineHeadings(lines)
}

export function splitText(text: string, source: string, markdown = false, explicitHeadings?: Heading[]): ParsedNovelImport {
  const result = emptyImport()
  result.sourceChars = text.length
  const headings = explicitHeadings ?? (markdown ? markdownHeadings(text) : textHeadings(text))
  if (!headings.length) {
    if (text.length) result.volumes.push({ title: '正文卷', chapters: [{ title: fileStem(source), content: text, source }] })
    result.warnings.push({ code: 'IMPORT_STRUCTURE_FALLBACK', message: '未识别到明确章节标题，原文保留为单章，请确认章名。', source, blocking: false })
    return result
  }
  let volume = { title: '正文卷', chapters: [] as ParsedNovelImport['volumes'][number]['chapters'] }
  let title = '未分章正文'
  let offset = 0
  let bodyStart = 0
  let hasChapter = false
  const flush = (end: number) => {
    const content = text.slice(bodyStart, end)
    if (hasChapter || content.trim().length) {
      if (!result.volumes.includes(volume)) result.volumes.push(volume)
      volume.chapters.push({ title, content, source: `${source}#char=${offset}-${end}` })
      checkStructure(result)
    }
  }
  for (const heading of headings) {
    flush(heading.start)
    if (heading.kind === 'volume') {
      volume = { title: heading.title, chapters: [] }
      result.volumes.push(volume)
      title = '卷前正文'
      hasChapter = false
    } else if (heading.kind === 'book') {
      result.metadata.title = heading.title
      title = '卷前正文'
      hasChapter = false
    } else {
      title = heading.title
      hasChapter = true
    }
    bodyStart = heading.end
    offset = heading.start
  }
  flush(text.length)
  checkStructure(result)
  return result
}

export function parseText(buffer: Buffer, source: string, context: ParseContext, markdown = false, encoding?: string) {
  const decoded = decodeText(buffer, source, encoding)
  context.addChars(decoded.text.length)
  const result = splitText(decoded.text, source, markdown)
  result.warnings.push(...decoded.warnings)
  context.check()
  return result
}
