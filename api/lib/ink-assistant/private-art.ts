import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { resolveReadable, type StudioBridge } from './workspace.js'
import { readableSource } from './history.js'
import type { RecordEntry } from './store.js'
import type { CoverAsset } from '../../../shared/contracts/index.js'
import { MAX_MANUAL_NOVEL_COVER_BYTES } from '../../../shared/contracts/models.js'

class InvalidIllustration extends Error {}
export function undeliverableArt(error: unknown) {
  return error instanceof InvalidIllustration || error instanceof Error &&
    ['PUBLIC_BODY_TOO_LARGE', 'PUBLIC_BODY_EMPTY'].includes(error.message)
}
const bound = MAX_MANUAL_NOVEL_COVER_BYTES
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const picturePath = (id: string) => '/api/ink-assistant/pictures/' + z.uuid().parse(id)
export const coverPath = (id: string) => '/api/ink-assistant/covers/' + z.uuid().parse(id)
export const validPreview = (asset: { id: string; url: string }) =>
  z.uuid().safeParse(asset.id).success && picturePath(asset.id) === asset.url
export const currentCoverPath = (url: string) =>
  url.startsWith('/api/ink-assistant/covers/') && z.uuid().safeParse(url.slice('/api/ink-assistant/covers/'.length)).success

export const uploadPath = (id: string, secondary = false) =>
  '/api/ink-assistant/uploads/' + z.uuid().parse(id) + (secondary ? '-aux' : '')
async function allowedSource(tx: Prisma.TransactionClient, owner: string, source?: RecordEntry) {
  if (!source || source.hidden) return false
  const studio: Pick<StudioBridge, 'readable' | 'accountAllowed' | 'contextRefLabels' | 'communityReadable' | 'memoryAccess'> = {
    contextRefLabels: async (user, refs) => (await import('../agent/context-refs.js')).contextRefLabels(user, refs, tx),
    communityReadable: async (user, refs) => (await import('./community-access.js')).readableCommunity(tx, user, refs),
    memoryAccess: async user => (await import('./global-memory.js')).memoryAccess(tx, user),
    readable: (user: string, refs: Parameters<typeof resolveReadable>[2]) => resolveReadable(tx, user, refs),
    accountAllowed: async (user: string, tools: string[]) => (await import('./account-context.js')).accountToolsAllowed(tx, user, tools),
  }
  return !!await readableSource(studio, owner, source)
}

export async function readUpload(tx: Prisma.TransactionClient, owner: string, path: string) {
  const id = path.slice('/api/ink-assistant/uploads/'.length, '/api/ink-assistant/uploads/'.length + 36)
  if (!z.uuid().safeParse(id).success || (path !== uploadPath(id) && path !== uploadPath(id, true))) return
  const [row] = await tx.$queryRaw<{ data: Uint8Array | null; source: RecordEntry }[]>`
    SELECT CASE WHEN ${path === uploadPath(id, true)} THEN secondary ELSE attachment END AS data, data AS source
    FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${id}::uuid AND data->'turn'->>'image' = ${uploadPath(id)}
  `
  if (row?.data?.length && await allowedSource(tx, owner, row.source)) return Buffer.from(row.data)
}

// Browser input can only be a bounded WebP data URL. Remote images can
// originate solely from sealed provider results. Re-encode single frames.
export async function decodePrivateArt(source: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  let input: Buffer
  if (source.startsWith('data:')) {
    if (source.length > Math.ceil(bound / 3) * 4 + 48) throw new InvalidIllustration('Unusable illustration')
    const payload = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(source)
    if (!payload) throw new InvalidIllustration('Unusable illustration')
    input = Buffer.from(payload[1], 'base64')
  } else {
    // A malformed original address cannot be recovered by re-fetching. A
    // transient transport or redirect error must still keep its receipt.
    const { getPublicHttpBytes, parsePublicHttpUrl } = await import('../public-http.js')
    try { parsePublicHttpUrl(source) } catch { throw new InvalidIllustration('Invalid illustration address') }
    input = (await getPublicHttpBytes(source, { signal, maxBytes: bound, timeoutMs: 60000, allowHttp: false })).bytes
  }
  if (input.length < 12 || input.length > bound ||
      !(input.readUInt32BE(0) === 0x89504e47 || input.readUInt16BE(0) === 0xffd8 ||
        input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP')) throw new InvalidIllustration('Unusable illustration')
  const { default: sharp } = await import('sharp')
  const image = sharp(input, { limitInputPixels: 16777216, failOn: 'error' })
  const invalid = (error: unknown): never => {
    if (error instanceof Error && /corrupt|unsupported image|truncat|invalid|bad header|pixel limit|premature|not a known file|not a valid|libpng|libjpeg|jpegload|pngload|webpload|VipsJpeg|VipsPng/iu.test(error.message)) {
      throw new InvalidIllustration('Unreadable illustration')
    }
    throw error
  }
  const meta = await image.metadata().catch(invalid)
  if (!['png', 'jpeg', 'webp'].includes(meta.format) || (meta.pages ?? 1) > 1) throw new InvalidIllustration('Unusable illustration')
  const result = await image.rotate().webp({ quality: 94 }).toBuffer({ resolveWithObject: true }).catch(invalid)
  if (!result.data.length || result.data.length > bound) throw new InvalidIllustration('Unusable illustration')
  signal?.throwIfAborted()
  return { bytes: result.data, digest: digest(result.data), width: result.info.width, height: result.info.height }
}

export async function admitDrawing(tx: Prisma.TransactionClient, owner: string, operation: string) {
  const rows = await tx.$queryRaw<{ active: boolean }[]>`
    SELECT NOT dismissed AS active FROM ink_assistant_drawings
    WHERE owner = ${owner} AND operation_id = ${operation} FOR UPDATE
  `
  return rows[0]?.active === true
}

// Persist the exact private bytes in the original image settlement. No
// publicly routable cover or static file exists at generation time.
export async function sealPrivateArt(tx: Prisma.TransactionClient, owner: string, operation: string, id: string,
  data: Awaited<ReturnType<typeof decodePrivateArt>>): Promise<CoverAsset> {
  const rows = await tx.$queryRaw<{ created: Date }[]>`
    UPDATE ink_assistant_drawings SET asset_id = ${id}::uuid, digest = ${data.digest},
      pixels = CASE WHEN dismissed THEN NULL ELSE ${data.bytes}::bytea END
    WHERE owner = ${owner} AND operation_id = ${operation} AND asset_id IS NULL
    RETURNING created
  `
  if (rows.length !== 1) throw Error('Unbound image')
  return { id, novelId: null, imageUrl: picturePath(id), ownerUserId: owner, sourceType: 'ai_generated',
    prompt: null, negativePrompt: null, modelName: null, width: data.width, height: data.height, createdAt: rows[0].created.toISOString() }
}

export async function hasPrivateArt(tx: Prisma.TransactionClient, owner: string, operation: string, id: string) {
  const [row] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT true AS present FROM ink_assistant_drawings
    WHERE owner = ${owner} AND operation_id = ${operation} AND asset_id = ${id}::uuid
      AND NOT dismissed AND pixels IS NOT NULL
  `
  return !!row?.present
}

// Private preview and published cover are distinct capabilities. Even an old
// public URL ceases to work as soon as its last eligible work is unpublished.
export async function readArt(tx: Prisma.TransactionClient, viewer: string | null, id: string, cover: boolean) {
  if (!z.uuid().safeParse(id).success || (!cover && !viewer)) return null
  const [row] = await tx.$queryRaw<{ pixels: Uint8Array; digest: string; source?: RecordEntry }[]>`
    SELECT d.pixels, d.digest, t.data AS source FROM ink_assistant_drawings d
    LEFT JOIN ink_assistant_turns t ON NOT ${cover} AND t.owner = d.owner AND t.id = d.request_id
    WHERE d.asset_id = ${id}::uuid AND d.pixels IS NOT NULL AND (
      (NOT ${cover} AND NOT d.dismissed AND d.owner = ${viewer}::text)
      OR (${cover} AND d.applied AND EXISTS (
        SELECT 1 FROM cover_assets a JOIN novels n ON n.id = a.novel_id AND n.author_id = a.owner_user_id
        WHERE a.owner_user_id = d.owner AND a.image_url = ${coverPath(id)}
          AND (n.author_id = ${viewer}::text OR (
            n.cover_asset_id = a.id AND n.visibility = 'public' AND n.status IN ('published', 'completed')
          ))
      ))
    )
  `
  if (!cover && (!viewer || !await allowedSource(tx, viewer, row?.source))) return null
  return row && digest(row.pixels) === row.digest ? Buffer.from(row.pixels) : null
}
