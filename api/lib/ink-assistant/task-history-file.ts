import { createHash } from 'node:crypto'
import path from 'node:path'
import { Prisma } from '@prisma/client'
import { assertManagedAttachmentAccess, readAuthorizedAgentAttachment } from '../agent-attachment-storage.js'
import { readPersonalizationRules } from '../agent/personalization.js'
import { digest } from './catalog-access.js'
import { publicText } from './task-history-copy.js'
import type { HistoryRow } from './task-history-rows.js'
import { fileVersion } from './task-history-object.js'

type Db = Prisma.TransactionClient
type Fragment = { document?: string; facts?: Record<string, unknown> }
const width = 1200

// A historical read_file card is a visible excerpt, never a source of
// authority. Bind its URL to the selected user attachment in this thread.
async function savedCard(db: Db, owner: string, row: HistoryRow, url: string, page: number, body = false) {
  // On a metadata lookup only the ID, source row version, slot and count
  // may leave PostgreSQL. Never fetch the excerpt to prepare an offer.
  const [card] = await db.$queryRaw<{ id: string; version: string; slot: number; excerpt?: string; total: number }[]>`
    SELECT m.id, m.xmin::text AS version, p.slot::int AS slot, (count(*) OVER ())::int AS total
      ${body ? Prisma.sql`, part#>>'{display,markdown}' AS excerpt` : Prisma.empty}
    FROM agent_messages m JOIN agent_runs r ON r.id = m.run_id AND r.session_id = m.session_id
      JOIN agent_sessions s ON s.id = r.session_id AND s.user_id = r.user_id AND s.novel_id = r.novel_id
      JOIN novels n ON n.id = r.novel_id AND n.author_id = r.user_id
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.parts) = 'array' THEN m.parts ELSE '[]'::jsonb END)
        WITH ORDINALITY AS p(part,slot)
    WHERE r.user_id = ${owner} AND r.session_id = ${row.thread} AND r.novel_id = ${row.novel}
      AND s.status = 'active' AND s.spawned_from_run_id IS NULL AND n.status <> 'archived'
      AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
      AND m.role = 'assistant' AND part->>'type' = 'tool-call' AND part->>'toolName' = 'read_file'
      AND part->>'status' = 'success' AND part->>'subagentCallId' IS NULL AND COALESCE(part->>'hidden','false') <> 'true'
      AND COALESCE(part->>'preparing','false') <> 'true' AND part#>>'{args,url}' = ${url}
      AND part#>>'{display,kind}' = 'markdown' AND jsonb_typeof(part#>'{display,markdown}') = 'string'
    ORDER BY m.created_at,m.id,p.slot LIMIT 1 OFFSET ${page - 1}`
  if (!card?.version || !card.id || !card.slot) return
  return { version: digest([owner, url, page, card.id, card.version, card.slot, card.total]), card }
}

export type DocumentVersion = { kind: 'saved' | 'file'; stamp: string }
export async function documentVersion(db: Db, owner: string, row: HistoryRow, page: number): Promise<DocumentVersion | undefined> {
  const url = row.data.url
  if (row.data.kind !== 'file' || typeof url !== 'string') return
  const version = await fileVersion(db, owner, url)
  if (!version) return
  if (version !== 'missing') return { kind: 'file', stamp: version }
  const saved = await savedCard(db, owner, row, url, page)
  if (saved) return { kind: 'saved', stamp: saved.version }
}

export async function attachmentVisible(db: Db, owner: string, row: HistoryRow) {
  if (typeof row.data.url !== 'string') return false
  try { await assertManagedAttachmentAccess(row.data.url, owner, db); return true }
  catch { return false }
}

export async function taskDocument(db: Db, owner: string, row: HistoryRow, page: number, version: DocumentVersion): Promise<Fragment> {
  const { url, kind } = row.data
  if (typeof url !== 'string' || kind !== 'file') return {}
  const rules = await readPersonalizationRules(owner, db, 'share')
  if (rules.some(r => r.toolName === 'read_file' && r.permission !== 'allow')) return {}
  if (version.kind === 'saved') {
    const saved = await savedCard(db, owner, row, url, page, true)
    if (!saved || saved.version !== version.stamp || !saved.card.excerpt) return {}
    return { document: digest(saved.card), facts: {
      来源: '原文件缺失，仅有会话中已展示的节选，按读取时间排序', 页码: page, 总页数: saved.card.total,
      节选: publicText(saved.card.excerpt).slice(0, 2100),
    } }
  }
  let bytes: Buffer
  try { bytes = await readAuthorizedAgentAttachment(url, owner, db) }
  catch { return {} }
  if (await fileVersion(db, owner, url) !== version.stamp) return {}
  const document = createHash('sha256').update(bytes).digest('hex')
  try {
    const { readChatAttachment } = await import('../agent/tools/document-attachment.js')
    const start = (page - 1) * width
    // Include a small boundary on both sides for redaction. No URLs, images
    // or internal parser diagnostics are passed to the model.
    let offset = Math.max(0, start - 80)
    const signal = AbortSignal.timeout(4500)
    const load = () => readChatAttachment(bytes, path.basename(url), url, offset, signal, width + 162)
    const body = await load().catch(error => {
      if (!offset || (error as { code?: string })?.code !== 'VALIDATION_ERROR') throw error
      offset--
      return load()
    })
    if (!body.totalChars || start >= body.totalChars) return {}
    const guarded = publicText(body.text)
    const from = start - offset, end = from + width
    const low = (index: number) => /[\uDC00-\uDFFF]/u.test(guarded.charAt(index)) ? 1 : 0
    return { document, facts: { 来源: '原附件文字层', 页码: page, 总页数: Math.ceil(body.totalChars / width),
      原文: guarded.slice(from - low(from), end - low(end)) } }
  } catch { return {} }
}
