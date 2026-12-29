// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { bindNotifications, notify, setTaskView } from '@/features/notifications/delivery'
import { DEVICE_SELECTION_KEY } from '@/lib/auth-token'

const play = vi.hoisted(() => vi.fn())
vi.mock('@/features/notifications/sound', () => ({
  createSoundPlayer: () => ({ play, unlocked: () => true, unlock: vi.fn(), close: vi.fn() }),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  play.mockClear()
})

it('never emits a system notification on relay, expired receipt, or after switching login', async () => {
  vi.useFakeTimers()
  const emitted = vi.fn()
  let deliver!: (data: unknown) => void
  vi.stubGlobal('Notification', class {
    static permission = 'granted'
    constructor() { emitted() }
  })
  vi.stubGlobal('BroadcastChannel', class {
    onmessage?: (value: { data: unknown }) => void
    constructor() { deliver = data => this.onmessage?.({ data }) }
    postMessage() {}
    close() {}
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  setTaskView(null, false)
  const select = (id: string) => localStorage.setItem(DEVICE_SELECTION_KEY, JSON.stringify({ id, userId: 'same' }))
  select('a')
  const dispose = bindNotifications('same', 'a')
  document.dispatchEvent(new Event('pointerdown'))
  const key = 'chevoink:studio:notice-receipts:same'
  const at = Date.now()
  const receipt = { id: 'done:1', at, audio: { kind: 'done', session: 's' } }
  localStorage.setItem(key, JSON.stringify([receipt]))
  deliver({ sound: 'forged', at })
  deliver({ sound: receipt.id, at: at + 1 })
  expect(play).not.toHaveBeenCalled()
  deliver({ sound: receipt.id, at })
  deliver({ sound: receipt.id, at })
  expect(play).toHaveBeenCalledOnce()
  localStorage.setItem(key, JSON.stringify([receipt]))
  vi.setSystemTime(at + 5001)
  deliver({ sound: receipt.id, at })
  notify('same', { kind: 'done', id: 'another', session: 's' })
  select('b')
  await vi.runAllTimersAsync()
  expect(play).toHaveBeenCalledOnce()
  expect(emitted).not.toHaveBeenCalled()
  dispose()
})
