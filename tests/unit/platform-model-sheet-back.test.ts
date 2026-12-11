// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { subscribePlatformLifecycle } from '../../src/features/studio/platform-capabilities'

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('refreshes once per Android foreground after paint, ignoring late wakeups and cancelling stale frames', () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.18')
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  let nativeActivity!: (state: { isActive: boolean }) => void
  vi.stubGlobal('Capacitor', { Plugins: { App: { addListener(event: string, callback: typeof nativeActivity) {
    if (event === 'appStateChange') nativeActivity = callback
    return { remove: vi.fn() }
  } } } })
  const onResume = vi.fn()
  const dispose = subscribePlatformLifecycle({ onBack: vi.fn(), onResume })
  const visibility = (state: DocumentVisibilityState) => {
    visible.mockReturnValue(state)
    document.dispatchEvent(new Event('visibilitychange'))
  }
  visibility('hidden')
  nativeActivity({ isActive: false })
  nativeActivity({ isActive: true })
  vi.advanceTimersByTime(100)
  expect(onResume).not.toHaveBeenCalled()
  visibility('visible')
  vi.advanceTimersToNextFrame()
  expect(onResume).not.toHaveBeenCalled()
  vi.advanceTimersToNextFrame()
  expect(onResume).toHaveBeenCalledOnce()
  nativeActivity({ isActive: true })
  vi.advanceTimersByTime(100)
  expect(onResume).toHaveBeenCalledOnce()
  visibility('hidden')
  visibility('visible')
  vi.advanceTimersToNextFrame()
  nativeActivity({ isActive: false })
  vi.advanceTimersByTime(100)
  expect(onResume).toHaveBeenCalledOnce()
  nativeActivity({ isActive: true })
  vi.advanceTimersByTime(100)
  expect(onResume).toHaveBeenCalledTimes(2)
  visibility('hidden')
  visibility('visible')
  dispose()
  vi.advanceTimersByTime(100)
  expect(onResume).toHaveBeenCalledTimes(2)
})

it('Android back dismisses the foreground model sheet before leaving the workspace', async () => {
  let back: (() => void) | undefined
  const remove = vi.fn()
  vi.stubGlobal('Capacitor', { Plugins: { App: { addListener: vi.fn(async (event: string, callback: () => void) => {
    if (event === 'backButton') back = callback
    return { remove }
  }) } } })
  const onBack = vi.fn()
  const dispose = subscribePlatformLifecycle({ onBack, onResume: vi.fn() })
  const dialog = document.createElement('dialog')
  dialog.setAttribute('open', '')
  dialog.setAttribute('data-native-back-dismiss', '')
  const cancel = vi.fn(() => dialog.remove())
  dialog.addEventListener('cancel', cancel)
  document.body.append(dialog)
  back!()
  expect(cancel).toHaveBeenCalledOnce()
  expect(onBack).not.toHaveBeenCalled()
  back!()
  expect(onBack).toHaveBeenCalledOnce()
  await Promise.resolve()
  dispose()
  expect(remove).toHaveBeenCalledTimes(2)
})
