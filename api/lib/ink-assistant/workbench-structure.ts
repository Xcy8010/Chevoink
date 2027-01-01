import type { Prisma } from '@prisma/client'
import { plainChapterTitle } from '../../../shared/structure/chapter-title.js'
import { activeChapterScope, activeVolumeWhere, recalculateNovelStats, updateActiveChapter } from '../data/internal.js'
import { createVolumeData, updateVolumeData, moveVolumeData, deleteVolumeData, moveChapterData, splitChapterData,
  placeCreatedChapter, resolveChapterPlacement, getStructureReportData } from '../data/volume.js'
import { chapterIndex } from './workbench-read.js'
import { conflict, type Command, type Saved } from './workbench-input.js'

export async function adjustStructure(tx: Prisma.TransactionClient, owner: string, novelId: string,
  command: Pick<Extract<Command, { change: unknown }>, 'change' | 'source'>, targets: string[]): Promise<Saved> {
  const c = command.change
  const volumes = await tx.volume.findMany({ where: { novelId, ...activeVolumeWhere }, orderBy: { orderIndex: 'asc' } })
  const chapters = await chapterIndex(tx, owner, novelId)
  if (!(await getStructureReportData(owner, novelId, tx)).valid) conflict()
  const volume = 'volumeOrder' in c ? volumes.find(v => v.orderIndex === c.volumeOrder && targets.includes(v.id)) : undefined
  const chapter = 'chapterOrder' in c ? chapters.find(ch => ch.orderIndex === c.chapterOrder && targets.includes(ch.id)) : undefined
  async function savedChapter(id: string): Promise<Saved> {
    const saved = await tx.chapter.findFirstOrThrow({ where: { id, authorId: owner, ...activeChapterScope(novelId) },
      select: { title: true, orderIndex: true, updatedAt: true } })
    return { chapterId: id, title: saved.title, savedAt: saved.updatedAt.getTime(), data: { title: saved.title, chapterOrder: saved.orderIndex } }
  }
  switch (c.action) {
    case 'volume_create': {
      if (c.position && c.position > volumes.length + 1 || volumes.some(v => v.title === c.title)) conflict()
      const item = await createVolumeData(owner, novelId, c, tx)
      return { data: { title: item.title, volumeOrder: item.orderIndex } }
    }
    case 'volume_update': {
      if (!volume || c.title === undefined && c.summary === undefined || c.title && volumes.some(v => v.id !== volume.id && v.title === c.title)) conflict()
      const item = await updateVolumeData(owner, novelId, volume.id, { title: c.title, summary: c.summary, expectedRevision: volume.revision }, tx)
      if (!item) conflict()
      return { data: { title: item.title, volumeOrder: item.orderIndex } }
    }
    case 'volume_move': {
      if (!volume || c.position > volumes.length) conflict()
      const item = await moveVolumeData(owner, novelId, volume.id, { position: c.position, expectedRevision: volume.revision }, tx)
      if (!item) conflict()
      return { data: { title: item.title, volumeOrder: item.orderIndex } }
    }
    case 'volume_delete': {
      if (!volume || c.originalTitle !== volume.title || chapters.some(ch => ch.volumeId === volume.id) ||
          !await deleteVolumeData(owner, novelId, volume.id, tx)) conflict()
      return { data: { removedEmptyVolume: volume.title } }
    }
    case 'chapter_create': {
      const title = plainChapterTitle(c.title)
      if (!volume || !title || chapters.some(ch => ch.title === title)) conflict()
      const placement = await resolveChapterPlacement(tx, novelId, volume.id, c.position)
      if (placement.position !== c.position - 1) conflict()
      const created = await tx.chapter.create({ data: { novelId, authorId: owner, title, content: '', wordCount: 0,
        status: 'draft', volumeId: volume.id, orderInVolume: -(placement.count + 1), orderIndex: -(chapters.length + 1) } })
      await placeCreatedChapter(tx, novelId, created, volume.id, placement.position)
      await recalculateNovelStats(tx, novelId)
      return savedChapter(created.id)
    }
    case 'chapter_rename': {
      const title = plainChapterTitle(c.title)
      if (!chapter || !title) conflict()
      if (title !== chapter.title) {
        await updateActiveChapter(tx, { id: chapter.id, authorId: owner, novelId, revision: chapter.revision },
          { title, revision: { increment: 1 } })
        await recalculateNovelStats(tx, novelId)
      }
      return savedChapter(chapter.id)
    }
    case 'chapter_move': {
      if (!chapter || !volume || c.position > 1 + chapters.filter(ch => ch.volumeId === volume.id && ch.id !== chapter.id).length) conflict()
      const item = await moveChapterData(owner, novelId, chapter.id, { targetVolumeId: volume.id,
        position: c.position, expectedRevision: chapter.revision }, tx)
      if (!item) conflict()
      return savedChapter(chapter.id)
    }
    case 'chapter_split': {
      if (!chapter || command.source?.id !== chapter.id || command.source.revision !== chapter.revision) conflict()
      const text = await tx.chapter.findFirstOrThrow({ where: { ...activeChapterScope(novelId), id: chapter.id, authorId: owner }, select: { content: true } })
      const splitOffset = text.content.indexOf(c.secondStartsWith)
      if (splitOffset <= 0 || !text.content.slice(0, splitOffset).trim() || !text.content.slice(splitOffset).trim() ||
          text.content.indexOf(c.secondStartsWith, splitOffset + 1) !== -1) conflict()
      const item = await splitChapterData(owner, novelId, chapter.id, { splitOffset, expectedRevision: chapter.revision, newChapterTitle: c.title }, tx)
      if (!item) conflict()
      const saved = await savedChapter(item.first.id)
      return { ...saved, data: { first: saved.data, second: { title: item.second.title, chapterOrder: item.second.orderIndex } } }
    }
    default: return conflict()
  }
}
