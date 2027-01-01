import { z } from 'zod'
import { inkTool, type ToolContext, type ToolResult } from './tool-contract.js'
import { DataAccessError } from '../prisma.js'
import type { InkFileLink } from '../../../shared/contracts/ink-assistant.js'
import { containsCredential } from './disclosure.js'

const target = { book: z.string().trim().min(1).max(120).optional(), current: z.literal(true).optional() }
const ordinal = z.int().positive().max(2147483647)
const exportArgs = z.strictObject({ ...target, orderIndex: ordinal.optional(), orderIndices: z.array(ordinal).min(1).max(500).optional(),
  volumeOrder: ordinal.optional(), includeChapters: z.boolean().optional(), includePlans: z.boolean().optional(), includeMemories: z.boolean().optional() })
function fail(reason: string): ToolResult {
  return { status: 'failed', data: { executed: false, reason } }
}

// Only an authenticated client can supply the File or choose to download.
// A provider never receives a local path, an attachment URL or a download grant.
async function prepare(ctx: ToolContext, args: z.infer<typeof exportArgs>, operation: 'import' | 'export'): Promise<ToolResult> {
  const { action, studio, owner, entry } = ctx
  if (operation === 'import' && action.localOriginals !== 1) return fail('请作者在本条消息选择一份原文件。不能从聊天文字或旧附件重建原件。')
  const { orderIndex, orderIndices, volumeOrder, includeChapters, includePlans, includeMemories } = args
  const selectors = [orderIndex, orderIndices, volumeOrder].filter(Boolean).length
  if (selectors > 1 || selectors && (includeChapters === false || includePlans || includeMemories) ||
      orderIndices && new Set(orderIndices).size !== orderIndices.length || includeChapters === false && !includePlans && !includeMemories) {
    return fail('请核对导出范围。指定章节或卷时只导出所选正文，排除正文时请指定计划或记忆。')
  }
  const reads = ['account_novels', operation === 'export' ? 'novel_export' : 'novel_import',
    ...(operation === 'export' && includeChapters !== false ? ['chapter_read'] : []), ...(args.includePlans ? ['plan_read'] : []),
    ...(args.includeMemories ? ['memory_search'] : [])]
  if (!!args.current === !!args.book || !await studio.accountAllowed(owner, reads)) return fail('请核对唯一目标作品与操作权限。')
  const ids = args.book ? await studio.booksNamed(owner, args.book) : action.novelId ? [action.novelId] : []
  if (ids.length !== 1) return fail('作品不唯一或不存在，请作者打开目标作品。')
  const [novelId] = ids
  const visible = await studio.readable(owner, { books: new Set(ids), sessions: new Set(), chapters: new Set() })
  const title = visible.names?.get(novelId)
  if (!title || !visible.books.has(novelId) || containsCredential(title) || args.book && title !== args.book) return fail('作品已变化或不可访问。')
  const ref = { kind: 'workFile' as const, turnId: entry.turn.id, novelId, title }
  let link: InkFileLink
  if (operation === 'export' && args.orderIndex) {
    if (!studio.readProse) return fail('当前不可核对章节。')
    try {
      const { chapter, book } = await studio.readProse(owner, novelId, args.orderIndex, novelId === action.novelId ? action.sessionId : undefined)
      if (!chapter || chapter.orderIndex !== args.orderIndex || book !== title || containsCredential(chapter.title)) return fail('没有匹配的章节，请核对全书章序。')
      link = { ...ref, operation, chapterId: chapter.id, chapterTitle: chapter.title }
      ;(entry.dependencies ??= []).push({ novelId, chapterId: chapter.id, savedAt: chapter.updatedAt.getTime() })
    } catch (err) {
      if (!(err instanceof DataAccessError)) throw err
      return fail('无法核对章节或读取权限。')
    }
  } else if (operation === 'export' && (orderIndices || volumeOrder)) {
    if (!studio.exportChapters) return fail('当前不可核对章节。')
    try {
      const range = orderIndices ? { orderIndices } : { volumeOrder: volumeOrder! }
      const { book, chapters } = await studio.exportChapters(owner, novelId, range, novelId === action.novelId ? action.sessionId : undefined)
      const found = new Set(chapters.map(chapter => chapter.orderIndex))
      if (book !== title || !chapters.length || orderIndices && (chapters.length !== orderIndices.length ||
          orderIndices.some(index => !found.has(index)))) return fail('所选章节或卷不存在，未扩大导出范围。')
      link = { ...ref, operation, chapterIds: chapters.map(chapter => chapter.id),
        chapterTitle: volumeOrder ? '第' + volumeOrder + '卷' : '所选' + chapters.length + '章' }
      for (const chapter of chapters) (entry.dependencies ??= []).push({ novelId, chapterId: chapter.id, savedAt: chapter.updatedAt.getTime() })
    } catch (err) {
      if (!(err instanceof DataAccessError)) throw err
      return fail('无法核对章节或读取权限。')
    }
  } else if (operation === 'export') {
    link = { ...ref, operation, ...(includeChapters === false && { includeChapters: false }),
      ...(includePlans && { includePlans: true }), ...(includeMemories && { includeMemories: true }) }
  } else link = { ...ref, operation }
  entry.readTools = [...new Set([...entry.readTools ?? [], ...reads])]
  ;(entry.dependencies ??= []).push({ novelId, book: true })
  return { reply: { text: '', links: [link] }, data: { book: title, executed: false,
    ...(link.operation === 'export' && link.chapterTitle && { chapter: link.chapterTitle }),
    next: operation === 'import' ? '已提供导入入口，作者核对原件与目标后确认，创作区才会解析并分类追加，尚未导入。'
      : '已提供导出入口，作者点击后才保存并显示文件位置。不得声称已保存、猜路径或另发链接。' } }
}

export const fileTools = [
  inkTool('novel_import', '作品文件', '作者明确要求将本条的一份本机原件导入作品时，生成创作区导入入口。book 精确书名或 current=true。参考、学习或只读文件不导入。',
    z.strictObject(target), 'confirm', (ctx, args) => prepare(ctx, args, 'import')),
  inkTool('novel_export', '作品文件', '作者要导出时生成可点击的文件入口。book 精确书名或 current=true。指定部分正文仅选一个参数，单章 orderIndex、多章 orderIndices 用全书章序，整卷 volumeOrder 用卷序，均从1起。整书默认仅正文，明确要计划、记忆才加选 includePlans、includeMemories，仅导出这些资料时 includeChapters=false。不会生成付费发布建议。',
    exportArgs, 'read', (ctx, args) => prepare(ctx, args, 'export')),
]
