import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getReturnEmailPreference, setReturnEmailPreference } from '../../api/lib/return-email-preference.js'

const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $queryRaw: vi.fn(), $executeRaw: vi.fn(),
  user: { findUniqueOrThrow: vi.fn() }, adminEmailPermission: { findMany: vi.fn(), updateMany: vi.fn() },
}))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<object>(), prisma: db }))
const verified = new Date('2026-12-01')
const email = 'author@example.invalid'
beforeEach(() => {
  vi.resetAllMocks()
  db.user.findUniqueOrThrow.mockResolvedValue({ email, emailVerifiedAt: verified })
  db.$transaction.mockImplementation(run => run(db))
  db.$executeRaw.mockResolvedValue(1)
})

describe('activity subscription', () => {
  it('defaults to receiving and uses the original profile switch to unsubscribe and resume', async () => {
    let suppression: 'unsubscribed' | null = null
    db.adminEmailPermission.findMany.mockImplementation(() => suppression ? [{ email, suppression }] : [])
    db.$executeRaw.mockImplementation((_, purpose, address, _owner, _at, next) => {
      expect([purpose, address]).toEqual(['creator_return', email])
      suppression = next
      return 1
    })
    expect(await getReturnEmailPreference('author')).toEqual({ subscribed: true, available: true })
    await setReturnEmailPreference('author', false)
    expect(await getReturnEmailPreference('author')).toEqual({ subscribed: false, available: true })
    await setReturnEmailPreference('author', true)
    expect(await getReturnEmailPreference('author')).toEqual({ subscribed: true, available: true })
    expect(db.adminEmailPermission.updateMany).toHaveBeenCalledWith({
      where: { email, purpose: { in: ['tester_invitation', 'creator_return', 'custom_notification'] }, suppression: 'unsubscribed' },
      data: { suppression: null },
    })
  })

  it('keeps provider blocks even when the user requests resubscription', async () => {
    db.adminEmailPermission.findMany.mockResolvedValue([{ email, suppression: 'unsubscribed' }, { email, suppression: 'complained' }])
    expect(await getReturnEmailPreference('author')).toEqual({ subscribed: false, available: false })
    await expect(setReturnEmailPreference('author', true)).rejects.toMatchObject({ code: 'EMAIL_DELIVERY_BLOCKED' })
    expect(db.$executeRaw).not.toHaveBeenCalled()
    expect(db.adminEmailPermission.updateMany).not.toHaveBeenCalled()
  })
})
