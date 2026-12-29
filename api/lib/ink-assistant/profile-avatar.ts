import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import type { InkReply, InkSource } from '../../../shared/contracts/ink-assistant.js'
import { PROFILE_IMAGE_MAX_BYTES } from '../../../shared/contracts/api.js'
import { removeManagedAvatar, storePreparedAvatar } from '../avatar-storage.js'
import { transcodeAvatarImage } from '../image-transcode.js'
import { accountRestriction } from './account-context.js'
import { readArt, readUpload, uploadPath, validPreview } from './private-art.js'
import type { RecordEntry } from './store.js'


type Db = Prisma.TransactionClient
const sourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('upload'), turnId: z.uuid() }),
  z.strictObject({ kind: z.literal('picture'), id: z.uuid() }),
])
type Source = z.infer<typeof sourceSchema>
const checksum = z.string().regex(/^[a-f0-9]{64}$/u)
const offerSchema = z.strictObject({
  owner: z.string(), turnId: z.uuid(), deadline: z.number().int(), source: sourceSchema,
  stamp: checksum, previous: checksum.nullable(),
})
export type ProfileAvatarOffer = z.infer<typeof offerSchema>
export type AvatarFiles = { owner: string; next: string; previous: string | null }
type Preview = { kind: 'preview'; turnId: string; upload?: Buffer; source?: RecordEntry; side?: InkSource['side'] }
export type ProfileAvatarInput = Preview | { kind: 'confirm' | 'cancel'; offer: ProfileAvatarOffer }
export type ProfileAvatarResult = { reply: InkReply; offer?: ProfileAvatarOffer; files?: AvatarFiles; error?: 'conflict' | 'unavailable' }
const rejected = (text: string): ProfileAvatarResult => ({ reply: { text } })
const stale = (): ProfileAvatarResult => ({ ...rejected('预览已失效，或头像和原图有变化。请重新选择图片并预览。'), error: 'conflict' })
const url = (id: string) => '/api/ink-assistant/avatar-previews/' + id
const previousStamp = (value: string | null) => value === null ? null : createHash('sha256').update(value).digest('hex')
const duration = 300_000

function chosen(input: Preview): Source | undefined {
  if (!z.uuid().safeParse(input.turnId).success || input.side === 'ack') return
  if (input.upload) return { kind: 'upload', turnId: input.turnId }
  const row = input.source
  if (!row || row.hidden || row.phase !== 'done' || !z.uuid().safeParse(row.turn.id).success) return
  const picture = row.picture?.asset
  const uploaded = row.turn.image === uploadPath(row.turn.id)
  // In an edit turn the original and the result differ. A quoted side
  // identifies one of them, while an ambiguous "this" identifies neither.
  if (!input.side && uploaded && picture) return
  if (input.side !== 'user' && picture && validPreview(picture)) return { kind: 'picture', id: picture.id }
  if (input.side !== 'ink' && uploaded) return { kind: 'upload', turnId: row.turn.id }
}

async function prepare(db: Db, owner: string, source: Source, attached?: Buffer) {
  // Inputs are the server's decoded WebP bytes or a freshly authorized upload
  // or sealed generation. Never follow a user URL or a public cover path.
  const bytes = source.kind === 'picture' ? await readArt(db, owner, source.id, false)
    : attached ?? await readUpload(db, owner, uploadPath(source.turnId))
  if (!bytes || bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return
  const image = await transcodeAvatarImage(bytes)
  if (!image || image.main.length > PROFILE_IMAGE_MAX_BYTES || image.thumb.length > PROFILE_IMAGE_MAX_BYTES) return
  const stamp = createHash('sha256').update(bytes).update(image.main).update(image.thumb).digest('hex')
  return { image, stamp }
}

async function currentProfile(db: Db, owner: string) {
  if (!owner || await accountRestriction(db, owner, ['account_profile'])) return
  return db.user.findFirst({ where: { id: owner, bannedAt: null }, select: { avatarUrl: true, updatedAt: true } })
}

// A client only holds the opaque ID of the private proposal. Loading an
// older transcript or opening a previous preview URL grants no authority.
async function pending(db: Db, owner: string, turnId: string, now: number) {
  if (!owner || !z.uuid().safeParse(turnId).success) return
  const [row] = await db.$queryRaw<{ offer: unknown }[]>`
    SELECT t.data->'profileAvatarOffer' AS offer
      FROM ink_assistant_turns t JOIN ink_assistant_accounts a ON a.owner = t.owner
     WHERE t.owner = ${owner} AND t.id = ${turnId}::uuid AND t.data->>'hidden' IS DISTINCT FROM 'true'
       AND t.data->>'epoch' = a.data->>'epoch' AND t.data->>'phase' = 'done'
       AND t.data#>>'{turn,reply,component,kind}' = 'profileAvatar'
       AND NOT EXISTS (SELECT 1 FROM ink_assistant_turns later WHERE later.owner = t.owner AND later.seq > t.seq
                       AND later.data->>'hidden' IS DISTINCT FROM 'true')`
  const offer = offerSchema.safeParse(row?.offer).data
  if (!offer || offer.owner !== owner || offer.turnId !== turnId || offer.deadline <= now || offer.deadline > now + duration) return
  return offer
}

export async function readAvatarPreview(db: Db, owner: string, offerId: string, now = Date.now()) {
  const offer = await pending(db, owner, offerId, now)
  if (!offer) return
  const profile = await currentProfile(db, owner)
  if (!profile || previousStamp(profile.avatarUrl) !== offer.previous) return
  const prepared = await prepare(db, owner, offer.source)
  if (prepared?.stamp === offer.stamp) return prepared.image.main
}

class ChangedAvatar extends Error {}

export async function profileAvatarAction(db: Db, owner: string, input: ProfileAvatarInput, now = Date.now()): Promise<ProfileAvatarResult> {
  if (input.kind !== 'preview' && input.offer.owner !== owner) return stale()
  if (input.kind === 'cancel') return rejected('已取消，头像没有改动。')
  const profile = await currentProfile(db, owner)
  if (!profile) return { ...rejected('当前无法修改公开头像，请在个人资料页查看。'), error: 'unavailable' }
  const previous = previousStamp(profile.avatarUrl)
  if (input.kind === 'preview') {
    const source = chosen(input)
    if (!source) return rejected('请上传一张图片，或直接引用要用的那张图。我会先给你看公开头像预览。')
    const prepared = await prepare(db, owner, source, input.upload)
    if (!prepared) return rejected('这张图片已不可用，请重新上传或选择一张可查看的图片。')
    const offer = { owner, turnId: input.turnId, deadline: now + duration, source, stamp: prepared.stamp, previous }
    return { offer, reply: { text: '确认后，这张图将成为你的公开头像，其他人也能看到。预览保留 5 分钟。',
      component: { kind: 'profileAvatar', url: url(offer.turnId) } } }
  }
  const offer = await pending(db, owner, input.offer.turnId, now)
  if (!offer || offer.stamp !== input.offer.stamp || offer.previous !== previous || offer.deadline !== input.offer.deadline) return stale()
  const prepared = await prepare(db, owner, offer.source)
  if (!prepared || prepared.stamp !== offer.stamp) return stale()

  // The caller owns the journal transaction. Do not catch a storage failure:
  // its conditional DB update and the confirmation receipt must roll back.
  try {
    const next = await storePreparedAvatar(prepared.image, async avatarUrl => {
      const changed = await db.user.updateMany({
        where: { id: owner, avatarUrl: profile.avatarUrl, updatedAt: profile.updatedAt, bannedAt: null },
        data: { avatarUrl },
      })
      if (changed.count !== 1) throw new ChangedAvatar()
    })
    return { files: { owner, next, previous: profile.avatarUrl },
      reply: { text: '已更新你的公开头像。', settingsChanged: 'profile', links: [{ kind: 'settings', page: 'profile' }] } }
  } catch (error) {
    if (error instanceof ChangedAvatar) return stale()
    throw error
  }
}

const managed = /^\/api\/uploads\/avatars\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\.(?:webp|jpg|png)$/iu

// Cleanup runs after the journal finishes. A connection failure can leave the
// commit status unknown. Acquire a fresh owner-row lock before checking the
// observed result, and retain the files if that result cannot be reconciled.
export async function finalizeAvatar(db: Pick<PrismaClient, '$queryRaw'>, files: AvatarFiles, committed: boolean) {
  const target = committed ? files.previous : files.next
  if (!target || !managed.test(target) || !managed.test(files.next) || files.previous === files.next) return
  try {
    const [current] = await db.$queryRaw<{ url: string | null }[]>`SELECT avatar_url AS url FROM users WHERE id = ${files.owner} FOR SHARE`
    if (!current || current.url !== (committed ? files.next : files.previous)) return
    const paths = [target, target.replace(/\.webp$/u, '.thumb.webp')]
    const [check] = await db.$queryRaw<{ used: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM users WHERE avatar_url = ANY(${paths}::text[]) OR profile_cover_url = ANY(${paths}::text[]))
          OR EXISTS (SELECT 1 FROM conversations WHERE avatar_url = ANY(${paths}::text[]))
          OR EXISTS (SELECT 1 FROM cover_assets WHERE image_url = ANY(${paths}::text[]))
          OR EXISTS (SELECT 1 FROM reading_progress WHERE cover_url = ANY(${paths}::text[]))
          OR EXISTS (SELECT 1 FROM posts WHERE image_urls && ${paths}::text[])
          OR EXISTS (SELECT 1 FROM feedbacks WHERE image_urls && ${paths}::text[]) AS used`
    if (check?.used === false) await removeManagedAvatar(target)
  } catch { /* A cleanup failure must not retry a publication or change its receipt. */ }
}
