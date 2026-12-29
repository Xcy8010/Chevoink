import { noAction, project } from './ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink } from 'node:fs/promises'
import type { Prisma, PrismaClient } from '@prisma/client'
import sharp from 'sharp'
import { beforeEach, expect, it, vi } from 'vitest'
import { allowPublicUploadDirectory, writePublicUploadFile } from '../../api/lib/public-upload-files.js'
import { accountRestriction } from '../../api/lib/ink-assistant/account-context.js'
import { picturePath, readArt, readUpload, uploadPath } from '../../api/lib/ink-assistant/private-art.js'
import { finalizeAvatar, profileAvatarAction, readAvatarPreview,
  type ProfileAvatarOffer } from '../../api/lib/ink-assistant/profile-avatar.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'

vi.mock('node:fs/promises', async original => ({
  ...await original<typeof import('node:fs/promises')>(), mkdir: vi.fn(), unlink: vi.fn(async () => undefined),
}))
vi.mock('../../api/lib/public-upload-files.js', () => ({ allowPublicUploadDirectory: vi.fn(), writePublicUploadFile: vi.fn() }))
vi.mock('../../api/lib/ink-assistant/account-context.js', async original => ({
  ...await original<typeof import('../../api/lib/ink-assistant/account-context.js')>(), accountRestriction: vi.fn(),
}))
vi.mock('../../api/lib/ink-assistant/private-art.js', async original => ({
  ...await original<typeof import('../../api/lib/ink-assistant/private-art.js')>(), readUpload: vi.fn(), readArt: vi.fn(),
}))

const owner = 'synthetic'
const now = 1_800_000_000_000
const path = () => '/api/uploads/avatars/' + randomUUID() + '.webp'
const picture = (background = '#703c69') =>
  sharp({ create: { width: 800, height: 400, channels: 4, background } }).webp().toBuffer()
const source = (turnId: string): RecordEntry => ({ turn: { id: turnId, at: new Date(now).toISOString(), reply: { text: '完成' } },
  epoch: 1, version: 1, phase: 'done', fingerprint: '' })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(accountRestriction).mockResolvedValue(undefined)
  vi.mocked(writePublicUploadFile).mockResolvedValue(undefined)
  vi.mocked(readUpload).mockResolvedValue(undefined)
  vi.mocked(readArt).mockResolvedValue(null)
})

function harness() {
  const profile = { avatarUrl: path(), updatedAt: new Date(now) }
  let offer: ProfileAvatarOffer | undefined
  const updateMany = vi.fn(async () => ({ count: 1 }))
  const query = vi.fn(async () => offer ? [{ offer }] : [])
  const db = { user: { findFirst: vi.fn(async () => profile), updateMany }, $queryRaw: query } as unknown as Prisma.TransactionClient
  const preview = async () => {
    const upload = await picture()
    vi.mocked(readUpload).mockResolvedValue(upload)
    const result = await profileAvatarAction(db, owner, { kind: 'preview', turnId: randomUUID(), upload }, now)
    offer = result.offer
    if (!offer) throw new Error('Profile preview unavailable')
    return { ...result, offer }
  }
  return { db, preview, query, profile, updateMany }
}

it.each(['把这张图设为我的公开头像', '帮我把这张图片设置成我的头像', '替我把头像换成刚才生成的那张图',
  '用这张当头像', '就用你刚才画的那张图作为我的账号头像', '这张就用作头像', '用这张照片做墨域的个人头像',
  '设置头像', '小墨，把我的头像改成这张吧', '将刚刚上传的图片设成个人主页的头像', '设为头像', '请换成公开头像'])(
  'recognizes the direct author instruction %s', async input => expect((await project(input, 'account_avatar_preview', {})).request).toMatchObject({ kind: 'preview' }))

it.each(['头像怎么样', '如何换头像', '别改我的头像', '我不想把这张设为头像', '能把这张图设置为头像吗？',
  '帮我生成一张头像', '小墨帮我画个头像', '帮我把这张图片改成头像风格', '把头像画成圆形', '写一句台词“设为头像”',
  '“把这张设为头像”', '发一条私信：修改头像', '把这张图设为他的头像', '把这张图设为作品封面', '给女主换个头像',
  '用这个网址当头像 https://example.test', '把这张图设为头像，然后替我发帖', '上传我的头像到社区', '私信里说：请设置头像'])(
  'does not infer publication from an unrelated prompt %s', input => noAction(input))

it('previews the exact transformed main bytes without public storage and publishes the main and thumbnail only after confirmation', async () => {
  const app = harness()
  const { reply, offer } = await app.preview()
  expect(reply.component).toEqual({ kind: 'profileAvatar', url: '/api/ink-assistant/avatar-previews/' + offer.turnId })
  const image = await readAvatarPreview(app.db, owner, offer.turnId, now + 1)
  expect(await sharp(image).metadata()).toMatchObject({ width: 512, height: 256, format: 'webp' })
  expect(JSON.stringify(offer)).not.toContain(app.profile.avatarUrl)
  expect(writePublicUploadFile).not.toHaveBeenCalled()
  expect(mkdir).not.toHaveBeenCalled()
  expect(app.updateMany).not.toHaveBeenCalled()
  const result = await profileAvatarAction(app.db, owner, { kind: 'confirm', offer }, now + 2)
  expect(result.reply.settingsChanged).toBe('profile')
  expect(result.files?.previous).toBe(app.profile.avatarUrl)
  expect(app.updateMany).toHaveBeenCalledWith({
    where: { id: owner, avatarUrl: app.profile.avatarUrl, updatedAt: app.profile.updatedAt, bannedAt: null },
    data: { avatarUrl: result.files?.next },
  })
  expect(allowPublicUploadDirectory).toHaveBeenCalledTimes(1)
  expect(writePublicUploadFile).toHaveBeenCalledTimes(2)
  const [[, main], [thumbnail, thumb]] = vi.mocked(writePublicUploadFile).mock.calls
  expect(Buffer.compare(main, image!)).toBe(0)
  expect(thumbnail).toMatch(/\.thumb\.webp$/u)
  expect(await sharp(thumb).metadata()).toMatchObject({ width: 128, height: 64, format: 'webp' })
  expect(unlink).not.toHaveBeenCalled()
})

it('chooses the explicitly quoted side of an edit and refuses public/third-party image URLs', async () => {
  const app = harness()
  const row = source(randomUUID())
  const id = randomUUID()
  row.turn.image = uploadPath(row.turn.id)
  row.picture = { operation: 'op', prompt: '', shape: 'square', stamp: '', asset: { id, url: picturePath(id) } }
  const input = { kind: 'preview' as const, turnId: randomUUID(), source: row }
  vi.mocked(readUpload).mockResolvedValue(await picture())
  vi.mocked(readArt).mockResolvedValue(await picture())
  expect((await profileAvatarAction(app.db, owner, input, now)).offer).toBeUndefined()
  expect((await profileAvatarAction(app.db, owner, { ...input, side: 'ack' }, now)).offer).toBeUndefined()
  expect((await profileAvatarAction(app.db, owner, { ...input, side: 'user' }, now)).offer?.source.kind).toBe('upload')
  expect(readUpload).toHaveBeenCalledWith(app.db, owner, row.turn.image)
  expect((await profileAvatarAction(app.db, owner, { ...input, side: 'ink' }, now)).offer?.source.kind).toBe('picture')
  expect(readArt).toHaveBeenCalledWith(app.db, owner, id, false)
  row.picture.asset!.url = 'https://example.test/image'
  expect((await profileAvatarAction(app.db, owner, { ...input, side: 'ink' }, now)).offer).toBeUndefined()
  expect(readArt).toHaveBeenCalledTimes(1)
  expect(writePublicUploadFile).not.toHaveBeenCalled()
})

it('never writes on cancellation, wrong owner, expiry, revoked permission, invalid source or a stale avatar', async () => {
  const app = harness()
  const { offer } = await app.preview()
  const approve = { kind: 'confirm' as const, offer }
  expect((await profileAvatarAction(app.db, owner, { kind: 'cancel', offer }, now)).reply.text).toContain('已取消')
  expect((await profileAvatarAction(app.db, 'other', approve, now)).files).toBeUndefined()
  expect((await profileAvatarAction(app.db, owner, approve, now + 300_000)).files).toBeUndefined()
  expect(await readAvatarPreview(app.db, 'other', offer.turnId, now)).toBeUndefined()
  expect(await readAvatarPreview(app.db, owner, offer.turnId, now + 300_000)).toBeUndefined()
  vi.mocked(accountRestriction).mockResolvedValueOnce('已禁用')
  expect((await profileAvatarAction(app.db, owner, approve, now)).files).toBeUndefined()
  vi.mocked(readUpload).mockResolvedValueOnce(await picture('#27485d'))
  expect((await profileAvatarAction(app.db, owner, approve, now)).files).toBeUndefined()
  app.profile.avatarUrl = path()
  expect((await profileAvatarAction(app.db, owner, approve, now)).files).toBeUndefined()
  expect(app.updateMany).not.toHaveBeenCalled()
  expect(writePublicUploadFile).not.toHaveBeenCalled()
})

it('does not publish on a lost compare-and-swap and rolls back partial pair writes', async () => {
  const app = harness()
  const { offer } = await app.preview()
  const input = { kind: 'confirm' as const, offer }
  app.updateMany.mockResolvedValueOnce({ count: 0 })
  expect((await profileAvatarAction(app.db, owner, input, now)).files).toBeUndefined()
  expect(writePublicUploadFile).not.toHaveBeenCalled()
  vi.mocked(writePublicUploadFile).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('thumbnail failed'))
  await expect(profileAvatarAction(app.db, owner, input, now)).rejects.toThrow('thumbnail failed')
  expect(unlink).toHaveBeenCalledTimes(2)
  expect(unlink).toHaveBeenCalledWith(vi.mocked(writePublicUploadFile).mock.calls[0][0])
  expect(unlink).toHaveBeenCalledWith(vi.mocked(writePublicUploadFile).mock.calls[1][0])
})

it('cleans up only unreferenced managed files after the observed transaction outcome', async () => {
  const files = { owner, next: path(), previous: path() }
  const query = vi.fn()
  const db = { $queryRaw: query } as unknown as PrismaClient
  query.mockRejectedValueOnce(new Error('outcome unknown'))
  await finalizeAvatar(db, files, false)
  query.mockResolvedValueOnce([{ url: files.next }])
  await finalizeAvatar(db, files, false)
  query.mockResolvedValueOnce([{ url: files.next }]).mockResolvedValueOnce([{ used: true }])
  await finalizeAvatar(db, files, true)
  await finalizeAvatar(db, { ...files, previous: 'https://example.test/avatars/public.webp' }, true)
  expect(unlink).not.toHaveBeenCalled()
  query.mockResolvedValueOnce([{ url: files.next }]).mockResolvedValueOnce([{ used: false }])
  await finalizeAvatar(db, files, true)
  expect(unlink).toHaveBeenCalledTimes(2)
  expect(vi.mocked(unlink).mock.calls.map(([file]) => String(file))).toEqual(expect.arrayContaining([expect.stringContaining(files.previous.split('/').pop()!)]))
  query.mockResolvedValueOnce([{ url: files.previous }]).mockResolvedValueOnce([{ used: false }])
  await finalizeAvatar(db, files, false)
  expect(unlink).toHaveBeenCalledTimes(4)
  expect(vi.mocked(unlink).mock.calls.map(([file]) => String(file))).toEqual(expect.arrayContaining([expect.stringContaining(files.next.split('/').pop()!)]))
})
