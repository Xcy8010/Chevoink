import type { Prisma } from '@prisma/client'
import { lockAccountKey } from './email-verification.js'
import { ensureNonEmptyText } from './non-empty-text.js'
import { DataAccessError } from './prisma.js'

type PublicProfilePatch = { nickname?: string; bio?: string }

export async function profileChanges(tx: Prisma.TransactionClient, userId: string, input: PublicProfilePatch) {
  const nickname = input.nickname === undefined ? undefined : ensureNonEmptyText(input.nickname, 'nickname')
  if (nickname !== undefined) {
    // Nicknames have no unique index. Both profile editors take the same
    // transaction lock before checking an available name.
    await lockAccountKey(tx, 'profile-nickname:' + nickname)
    const duplicated = await tx.user.findFirst({
      where: { nickname, id: { not: userId } }, select: { id: true },
    })
    if (duplicated) throw new DataAccessError(409, 'AUTH_ACCOUNT_EXISTS', '该昵称已被使用，请换一个。')
  }
  return {
    ...(nickname !== undefined && { nickname }),
    ...(input.bio !== undefined && { bio: input.bio.trim() || null }),
  }
}

export async function patchMyPublicProfileData(tx: Prisma.TransactionClient, userId: string, input: PublicProfilePatch, updatedAt: Date) {
  const data = await profileChanges(tx, userId, input)
  const result = await tx.user.updateMany({ where: { id: userId, bannedAt: null, updatedAt }, data })
  if (!result.count) throw new DataAccessError(409, 'PROFILE_CONFLICT', '个人资料已更新，请重新查看后再修改。')
  return data
}
