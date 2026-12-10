import { isMobileClientPlatform } from './desktop-app'
import { isWebClient, isWelcomePublicPath } from './web-client'

// Only name public app screens. Never put credentials, queries or draft IDs into window.name.
const screens = new Set(
  '/ /studio /welcome /agent /features /discover /rankings /community /messages /search /me /settings /legal /version /report /appeal /plan /packs /checkout /account/profile /account/usage /account/posts /account/billing /account/plan /account/docs /account/download'.split(
    ' ',
  ),
)
const prefix = 'chevoink:screen:'
const mobileWelcomeTabs = new Map<string, Window>()
function screen(path: string) {
  if (path.startsWith('/studio/novel/')) return '/studio'
  if (path === '/account') return '/account/profile'
  if (path === '/account/welcome') return '/welcome'
  if (path === '/account/packs') return '/packs'
  if (path === '/account/settings') return '/settings'
  return screens.has(path) ? path : null
}

function reuse(url: URL, navigate?: (path: string) => void, currentPath = ''): boolean {
  const key = screen(url.pathname)
  if (!key || url.origin !== window.location.origin || url.username || url.password) return false
  if (!isWebClient()) {
    if (navigate) navigate(url.pathname + url.search + url.hash)
    else window.location.assign(url.href)
    return true
  }
  if (isWelcomePublicPath(url.pathname)) return false
  const name = prefix + key
  const mobileWelcome = isWelcomePublicPath(currentPath) && isMobileClientPlatform()
  try {
    const prior = mobileWelcome ? mobileWelcomeTabs.get(name) : undefined
    // Mobile browsers can block an empty popup on the first visit. Give that
    // window its real address immediately and reuse the named tab thereafter.
    if (mobileWelcome && (!prior || prior.closed || prior.name !== name)) {
      const opened = window.open(url.href, name)
      if (!opened) {
        if (navigate) navigate(url.pathname + url.search + url.hash)
        else window.location.assign(url.href)
        return true
      }
      opened.opener = null
      mobileWelcomeTabs.set(name, opened)
      return true
    }
    // Named lookup keeps a live editor in its existing document.
    const tab = window.open('', name)
    if (!tab) return false
    // Chromium also resets opener when retrieving an existing named tab.
    tab.opener = null
    if (tab.location.href === 'about:blank') {
      tab.location.replace(url.href)
    } else {
      const live = new URL(tab.location.href)
      if (live.origin !== url.origin || screen(live.pathname) !== key) return false
      if (live.href !== url.href && (url.search || url.hash || url.pathname.startsWith('/studio/novel/'))) {
        if (key === '/studio') return false
        tab.location.assign(url.href)
      }
    }
    if (key === '/plan' || key === '/account/plan') tab.dispatchEvent(new Event('chevoink:reopen-plans'))
    tab.focus()
    return true
  } catch {
    // A closed or cross-origin window must never be repurposed.
    return false
  }
}

export function openSitePage(path: '/account/docs' | '/account/usage' | '/settings' | '/studio') {
  if (!reuse(new URL(path, window.location.href))) window.open(path, '_blank', 'noopener,noreferrer')
}

export function registerSiteTab(path: string, navigate?: (path: string) => void) {
  const key = screen(path)
  const name = key && prefix + key
  if (name && isWebClient()) window.name = name
  else if (window.name.startsWith(prefix)) window.name = ''
  function click(event: MouseEvent) {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
      return
    const a = event.target instanceof Element ? event.target.closest('a') : null
    if (
      !(a instanceof HTMLAnchorElement) ||
      a.target !== '_blank' ||
      a.hasAttribute('download') ||
      !/^https?:$/.test(a.protocol)
    )
      return
    if (reuse(new URL(a.href), navigate, path)) event.preventDefault()
  }
  document.addEventListener('click', click)
  return () => {
    document.removeEventListener('click', click)
    if (window.name === name) window.name = ''
  }
}
