import { randomUUID } from 'node:crypto'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'

import { PROFILE_IMAGE_MAX_BYTES, PROFILE_IMAGE_MAX_MB } from '../../shared/contracts/api.js'
import { env } from '../config/env.js'
import { allowPublicUploadDirectory, writePublicUploadFile } from './public-upload-files.js'
import { transcodeAvatarImage, type TranscodedImage } from './image-transcode.js'
import { DataAccessError } from './prisma.js'

const MANAGED_AVATAR_PREFIX = '/api/uploads/avatars/'

const MIME_TO_EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const

type SupportedAvatarMimeType = keyof typeof MIME_TO_EXTENSION

function getUploadsRoot() {
  return env.appEnv === 'production'
    ? path.resolve(process.cwd(), '..', '..', 'shared', 'uploads')
    : path.resolve(process.cwd(), '.local-storage', 'uploads')
}

function getAvatarDirectory() {
  return path.join(getUploadsRoot(), 'avatars')
}

function parseAvatarDataUrl(dataUrl: string): { mimeType: SupportedAvatarMimeType; buffer: Buffer } {
  const normalized = dataUrl.trim()
  const matched = normalized.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/)

  if (!matched) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '头像仅支持 PNG、JPG 或 WebP 图片。')
  }

  const mimeType = matched[1] as SupportedAvatarMimeType
  const buffer = Buffer.from(matched[2], 'base64')

  if (!buffer.length) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '头像图片不能为空。')
  }

  if (buffer.byteLength > PROFILE_IMAGE_MAX_BYTES) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', `头像图片不能超过 ${PROFILE_IMAGE_MAX_MB}MB。`)
  }

  return { mimeType, buffer }
}

export function getUploadsStaticDirectory() {
  return getUploadsRoot()
}

async function avatarDirectoryForWrite() {
  const avatarDirectory = getAvatarDirectory()
  await mkdir(avatarDirectory, { recursive: true })
  await allowPublicUploadDirectory(avatarDirectory)
  return avatarDirectory
}

// Publish only the already-transcoded bytes the owner previewed. Never
// re-encode a preview or leave a half-written main/thumbnail pair behind.
export async function storePreparedAvatar({ main, thumb }: TranscodedImage, reserve?: (url: string) => Promise<void>): Promise<string> {
  if ([main, thumb].some(value => value.length < 12 || value.length > PROFILE_IMAGE_MAX_BYTES ||
      value.toString('ascii', 0, 4) !== 'RIFF' || value.toString('ascii', 8, 12) !== 'WEBP')) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '头像图片不可用。')
  }
  const filename = `${randomUUID()}.webp`
  const url = `${MANAGED_AVATAR_PREFIX}${filename}`
  // A journal transaction can bind its conditional update first, so a stale
  // confirmation never creates a public file. A write failure aborts the tx.
  await reserve?.(url)
  const avatarDirectory = await avatarDirectoryForWrite()
  try {
    await writePublicUploadFile(path.join(avatarDirectory, filename), main)
    await writePublicUploadFile(path.join(avatarDirectory, filename.replace(/\.webp$/, '.thumb.webp')), thumb)
    return url
  } catch (error) {
    await removeManagedAvatar(url).catch(() => undefined)
    throw error
  }
}

export async function storeAvatarDataUrl(dataUrl: string): Promise<string> {
  const { mimeType, buffer } = parseAvatarDataUrl(dataUrl)
  // 优先 sharp 转 WebP（trim+flatten+缩放）+ 缩略图；失败时降级原样落盘
  const transcoded = await transcodeAvatarImage(buffer)
  if (transcoded) return storePreparedAvatar(transcoded)

  const avatarDirectory = await avatarDirectoryForWrite()
  const extension = MIME_TO_EXTENSION[mimeType]
  const filename = `${randomUUID()}.${extension}`
  await writePublicUploadFile(path.join(avatarDirectory, filename), buffer)

  return `${MANAGED_AVATAR_PREFIX}${filename}`
}

export async function removeManagedAvatar(avatarUrl: string | null | undefined): Promise<void> {
  if (!avatarUrl) {
    return
  }

  const pathname = avatarUrl.startsWith('http')
    ? new URL(avatarUrl).pathname
    : avatarUrl

  if (!pathname.startsWith(MANAGED_AVATAR_PREFIX)) {
    return
  }

  const filename = path.basename(pathname)
  const avatarFilePath = path.join(getAvatarDirectory(), filename)

  // 同步清理约定式命名的缩略图（存在才删，失败不阻断）
  if (filename.endsWith('.webp')) {
    await unlink(path.join(getAvatarDirectory(), filename.replace(/\.webp$/, '.thumb.webp'))).catch((): undefined => undefined)
  }

  try {
    await unlink(avatarFilePath)
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException
    if (nodeError.code !== 'ENOENT') {
      throw error
    }
  }
}
