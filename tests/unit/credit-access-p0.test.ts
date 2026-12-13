import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ pending: vi.fn(), model: vi.fn(), account: vi.fn(), setting: vi.fn(), initialize: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => {
  const tx = {
    // This fixture is an ordinary account on the legacy channel, with no tester grant.
    user: { findFirst: vi.fn(async () => null) },
    appReleaseChannel: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => [{ id: 'global' }]),
    creditSystemSetting: { findUniqueOrThrow: mocks.setting, upsert: mocks.initialize },
    creditAccount: { upsert: mocks.account },
    aiUsageLog: { aggregate: mocks.pending }, aiModelConfig: { findFirst: mocks.model },
  }
  return { DataAccessError: class extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message) } },
    prisma: { ...tx, $transaction: (work: (connection: typeof tx) => unknown) => work(tx) } }
})
vi.mock('../../api/lib/secret-box.js', () => ({ decryptSecret: () => 'fixture-key' }))
import { prisma } from '../../api/lib/prisma.js'
import { assertCreditAccess, assertSearchWalletAccess, getAuxiliaryModelRuntime } from '../../api/lib/credits.js'

const start = new Date('2026-09-09T07:00:00Z')
beforeEach(() => {
  vi.clearAllMocks()
  mocks.setting.mockResolvedValue({ dailyAllowanceMilli: 450000, globallyPaused: false, publicBetaEnabled: true, resetHourUtc8: 15 })
  mocks.initialize.mockResolvedValue({ dailyAllowanceMilli: 450000, globallyPaused: false, publicBetaEnabled: true, resetHourUtc8: 15 })
  mocks.account.mockResolvedValue({ userId: 'owner', dailyAllowanceMilli: 450000, dailyUsedMilli: 0, bonusBalanceMilli: 0, periodStartedAt: start, suspendedAt: null })
  mocks.pending.mockResolvedValue({ _sum: { reservedCreditMilli: 0 } })
  mocks.model.mockResolvedValue({ tier: 'speed', modelName: 'fixture', baseUrl: 'https://fixture.example/v1', apiKeyCiphertext: 'fixture' })
})

describe('P0 credit admission and auxiliary model ownership', () => {
  it('reads current settings without upserting the global singleton on each admission', async () => {
    await assertCreditAccess('owner', 'speed')
    expect(mocks.setting).toHaveBeenCalled()
    expect(mocks.initialize).not.toHaveBeenCalled()
  })
  it('retains initialization for a missing singleton', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([])
    await assertCreditAccess('owner', 'speed')
    expect(mocks.initialize).toHaveBeenCalledTimes(1)
  })
  it('counts only unexpired reservations instead of locking on unknown usage', async () => {
    await assertCreditAccess('owner', 'speed')
    expect(mocks.pending).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'owner', reservationExpiresAt: { gt: expect.any(Date) } }) }))
  })
  it('preserves reservation exhaustion as a distinct error', async () => {
    mocks.pending.mockResolvedValue({ _sum: { reservedCreditMilli: 450000 } })
    await expect(assertCreditAccess('owner', 'speed')).rejects.toMatchObject({ code: 'CREDITS_RESERVED' })
  })
  it('keeps the zero-rate free tier usable with no remaining balance or reservations', async () => {
    mocks.account.mockResolvedValue({ userId: 'owner', dailyAllowanceMilli: 450000, dailyUsedMilli: 450000, bonusBalanceMilli: 0, periodStartedAt: start, suspendedAt: null })
    mocks.pending.mockResolvedValue({ _sum: { reservedCreditMilli: 450000 } })
    mocks.model.mockResolvedValueOnce({ tier: 'lite', modelName: 'fixture-free', baseUrl: 'https://fixture.example/v1', apiKeyCiphertext: 'fixture', multiplierBps: 0 })
    await expect(assertCreditAccess('owner', 'lite')).resolves.toBeUndefined()
    expect(mocks.pending).not.toHaveBeenCalled()
  })
  it('checks the search wallet independently of the platform speed model', async () => {
    await expect(assertSearchWalletAccess('owner')).resolves.toBeUndefined()
    mocks.account.mockResolvedValue({ userId: 'owner', dailyAllowanceMilli: 450000, dailyUsedMilli: 450000, bonusBalanceMilli: 0, periodStartedAt: start, suspendedAt: null })
    await expect(assertSearchWalletAccess('owner')).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED' })
    expect(mocks.model).not.toHaveBeenCalled()
  })
  it('permits BYOK with zero balance and pending platform usage', async () => {
    mocks.account.mockResolvedValue({ userId: 'owner', dailyAllowanceMilli: 450000, dailyUsedMilli: 450000, bonusBalanceMilli: 0, periodStartedAt: start, suspendedAt: null })
    mocks.pending.mockResolvedValue({ _sum: { reservedCreditMilli: 1000 } })
    await expect(assertCreditAccess('owner', 'custom')).resolves.toBeUndefined()
    expect(mocks.pending).not.toHaveBeenCalled()
    await expect(assertCreditAccess('owner', 'speed')).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED' })
  })
  it.each([false, true])('allows BYOK when platform credits are suspended (global=%s)', async (globallyPaused) => {
    mocks.setting.mockResolvedValue({ globallyPaused, dailyAllowanceMilli: 450000, resetHourUtc8: 15 })
    mocks.account.mockResolvedValue({ userId: 'owner', suspendedAt: new Date() })
    await expect(assertCreditAccess('owner', 'custom')).resolves.toBeUndefined()
    expect(mocks.account).not.toHaveBeenCalled()
    expect(mocks.pending).not.toHaveBeenCalled()
    await expect(assertCreditAccess('owner', 'speed')).rejects.toMatchObject({
      code: globallyPaused ? 'CREDITS_GLOBALLY_PAUSED' : 'CREDITS_ACCOUNT_SUSPENDED',
    })
  })
  it('resolves only an enabled model owned by the caller for standalone export and graph', async () => {
    mocks.model.mockResolvedValueOnce({ id: 'custom' }).mockResolvedValueOnce({ revision: 7,
      provider: 'openai', modelName: 'custom', baseUrl: 'https://fixture.example/v1', apiKeyCiphertext: 'fixture', metadata: {} })
    const runtime = await getAuxiliaryModelRuntime('owner')
    expect(runtime).toMatchObject({ tier: 'custom', customModelRevision: 7, multiplierBps: 0 })
    expect(runtime).not.toHaveProperty('modelConfigId')
    expect(mocks.model.mock.calls[0][0].where).toEqual({ ownerUserId: 'owner', enabled: true })
    expect(mocks.model.mock.calls[1][0].where).toEqual({ id: 'custom', ownerUserId: 'owner', enabled: true })
  })
  it('does not silently charge a built-in provider if the chosen BYOK configuration is invalid', async () => {
    mocks.model.mockResolvedValueOnce({ id: 'custom' }).mockResolvedValueOnce(null)
    await expect(getAuxiliaryModelRuntime('owner')).rejects.toMatchObject({ code: 'CUSTOM_MODEL_NOT_FOUND' })
    expect(mocks.model).toHaveBeenCalledTimes(2)
  })
})
