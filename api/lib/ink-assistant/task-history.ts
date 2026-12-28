import type { Prisma } from '@prisma/client'
import { digest, sourceKey, type Source } from './catalog-access.js'
import type { LibraryQuery } from './catalog-query.js'
import type { LibraryPage } from './library.js'
import { historyPayloadTools, historyText, publicText } from './task-history-copy.js'
import { readRules, restriction } from './read-policy.js'
import { historyRows, keywordBatch, pageSize, type HistoryRow } from './task-history-rows.js'

type Db = Prisma.TransactionClient
type Ref = Extract<Source, { asset: 'task-history' }>
const categories = { user: '作者', assistant: '写作助手', attachment: '附件', tool: '工具', todo: '任务清单',
  permission: '待授权', failure: '中断记录' }
const width = 1200
function reference(row: HistoryRow): Ref {
  return { asset: 'task-history', id: row.id, thread: row.thread, novelId: row.novel,
    digest: digest([row.id, row.thread, row.novel, row.slot, row.kind, row.at, row.book, row.title, row.data]) }
}

async function visibleText(db: Db, owner: string, row: HistoryRow) {
  if (row.kind === 'attachment') {
    const { attachmentVisible } = await import('./task-history-file.js')
    if (!await attachmentVisible(db, owner, row)) return ''
  }
  const text = historyText(row)
  return text === '〔已隐藏〕' ? '' : text
}

type Rules = Awaited<ReturnType<typeof readRules>>
type Selected = HistoryRow & { copy?: string; limited?: boolean; readTools?: string[] }

function project(row: HistoryRow, rules: Rules): Selected {
  const readTools = historyPayloadTools(row)
  if (!readTools.length) return row
  if (!restriction(rules, readTools)) return { ...row, readTools }
  const { toolName, status } = row.data
  return { ...row, data: { toolName, status }, limited: true }
}

// A search hit on a private field would reveal it even if its text were
// replaced by a placeholder. Keep only the requested page in memory. Search
// newest-first for pages, oldest-first for a stable original-item reference.
async function selectRows(db: Db, owner: string, query: LibraryQuery, rules: Rules): Promise<Selected[]> {
  if (!query.keyword) return (await historyRows(db, owner, query)).map(row => project(row, rules))
  const keyword = query.keyword.toLowerCase()
  const item = query.taskHistory?.item
  const skip = (query.page - 1) * pageSize
  const selected: Selected[] = []
  let matches = 0
  let batches = 1
  for (let page = 1; page <= batches; page++) {
    const rows = await historyRows(db, owner, { ...query, page })
    if (page === 1) batches = Math.ceil((rows[0]?.total ?? 0) / keywordBatch)
    for (const source of rows) {
      const row = project(source, rules)
      if (row.limited) continue
      const copy = await visibleText(db, owner, row)
      if (!copy || !copy.split('〔已隐藏〕').some(field => field.toLowerCase().includes(keyword))) continue
      matches++
      if (item) {
        if (matches === item) return [{ ...row, copy, position: item, total: matches }]
      } else if (matches > skip && selected.length < pageSize) {
        selected.push({ ...row, copy, position: matches })
      }
    }
    if (rows.length < keywordBatch) break
  }
  return selected.map(row => ({ ...row, position: matches + 1 - row.position, total: matches }))
}

function excerpt(text: string, keyword: string | undefined, size: number) {
  const found = keyword ? text.toLowerCase().indexOf(keyword.toLowerCase()) : 0
  const start = Math.max(0, found - 48)
  return (start ? '…' : '') + text.slice(start, start + size) + (text.length > start + size ? '…' : '')
}

function original(text: string, page: number) {
  const start = (page - 1) * width
  const edge = (i: number) => /[\uDC00-\uDFFF]/u.test(text.charAt(i)) ? i - 1 : i
  return { 页码: page, 总页数: Math.ceil(text.length / width), 原文: text.slice(edge(start), edge(start + width)) }
}

export async function readTaskHistory(db: Db, owner: string, query: LibraryQuery, page: LibraryPage, rules: Rules) {
  const history = query.taskHistory!
  const { view, item, attachmentText } = history
  const rows = await selectRows(db, owner, attachmentText && !item ? { ...query, page: 1 } : query, rules)
  const singleFile = attachmentText && view === 'attachments' && (item || rows[0]?.total === 1)
  const total = rows[0]?.total
  const entries: Record<string, unknown>[] = []
  page.pins = []
  if (item && history.pins?.some(pin => pin.index === item) && !rows.length) { page.changed = true; return }
  for (const row of rows.reverse()) {
    const ref = reference(row)
    const key = digest(sourceKey(ref))
    const previous = history.pins?.find(pin => pin.index === row.position)
    if (previous && previous.key !== key) { page.changed = true; return }
    const text = row.copy ?? await visibleText(db, owner, row)
    if (!text) continue
    if (row.readTools) page.readTools = [...new Set([...(page.readTools ?? []), ...row.readTools])]
    const entry: Record<string, unknown> = {
      序号: row.position, 作品: publicText(row.book).slice(0, 80), 会话: publicText(row.title).slice(0, 80),
      时间: row.at, 类型: categories[row.kind],
    }
    if (singleFile && row.kind === 'attachment') {
      const { taskDocument } = await import('./task-history-file.js')
      const doc = await taskDocument(db, owner, row, query.page)
      if (doc.document) ref.document = doc.document
      entry.附件 = text
      entry.正文 = doc.facts ?? '附件无可读文字、已失效或需要作者另行授权。'
    } else if (item) entry.内容 = original(text, query.page)
    else entry.摘录 = excerpt(text, query.keyword, view === 'summary' ? 300 : 220)
    entries.push(entry)
    page.pins.push({ index: row.position, key })
    page.dependencies.push(ref)
  }
  if (query.session && query.novelId) {
    page.link = { sessionId: query.session, novelId: query.novelId }
    page.session = query.session
    page.dependencies.push(page.link)
  }
  page.facts.任务历史 = {
    分类: view, ...(item || singleFile ? {} : {
      页码: attachmentText ? 1 : query.page, ...(entries.length && total != null ? { 总数: total, 总页数: Math.ceil(total / pageSize) } : {}),
      顺序: '第 1 页最新，页内按时间排列。用相同查询条件和序号可回查。',
    }),
    ...(attachmentText && !singleFile && entries.length ? { 提示: '请作者先按序号选定一个附件。' } : {}),
    本页: entries, ...(!entries.length && { 提示: '此页没有匹配且可展示的记录。' }),
  }
}

// Recheck the exact message part, task and book before settling an answer
// and again on replay. No cleartext history is kept in the journal.
export async function verifyTaskHistory(db: Db, owner: string, refs: Ref[], active: Map<string, string>) {
  const keys = new Set<string>()
  const allowed = refs.filter(ref => active.get(ref.thread) === ref.novelId)
  if (!allowed.length) return keys
  const rules = await readRules(db, owner)
  if (restriction(rules, ['task_context_list', 'task_context_read'])) return keys
  const byHash = new Map<string, Ref[]>()
  for (const ref of allowed) {
    const list = byHash.get(ref.digest) ?? []
    list.push(ref)
    byHash.set(ref.digest, list)
  }
  const rows = await historyRows(db, owner, { page: 1 }, {
    ids: [...new Set(allowed.map(ref => ref.id))], sessions: [...new Set(allowed.map(ref => ref.thread))],
  })
  for (const source of rows) {
    const row = project(source, rules)
    const ref = reference(row)
    const matches = byHash.get(ref.digest)
    if (!matches || !await visibleText(db, owner, row)) continue
    for (const expected of matches) {
      if (expected.id !== ref.id || expected.thread !== ref.thread || expected.novelId !== ref.novelId) continue
      if (expected.document) {
        const { taskDocument } = await import('./task-history-file.js')
        const doc = await taskDocument(db, owner, row, 1, expected.document)
        if (doc.document !== expected.document) continue
      }
      keys.add(sourceKey(expected))
    }
  }
  return keys
}
