import type { NovelImportPreview } from '../../../shared/contracts/novel-import.js'
import { DataAccessError } from '../prisma.js'
import { normalizeImportTitle } from './content-routing.js'
import { chapterTitleOrdinal, plainChapterTitle } from '../../../shared/structure/chapter-title.js'

type SourceChapter = NovelImportPreview['volumes'][number]['chapters'][number]

function exportPosition(chapter: SourceChapter) {
  if (chapter.sourceTitle === null) return undefined
  // The site exporter numbers chapters within their volume, including repeated titles.
  const match = /\/正文\/[^/]+\/第(\d+)章\s+[^/]+\.txt$/i.exec(chapter.source?.memberPath ?? '')
  return match ? Number(match[1]) : undefined
}

function sourceIdentity(chapter: SourceChapter) {
  return JSON.stringify([exportPosition(chapter), normalizeImportTitle(chapter.sourceTitle ?? chapter.title)])
}

/** Match original source identity first; a namesake plain title needs its ordinal. */
function matchingChapters(old: ExistingChapter[], chapter: NovelImportPreview['volumes'][number]['chapters'][number]) {
  if (chapter.sourceTitle === null) return []
  const original = chapter.sourceTitle ?? chapter.title
  const slot = exportPosition(chapter)
  if (slot !== undefined) {
    const normalized = normalizeImportTitle(plainChapterTitle(original))
    return old.filter(item => item.orderInVolume === slot && normalizeImportTitle(plainChapterTitle(item.title)) === normalized)
  }
  const exact = old.filter(item => normalizeImportTitle(item.title) === normalizeImportTitle(original))
  if (exact.length) return exact
  const plain = old.filter(item => normalizeImportTitle(item.title) === normalizeImportTitle(plainChapterTitle(original)))
  const ordinal = chapterTitleOrdinal(original)
  if (ordinal === null) return plain
  const positioned = plain.filter(item => item.orderIndex === ordinal || item.orderInVolume === ordinal)
  // A numbered source never silently replaces a plain namesake at another slot.
  return positioned.length ? positioned : []
}

type ExistingVolume = { id: string; title: string; orderIndex: number; revision?: number; summary?: string | null }
type ExistingChapter = { content?: string; id: string; title: string; volumeId: string; orderIndex: number; orderInVolume: number }
export function normalizeNovelImportTitles(volumes: NovelImportPreview['volumes']): NovelImportPreview['volumes'] {
  return volumes.map(volume => ({ ...volume, chapters: volume.chapters.map(chapter => {
    const title = plainChapterTitle(chapter.title) || chapter.title
    return { ...chapter, ...(chapter.sourceTitle !== undefined || title !== chapter.title ? { sourceTitle: chapter.sourceTitle === undefined ? chapter.title : chapter.sourceTitle } : {}), title }
  }) }))
}
export type ImportChapterPosition = Pick<ExistingChapter, 'id' | 'volumeId' | 'orderIndex' | 'orderInVolume'>
const ambiguous = (): never => { throw new DataAccessError(409, 'IMPORT_PLACEMENT_AMBIGUOUS', '卷章名称存在歧义，未改动作品；请调整来源卷名或重复章名后重新导入。') }
const byOrder = (a: ExistingVolume, b: ExistingVolume) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id)
function volumeLabel(title: string) {
  const name = normalizeImportTitle(title)
  const match = /^第([0-9零〇一二两三四五六七八九十百千]+)卷[·:：、—-]*(.*)$/.exec(name)
  if (!match) return { name, tail: name, ordinal: undefined }
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  let ordinal = 0, current = 0
  if (/^\d+$/.test(match[1])) ordinal = Number(match[1])
  else for (const character of match[1]) {
    const unit = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[character]
    if (unit) { ordinal += (current || 1) * unit; current = 0 } else current = digits[character]
  }
  return { name, tail: match[2], ordinal: ordinal + current }
}

/** Resolve once before mutations. Matches never cross the chosen volume boundary. */
export function buildNovelImportPlacement(existingVolumes: ExistingVolume[], existingChapters: ExistingChapter[], input: NovelImportPreview['volumes'], newId: () => string, mode: 'merge' | 'append' = 'merge') {
  const originals = [...existingVolumes].sort(byOrder)
  // Explicit reimport repair: retain both identities for restoration, but retire
  // the empty default shell left before one matching populated imported volume.
  const retiredVolumes: ExistingVolume[] = []
  const movedVolumes: Array<{ id: string; beforeOrderIndex: number; orderIndex: number }> = []
  if (mode === 'merge' && originals.length === 2 && input.length === 1 && input[0].chapters.length > 0 && originals[0].title === '第一卷' && originals[0].orderIndex === 1 && originals[0].summary === null && !existingChapters.some(chapter => chapter.volumeId === originals[0].id) && existingChapters.some(chapter => chapter.volumeId === originals[1].id) && normalizeImportTitle(originals[1].title) === normalizeImportTitle(input[0].title) && normalizeImportTitle(originals[0].title) !== normalizeImportTitle(input[0].title)) {
    retiredVolumes.push(originals.shift()!)
    movedVolumes.push({ id: originals[0].id, beforeOrderIndex: originals[0].orderIndex, orderIndex: 1 })
  }
  const newVolumes: ExistingVolume[] = []
  const renamedVolumes: Array<{ id: string; beforeTitle: string; title: string }> = []
  const claimed = new Set<string>(), archivedChapterIds = new Set<string>()
  const imported: Array<{ id: string; title: string; content: string; volumeId: string; orderIndex: number; orderInVolume: number }> = []
  if (!input.length) return { newVolumes, renamedVolumes, retiredVolumes, movedVolumes, volumeCount: 0, archivedChapterIds: [] as string[], chapters: imported, reorderedBefore: [] as ImportChapterPosition[], reorderedAfter: [] as ImportChapterPosition[], lastChapterTitle: [...existingChapters].sort((a, b) => b.orderIndex - a.orderIndex)[0]?.title ?? '' }
  const layout = new Map(originals.map(volume => [volume.id, existingChapters.filter(chapter => chapter.volumeId === volume.id).sort((a, b) => a.orderInVolume - b.orderInVolume || a.orderIndex - b.orderIndex || a.id.localeCompare(b.id))]))
  if (existingChapters.some(chapter => !layout.has(chapter.volumeId))) ambiguous()
  let volumeOrder = Math.max(0, ...originals.map(volume => volume.orderIndex))
  for (const volume of input) {
    const label = volumeLabel(volume.title)
    let candidates = originals.filter(existing => volumeLabel(existing.title).name === label.name)
    if (mode === 'append' && label.name === '正文卷' && originals.length) candidates = originals.slice(-1)
    if (!candidates.length && label.ordinal !== undefined) candidates = originals.filter(existing => {
      const other = volumeLabel(existing.title)
      return existing.orderIndex === label.ordinal && (label.tail ? other.tail === label.tail || other.ordinal === label.ordinal && !other.tail : other.ordinal === label.ordinal)
    })
    if (!candidates.length && label.name === '正文卷' && originals.length) {
      if (originals.length !== 1) ambiguous()
      candidates = originals
    }
    // A sole empty default volume is the empty-work destination. Technical
    // revisions also advance on restore/reordering and do not identify authorship.
    const placeholder = originals[0]
    if (!candidates.length && volume.chapters.length > 0 && label.ordinal === undefined && !claimed.size && originals.length === 1 && !existingChapters.length && placeholder.title === '第一卷' && placeholder.orderIndex === 1 && placeholder.summary === null) {
      candidates = [placeholder]
      renamedVolumes.push({ id: placeholder.id, beforeTitle: placeholder.title, title: volume.title })
    }
    if (candidates.length === 1 && candidates[0] === placeholder && originals.length === 1 &&
      !existingChapters.length && placeholder.title === '第一卷' && placeholder.summary === null &&
      label.ordinal === 1 && label.tail) {
      renamedVolumes.push({ id: placeholder.id, beforeTitle: placeholder.title, title: volume.title })
    }
    if (candidates.length > 1) ambiguous()
    const sameNew = mode === 'append' ? newVolumes.find(item => item.title === volume.title) : undefined
    const destination = candidates[0] ?? sameNew ?? { id: newId(), title: volume.title, orderIndex: ++volumeOrder }
    if (mode !== 'append' && claimed.has(destination.id)) ambiguous()
    claimed.add(destination.id)
    if (!candidates.length && !sameNew) { newVolumes.push(destination); layout.set(destination.id, []) }
    const old = layout.get(destination.id)!
    const replacements = new Map<string, ExistingChapter[]>(), additions: ExistingChapter[] = []
    const existing = new Set(mode === 'append' ? old.map(c => JSON.stringify([c.title, c.content])) : [])
    const sourceCounts = new Map<string, number>()
    for (const chapter of volume.chapters) { const key = sourceIdentity(chapter); sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1) }
    let lastMatchedPosition = -1
    for (const chapter of volume.chapters) {
      const key = sourceIdentity(chapter), matches = mode === 'append' ? [] : matchingChapters(old, chapter)
      if (matches.length > 1 || matches.length && sourceCounts.get(key)! > 1) ambiguous()
      const title = plainChapterTitle(chapter.title)
      if (!title) throw new DataAccessError(400, 'IMPORT_TITLE_INVALID', '章节标题不能为空，请在预览中补全章名。')
      if (mode === 'append') {
        const signature = JSON.stringify([title, chapter.content])
        if (existing.has(signature)) continue
        existing.add(signature)
      }
      const row = { id: newId(), title, content: chapter.content, volumeId: destination.id, orderIndex: 0, orderInVolume: 0 }
      imported.push(row)
      if (matches.length) {
        const position = old.findIndex(existing => existing.id === matches[0].id)
        if (position <= lastMatchedPosition) ambiguous()
        lastMatchedPosition = position
        archivedChapterIds.add(matches[0].id); replacements.set(matches[0].id, [...additions.splice(0), row])
      } else additions.push(row)
    }
    layout.set(destination.id, [...old.flatMap(chapter => replacements.get(chapter.id) ?? [chapter]), ...additions])
  }
  let orderIndex = 0
  const positions: ImportChapterPosition[] = []
  for (const volume of [...originals, ...newVolumes]) for (const [index, chapter] of (layout.get(volume.id) ?? []).entries()) positions.push({ id: chapter.id, volumeId: volume.id, orderIndex: ++orderIndex, orderInVolume: index + 1 })
  const byId = new Map(positions.map(position => [position.id, position]))
  const reordered = existingChapters.filter(chapter => !archivedChapterIds.has(chapter.id) && (chapter.orderIndex !== byId.get(chapter.id)!.orderIndex || chapter.orderInVolume !== byId.get(chapter.id)!.orderInVolume))
  return { newVolumes, renamedVolumes, retiredVolumes, movedVolumes, volumeCount: claimed.size, archivedChapterIds: [...archivedChapterIds],
    chapters: imported.map(chapter => ({ ...chapter, ...byId.get(chapter.id)! })),
    reorderedBefore: reordered.map(({ id, volumeId, orderIndex, orderInVolume }) => ({ id, volumeId, orderIndex, orderInVolume })),
    reorderedAfter: reordered.map(chapter => byId.get(chapter.id)!),
    lastChapterTitle: [...positions].reverse().map(position => imported.find(chapter => chapter.id === position.id) ?? existingChapters.find(chapter => chapter.id === position.id))[0]?.title ?? '',
  }
}
