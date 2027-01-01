import { isNativeApp, observeNativeInsets, refreshNativeInsets, type ImmersiveInsets } from './native-app'
import { isNativeAndroidTabletLandscape, setNativeFoldLayout } from './handheld'

const EDGES = ['top', 'bottom', 'left', 'right'] as const
let applyFn: (() => void) | null = null
let nativeImmersive = false
let nativeReader = false
let nativeHint: ImmersiveInsets | null = null
let measured: ImmersiveInsets | null = null

/** Reading retains page insets, including while comments temporarily show system bars. */
export function setNativeReaderSafeArea(active: boolean) {
  nativeReader = active
  applyFn?.()
}

export function setNativeImmersiveSafeArea(active: boolean, insets?: ImmersiveInsets | null) {
  nativeImmersive = active
  nativeHint = active ? insets ?? null : null
  applyFn?.()
}

export function refreshSafeArea() {
  applyFn?.()
  void refreshNativeInsets()
}

/** Zero is a measured inset, including gesture-free and already-fitted edges. */
function inset(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

export function setupSafeAreaFallback(): (() => void) | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !/Android/i.test(navigator.userAgent)) return
  const native = isNativeApp()
  const root = document.documentElement
  // Avoid live background blur and full-screen scaling on small Android
  // devices. Unknown capabilities keep the existing presentation.
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  const light = (memory != null && memory > 0 && memory <= 4)
    || (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4)
  root.toggleAttribute('data-android-lite', light)
  const probe = native ? null : document.createElement('div')
  if (probe) {
    probe.style.cssText = 'position:fixed;width:0;height:env(safe-area-inset-top,0px);pointer-events:none;visibility:hidden;'
    root.append(probe)
  }
  let refreshFrame: number | undefined
  let settleTop: number | undefined
  let pendingTop: number | undefined
  let previousTop = 0
  let railInset = 0
  let railWidth = 0
  // While Android animates its bar, keep the larger safe inset until two
  // frames agree. Never delay extra protection, a fully hidden bar, a turn,
  // the reader or a change to a normal phone/cover.
  const foldTop = (top: number, hold: boolean) => {
    if (hold && top > 0 && top < previousTop && top === pendingTop) return previousTop
    if (settleTop !== undefined) cancelAnimationFrame(settleTop)
    settleTop = pendingTop = undefined
    if (!hold || top === 0 || top >= previousTop) {
      previousTop = top
      return top
    }
    pendingTop = top
    settleTop = requestAnimationFrame(() => {
      settleTop = requestAnimationFrame(() => {
        settleTop = pendingTop = undefined
        previousTop = top
        root.style.setProperty('--safe-top', top + 'px')
      })
    })
    return previousTop
  }
  const apply = () => {
    const style = root.style
    if (native) {
      // Native shells own layout. Measure only the safe space still overlapping
      // the WebView; screen-height guesses double-count island/bar animations.
      const current = measured?.immersive === nativeImmersive ? measured : null
      // Read viewport geometry before changing inherited CSS variables.
      // Reading innerWidth after a write would force layout on every inset.
      const width = window.innerWidth
      const wide = current?.edgeToEdge === true && !nativeImmersive && isNativeAndroidTabletLandscape()
      const holdTop = light && railWidth === width && !nativeReader && !nativeImmersive && current?.edgeToEdge === true
        && (current.foldLayout === 'compact' || current.foldLayout === 'regular')
      for (const edge of EDGES) {
        const fallback = nativeImmersive ? inset(nativeHint?.[edge], edge === 'top' ? 32 : edge === 'bottom' ? 24 : 0) : 0
        const property = `--safe-${edge}`
        const raw = inset(current?.[edge], fallback)
        const pixels = edge === 'top' ? foldTop(raw, holdTop) : raw
        if (edge === 'bottom' && style.getPropertyValue('--bottom-bar-inset') !== `${pixels}px`) {
          style.setProperty('--bottom-bar-inset', `${pixels}px`)
        }
        // Ordinary pages draw to the bottom. Fixed controls own their inset as
        // internal padding, so there is no separate page-colored strip.
        const value = `${edge === 'bottom' && !nativeReader && !nativeImmersive ? 0 : pixels}px`
        if (style.getPropertyValue(property) !== value) style.setProperty(property, value)
      }
      // Only the rail keeps the visible bar's space across the Studio handoff.
      // The command row and every other surface still follow live insets.
      const keepRail = railWidth === width && (root.hasAttribute('data-studio-android') || current?.top === 0)
      const nextRailInset = wide ? Math.max(keepRail ? railInset : 0, current.top) : 0
      railWidth = width
      if (nextRailInset !== railInset) {
        railInset = nextRailInset
        if (railInset) style.setProperty('--tablet-rail-inset', `${railInset}px`)
        else style.removeProperty('--tablet-rail-inset')
      }
      root.toggleAttribute('data-native-edge-to-edge', current?.edgeToEdge === true && !nativeImmersive)
      return
    }
    for (const edge of EDGES) style.removeProperty(`--safe-${edge}`)
    // Preserve the existing QQ/WeChat fallback outside the native shell.
    if (!document.fullscreenElement && probe && probe.getBoundingClientRect().height < 1 && window.innerHeight >= window.screen.height - 1) {
      style.setProperty('--safe-top', '32px')
    }
  }
  applyFn = apply
  const stop = observeNativeInsets(insets => {
    measured = insets
    apply()
    if (native) setNativeFoldLayout(insets.foldLayout)
  })
  const refresh = () => {
    if (!native) {
      apply()
      return
    }
    if (refreshFrame !== undefined) return
    refreshFrame = window.requestAnimationFrame(() => {
      refreshFrame = undefined
      apply()
      void refreshNativeInsets()
    })
  }
  const onVisibility = () => { if (document.visibilityState === 'visible') refresh() }
  apply()
  window.addEventListener('resize', refresh)
  window.addEventListener('orientationchange', refresh)
  window.addEventListener('pageshow', refresh)
  document.addEventListener('visibilitychange', onVisibility)
  document.addEventListener('fullscreenchange', apply)
  return () => {
    stop()
    if (settleTop !== undefined) cancelAnimationFrame(settleTop)
    if (refreshFrame !== undefined) window.cancelAnimationFrame(refreshFrame)
    probe?.remove()
    window.removeEventListener('resize', refresh)
    window.removeEventListener('orientationchange', refresh)
    window.removeEventListener('pageshow', refresh)
    document.removeEventListener('visibilitychange', onVisibility)
    document.removeEventListener('fullscreenchange', apply)
    if (applyFn === apply) applyFn = null
    measured = null
    if (native) setNativeFoldLayout(undefined)
    nativeHint = null
    nativeImmersive = false
    nativeReader = false
    root.removeAttribute('data-native-edge-to-edge')
    root.removeAttribute('data-android-lite')
    root.style.removeProperty('--bottom-bar-inset')
    root.style.removeProperty('--tablet-rail-inset')
    for (const edge of EDGES) root.style.removeProperty(`--safe-${edge}`)
  }
}
