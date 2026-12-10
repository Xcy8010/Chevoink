// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { openSitePage, registerSiteTab } from '../../src/lib/site-tab'
import { openExternalUrl } from '../../src/lib/native-app'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(['/account/profile', '/welcome'])('focuses the active editor from %s without reloading it', path => {
  const cleanup = registerSiteTab(path)
  const tab = { location: { href: location.origin + '/studio/novel/work' }, focus: vi.fn(), opener: window }
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  const anchor = document.createElement('a')
  anchor.href = '/studio'
  anchor.target = '_blank'
  document.body.append(anchor)
  try {
    anchor.click()
    expect(tab.focus).toHaveBeenCalledOnce()
    expect(tab.opener).toBeNull()
    expect(tab.location.href).toContain('/studio/novel/work')
  } finally { anchor.remove(); cleanup() }
})

it.each(['ChevoinkApp/1.0.18', 'ChevoinkDesktop/1.0.0'])('opens site screens in the signed-in client (%s)', userAgent => {
  vi.stubGlobal('navigator', { userAgent })
  const navigate = vi.fn()
  const cleanup = registerSiteTab('/studio', navigate)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const links = ['/plan?select=pro69', '/packs', '/checkout?product=pro69', '/account/billing?order=local-order#details']
  const anchor = document.createElement('a')
  anchor.target = '_blank'
  document.body.append(anchor)
  try {
    for (const href of links) {
      anchor.href = href
      expect(anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false)
    }
    expect(navigate.mock.calls).toEqual(links.map(href => [href]))
    expect(open).not.toHaveBeenCalled()

    anchor.href = 'https://external.example/plan'
    const external = new MouseEvent('click', { bubbles: true, cancelable: true })
    anchor.addEventListener('click', () => {
      // Suppress jsdom's default navigation after checking the interceptor left it alone.
      queueMicrotask(() => external.preventDefault())
    }, { once: true })
    expect(anchor.dispatchEvent(external)).toBe(true)
    expect(navigate).toHaveBeenCalledTimes(links.length)
  } finally { anchor.remove(); cleanup() }
})

it.each(['/studio', '/community', '/discover'])('loads %s in the current mobile tab when the browser blocks a new tab', href => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile' })
  const navigate = vi.fn()
  const cleanup = registerSiteTab('/welcome', navigate)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.target = '_blank'
  document.body.append(anchor)
  try {
    expect(anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false)
    expect(navigate).toHaveBeenCalledExactlyOnceWith(href)
    expect(open).toHaveBeenCalledExactlyOnceWith(new URL(href, location.href).href, 'chevoink:screen:' + href)
  } finally { anchor.remove(); cleanup() }
})

it('opens a real mobile destination first and uses the established named lookup after that', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile' })
  const cleanup = registerSiteTab('/welcome')
  const name = 'chevoink:screen:/studio'
  const tab = { name, location: { href: location.origin + '/studio/novel/work?session=existing' }, focus: vi.fn(), opener: window, closed: false }
  const replacement = { ...tab }
  const open = vi.spyOn(window, 'open').mockReturnValueOnce(tab as unknown as Window)
    .mockReturnValueOnce(tab as unknown as Window).mockReturnValueOnce(replacement as unknown as Window)
  const anchor = document.createElement('a')
  anchor.href = '/studio'
  anchor.target = '_blank'
  document.body.append(anchor)
  const click = () => anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  try {
    expect(click()).toBe(false)
    expect(open).toHaveBeenNthCalledWith(1, location.origin + '/studio', name)
    expect(click()).toBe(false)
    expect(open).toHaveBeenNthCalledWith(2, '', name)
    expect(tab.focus).toHaveBeenCalledOnce()
    expect(tab.location.href).toBe(location.origin + '/studio/novel/work?session=existing')
    tab.closed = true
    expect(click()).toBe(false)
    expect(open).toHaveBeenNthCalledWith(3, location.origin + '/studio', name)
    replacement.closed = true
  } finally { anchor.remove(); cleanup() }
})

it('opens public help directly when called programmatically', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  openSitePage('/account/docs')
  expect(open).toHaveBeenCalledExactlyOnceWith('/account/docs', '_blank', 'noopener,noreferrer')
})

it('opens a programmatic Windows destination in the current WebView', () => {
  vi.stubGlobal('navigator', { userAgent: 'ChevoinkDesktop/1.0.0' })
  const location = { href: 'https://example.test/studio', origin: 'https://example.test', assign: vi.fn() }
  const open = vi.fn()
  vi.stubGlobal('window', { location, open })
  openSitePage('/settings')
  expect(location.assign).toHaveBeenCalledWith('https://example.test/settings')
  expect(open).not.toHaveBeenCalled()
})

it('keeps third-party HTTPS and uses the explicit Android browser handoff for downloads', () => {
  vi.stubGlobal('navigator', { userAgent: 'ChevoinkApp/1.0.18' })
  const location = { href: 'https://example.test/studio', origin: 'https://example.test' }
  vi.stubGlobal('window', { location })
  openExternalUrl('/download/client.apk')
  expect(location.href).toBe('http://example.test/download/client.apk')
  openExternalUrl('https://other.test/path')
  expect(location.href).toBe('https://other.test/path')
})
