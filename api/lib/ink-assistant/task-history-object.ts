import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Prisma } from '@prisma/client'
import { assertManagedAttachmentAccess, getAgentAttachmentDirectory } from '../agent-attachment-storage.js'
import { digest } from './catalog-access.js'

// Managed uploads receive fresh object names. A name by itself cannot bind
// a preview to the same filesystem object. No handle or body is opened here.
export async function fileVersion(db: Prisma.TransactionClient, owner: string, url: string) {
  try {
    const { diskPath, contentSha256 } = await assertManagedAttachmentAccess(url, owner, db)
    const root = getAgentAttachmentDirectory()
    const file = await lstat(diskPath, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!file) return 'missing'
    if (!file.isFile() || !file.ino || file.size <= 0n ||
        await realpath(diskPath) !== path.join(await realpath(root), path.relative(root, diskPath))) return
    return digest([owner, url, contentSha256,
      ...[file.dev, file.ino, file.size, file.birthtimeNs, file.ctimeNs, file.mtimeNs].map(String)])
  } catch { return }
}
