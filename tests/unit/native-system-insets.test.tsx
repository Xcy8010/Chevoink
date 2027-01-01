// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enterNativeImmersive, exitNativeImmersive, observeNativeInsets, type ImmersiveInsets } from '@/lib/native-app'
import { setNativeImmersiveSafeArea, setupSafeAreaFallback } from '@/lib/safe-area'
import { foldLayout } from '@/lib/handheld'
import { useNativeReaderImmersive } from '@/features/reader/useNativeReaderImmersive'

const normal: ImmersiveInsets = { top: 0, bottom: 0, left: 0, right: 0, immersive: false, measurement: 'remaining' }
let current: ImmersiveInsets
let notify: (insets: ImmersiveInsets) => void
let stop: (() => void) | undefined
const remove = vi.fn(async () => {})
const getInsets = vi.fn(async () => current)
const enter = vi.fn(async (): Promise<ImmersiveInsets> => {
  current = { top: 48, bottom: 0, left: 0, right: 0, immersive: true, measurement: 'remaining' }
  return { ...current, measurement: 'stable' }
})
const exit = vi.fn(async () => { current = { ...normal }; return current })
const background = vi.fn(async () => {})

function installBridge(modern = true, enableEdgeToEdge?: () => Promise<ImmersiveInsets>) {
  Object.defineProperty(window, 'Capacitor', { configurable: true, value: { Plugins: {
    ImmersiveMode: { enter, exit, enableEdgeToEdge, ...(modern ? { getInsets, addListener: vi.fn((_event: string, listener: typeof notify) => { notify = listener; return { remove } }) } : {}) },
    StatusBar: { setBackgroundColor: background, setStyle: vi.fn(async () => {}) },
  } } })
}

function Reader({ comments = false, color = '#111111' }: { comments?: boolean; color?: string }) {
  useNativeReaderImmersive(comments, color)
  return <input aria-label="评论" />
}

beforeEach(() => {
  vi.clearAllMocks()
  current = { ...normal }
  notify = () => {}
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Android ChevoinkApp/1.0.7' })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  Object.defineProperty(window.screen, 'height', { configurable: true, value: 800 })
  document.documentElement.style.setProperty('--app-bg', '#fafafa')
  installBridge()
})

afterEach(async () => {
  cleanup()
  await exitNativeImmersive()
  stop?.()
  stop = undefined
  enter.mockReset().mockImplementation(async () => {
    current = { ...normal, top: 48, immersive: true }
    return { ...current, measurement: 'stable' }
  })
})

describe('native system-bar safe-area ownership', () => {
  it('coalesces shrinking fold insets on a constrained device without delaying protection or a cover handoff', async () => {
    const cpu = vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(4)
    vi.stubGlobal('innerWidth', 712)
    const style = document.documentElement.style
    const top = () => style.getPropertyValue('--safe-top')
    const frames = new Map<number, FrameRequestCallback>()
    let id = 0
    const paint = () => {
      const batch = [...frames.values()]
      frames.clear()
      batch.forEach(fn => fn(0))
    }
    try {
      current = { ...normal, edgeToEdge: true, top: 37, foldLayout: 'regular' }
      stop = setupSafeAreaFallback()
      await waitFor(() => expect(top()).toBe('37px'))
      vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++id, fn); return id })
      vi.stubGlobal('cancelAnimationFrame', (token: number) => frames.delete(token))
      for (const value of [34, 30, 25]) {
        notify({ ...current, top: value })
        paint()
        expect(top()).toBe('37px')
        expect(frames.size).toBe(1)
      }
      paint()
      expect(top()).toBe('25px')
      notify({ ...current, top: 19 })
      notify({ ...current, top: 44 })
      expect(top()).toBe('44px')
      expect(frames.size).toBe(0)
      notify({ ...current, top: 0 })
      expect(top()).toBe('0px')
      notify(current)
      notify({ ...current, top: 24 })
      notify({ ...current, top: 28, foldLayout: 'none' })
      expect(top()).toBe('28px')
      expect(frames.size).toBe(0)
      notify(current)
      notify({ ...current, top: 21 })
      stop?.()
      stop = undefined
      expect(frames.size).toBe(0)
    } finally {
      cpu.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('takes the native fold layout independently of status visibility and clears it on teardown', async () => {
    vi.stubGlobal('innerWidth', 758)
    vi.stubGlobal('screen', { width: 800, height: 712 })
    const cpu = vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(4)
    const root = document.documentElement
    try {
      current = { ...normal, edgeToEdge: true, top: 37, foldLayout: 'regular' }
      stop = setupSafeAreaFallback()
      await waitFor(() => expect(foldLayout()).toBe('regular'))
      expect(root.hasAttribute('data-android-lite')).toBe(true)
      notify({ ...current, top: 0 })
      expect(foldLayout()).toBe('regular')
      notify({ ...current, foldLayout: 'none' })
      expect(foldLayout()).toBe('none')
      expect(root.style.getPropertyValue('--safe-top')).toBe('37px')
      notify({ ...current, foldLayout: 'compact' })
      expect(foldLayout()).toBe('compact')
      stop?.()
      stop = undefined
      expect(root.hasAttribute('data-android-lite')).toBe(false)
      expect(foldLayout()).toBe('none')
    } finally {
      cpu.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('keeps only the tablet rail steady while Studio hides and restores the status bar', async () => {
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('screen', { width: 1280, height: 800 })
    try {
      current = { ...normal, edgeToEdge: true, top: 38 }
      stop = setupSafeAreaFallback()
      const style = document.documentElement.style
      await waitFor(() => expect(style.getPropertyValue('--tablet-rail-inset')).toBe('38px'))
      document.documentElement.setAttribute('data-studio-android', '')
      for (const top of [0, 12, 38, 0]) {
        notify({ ...current, top })
        expect(style.getPropertyValue('--safe-top')).toBe(`${top}px`)
        expect(style.getPropertyValue('--tablet-rail-inset')).toBe('38px')
      }
      document.documentElement.removeAttribute('data-studio-android')
      notify({ ...current, top: 0 })
      expect(style.getPropertyValue('--tablet-rail-inset')).toBe('38px')
      vi.stubGlobal('innerWidth', 1100)
      notify({ ...current, top: 38 })
      notify({ ...current, top: 24 })
      expect(style.getPropertyValue('--tablet-rail-inset')).toBe('24px')
      vi.stubGlobal('screen', { width: 800, height: 1280 })
      notify({ ...current, top: 24 })
      expect(style.getPropertyValue('--tablet-rail-inset')).toBe('')
      expect(style.getPropertyValue('--safe-top')).toBe('24px')
    } finally {
      document.documentElement.removeAttribute('data-studio-android')
      vi.unstubAllGlobals()
    }
  })

  it('keeps the startup surface fitted through the first paint without either splash', async () => {
    const splash = document.createElement('div')
    splash.id = 'app-loading'
    document.body.append(splash)
    const enableEdgeToEdge = vi.fn(async () => ({ ...normal, top: 38, bottom: 24, edgeToEdge: true }))
    installBridge(true, enableEdgeToEdge)
    const frames: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback))
    stop = setupSafeAreaFallback()
    const authSplash = document.createElement('div')
    authSplash.className = 'boot-splash'
    try {
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(enableEdgeToEdge).not.toHaveBeenCalled()
      document.body.append(authSplash)
      splash.remove()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(enableEdgeToEdge).not.toHaveBeenCalled()
      expect(document.documentElement.hasAttribute('data-native-layout-pending')).toBe(false)
      authSplash.remove()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(document.documentElement.hasAttribute('data-native-layout-pending')).toBe(true)
      expect(frames).toHaveLength(1)
      frames.shift()!(0)
      await Promise.resolve()
      expect(enableEdgeToEdge).not.toHaveBeenCalled()
      frames.shift()!(16)
      await waitFor(() => expect(enableEdgeToEdge).toHaveBeenCalledOnce())
      expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('38px')
      expect(document.documentElement.style.getPropertyValue('--bottom-bar-inset')).toBe('24px')
      expect(frames).toHaveLength(0)
      notify(normal)
      expect(frames).toHaveLength(0)
      notify({ ...normal, top: 36, bottom: 24, edgeToEdge: true })
      expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('36px')
      frames.shift()!(32)
      expect(document.documentElement.hasAttribute('data-native-layout-pending')).toBe(true)
      frames.shift()!(48)
      expect(document.documentElement.hasAttribute('data-native-layout-pending')).toBe(false)
    } finally {
      raf.mockRestore()
      splash.remove()
      authSplash.remove()
    }
  })

  it('reveals the fitted page if the shell rejects the geometry change', async () => {
    const splash = document.createElement('div')
    splash.id = 'app-loading'
    document.body.append(splash)
    installBridge(true, async () => { throw Error('Unsupported window') })
    stop = setupSafeAreaFallback()
    splash.remove()
    await waitFor(() => expect(getInsets).toHaveBeenCalledOnce())
    expect(document.documentElement.hasAttribute('data-native-layout-pending')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
  })

  it('bounds the startup handoff when the native layout notification is missing', async () => {
    const splash = document.createElement('div')
    splash.id = 'app-loading'
    document.body.append(splash)
    const enable = vi.fn(async () => ({ ...normal, top: 32, edgeToEdge: true }))
    installBridge(true, enable)
    stop = setupSafeAreaFallback()
    splash.remove()
    await waitFor(() => expect(enable).toHaveBeenCalledOnce())
    await waitFor(() => expect(document.documentElement.hasAttribute('data-native-layout-pending')).toBe(false))
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('32px')
  })

  it('accepts the real injected synchronous listener handle and cleans it up', async () => {
    stop = setupSafeAreaFallback()
    await waitFor(() => expect(getInsets).toHaveBeenCalled())
    stop?.()
    stop = undefined
    await waitFor(() => expect(remove).toHaveBeenCalledOnce())
  })

  it('keeps app startup working if bridge listener registration throws synchronously', async () => {
    Object.defineProperty(window, 'Capacitor', { configurable: true, value: { Plugins: { ImmersiveMode: {
      getInsets, addListener: () => { throw Error('Bridge not ready') },
    } } } })
    expect(() => { stop = setupSafeAreaFallback() }).not.toThrow()
    await waitFor(() => expect(getInsets).toHaveBeenCalled())
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
  })

  it('reads native insets once for the same frame of foreground and viewport notifications', async () => {
    stop = setupSafeAreaFallback()
    await waitFor(() => expect(getInsets).toHaveBeenCalledOnce())
    current = { ...normal, bottom: 24, edgeToEdge: true }
    window.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('orientationchange'))
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--bottom-bar-inset')).toBe('24px'))
    expect(getInsets).toHaveBeenCalledTimes(2)
  })

  it('does not invent a top band when a fitted native viewport matches screen height', async () => {
    stop = setupSafeAreaFallback()
    await waitFor(() => expect(getInsets).toHaveBeenCalled())
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
    expect(document.documentElement.style.getPropertyValue('--safe-bottom')).toBe('0px')
  })

  it('preserves explicit zero hints on old APKs instead of adding fixed gesture padding', () => {
    installBridge(false)
    stop = setupSafeAreaFallback()
    setNativeImmersiveSafeArea(true, { top: 44, bottom: 0 })
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('44px')
    expect(document.documentElement.style.getPropertyValue('--safe-bottom')).toBe('0px')
    setNativeImmersiveSafeArea(false)
    window.dispatchEvent(new Event('resize'))
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
  })

  it('uses changing measured cutout edges and clears stale immersive events after leaving', async () => {
    stop = setupSafeAreaFallback()
    await enterNativeImmersive()
    setNativeImmersiveSafeArea(true, { top: 48, bottom: 0 })
    notify({ top: 0, bottom: 0, left: 52, right: 0, immersive: true, measurement: 'remaining' })
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
    expect(document.documentElement.style.getPropertyValue('--safe-left')).toBe('52px')
    setNativeImmersiveSafeArea(false)
    notify({ top: 60, bottom: 24, immersive: true })
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
    expect(document.documentElement.style.getPropertyValue('--safe-left')).toBe('0px')
  })

  it('measures edge-to-edge normal layout without double-counting native fitted space', async () => {
    current = { ...normal, top: 36, bottom: 20 }
    stop = setupSafeAreaFallback()
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('36px'))
    current = { ...normal }
    window.dispatchEvent(new Event('orientationchange'))
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px'))
  })

  it('subscribes before opting into edge-to-edge and applies matching normal and immersive geometry', async () => {
    const root = document.documentElement
    let enable!: (insets: ImmersiveInsets) => void
    const enableEdgeToEdge = vi.fn(() => new Promise<ImmersiveInsets>(resolve => { enable = resolve }))
    installBridge(true, enableEdgeToEdge)
    stop = setupSafeAreaFallback()
    await waitFor(() => expect(enableEdgeToEdge).toHaveBeenCalledOnce())
    expect(root.hasAttribute('data-native-edge-to-edge')).toBe(false)
    current = { ...normal, edgeToEdge: true, top: 28, bottom: 24 }
    notify(current)
    enable(current)
    await waitFor(() => expect(root.hasAttribute('data-native-edge-to-edge')).toBe(true))
    expect(root.style.getPropertyValue('--safe-top')).toBe('28px')
    expect(root.style.getPropertyValue('--safe-bottom')).toBe('0px')
    expect(root.style.getPropertyValue('--bottom-bar-inset')).toBe('24px')

    notify({ ...current, bottom: 0 })
    expect(root.style.getPropertyValue('--safe-bottom')).toBe('0px')
    expect(root.style.getPropertyValue('--bottom-bar-inset')).toBe('0px')
    expect(enableEdgeToEdge).toHaveBeenCalledOnce()
    setNativeImmersiveSafeArea(true, { top: 48, bottom: 0 })
    notify({ ...current, top: 42, bottom: 0, immersive: true })
    expect(root.hasAttribute('data-native-edge-to-edge')).toBe(false)
    expect(root.style.getPropertyValue('--safe-top')).toBe('42px')
    setNativeImmersiveSafeArea(false)
    notify(current)
    expect(root.hasAttribute('data-native-edge-to-edge')).toBe(true)
    stop?.()
    stop = undefined
    expect(root.hasAttribute('data-native-edge-to-edge')).toBe(false)
    expect(root.style.getPropertyValue('--safe-top')).toBe('')
    expect(root.style.getPropertyValue('--bottom-bar-inset')).toBe('')
  })

  it('retains reader bottom geometry during comments and clears only page padding on departure', async () => {
    stop = setupSafeAreaFallback()
    const view = render(<StrictMode><Reader comments /></StrictMode>)
    await waitFor(() => expect(exit).toHaveBeenCalled())
    current = { ...normal, edgeToEdge: true, top: 28, bottom: 24 }
    notify(current)
    const root = document.documentElement
    expect(root.style.getPropertyValue('--safe-bottom')).toBe('24px')
    expect(root.style.getPropertyValue('--bottom-bar-inset')).toBe('24px')
    view.unmount()
    await waitFor(() => expect(current.bottom).toBe(0))
    notify({ ...normal, edgeToEdge: true, top: 28, bottom: 24 })
    expect(root.style.getPropertyValue('--safe-bottom')).toBe('0px')
    expect(root.style.getPropertyValue('--bottom-bar-inset')).toBe('24px')
  })

  it('keeps the fitted layout when an older proxy rejects edge-to-edge', async () => {
    const root = document.documentElement
    const enableEdgeToEdge = vi.fn(async () => { throw Error('UNIMPLEMENTED') })
    installBridge(true, enableEdgeToEdge)
    stop = setupSafeAreaFallback()
    await waitFor(() => expect(getInsets).toHaveBeenCalledOnce())
    expect(enableEdgeToEdge).toHaveBeenCalledOnce()
    expect(root.hasAttribute('data-native-edge-to-edge')).toBe(false)
    expect(root.style.getPropertyValue('--safe-top')).toBe('0px')
    expect(root.style.getPropertyValue('--safe-bottom')).toBe('0px')
  })

  it('rejects malformed bridge insets and removes subscriptions resolved after cleanup', async () => {
    let finish!: (handle: { remove: typeof remove }) => void
    Object.defineProperty(window, 'Capacitor', { configurable: true, value: { Plugins: { ImmersiveMode: {
      getInsets, addListener: (_event: string, listener: typeof notify) => { notify = listener; return new Promise(resolve => { finish = resolve }) },
    } } } })
    const received = vi.fn()
    const dispose = observeNativeInsets(received)
    await waitFor(() => expect(typeof finish).toBe('function'))
    notify({ top: Number.NaN, bottom: 0 })
    expect(received).not.toHaveBeenCalled()
    dispose()
    finish({ remove })
    await waitFor(() => expect(remove).toHaveBeenCalledOnce())
  })

  it('does not restore immersive padding when an enter finishes after comments open', async () => {
    let finish!: (value: ImmersiveInsets) => void
    enter.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    stop = setupSafeAreaFallback()
    const view = render(<Reader />)
    await waitFor(() => expect(enter).toHaveBeenCalledOnce())
    view.rerender(<Reader comments />)
    finish({ top: 60, bottom: 24 })
    await waitFor(() => expect(exit).toHaveBeenCalled())
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
    expect(document.documentElement.style.getPropertyValue('--safe-bottom')).toBe('0px')
    await waitFor(() => expect(background).toHaveBeenLastCalledWith({ color: '#111111' }))
  })

  it('restores the normal layout after rapid StrictMode mount and route unmount', async () => {
    stop = setupSafeAreaFallback()
    const view = render(<StrictMode><Reader /></StrictMode>)
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('48px'))
    view.unmount()
    await waitFor(() => expect(current.immersive).toBe(false))
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('0px')
  })

  it('retains the browser fallback without invoking a native plugin', () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Android QQBrowser' })
    stop = setupSafeAreaFallback()
    expect(document.documentElement.style.getPropertyValue('--safe-top')).toBe('32px')
    expect(getInsets).not.toHaveBeenCalled()
  })
})
