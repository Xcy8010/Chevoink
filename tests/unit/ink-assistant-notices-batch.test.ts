import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { inkNotices } from '../../api/lib/ink-assistant/notices.js'
import type { Notice } from '../../api/lib/ink-assistant/push-transport.js'

vi.mock('../../api/lib/auth-session.js', () => ({ isDeviceSessionActive: vi.fn() }))
vi.mock('../../api/lib/secret-box.js', () => ({ decryptSecret: (value: string) => value, encryptSecret: vi.fn() }))

const device = { userId: 'author', tokenVersion: 7, deviceId: 'one' }
const destination = { endpoint: 'https://fcm.googleapis.com/fcm/send/for-automated-notice-tests',
  keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') } }
const rows = ['agreed', 'attention', 'result', 'result', 'silent'].map((_, index) => ({
  ...device, turnId: 'id-' + index, endpoint: 'key', attempts: 0, queuedAt: new Date(),
}))
function mockOutbox() {
  const select = vi.fn(), execute = vi.fn(async () => 1), push = vi.fn(async () => 201)
  const db = { $queryRaw: select, $executeRaw: execute } as unknown as PrismaClient
  const active = vi.fn(async () => true)
  const kinds: Notice['kind'][] = ['agreed', 'attention', 'result', 'result']
  const decision = vi.fn(async (_owner: string, turnId: string) => {
    const kind = kinds[Number(turnId.substring(3))]
    return kind ? { kind, turnId } : null
  })
  const notices = inkNotices(db, { decision, allow: async () => true, active, push,
    config: () => ({ publicKey: 'test', privateKey: 'test', subject: 'mailto:test@example.invalid' }) })
  return { notices, select, execute, push, active, decision }
}

describe('private notice batching', () => {
  it('summarizes only claimed rows and leaves results for compatible tabs', async () => {
    const { notices, select } = mockOutbox()
    select.mockResolvedValueOnce([])
    const { binding } = await notices.preference(device)
    const claim = (ids: number[]) => ids.map(i => ({ id: rows[i].turnId }))
    select.mockResolvedValueOnce(rows).mockResolvedValueOnce(claim([0, 1, 4]))
    expect(await notices.take(device, binding, false)).toEqual({ kind: 'both' })
    expect(select.mock.calls.at(-1)?.at(-1)).toEqual(['id-0', 'id-1', 'id-4'])
    select.mockResolvedValueOnce([rows[2]])
    expect(await notices.take(device, binding, false)).toBeNull()
    for (const [ids, expected] of [
      [[0, 1, 2], { kind: 'both', result: true }],
      [[0, 3], { kind: 'agreed', result: true }],
      [[1, 3], { kind: 'attention', result: true }],
      [[2, 3], { kind: 'result' }],
      [[4], null],
    ] as const) {
      select.mockResolvedValueOnce(rows).mockResolvedValueOnce(claim([...ids]))
      expect(await notices.take(device, binding, true)).toEqual(expected)
    }
  })

  it('groups only matching device and login scopes and validates each event before sending', async () => {
    const { notices, select, push, decision } = mockOutbox()
    const separate = { ...rows[2], deviceId: 'two', endpoint: 'another' }
    select.mockResolvedValueOnce([...rows, separate]).mockResolvedValue([{ secret: JSON.stringify(destination) }])
    await notices.tick()
    expect(decision).toHaveBeenCalledTimes(6)
    expect(push).toHaveBeenCalledTimes(2)
    expect(push).toHaveBeenCalledWith(destination, { kind: 'attention', agreed: true, result: true, turnId: 'id-0' })
    expect(push).toHaveBeenCalledWith(destination, { kind: 'result', turnId: 'id-2' })
  })

  it('requeues only eligible, retryable rows for rate limiting and never replays unknown push outcomes', async () => {
    for (const rateLimited of [true, false]) {
      const { notices, select, execute, push } = mockOutbox()
      select.mockResolvedValueOnce([...rows, { ...rows[2], attempts: 2 }]).mockResolvedValueOnce([{ secret: JSON.stringify(destination) }])
      if (rateLimited) push.mockResolvedValueOnce(429)
      else push.mockRejectedValueOnce(Error('response lost'))
      await notices.tick()
      expect(push).toHaveBeenCalledOnce()
      expect(execute).toHaveBeenCalledTimes(rateLimited ? 5 : 1)
    }
  })
})
