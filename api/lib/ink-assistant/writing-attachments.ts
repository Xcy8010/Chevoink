import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { z } from 'zod'

import {
  AGENT_FILE_EXTENSIONS, MAX_AGENT_FILE_BYTES_DOC, MAX_AGENT_FILE_BYTES_PDF, MAX_AGENT_IMAGE_BYTES,
  type AgentAttachmentMeta,
} from '../../../shared/contracts/agent-attachments.js'
import { startAgentLoopRunSchema } from '../../../shared/contracts/schemas.js'
import {
  isManagedAttachmentOwnedBy, MANAGED_AGENT_ATTACHMENT_PREFIX, readAuthorizedAgentAttachment,
} from '../agent-attachment-storage.js'
import { DataAccessError } from '../prisma.js'

export type BoundWritingAttachment = AgentAttachmentMeta & { size: number; sha256: string }

const group = startAgentLoopRunSchema.shape.attachments.unwrap().min(1)
const uploadId = z.uuidv4()
const digest = (input: Buffer | string) => createHash('sha256').update(input).digest('hex')
const invalid = () => new DataAccessError(400, 'VALIDATION_ERROR', '附件无效或已变化，请重新选择原件后再交办。')

// Only the typed instruction can authorize work. Keep the original opaque
// here. Decoding, import review and private style approval belong to Studio.
function matchesFormat(extension: string, data: Buffer) {
  switch (extension) {
    case 'webp': return data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP'
    case 'png': return data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    case 'jpg': return data.subarray(0, 3).toString('hex') === 'ffd8ff'
    case 'pdf': return data.subarray(0, 5).toString('latin1') === '%PDF-'
    case 'docx':
    case 'zip': return data.length >= 4 && [0x04034b50, 0x06054b50, 0x08074b50].includes(data.readUInt32LE(0))
    case 'doc': return data.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1'
    case 'txt':
    case 'md': return true
    default: return false
  }
}

function validate(owner: string, item: AgentAttachmentMeta, seen: Set<string>) {
  const { id, kind, name, url, size } = item
  if (!uploadId.safeParse(id).success || id !== id.toLowerCase() || seen.has(id) || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}/\\]/u.test(name)) throw invalid()
  seen.add(id)
  const extension = extname(url).slice(1)
  // A new hand-off needs a current, owner-scoped upload. Reviewed historical
  // grants for old messages do not confer a new assignment on this user.
  if (!isManagedAttachmentOwnedBy(url, owner) || url !== MANAGED_AGENT_ATTACHMENT_PREFIX + owner + '/' + id + '.' + extension) throw invalid()
  if (kind === 'file') {
    if (!(AGENT_FILE_EXTENSIONS as readonly string[]).includes(extension) || extname(name).slice(1).toLowerCase() !== extension) throw invalid()
  } else if (!['png', 'jpg', 'webp'].includes(extension)) throw invalid() // upload can transcode to WebP
  const limit = kind === 'image' ? MAX_AGENT_IMAGE_BYTES : extension === 'pdf' ? MAX_AGENT_FILE_BYTES_PDF : MAX_AGENT_FILE_BYTES_DOC
  if (!size || size > limit) throw invalid()
  return { id, kind, name, url, size, extension }
}

export async function bindWritingAttachments(tx: Prisma.TransactionClient, owner: string,
  items: readonly AgentAttachmentMeta[]): Promise<BoundWritingAttachment[]> {
  const parsed = group.safeParse(items)
  if (!parsed.success) throw invalid()
  const seen = new Set<string>()
  const uploads = parsed.data.map(item => validate(owner, item, seen))
  const result: BoundWritingAttachment[] = []
  // Read one bounded file at a time, via the same ownership and symlink
  // checks as the tools. Only its digest and native metadata enter the journal.
  for (const { extension, ...item } of uploads) {
    const data = await readAuthorizedAgentAttachment(item.url, owner, tx)
    if (data.length !== item.size || !matchesFormat(extension, data)) throw invalid()
    result.push({ ...item, sha256: digest(data) })
  }
  return result
}

// JSONB does not preserve object key order. The author's chosen sequence is
// significant, including when two different uploads have the same name.
export function writingAttachmentKey(items: readonly BoundWritingAttachment[]) {
  return digest(JSON.stringify(items.map(({ id, kind, name, url, size, sha256 }) => [id, kind, name, url, size, sha256])))
}

export function writingAttachmentMeta(items: readonly BoundWritingAttachment[]): AgentAttachmentMeta[] {
  return items.map(({ id, kind, name, url, size }) => ({ id, kind, name, url, size }))
}

export async function verifyWritingAttachments(tx: Prisma.TransactionClient, owner: string,
  items: readonly BoundWritingAttachment[]): Promise<boolean> {
  try {
    const fresh = await bindWritingAttachments(tx, owner, items)
    return writingAttachmentKey(fresh) === writingAttachmentKey(items)
  } catch (error) {
    // Never convert a storage outage or an unknown result into a definitive
    // rejection. The same request id must remain available for reconciliation.
    if (error instanceof DataAccessError && error.status >= 400 && error.status < 500) return false
    throw error
  }
}
