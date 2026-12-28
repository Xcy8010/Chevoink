import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import sharp from 'sharp'
import { beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { removeManagedAvatar, storePreparedAvatar } from '../../api/lib/avatar-storage.js'
import { picturePath, uploadPath } from '../../api/lib/ink-assistant/private-art.js'
import { finalizeAvatar, profileAvatarAction, readAvatarPreview } from '../../api/lib/ink-assistant/profile-avatar.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'

// Exercise real authorization, storage payload, transaction and user updates.
// Stub only public filesystem I/O. No real upload directory is ever opened.
vi.mock('../../api/lib/avatar-storage.js', () => ({
  storePreparedAvatar: vi.fn(async (_image: unknown, reserve: (url: string) => Promise<void>) => {
    const next = '/api/uploads/avatars/' + randomUUID() + '.webp'
    await reserve(next)
    return next
  }),
  removeManagedAvatar: vi.fn(async () => undefined),
}))
beforeEach(() => vi.clearAllMocks())

type Db = Prisma.TransactionClient
const now = Date.now()
const pixels = () => sharp({ create: { width: 660, height: 330, channels: 3, background: '#874886' } }).webp().toBuffer()
function entry(id: string): RecordEntry {
  return { turn: { id, at: new Date(now).toISOString(), reply: { text: '完成' } }, fingerprint: '', epoch: 1, version: 1, phase: 'done' }
}
async function append(db: Db, owner: string, row: RecordEntry, attachment?: Buffer) {
  await db.$executeRaw`INSERT INTO ink_assistant_turns (owner,id,data,attachment) VALUES
    (${owner}, ${row.turn.id}::uuid, ${JSON.stringify(row)}::jsonb, ${attachment ?? null})`
}

async function isolated(run: (tx: Db, owner: string, other: string) => Promise<void>) {
  const owner = randomUUID(), other = randomUUID(), rollback = new Error('discard profile avatar fixtures')
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_accounts (owner text PRIMARY KEY, data jsonb) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_turns (owner text, id uuid, seq bigserial, data jsonb, attachment bytea,
      secondary bytea, PRIMARY KEY(owner,id)) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_drawings (owner text, request_id uuid, asset_id uuid, dismissed boolean DEFAULT FALSE,
      applied boolean DEFAULT FALSE, digest text, pixels bytea) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO ink_assistant_accounts VALUES (${owner}, '{"epoch":1}'::jsonb), (${other}, '{"epoch":1}'::jsonb)`
    await tx.user.createMany({ data: [owner, other].map(id => ({ id, nickname: '合成用户', passwordHash: 'test-only' })) })
    await run(tx, owner, other)
    throw rollback
  }, { timeout: 20000 }).catch(error => { if (error !== rollback) throw error })
}

async function fromUpload(db: Db, owner: string) {
  const upload = await pixels(), row = entry(randomUUID())
  const result = await profileAvatarAction(db, owner, { kind: 'preview', turnId: row.turn.id, upload }, now)
  if (!result.offer) throw new Error('Preview was not admitted')
  row.profileAvatarOffer = result.offer
  row.turn.reply = result.reply
  row.turn.image = uploadPath(row.turn.id)
  await append(db, owner, row, upload)
  return result.offer
}

it('keeps uploads private until confirmed, updates only the author, and preserves a previous image still referenced by another account', () =>
  isolated(async (db, owner, other) => {
    const previous = '/api/uploads/avatars/' + randomUUID() + '.webp'
    await db.user.updateMany({ where: { id: { in: [owner, other] } }, data: { avatarUrl: previous } })
    const offer = await fromUpload(db, owner)
    expect(await readAvatarPreview(db, other, offer.turnId, now)).toBeUndefined()
    const preview = await readAvatarPreview(db, owner, offer.turnId, now)
    expect(preview).toBeDefined()
    expect(storePreparedAvatar).not.toHaveBeenCalled()
    const input = { kind: 'confirm' as const, offer }
    expect((await profileAvatarAction(db, other, input, now)).files).toBeUndefined()
    const result = await profileAvatarAction(db, owner, input, now + 1)
    expect(result.files?.previous).toBe(previous)
    expect((await db.user.findUnique({ where: { id: owner } }))?.avatarUrl).toBe(result.files!.next)
    expect((await db.user.findUnique({ where: { id: other } }))?.avatarUrl).toBe(previous)
    expect(vi.mocked(storePreparedAvatar).mock.calls[0][0].main).toEqual(preview)
    expect((await profileAvatarAction(db, owner, input, now + 2)).files).toBeUndefined()
    await finalizeAvatar(db, result.files!, true)
    expect(removeManagedAvatar).not.toHaveBeenCalled()
    await db.user.update({ where: { id: other }, data: { avatarUrl: null } })
    await finalizeAvatar(db, result.files!, true)
    expect(removeManagedAvatar).toHaveBeenCalledWith(previous)
  }))

it('rechecks permission, cancellation, active proposal and epoch without publishing any file', () =>
  isolated(async (db, owner) => {
    const offer = await fromUpload(db, owner)
    const input = { kind: 'confirm' as const, offer }
    await db.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'account_profile', permission: 'deny' }] } })
    expect(await readAvatarPreview(db, owner, offer.turnId, now)).toBeUndefined()
    expect((await profileAvatarAction(db, owner, input, now)).files).toBeUndefined()
    await db.agentPersonalization.update({ where: { userId: owner }, data: { toolRules: [] } })
    expect((await profileAvatarAction(db, owner, { kind: 'cancel', offer }, now)).files).toBeUndefined()
    await append(db, owner, entry(randomUUID()))
    expect((await profileAvatarAction(db, owner, input, now)).files).toBeUndefined()
    const latest = await fromUpload(db, owner)
    await db.$executeRaw`UPDATE ink_assistant_accounts SET data = '{"epoch":2}'::jsonb WHERE owner = ${owner}`
    expect((await profileAvatarAction(db, owner, { kind: 'confirm', offer: latest }, now)).files).toBeUndefined()
    expect((await db.user.findUnique({ where: { id: owner } }))?.avatarUrl).toBeNull()
    expect(storePreparedAvatar).not.toHaveBeenCalled()
  }))

it('accepts an owned sealed drawing and blocks hidden or inaccessible source turns, dismissed pictures and altered bytes', () =>
  isolated(async (db, owner, other) => {
    const source = entry(randomUUID()), id = randomUUID(), bytes = await pixels()
    source.picture = { operation: 'synthetic', shape: 'square', stamp: '', prompt: '', asset: { id, url: picturePath(id) } }
    await append(db, owner, source)
    await db.$executeRaw`INSERT INTO ink_assistant_drawings (owner,request_id,asset_id,digest,pixels) VALUES
      (${owner}, ${source.turn.id}::uuid, ${id}::uuid, ${createHash('sha256').update(bytes).digest('hex')}, ${bytes})`
    const request = { kind: 'preview' as const, turnId: randomUUID(), source, side: 'ink' as const }
    expect((await profileAvatarAction(db, other, request, now)).offer).toBeUndefined()
    const preview = await profileAvatarAction(db, owner, request, now)
    expect(preview.offer?.source).toEqual({ kind: 'picture', id })
    const row = entry(request.turnId)
    row.turn.reply = preview.reply
    row.profileAvatarOffer = preview.offer
    await append(db, owner, row)
    const confirm = { kind: 'confirm' as const, offer: preview.offer! }
    expect(await readAvatarPreview(db, owner, row.turn.id, now)).toBeDefined()
    for (const changed of [{ ...source, hidden: true }, { ...source, scope: randomUUID() }]) {
      await db.$executeRaw`UPDATE ink_assistant_turns SET data = ${JSON.stringify(changed)}::jsonb WHERE id = ${source.turn.id}::uuid`
      expect(await readAvatarPreview(db, owner, row.turn.id, now)).toBeUndefined()
      expect((await profileAvatarAction(db, owner, confirm, now)).files).toBeUndefined()
    }
    await db.$executeRaw`UPDATE ink_assistant_turns SET data = ${JSON.stringify(source)}::jsonb WHERE id = ${source.turn.id}::uuid`
    await db.$executeRaw`UPDATE ink_assistant_drawings SET dismissed = TRUE WHERE asset_id = ${id}::uuid`
    expect((await profileAvatarAction(db, owner, confirm, now)).files).toBeUndefined()
    await db.$executeRaw`UPDATE ink_assistant_drawings SET dismissed = FALSE, digest = 'changed' WHERE asset_id = ${id}::uuid`
    expect((await profileAvatarAction(db, owner, confirm, now)).files).toBeUndefined()
    expect(storePreparedAvatar).not.toHaveBeenCalled()
  }))
