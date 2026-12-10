import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const script = readFileSync(new URL('../../public/boot-theme.js', import.meta.url), 'utf8')

function boot(saved: string | null, options: { darkSystem?: boolean; native?: boolean; userAgent?: string; url?: string; navigationType?: string; appearance?: (value: unknown) => Promise<void> } = {}) {
  let theme = ''
  const meta = { setAttribute: vi.fn(), removeAttribute: vi.fn() }
  const dataset: { sessionActivity: string; bootPlatform?: string; bootWelcome?: string } = { sessionActivity: 'native' }
  let splashVisible = true
  let onSystemChange: ((event: { matches: boolean }) => void) | undefined
  const media = {
    matches: Boolean(options.darkSystem),
    addEventListener: (_type: string, listener: typeof onSystemChange) => { onSystemChange = listener },
    removeEventListener: () => { onSystemChange = undefined },
  }
  const root = { dataset, classList: { remove: () => { theme = '' }, add: (value: string) => { theme = value } } }
  runInNewContext(script, {
    localStorage: { getItem: () => saved },
    location: new URL(options.url ?? '/', 'https://example.test'),
    performance: { getEntriesByType: () => [{ type: options.navigationType ?? 'navigate' }] },
    URLSearchParams,
    document: { documentElement: root, querySelector: () => meta, getElementById: () => splashVisible ? {} : null },
    getComputedStyle: () => ({ getPropertyValue: () => theme === 'dark' ? '#111318' : '#f4f0e8' }),
    navigator: { userAgent: options.userAgent ?? (options.native ? 'Android ChevoinkApp/1.0.13' : 'Chrome') },
    window: { matchMedia: () => media, Capacitor: { Plugins: { ImmersiveMode: { setSystemBarAppearance: options.appearance } } } },
  })
  return { get theme() { return theme }, meta, dataset, changeSystem: (matches: boolean) => onSystemChange?.({ matches }),
    removeSplash: () => { splashVisible = false } }
}

describe('loading page theme before the app bundle mounts', () => {
  it.each(['light', 'dark'])('matches native system bars to the saved %s loading background', theme => {
    const appearance = vi.fn(async () => {})
    const result = boot(JSON.stringify({ state: { themePreference: theme } }), { native: true, appearance })
    const color = theme === 'dark' ? '#111318' : '#f4f0e8'
    expect(result.theme).toBe(theme)
    expect(result.dataset.bootPlatform).toBe('android')
    expect(result.meta.setAttribute).toHaveBeenCalledWith('content', color)
    expect(result.meta.removeAttribute).toHaveBeenCalledExactlyOnceWith('media')
    expect(appearance).toHaveBeenCalledExactlyOnceWith({ color, dark: theme === 'dark' })
  })

  it.each([null, '{', JSON.stringify({ version: 0, state: { theme: 'light' } }), JSON.stringify({ state: { themePreference: 'system' } })])('matches a dark system on the first paint with preference %s', saved => {
    expect(boot(saved, { darkSystem: true }).theme).toBe('dark')
  })

  it('keeps the splash and Android bars on the system theme until the splash is removed', () => {
    const appearance = vi.fn(async () => {})
    const result = boot(null, { native: true, appearance })
    expect(result.theme).toBe('light')
    result.changeSystem(true)
    expect(result.theme).toBe('dark')
    expect(result.meta.setAttribute).toHaveBeenLastCalledWith('content', '#111318')
    expect(appearance).toHaveBeenLastCalledWith({ color: '#111318', dark: true })
    result.removeSplash()
    result.changeSystem(false)
    expect(result.theme).toBe('dark')
    expect(appearance).toHaveBeenCalledTimes(2)
  })

  it('keeps an explicit light selection on a dark system', () => {
    const result = boot(JSON.stringify({ state: { themePreference: 'light' } }), { darkSystem: true })
    result.changeSystem(false)
    result.changeSystem(true)
    expect(result.theme).toBe('light')
  })

  it('retains the legacy dark choice on a light system', () => {
    expect(boot(JSON.stringify({ version: 0, state: { theme: 'dark' } })).theme).toBe('dark')
  })

  it('selects the desktop loading surface only in the Windows shell', () => {
    expect(boot(null, { userAgent: 'Edge ChevoinkDesktop/1.0.10' }).dataset.bootPlatform).toBe('windows')
    expect(boot(null, { userAgent: 'Windows Edge' }).dataset.bootPlatform).toBeUndefined()
  })

  it.each([
    '/',
    '/welcome',
    '/features',
    '/account/docs?doc=faq#details',
    '/api/app-releases/artifacts/stable/index.html?route=%2Fwelcome%3Ffrom%3Dhome',
  ])('uses a static Welcome loading mark before mounting %s', url => {
    expect(boot(null, { url }).dataset.bootWelcome).toBe('')
  })

  it('keeps existing presentation for explicit home, direct Studio and native startup', () => {
    expect(boot(null, { url: '/', navigationType: 'reload' }).dataset.bootWelcome).toBeUndefined()
    expect(boot(null, { url: '/?view=home' }).dataset.bootWelcome).toBeUndefined()
    expect(boot(null, { url: '/studio' }).dataset.bootWelcome).toBeUndefined()
    expect(boot(null, { native: true }).dataset.bootWelcome).toBeUndefined()
  })

  it('keeps browser loading independent of native capabilities', () => {
    const appearance = vi.fn(async () => {})
    expect(boot(null, { appearance }).theme).toBe('light')
    expect(appearance).not.toHaveBeenCalled()
  })

  it('keeps loading on older shells, malformed storage and a rejected appearance call', async () => {
    expect(boot('{', { native: true }).theme).toBe('light')
    const appearance = vi.fn(async () => { throw new Error('unsupported') })
    expect(boot(null, { native: true, appearance }).theme).toBe('light')
    await Promise.resolve()
    expect(appearance).toHaveBeenCalledOnce()
  })
})
