// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ImmersiveInsets } from '@/lib/native-app'
import { setupStudioCenterIme } from '@/lib/studio-center-ime'

const bridge = vi.hoisted(() => ({
  native: true,
  listener: undefined as ((value: ImmersiveInsets) => void) | undefined,
  request: vi.fn(async (_enabled: boolean) => true),
}))
vi.mock('@/lib/native-app', () => ({
  isNativeApp: () => bridge.native,
  setNativeStudioCenterImeOverlay: bridge.request,
  subscribeNativeInsetUpdates: (listener: typeof bridge.listener) => {
    bridge.listener = listener
    return () => { bridge.listener = undefined }
  },
}))

let controller: ReturnType<typeof setupStudioCenterIme>
let frames: FrameRequestCallback[]
const root = document.documentElement
const send = (active: boolean, bottom = 0, visible = bottom > 0) => bridge.listener?.({
  top: 0, bottom: 0, studioCenterImeOverlay: active, imeBottom: bottom, imeVisible: visible,
})
const tick = async () => {
  await Promise.resolve()
  await Promise.resolve()
  const pending = frames.splice(0)
  pending.forEach(f => f(0))
  await Promise.resolve()
}
function setup() {
  document.body.innerHTML = '<main data-app-shell data-studio-route="true"><aside><input aria-label="搜索"/></aside><div class="work-agent-frame"><header>任务</header><div data-agent-body data-desktop><div data-agent-composer-editor contenteditable="true" tabindex="0">输入</div></div></div><aside>检查区</aside></main>'
  const editor = document.querySelector<HTMLElement>('[data-agent-composer-editor]')!
  const body = document.querySelector<HTMLElement>('[data-agent-body]')!
  const search = document.querySelector<HTMLInputElement>('input')!
  const changed = vi.fn()
  controller = setupStudioCenterIme(changed)
  return { editor, body, search, changed }
}
beforeEach(() => {
  bridge.native = true
  bridge.request.mockReset().mockResolvedValue(true)
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('navigator', { userAgent: 'Android ChevoinkApp/1.0.21' })
  frames = []
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = () => {} })
})
afterEach(async () => {
  controller?.dispose()
  controller = undefined
  await tick()
  document.body.innerHTML = ''
  root.removeAttribute('data-native-tablet-ime-overlay')
  vi.unstubAllGlobals()
})

it('does not opt older Android shells into overlay on a composer focus', async () => {
  const { editor, body } = setup()
  bridge.listener?.({ top: 0, bottom: 0, edgeToEdge: true })
  editor.focus()
  await tick()
  expect(bridge.request).not.toHaveBeenCalled()
  expect(root.hasAttribute('data-native-tablet-ime-overlay')).toBe(false)
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
})

it('requires the actual native confirmation and scopes measured insets to the center pane', async () => {
  const { editor, body, search, changed } = setup()
  send(false)
  editor.focus()
  await tick()
  expect(bridge.request).toHaveBeenLastCalledWith(true)
  expect(root.hasAttribute('data-native-tablet-ime-overlay')).toBe(false)
  send(true, 260)
  await tick()
  expect(controller?.active()).toBe(true)
  expect(controller?.keyboardVisible()).toBe(true)
  expect(root.dataset.nativeTabletImeOverlay).toBe('true')
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('260px')
  expect(root.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
  expect(search.closest('aside')?.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
  send(true, 277); send(true, 290); await tick()
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('290px')
  expect(changed).toHaveBeenCalledTimes(1)
  send(true, 0, true); await tick() // floating keyboard, no bottom overlap
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('0px')
  send(true, 0, false); await tick() // keyboard closes without blurring composer
  expect(controller?.active()).toBe(true)
  expect(controller?.keyboardVisible()).toBe(false)
  expect(bridge.request).toHaveBeenCalledTimes(1)
  search.focus(); await tick()
  expect(bridge.request).toHaveBeenLastCalledWith(false)
  expect(root.dataset.nativeTabletImeOverlay).toBe('true') // actual native disable is still pending
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
  send(false); await tick()
  expect(root.hasAttribute('data-native-tablet-ime-overlay')).toBe(false)
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
})

it('holds the overlay through the keyboard dismissal on blur, then releases ownership', async () => {
  const { editor, body } = setup()
  send(false); editor.focus(); await tick(); send(true, 250); await tick()
  editor.blur(); await tick()
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('250px')
  expect(bridge.request).toHaveBeenCalledTimes(1)
  send(true, 80, true); await tick()
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('80px')
  send(true, 0, false); await tick()
  expect(bridge.request).toHaveBeenLastCalledWith(false)
  send(false); await tick()
  expect(controller?.active()).toBe(false)
})

it('clears the local owner when the work route exits or rotates away', async () => {
  const { editor, body } = setup()
  send(false); editor.focus(); await tick(); send(true, 240); await tick()
  vi.stubGlobal('innerWidth', 800); vi.stubGlobal('innerHeight', 1280)
  window.dispatchEvent(new Event('orientationchange')); await tick()
  expect(bridge.request).toHaveBeenLastCalledWith(false)
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
  send(false); await tick()
  vi.stubGlobal('innerWidth', 1280); vi.stubGlobal('innerHeight', 800)
  window.dispatchEvent(new Event('orientationchange')); await tick()
  expect(bridge.request).toHaveBeenLastCalledWith(true)
  send(true, 200); await tick()
  body.closest('[data-app-shell]')?.removeAttribute('data-studio-route')
  window.dispatchEvent(new Event('chevoink:studio-center-ime-layout')); await tick()
  expect(bridge.request).toHaveBeenLastCalledWith(false)
  expect(body.style.getPropertyValue('--studio-center-ime-inset')).toBe('')
})