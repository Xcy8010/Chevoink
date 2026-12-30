import { createContext, useContext } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

import { checkAppUpdate, requiresAndroidUpdate, type VersionManifest } from '@/lib/app-update'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { checkDesktopUpdate, getDesktopInfo, type DesktopUpdate } from '@/lib/desktop-update'
import { isNativeApp } from '@/lib/native-app'

export type UpdateOffer =
  | { platform: 'android'; manifest: VersionManifest }
  | { platform: 'windows'; update: DesktopUpdate }

export const STARTUP_PROMPT_KEY = 'chevoink:startup-prompt-shown'
const TAB_KEY = 'chevoink:startup-prompt-tab'
const UPDATE_WAIT_MS = 3000

type AutomaticPrompt = 'announcement' | 'update'
type Phase = 'checking' | AutomaticPrompt | 'shown'
type PromptState = {
  phase: Phase
  /** Remains available in Settings after the automatic deadline or dismissal. */
  available: UpdateOffer | null
}

export function createStartupPrompt(
  check: (() => Promise<UpdateOffer | null>) | null,
  previouslyShown: boolean,
  rememberShown: () => void,
) {
  const store = createStore<PromptState>(() => ({
    phase: previouslyShown ? 'shown' : check ? 'checking' : 'announcement',
    available: null,
  }))
  let started = false
  let failed = false
  let checking = false
  let manualUpdateRequested = false
  let automaticUpdateOpen = false

  function claim(kind: AutomaticPrompt) {
    if (store.getState().phase !== kind) return false
    automaticUpdateOpen = kind === 'update'
    store.setState({ phase: 'shown' })
    rememberShown()
    return true
  }

  function requestMandatoryUpdate(manifest: VersionManifest) {
    if (!requiresAndroidUpdate(manifest)) return false
    const available: UpdateOffer = { platform: 'android', manifest }
    // A verified mandatory update is not counted as an optional startup notice.
    // A manual check or a slow response must not silently consume it.
    store.setState(automaticUpdateOpen
      ? { available }
      : { available, phase: 'update' })
    return true
  }

  function beginManualUpdate() {
    const current = store.getState().available
    if (automaticUpdateOpen || current?.platform === 'android' && requiresAndroidUpdate(current.manifest)) return false
    manualUpdateRequested = true
    if (store.getState().phase === 'update') store.setState({ phase: 'announcement' })
    return true
  }

  function closeAutomaticUpdate() {
    automaticUpdateOpen = false
  }

  function start() {
    if (!check || started || checking) return
    started = true
    failed = false
    checking = true
    const deadline = performance.now() + UPDATE_WAIT_MS
    const allowAnnouncement = () => {
      if (store.getState().phase === 'checking') store.setState({ phase: 'announcement' })
    }
    const timer = setTimeout(allowAnnouncement, UPDATE_WAIT_MS)
    void Promise.resolve().then(check).then(available => {
      if (available?.platform === 'android' && requestMandatoryUpdate(available.manifest)) return
      const phase = store.getState().phase
      if (phase === 'checking') {
        store.setState({ available, phase: available && !manualUpdateRequested && performance.now() < deadline ? 'update' : 'announcement' })
      } else if (available) {
        store.setState({ available })
      }
    }).catch(() => { failed = true; allowAnnouncement() }).finally(() => { checking = false; clearTimeout(timer) })
  }

  function retryFailedCheck() {
    if (!failed || checking) return
    started = false
    start()
  }

  // One check per genuine foreground transition; never revive an already
  // consumed optional startup prompt or recheck a known mandatory offer.
  function refreshMandatoryUpdate() {
    const current = store.getState().available
    if (!check || checking || current?.platform === 'android' && requiresAndroidUpdate(current.manifest)) return
    if (failed) { retryFailedCheck(); return }
    checking = true
    void Promise.resolve().then(check).then(available => {
      if (available?.platform === 'android') requestMandatoryUpdate(available.manifest)
    }).catch(() => { failed = true }).finally(() => { checking = false })
  }

  return { store, claim, start, beginManualUpdate, closeAutomaticUpdate, requestMandatoryUpdate, retryFailedCheck, refreshMandatoryUpdate }
}

export function createBrowserStartupPrompt() {
  const windows = isWindowsDesktopApp()
  const android = isNativeApp()
  const check = windows ? async () => {
    const info = await getDesktopInfo()
    if (info.updateDialogs !== 1) return null
    const result = await checkDesktopUpdate()
    return result.status === 'update' ? { platform: 'windows', update: result.update } as const : null
  } : android ? async () => {
    const result = await checkAppUpdate()
    return result.status === 'update' ? { platform: 'android', manifest: result.manifest } as const : null
  } : null
  const browserTab = !windows && !android
  let previouslyShown = false
  let tabId: string | null = null
  try {
    previouslyShown = sessionStorage.getItem(STARTUP_PROMPT_KEY) === '1'
    if (browserTab && navigator.locks) tabId = sessionStorage.getItem(TAB_KEY) || crypto.randomUUID()
  } catch { /* The mounted document still tracks its own prompt. */ }

  const prompt = createStartupPrompt(check, previouslyShown, () => {
    try { sessionStorage.setItem(STARTUP_PROMPT_KEY, '1') } catch { /* Keep the mounted-document claim. */ }
  })
  if (!tabId) return prompt
  const lockManager = navigator.locks
  let startupAttached = false
  // A browser's Duplicate Tab can clone sessionStorage. The source document
  // owns its scope lock until pagehide, so only the copy resets its prompt.
  function holdTabScope(id: string, detectCopy: boolean) {
    try { sessionStorage.setItem(TAB_KEY, id) } catch { /* Inaccessible storage is covered by the mounted-document claim. */ }
    void lockManager.request(TAB_KEY + ':' + id, { ifAvailable: true }, lock => {
      if (!lock) {
        if (!detectCopy) return
        try {
          sessionStorage.removeItem(STARTUP_PROMPT_KEY)
          sessionStorage.removeItem('site-announcement-dismissals')
        } catch { /* The copy can still decide from current data. */ }
        prompt.store.setState({ phase: 'announcement' })
        holdTabScope(crypto.randomUUID(), false)
        return
      }
      return new Promise<void>(resolve => {
        window.addEventListener('pagehide', () => resolve(), { once: true })
      })
    }).catch(() => { /* Tab storage still enforces the budget when the lock API fails. */ })
  }
  return {
    ...prompt,
    start() {
      if (startupAttached) return
      startupAttached = true
      prompt.start()
      holdTabScope(tabId, true)
      window.addEventListener('pageshow', event => {
        if (!event.persisted) return
        try {
          const id = sessionStorage.getItem(TAB_KEY)
          if (id) holdTabScope(id, false)
        } catch { /* A restored document retains its in-memory claim. */ }
      })
    },
  }
}

export const StartupPromptContext = createContext<ReturnType<typeof createStartupPrompt> | null>(null)
const outsideProvider = { ...createStartupPrompt(null, false, () => {}), claim: () => true, requestMandatoryUpdate: () => false }

export function useStartupPrompt() {
  const prompt = useContext(StartupPromptContext) ?? outsideProvider
  const state = useStore(prompt.store)
  return { ...state, claim: prompt.claim, beginManualUpdate: prompt.beginManualUpdate, closeAutomaticUpdate: prompt.closeAutomaticUpdate, requestMandatoryUpdate: prompt.requestMandatoryUpdate }
}
