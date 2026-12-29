// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { URL as NodeURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const script = readFileSync(new NodeURL('../../public/boot-theme.js', import.meta.url), 'utf8')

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
    document: Object.assign(new EventTarget(), { documentElement: root, querySelector: () => meta, getElementById: () => splashVisible ? {} : null }),
    getComputedStyle: () => ({ getPropertyValue: () => theme === 'dark' ? '#0e0e0e' : '#f7f7f6' }),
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
    const color = theme === 'dark' ? '#0e0e0e' : '#f7f7f6'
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
    expect(result.meta.setAttribute).toHaveBeenLastCalledWith('content', '#0e0e0e')
    expect(appearance).toHaveBeenLastCalledWith({ color: '#0e0e0e', dark: true })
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

function resourceBoot(url = 'https://example.test/') {
  vi.useFakeTimers()
  // A separate, browser-backed document keeps event capture, connection state,
  // replacement scripts, attributes and cleanup realistic without fetching.
  const doc = document.implementation.createHTMLDocument()
  doc.documentElement.dataset.sessionActivity = 'native'
  const base = doc.createElement('base')
  base.href = 'https://example.test/'
  doc.head.append(base)
  const splash = doc.createElement('div')
  splash.id = 'app-loading'
  doc.body.append(splash)
  const original = doc.createElement('script')
  original.type = 'module'
  original.src = '/assets/index-fakeHash_123.js'
  original.setAttribute('crossorigin', 'anonymous')
  original.nonce = 'fixture-nonce'
  doc.head.append(original)
  const remove = vi.spyOn(doc, 'removeEventListener')
  runInNewContext(script, {
    document: doc,
    HTMLScriptElement,
    URL,
    URLSearchParams,
    localStorage: { getItem: () => null },
    location: new URL(url),
    performance: { getEntriesByType: () => [{ type: 'navigate' }] },
    getComputedStyle: () => ({ getPropertyValue: () => '#f7f7f6' }),
    navigator: { userAgent: 'Chrome' },
    window: {},
    setTimeout,
    clearTimeout,
  })
  function event(node: HTMLElement, type: 'error' | 'load') {
    node.dispatchEvent(new Event(type))
  }
  function entry() {
    return doc.head.querySelector<HTMLScriptElement>('script[type=module]')!
  }
  return { doc, splash, original, remove, event, entry }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('native entry resource recovery before the app bundle arrives', () => {
  it('replaces only the failed entry with the same URL, attributes and nonce, then detaches listeners on success', () => {
    const { doc, original, splash, event, entry, remove } = resourceBoot()
    const ordinary = doc.createElement('script')
    ordinary.type = 'module'
    ordinary.src = '/assets/Feature-fake.js'
    doc.head.append(ordinary)
    const foreign = doc.createElement('script')
    foreign.type = 'module'
    foreign.src = 'https://other.test/assets/index-untrusted.js'
    doc.head.append(foreign)
    event(ordinary, 'error')
    event(foreign, 'error')
    vi.advanceTimersByTime(1200)
    expect(entry()).toBe(original)
    expect(splash.querySelector('[role=alert]')).toBeNull()

    event(original, 'error')
    event(original, 'error') // Duplicate delivery must not consume another attempt.
    vi.advanceTimersByTime(299)
    expect(entry()).toBe(original)
    vi.advanceTimersByTime(1)
    const first = entry()
    expect(first).not.toBe(original)
    expect(original.isConnected).toBe(false)
    expect(first.src).toBe(original.src)
    expect(first.type).toBe('module')
    expect(first.getAttribute('crossorigin')).toBe('anonymous')
    expect(first.nonce).toBe('fixture-nonce')
    event(first, 'load')
    expect(remove.mock.calls.map(args => [args[0], args[2]])).toEqual([['error', true], ['load', true]])
    event(first, 'error')
    vi.advanceTimersByTime(2000)
    expect(entry()).toBe(first)
    expect(splash.querySelector('[role=alert]')).toBeNull()
  })

  it('bounds automatic attempts and lets explicit retry use the original entry URL without reloading', () => {
    const { original, splash, event, entry } = resourceBoot()
    event(original, 'error')
    vi.advanceTimersByTime(300)
    const first = entry()
    event(first, 'error')
    vi.advanceTimersByTime(899)
    expect(entry()).toBe(first)
    vi.advanceTimersByTime(1)
    const second = entry()
    expect(second).not.toBe(first)
    event(second, 'error')
    vi.advanceTimersByTime(2000)
    expect(entry()).toBe(second)
    expect(splash.querySelector('[role=alert]')?.textContent).toContain('暂时无法加载应用')
    splash.querySelector<HTMLButtonElement>('button')!.click()
    const manual = entry()
    expect(manual).not.toBe(second)
    expect(manual.src).toBe(original.src)
    expect(splash.querySelector('[role=alert]')).toBeNull()
    event(manual, 'load')
    expect(entry()).toBe(manual)
  })

  it('never installs recovery for immutable archived releases', () => {
    const { original, event, entry, splash } = resourceBoot('https://example.test/api/app-releases/artifacts/stable/index.html?route=%2Fstudio')
    event(original, 'error')
    vi.advanceTimersByTime(3000)
    expect(entry()).toBe(original)
    expect(splash.querySelector('[role=alert]')).toBeNull()
  })

  it('does not recover a failure after its original entry leaves the document', () => {
    const { original, event, doc, splash } = resourceBoot()
    event(original, 'error')
    original.remove()
    vi.advanceTimersByTime(3000)
    expect(doc.head.querySelector('script')).toBeNull()
    expect(splash.querySelector('[role=alert]')).toBeNull()
  })
})