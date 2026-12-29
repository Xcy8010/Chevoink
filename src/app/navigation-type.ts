import { createContext, useContext } from 'react'
import { useNavigationType, type NavigationType } from 'react-router-dom'

export const AppNavigationTypeContext = createContext<NavigationType | null>(null)

export function useAppNavigationType() {
  const routeAction = useNavigationType()
  return useContext(AppNavigationTypeContext) ?? routeAction
}

import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, type Location } from 'react-router-dom'

// Keep only the current router's entries, never a URL supplied by a caller.
// A fresh tab, a full reload and a change of viewer all start without a parent.
import { isPhoneViewport, subscribePhone } from '@/lib/handheld'
const accountPath = (path: string) => /^\/account(?:\/|$)/i.test(path)
const transientPath = (path: string) => /^\/(?:login|register|checkout)(?:\/|$)/i.test(path)
const scrollAreas = [
  '[data-app-main-scroll]', '.account-center[data-page]', '.account-web:not(.account-center)',
  '.account-native:not(.account-center)', '.account-center-nav', '.ink-prefnav', '.studio-settings-main',
  '[data-studio-mobile-navigation-scroll]', '.studio-mobile-account-panel',
] as const
type ScrollPosition = { area: typeof scrollAreas[number], top: number, left: number }
type AccountView = {
  fields: Record<string, unknown>
  preferences?: boolean
  accountCard?: boolean
  helpExpanded?: boolean
  scroll: ScrollPosition[]
}
type AccountVisit = {
  key: string, path: string, index: number, owner: string | null, parent?: string
  view: AccountView
}
type AccountTrail = {
  visit: AccountVisit
  resume?: AccountView & { cardPending: { current: boolean } }
  account: boolean
  back: () => void
}
export const AccountTrailContext = createContext<AccountTrail | null>(null)
export function useAccountTrail() { return useContext(AccountTrailContext) }

// The entry is scoped to the actual route. Preserve UI choices only, never
// form drafts, credentials, page URLs, or the workspace's own router state.
export function useAccountField<T>(name: string, initial: T) {
  const trail = useAccountTrail()
  const [value, setValue] = useState<T>(() => (trail?.resume?.fields[name] as T | undefined) ?? initial)
  useLayoutEffect(() => {
    if (trail) trail.visit.view.fields[name] = value
  }, [trail, name, value])
  return [value, setValue] as const
}

function captureAccountOrigin(view: AccountView) {
  view.preferences = !!document.querySelector('.studio-settings-page[data-phone-index]')
  view.accountCard = !!document.querySelector('[data-handheld-account][open]')
  view.helpExpanded = !!document.querySelector('[data-handheld-account] .studio-help-group button[aria-expanded=true]')
  view.scroll = []
  for (const area of scrollAreas) {
    const node = document.querySelector<HTMLElement>(area)
    if (node && (node.scrollTop || node.scrollLeft))
      view.scroll.push({ area, top: node.scrollTop, left: node.scrollLeft })
  }
}

function restoreScroll(positions: ScrollPosition[]) {
  if (!positions.length) return
  const interrupts = ['pointerdown', 'touchstart', 'keydown', 'wheel']
  let stopped = false
  let frame = 0
  let contentSize: ResizeObserver | undefined
  function stop() {
    if (stopped) return
    stopped = true
    observer?.disconnect()
    contentSize?.disconnect()
    window.clearTimeout(timer)
    cancelAnimationFrame(frame)
    for (const type of interrupts) document.removeEventListener(type, stop, true)
  }
  function apply() {
    frame = 0
    const pending = positions.filter(({ area, top, left }) => {
      const node = document.querySelector<HTMLElement>(area)
      if (!node?.clientHeight || node.closest('[data-route-loading]')) return true
      // AppShell measures its mobile header after the initial paint. The
      // resulting padding change can move the footer even after a first hit.
      if (area === '[data-app-main-scroll]' && !contentSize) {
        const content = node.querySelector('.app-main-content')
        if (content) {
          contentSize = new ResizeObserver(schedule)
          contentSize.observe(content, { box: 'border-box' })
        }
      }
      node.scrollTop = top
      node.scrollLeft = left
      return Math.abs(node.scrollTop - top) > 1 || Math.abs(node.scrollLeft - left) > 1
    })
    if (!pending.length) {
      observer?.disconnect()
      if (!contentSize) stop()
    }
  }
  const schedule = () => { if (!stopped && !frame) frame = requestAnimationFrame(apply) }
  const observer = new MutationObserver(schedule)
  observer.observe(document.body, { childList: true, subtree: true })
  for (const type of interrupts) document.addEventListener(type, stop, { capture: true, passive: true })
  const timer = window.setTimeout(stop, 2000)
  schedule()
  return stop
}

// Read the action above <Routes location={...}>. Inside that boundary React
// Router masks PUSH as POP. A nonzero browser history length proves nothing.
export function usePhoneAccountTrail(location: Location, action: NavigationType, owner: string | null, blocked: boolean) {
  const phone = useSyncExternalStore(subscribePhone, isPhoneViewport, () => false)
  const navigate = useNavigate()
  const visits = useRef(new Map<string, AccountVisit>())
  const previous = useRef<AccountVisit>()
  const { key, pathname } = location
  const enabled = phone && !blocked && !transientPath(pathname)
  const trail = useMemo<AccountTrail | null>(() => {
    if (!enabled) return null
    const state = window.history.state
    const index = state?.idx
    if ((state?.key ?? 'default') !== key || !Number.isInteger(index)) return null
    const last = previous.current
    const prior = last?.owner === owner ? last : undefined
    const saved = visits.current.get(key)
    const match = saved && saved.owner === owner && saved.path === pathname && saved.index === index ? saved : undefined
    const account = accountPath(pathname)
    let parent: string | undefined
    if (account && prior) {
      if (action === 'PUSH' && prior.index + 1 === index) parent = prior.key
      else if (action === 'REPLACE' && prior.index === index && accountPath(prior.path)) parent = prior.parent
    }
    const visit = match ?? { key, path: pathname, index, owner, parent, view: { fields: {}, scroll: [] } }
    // A drawer can unmount and open many times on the same entry. Replay its
    // disclosure once for this POP, without changing a later Forward/Back.
    const resume = action === 'POP' && match && prior && accountPath(prior.path)
      ? { ...match.view, cardPending: { current: !!match.view.accountCard } }
      : undefined
    function back() {
      const current = window.history.state
      if ((current?.key ?? 'default') !== key || current?.idx !== index) return
      const source = visit.parent && visits.current.get(visit.parent)
      if (source && source.owner === owner && source.index === index - 1) navigate(-1)
      else navigate('/me', { replace: true })
    }
    return { visit, account, resume, back }
  }, [enabled, key, pathname, owner, action, navigate])
  useLayoutEffect(() => {
    const entries = visits.current
    if (!trail || previous.current?.owner !== owner) entries.clear()
    previous.current = trail?.visit
    if (!trail) return
    const { visit, resume } = trail
    if (action !== 'POP') {
      for (const [savedKey, saved] of entries) {
        if (saved.index >= visit.index && savedKey !== visit.key) entries.delete(savedKey)
      }
    }
    entries.set(visit.key, visit)
    if (entries.size > 64) entries.delete(entries.keys().next().value!)
    const beforeLink = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a, [role=link]')) captureAccountOrigin(visit.view)
    }
    document.addEventListener('click', beforeLink, true)
    const cancel = resume && restoreScroll(resume.scroll)
    return () => {
      document.removeEventListener('click', beforeLink, true)
      cancel?.()
    }
  }, [trail, owner, action])
  return trail
}
