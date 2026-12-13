import { afterEach, expect, it, vi } from 'vitest'
import * as credits from '../../api/lib/credits.js'
import * as lifecycle from '../../api/lib/model-lifecycle.js'
import { resolveCreditRetryModel } from '../../api/lib/agent/runtime-admission-model.js'
import type { RuntimeTx } from '../../api/lib/agent/runtime-common.js'

afterEach(() => { vi.restoreAllMocks() })

const base = { provider: 'synthetic', modelName: 'chosen', baseUrl: 'https://model.invalid', apiKey: 'test-secret',
  reasoningEffort: 'high' as const, reasoningEfforts: ['high' as const], visionEnabled: false, contextWindowTokens: null, multiplierBps: 0 }
const selection = { modelTier: 'custom' as const, customModelId: 'own', reasoningEffort: 'high' as const }

it('checks owner and revision and freezes only the selected BYOK route after a wallet rejection', async () => {
  const query = vi.fn().mockResolvedValue([{ id: 'own' }])
  const tx = { $queryRaw: query } as unknown as RuntimeTx
  const resolve = vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ ...base, tier: 'custom', customModelRevision: 4 })
  const model = await resolveCreditRetryModel(tx, 'author', 'speed', 'CREDITS_EXHAUSTED', selection)
  expect(resolve).toHaveBeenCalledWith('custom', 'author', 'own', 'high', undefined, true)
  expect(query).toHaveBeenCalledWith(expect.anything(), 'own', 'author', 4)
  expect(model).toMatchObject({ tier: 'custom', customModelId: 'own', customModelRevision: 4, modelName: 'chosen',
    tokenPrice: { modelTier: 'custom', multiplierBps: 0 } })
  expect(JSON.stringify(model)).not.toContain(base.apiKey)
  query.mockResolvedValue([])
  await expect(resolveCreditRetryModel(tx, 'author', 'speed', 'CREDITS_EXHAUSTED', selection))
    .rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_CHANGED' })
})

it('validates a free built-in version and refuses a stale free choice that now costs credits', async () => {
  const tx = {} as RuntimeTx
  const admit = vi.spyOn(lifecycle, 'assertAdmittedModelVersion').mockResolvedValue()
  const runtime = { ...base, tier: 'lite' as const, modelConfigId: 'free', modelConfigRevision: 7,
    tokenPrice: { version: 'credits-v1-exact' as const, modelTier: 'lite' as const, multiplierBps: 0 } }
  const resolve = vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(runtime)
  const retry = () => resolveCreditRetryModel(tx, 'author', 'speed', 'CREDITS_EXHAUSTED', { modelTier: 'lite' })
  expect(await retry()).toMatchObject({ tier: 'lite', customModelId: null, tokenPrice: runtime.tokenPrice })
  expect(admit).toHaveBeenCalledWith(tx, runtime)
  const sameTier = () => resolveCreditRetryModel(tx, 'author', 'lite', 'CREDITS_EXHAUSTED', { modelTier: 'lite' })
  expect(await sameTier()).toMatchObject({ tokenPrice: runtime.tokenPrice })
  resolve.mockResolvedValue({ ...runtime, multiplierBps: 10000 })
  expect(await sameTier()).toBeNull()
  await expect(retry()).rejects.toMatchObject({ code: 'MODEL_SELECTION_REQUIRED' })
})

it('preserves original admission on unrelated failures and missing choices', async () => {
  const resolve = vi.spyOn(credits, 'getModelTierRuntime')
  const tx = {} as RuntimeTx
  expect(await resolveCreditRetryModel(tx, 'author', 'speed', 'RUNTIME_PRE_DISPATCH_FAILED', selection)).toBeNull()
  expect(await resolveCreditRetryModel(tx, 'author', 'speed', 'CREDITS_EXHAUSTED', {})).toBeNull()
  expect(resolve).not.toHaveBeenCalled()
})
