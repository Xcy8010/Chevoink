// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readApiBlobResponse } from '@/app/read-recovery'
import { selectDevice } from '@/lib/auth-token'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { InkTurn } from '../../shared/contracts/ink-assistant'

const id = '0bdeacfa-3ca2-4b34-bbd8-e2266621d386'
const avatarPath = '/api/ink-assistant/avatar-previews/' + id
const imagePath = '/api/ink-assistant/uploads/' + id
const originalDecode = HTMLImageElement.prototype.decode
const originalOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine')
const originFetch = vi.fn()
const revoke = vi.fn()
const decode = vi.fn()
const created = vi.fn()
const intersections: Array<() => void> = []
const lists: Array<ReturnType<typeof transcript>> = []
const outage = () => new Response('gateway unavailable', { status: 503 })
const image = () => new Response(new Uint8Array([1,2,3]), { headers: { 'content-type': 'image/webp' } })

beforeEach(() => {
  vi.useFakeTimers()
  selectDevice(null)
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  HTMLImageElement.prototype.decode = decode.mockResolvedValue(undefined)
  created.mockReturnValue('blob:original')
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = created
    static revokeObjectURL = revoke
  })
  vi.stubGlobal('fetch', originFetch.mockImplementation(image))
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe() { intersections.push(() => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)) }
    disconnect() {}
  })
})

afterEach(() => {
  lists.splice(0).forEach(list => list.dispose())
  intersections.length = 0
  selectDevice(null)
  HTMLImageElement.prototype.decode = originalDecode
  if (originalOnline) Object.defineProperty(navigator, 'onLine', originalOnline)
  else Reflect.deleteProperty(navigator, 'onLine')
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function surface(theme = 'dark') {
  const paper = document.createElement('div')
  paper.className = 'sheet ' + theme
  const events = { navigate: vi.fn(), act: vi.fn(), end: vi.fn(), photo: vi.fn(), preview: () => 'data:image/webp;base64,AAAA' }
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, events)
  lists.push(list)
  return { list, paper, events }
}
function avatar() {
  const ui = surface()
  ui.list.render([{ id, at: new Date().toISOString(), message: '更换头像', reply: {
    text: '请确认', component: { kind: 'profileAvatar', url: avatarPath },
  } }], undefined, { nickname: '', version: 1 })
  const confirm = ui.paper.querySelector<HTMLButtonElement>('.message-options button')!
  return { ...ui, confirm }
}

function uploaded(theme = 'dark') {
  const ui = surface(theme)
  const turn: InkTurn = { id, at: new Date().toISOString(), message: '这张图', pending: true, reply: { text: '' } }
  ui.list.render([turn], id)
  const original = ui.paper.querySelector<HTMLImageElement>('.picture img')!
  expect(original.getAttribute('src')).toBe('data:image/webp;base64,AAAA')
  ui.list.render([{ ...turn, pending: false, image: imagePath }])
  const button = ui.paper.querySelector<HTMLButtonElement>('button.picture')!
  intersections.at(-1)!()
  return { ...ui, original, button }
}

it('uses the same bounded GET transport, does not decode successful bytes as text', async () => {
  const text = vi.fn()
  const blob = new Blob(['image'], { type: 'image/webp' })
  originFetch.mockResolvedValueOnce(outage()).mockResolvedValueOnce({ ok: true, status: 200, text, blob: async () => blob })
  const pending = readApiBlobResponse(imagePath, { credentials: 'include', redirect: 'error' })
  await vi.advanceTimersByTimeAsync(350)
  expect(await pending).toMatchObject({ blob })
  expect(text).not.toHaveBeenCalled()
  expect(originFetch.mock.calls.map(([url]) => url)).toEqual([imagePath, imagePath])
  expect(originFetch.mock.calls.every(([, init]) => !init.method && init.redirect === 'error')).toBe(true)
})

it('never returns a private Blob if the account changed during the first body read', async () => {
  selectDevice('device-a', 'user-a')
  let finish!: (blob: Blob) => void
  originFetch.mockResolvedValueOnce({ ok: true, status: 200, blob: () => new Promise<Blob>(resolve => { finish = resolve }) })
  const pending = readApiBlobResponse(imagePath, { credentials: 'include' })
  const refused = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(0)
  selectDevice('device-b', 'user-b')
  finish(new Blob(['old'], { type: 'image/webp' }))
  await refused
  expect(originFetch).toHaveBeenCalledTimes(1)
})

it('silently recovers the original private avatar preview after a 503 and still requires click to confirm', async () => {
  originFetch.mockResolvedValueOnce(outage())
  const { confirm, paper, events } = avatar()
  await vi.advanceTimersByTimeAsync(100)
  expect(paper.textContent).toContain('正在加载头像')
  expect(confirm.disabled).toBe(true)
  await vi.advanceTimersByTimeAsync(250)
  expect(paper.querySelector('.avatar-preview img')?.getAttribute('src')).toBe('blob:original')
  expect(confirm.disabled).toBe(false)
  expect(originFetch.mock.calls.map(([url]) => url)).toEqual([avatarPath, avatarPath])
  expect(events.act).not.toHaveBeenCalled()
  confirm.click()
  expect(events.act).toHaveBeenCalledExactlyOnceWith({ kind: 'profileAvatarConfirm', offerId: id })
})

it('keeps a valid avatar offer recoverable after the short retry window', async () => {
  originFetch.mockResolvedValueOnce(outage()).mockResolvedValueOnce(outage()).mockResolvedValueOnce(outage())
  const { confirm, paper, events } = avatar()
  await vi.advanceTimersByTimeAsync(1350)
  expect(paper.textContent).toContain('头像暂时没加载出来')
  expect(paper.textContent).not.toContain('预览已失效')
  expect(confirm.disabled).toBe(true)
  expect(originFetch).toHaveBeenCalledTimes(3)
  paper.querySelector<HTMLButtonElement>('.avatar-preview button')!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(confirm.disabled).toBe(false)
  expect(originFetch.mock.calls.map(([url]) => url)).toEqual(Array(4).fill(avatarPath))
  expect(events.act).not.toHaveBeenCalled()
})

it.each([401,403,404,410])('invalidates an actual unavailable avatar offer without retry (%s)', async status => {
  originFetch.mockResolvedValueOnce(new Response('gone', { status }))
  const { confirm, paper, events } = avatar()
  await vi.advanceTimersByTimeAsync(1500)
  expect(originFetch).toHaveBeenCalledTimes(1)
  expect(paper.textContent).toContain('预览已失效')
  expect(paper.querySelector('.avatar-preview img, .avatar-preview button')).toBeNull()
  expect(confirm.disabled).toBe(true)
  expect(events.act).not.toHaveBeenCalled()
})

it('expires a preview retry after the real five-minute offer lifetime', async () => {
  originFetch.mockResolvedValue(outage())
  const { confirm, paper } = avatar()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(paper.textContent).toContain('预览已失效')
  expect(paper.querySelector('.avatar-preview button')).toBeNull()
  expect(confirm.disabled).toBe(true)
  expect(originFetch).toHaveBeenCalledTimes(3)
})

it('cancels an avatar retry when the pending card is removed', async () => {
  originFetch.mockResolvedValueOnce(outage())
  const { list, paper, confirm } = avatar()
  await vi.advanceTimersByTimeAsync(100)
  list.dispose()
  await vi.advanceTimersByTimeAsync(2000)
  expect(originFetch).toHaveBeenCalledTimes(1)
  expect(originFetch.mock.calls[0][1].signal.aborted).toBe(true)
  expect(paper.querySelector('.avatar-preview')).toBeNull()
  expect(confirm.disabled).toBe(true)
})

it.each(['dark', 'light'])('preserves the same uploaded image placeholder through a transient 503 in %s', async theme => {
  originFetch.mockResolvedValueOnce(outage())
  const { original, button, events } = uploaded(theme)
  await vi.advanceTimersByTimeAsync(100)
  expect(button.querySelector('img')).toBe(original)
  expect(button.disabled).toBe(true)
  await vi.advanceTimersByTimeAsync(250)
  expect(button.querySelector('img')?.getAttribute('src')).toBe('blob:original')
  expect(button.disabled).toBe(false)
  expect(originFetch.mock.calls.map(([url]) => url)).toEqual([imagePath, imagePath])
  button.click()
  expect(events.photo).toHaveBeenCalledTimes(1)
  expect(events.act).not.toHaveBeenCalled()
})

it('keeps the image placeholder after exhausted automatic recovery and retries only the same resource on click', async () => {
  originFetch.mockResolvedValueOnce(outage()).mockResolvedValueOnce(outage()).mockResolvedValueOnce(outage())
  const { original, button, events } = uploaded()
  await vi.advanceTimersByTimeAsync(1350)
  expect(button.querySelector('img')).toBe(original)
  expect(button.textContent).toContain('点此重试')
  expect(button.disabled).toBe(false)
  button.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(button.querySelector('img')?.getAttribute('src')).toBe('blob:original')
  expect(originFetch.mock.calls.map(([url]) => url)).toEqual(Array(4).fill(imagePath))
  expect(events.act).not.toHaveBeenCalled()
})

it('rejects a genuinely unavailable picture without another read or revealing an old private placeholder', async () => {
  originFetch.mockResolvedValueOnce(new Response('not authorized', { status: 403 }))
  const { button, events } = uploaded()
  await vi.advanceTimersByTimeAsync(2000)
  expect(originFetch).toHaveBeenCalledTimes(1)
  expect(button.disabled).toBe(true)
  expect(button.textContent).toContain('图片暂时不可用')
  expect(button.querySelector('img')).toBeNull()
  expect(events.act).not.toHaveBeenCalled()
})

it('propagates abort to the private media transport while a response body is still being read', async () => {
  const caller = new AbortController()
  originFetch.mockImplementationOnce((_, init: RequestInit) => ({
    ok: true, status: 200, blob: () => new Promise<Blob>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    }),
  }))
  const pending = readApiBlobResponse(imagePath, { credentials: 'include', signal: caller.signal })
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(0)
  caller.abort()
  await rejected
  expect(originFetch.mock.calls[0][1].signal.aborted).toBe(true)
  expect(originFetch).toHaveBeenCalledTimes(1)
})

it('does not auto-replay a rate-limited avatar GET or falsely expire its still-valid offer', async () => {
  originFetch.mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
  const { confirm, paper, events } = avatar()
  await vi.advanceTimersByTimeAsync(1500)
  expect(originFetch).toHaveBeenCalledTimes(1)
  expect(paper.textContent).toContain('头像暂时没加载出来')
  expect(paper.textContent).not.toContain('预览已失效')
  expect(confirm.disabled).toBe(true)
  paper.querySelector<HTMLButtonElement>('.avatar-preview button')!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(originFetch.mock.calls.map(([url]) => url)).toEqual([avatarPath, avatarPath])
  expect(confirm.disabled).toBe(false)
  expect(events.act).not.toHaveBeenCalled()
})
