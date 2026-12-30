import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStartupPrompt, type UpdateOffer } from '../../src/features/site-content/startup-prompt'

const offer: UpdateOffer = { platform: 'windows', update: { version: '1.0.20' } }
const delayedCheck = (ms: number) => () => new Promise<UpdateOffer>(resolve => setTimeout(() => resolve(offer), ms))

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('startup notification priority', () => {
  it('allows only the update when it arrives within the announcement deadline', async () => {
    const remember = vi.fn()
    const prompt = createStartupPrompt(delayedCheck(2000), false, remember)

    prompt.start()
    expect(prompt.claim('announcement')).toBe(false)
    await vi.advanceTimersByTimeAsync(2000)

    expect(prompt.store.getState()).toEqual({ phase: 'update', available: offer })
    expect(prompt.claim('announcement')).toBe(false)
    expect(prompt.claim('update')).toBe(true)
    expect(prompt.claim('update')).toBe(false)
    expect(prompt.claim('announcement')).toBe(false)
    expect(remember).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('never automatically reopens for a late update (announcement shown=%s)', async shown => {
    const prompt = createStartupPrompt(delayedCheck(5000), false, () => {})

    prompt.start()
    await vi.advanceTimersByTimeAsync(2999)
    expect(prompt.store.getState().phase).toBe('checking')
    await vi.advanceTimersByTimeAsync(1)
    expect(prompt.store.getState().phase).toBe('announcement')
    if (shown) expect(prompt.claim('announcement')).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)

    expect(prompt.store.getState()).toEqual({ phase: shown ? 'shown' : 'announcement', available: offer })
    expect(prompt.claim('update')).toBe(false)
  })

  it.each([true, false])('gives a manual check ownership before automatic presentation (result already known=%s)', async resultKnown => {
    const prompt = createStartupPrompt(delayedCheck(1000), false, () => {})
    prompt.start()
    if (resultKnown) {
      await vi.advanceTimersByTimeAsync(1000)
      expect(prompt.store.getState().phase).toBe('update')
    }

    expect(prompt.beginManualUpdate()).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)

    expect(prompt.claim('update')).toBe(false)
    expect(prompt.store.getState()).toEqual({ phase: 'announcement', available: offer })
  })

  it('rejects a manual update while the automatic update is open', async () => {
    const prompt = createStartupPrompt(delayedCheck(1000), false, () => {})
    prompt.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(prompt.claim('update')).toBe(true)
    expect(prompt.beginManualUpdate()).toBe(false)
    prompt.closeAutomaticUpdate()
    expect(prompt.beginManualUpdate()).toBe(true)
    expect(prompt.claim('update')).toBe(false)
  })

  it('honors elapsed time when the browser delays the deadline callback', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const prompt = createStartupPrompt(async () => {
      now.mockReturnValue(5100)
      return offer
    }, false, () => {})

    prompt.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(prompt.store.getState()).toEqual({ phase: 'announcement', available: offer })
    expect(prompt.claim('update')).toBe(false)
  })

  it.each(['failed', 'latest'] as const)('allows announcement immediately once the platform check returns %s', async outcome => {
    const prompt = createStartupPrompt(() =>
      outcome === 'failed' ? Promise.reject(new Error('offline')) : Promise.resolve(null), false, () => {})

    prompt.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(prompt.claim('announcement')).toBe(true)
  })

  it('preserves a tab claim during refresh and checks the platform only once per document', async () => {
    const check = vi.fn(delayedCheck(2000))
    const prompt = createStartupPrompt(check, true, () => {})
    prompt.start()
    prompt.start()
    await vi.advanceTimersByTimeAsync(3000)
    expect(check).toHaveBeenCalledTimes(1)
    expect(prompt.store.getState()).toEqual({ phase: 'shown', available: offer })
    expect(prompt.claim('announcement')).toBe(false)
  })

  it('allows an eligible announcement on a fresh browser tab without a native package check', () => {
    const first = createStartupPrompt(null, false, () => {})
    expect(first.claim('announcement')).toBe(true)
    expect(first.claim('announcement')).toBe(false)
    expect(createStartupPrompt(null, false, () => {}).claim('announcement')).toBe(true)
  })
})

it.each([false, true])('prioritizes a verified mandatory Android offer arriving after the automatic deadline (already showed=%s)', async previouslyShown => {
  vi.stubGlobal('navigator', { userAgent: 'Android ChevoinkApp/1.0.21' })
  try {
    const required: UpdateOffer = { platform: 'android', manifest: {
      latestVersionName: '1.0.22',
      url: 'https://chevoink.chevolink.com/download/chevoink-v1.0.22.apk',
      mandatory: true,
    } }
    const prompt = createStartupPrompt(() => new Promise(resolve => setTimeout(() => resolve(required), 5000)), previouslyShown, () => {})
    prompt.start()
    await vi.advanceTimersByTimeAsync(3000)
    if (!previouslyShown) expect(prompt.claim('announcement')).toBe(true)
    expect(prompt.beginManualUpdate()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(prompt.store.getState()).toEqual({ phase: 'update', available: required })
    expect(prompt.beginManualUpdate()).toBe(false)
    expect(prompt.claim('update')).toBe(true)
    expect(prompt.claim('announcement')).toBe(false)
  } finally { vi.unstubAllGlobals() }
})
