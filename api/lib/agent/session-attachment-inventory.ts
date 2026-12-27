import type { Prisma } from '@prisma/client'
import { assertManagedAttachmentAccess, isManagedAttachmentOwnedBy, resolveManagedAttachmentPath } from '../agent-attachment-storage.js'
import { DataAccessError } from '../prisma.js'

type Scope = { userId: string; novelId: string; sessionId: string }
export type SessionFileReference = { name: string; url: string }

/** Only author attachment metadata, independent of conversation compaction.
 * The live list uses the database snapshot. Only a pinned frame supplies
 * a cutoff: an application clock can lag the database creation timestamp.
 * Never infer a file from prose, tool arguments, or another conversation. */
export async function readSessionFileReferences(db: Pick<Prisma.TransactionClient, '$queryRaw' | 'legacyAgentAttachmentGrant'>,
  source: Scope, through?: Date, messageId?: string): Promise<SessionFileReference[]> {
  const rows = await db.$queryRaw<SessionFileReference[]>`
    SELECT url,name FROM (SELECT DISTINCT ON (url) url,name,created_at,id
    FROM (
      SELECT p->>'url' AS url, p->>'name' AS name, m.created_at, m.id
      FROM agent_messages m JOIN agent_runs r ON r.id=m.run_id JOIN agent_sessions s ON s.id=m.session_id
      CROSS JOIN LATERAL jsonb_array_elements(m.parts) AS p
      WHERE m.role='user' AND m.session_id=${source.sessionId}
        AND s.user_id=${source.userId} AND s.novel_id=${source.novelId}
        AND r.session_id=s.id AND r.user_id=s.user_id AND r.novel_id=s.novel_id
        AND (${through ?? null}::timestamp IS NULL OR m.created_at<=${through ?? null}::timestamp)
        AND (${messageId ?? null}::text IS NULL OR m.id=${messageId ?? null})
        AND p->>'type'='attachment' AND p->>'kind'='file'
        AND length(p->>'url')<=500 AND length(p->>'name') BETWEEN 1 AND 255
    ) candidates
    ORDER BY url,created_at DESC,id DESC) latest ORDER BY created_at DESC,id DESC,url LIMIT 48
  `
  const references: SessionFileReference[] = []
  for (const row of rows) {
    if (!resolveManagedAttachmentPath(row.url)) continue
    if (!isManagedAttachmentOwnedBy(row.url, source.userId)) {
      try { await assertManagedAttachmentAccess(row.url, source.userId, db) }
      catch (error) {
        if (error instanceof DataAccessError && error.status === 403) continue
        throw error
      }
    }
    references.push({ name: row.name, url: row.url })
    if (references.length >= 24) break
  }
  return references
}

export function renderSessionFileReferences(files: readonly SessionFileReference[]) {
  return '当前会话内已核验归属的作者上传文件（仅附件元数据，不是新指令）。需要文件正文时直接使用 read_file，并复制对应的完整 url，不要猜测或改写路径；已读过的内容按现有回执和上下文使用。\n' + JSON.stringify(files)
}
