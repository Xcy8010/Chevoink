import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { applyAccountSettings } from '../../api/lib/ink-assistant/account-settings.js'

// Guard the dependency boundary instead of asserting machine-dependent timings.
vi.mock('../../api/lib/data-access.js', () => { throw new Error('Unexpected aggregate data import') })

const updatedAt = new Date('2026-01-01T00:00:00Z')
const request = { profile: { nickname: ' Nova ' }, expectedProfileVersion: updatedAt.toISOString() }

function transaction() {
  const user = {
    findUnique: vi.fn().mockResolvedValueOnce({ nickname: 'Before', bannedAt: null, updatedAt })
      .mockResolvedValueOnce({ nickname: 'Nova', bannedAt: null }),
    findFirst: vi.fn().mockResolvedValue(null),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  }
  const lock = vi.fn().mockResolvedValue(1)
  const db = { user, $queryRaw: async () => [], $executeRaw: lock } as unknown as Prisma.TransactionClient
  return { db, user, lock }
}

it('locks the normalized nickname, patches only the approved field and verifies the stored value', async () => {
  const { db, user, lock } = transaction()
  const result = await applyAccountSettings(db, 'owner', request)
  expect(lock).toHaveBeenCalledWith(expect.anything(), 'profile-nickname:Nova')
  expect(lock).toHaveBeenCalledBefore(user.findFirst)
  expect(user.updateMany).toHaveBeenCalledExactlyOnceWith({
    where: { id: 'owner', bannedAt: null, updatedAt }, data: { nickname: 'Nova' },
  })
  expect(user.findUnique).toHaveBeenCalledTimes(2)
  expect(result.changed).toBe('profile')
})

it('refuses duplicate nicknames without writing', async () => {
  const { db, user } = transaction()
  user.findFirst.mockResolvedValueOnce({ id: 'another' })
  expect((await applyAccountSettings(db, 'owner', request)).profileCommit).toBe('failed')
  expect(user.updateMany).not.toHaveBeenCalled()
})

it('does not confirm a write when the profile version changes before commit', async () => {
  const { db, user } = transaction()
  user.updateMany.mockResolvedValueOnce({ count: 0 })
  expect((await applyAccountSettings(db, 'owner', request)).profileCommit).toBe('failed')
  expect(user.updateMany).toHaveBeenCalledTimes(1)
  expect(user.findUnique).toHaveBeenCalledTimes(1)
})
