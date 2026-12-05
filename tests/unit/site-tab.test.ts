// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { openSitePage, registerSiteTab } from '../../src/lib/site-tab'
import { openExternalUrl } from '../../src/lib/native-app'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('focuses the active editor without navigating and clears the new opener', () => {
  const cleanup = registerSiteTab('/account/profile')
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

it('routes Windows website settings through the shell account allowlist', () => {
  vi.stubGlobal('navigator', { userAgent: 'ChevoinkDesktop/1.0.0' })
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  openSitePage('/settings')
  expect(open).toHaveBeenCalledWith(location.origin + '/account/settings', '_blank', 'noopener,noreferrer')
})

it('keeps third-party HTTPS and uses the existing Android handoff for same-site pages', () => {
  vi.stubGlobal('navigator', { userAgent: 'ChevoinkApp/1.0.18' })
  const location = { href: 'https://example.test/studio', origin: 'https://example.test' }
  vi.stubGlobal('window', { location })
  openExternalUrl('/packs')
  expect(location.href).toBe('http://example.test/packs')
  openExternalUrl('https://other.test/path')
  expect(location.href).toBe('https://other.test/path')
})
