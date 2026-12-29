import { useLayoutEffect, useRef } from 'react'
import { isDarkColor, isNativeApp, normalizeSystemSurfaceColor, registerNativeSystemSurface, restoreNativeSystemBarsToTheme } from '@/lib/native-app'
import './android-surface.css'

// A drawer or sheet can meet the navigation bar without changing the header.
// Keep the actual surface visible through Android's transparent bar.
function bottomSurface() {
  if (!document.querySelector('[data-studio-route]') || !document.elementsFromPoint) return null
  const layers = document.elementsFromPoint(innerWidth / 2, innerHeight - 1)
  for (const layer of layers) {
    const style = getComputedStyle(layer)
    if (style.opacity === '0') continue
    const backgroundColor = normalizeSystemSurfaceColor(style.backgroundColor)
    if (backgroundColor) return { backgroundColor, dark: isDarkColor(backgroundColor), studio: true as const }
  }
  return null
}

export function useAndroidStudioSurface(route: string, page: string, drawer: boolean, settings: boolean) {
  const update = useRef<() => void>()
  useLayoutEffect(() => {
    if (!isNativeApp() || !/Android/i.test(navigator.userAgent)) return
    const root = document.documentElement
    root.setAttribute('data-studio-android', '')
    const release = registerNativeSystemSurface(bottomSurface, 'bottom')
    let frame = 0
    let forceNative = false
    function refresh() {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        restoreNativeSystemBarsToTheme({ forceNative })
        forceNative = false
      })
    }
    update.current = refresh
    function resume() {
      if (document.hidden) return
      forceNative = true
      refresh()
    }
    function settled(event: Event) {
      if (event.target instanceof Element && event.target.matches(
        'dialog, [role="dialog"], [data-studio-motion-panel], .ink-tools, .studio-settings-page, .studio-mobile-drawer',
      )) refresh()
    }
    // Observe only the theme/insets and portal mounts, never the message tree.
    const observer = new MutationObserver(refresh)
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'style', 'data-native-edge-to-edge'] })
    observer.observe(document.body, { childList: true })
    const viewport = ['resize', 'orientationchange', 'pageshow', 'focus']
    const layers = ['toggle', 'close', 'transitionend', 'animationend']
    viewport.forEach(name => window.addEventListener(name, resume))
    layers.forEach(name => document.addEventListener(name, settled, true))
    document.addEventListener('visibilitychange', resume)
    return () => {
      update.current = undefined
      observer.disconnect()
      cancelAnimationFrame(frame)
      viewport.forEach(name => window.removeEventListener(name, resume))
      layers.forEach(name => document.removeEventListener(name, settled, true))
      document.removeEventListener('visibilitychange', resume)
      root.removeAttribute('data-studio-android')
      release()
    }
  }, [])
  useLayoutEffect(() => { update.current?.() }, [route, page, drawer, settings])
}
