// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { InkTurn } from '../../shared/contracts/ink-assistant'

const id = '0bdeacfa-3ca2-4b34-bbd8-e2266621d386'
const path = '/api/ink-assistant/avatar-previews/' + id
const revoke = vi.fn()
const decode = vi.fn()
const read = vi.fn()
const original = HTMLImageElement.prototype.decode
const preview = (ok = true, type = 'image/webp') => ({ ok, headers: new Headers(), blob: async () => new Blob(['photo'], { type }) })

beforeEach(() => {
  vi.useFakeTimers()
  HTMLImageElement.prototype.decode = decode.mockResolvedValue(undefined)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:preview'
    static revokeObjectURL = revoke
  })
  vi.stubGlobal('fetch', read.mockResolvedValue(preview()))
})
afterEach(() => {
  HTMLImageElement.prototype.decode = original
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function mount(url = path) {
  const paper = document.createElement('div')
  const events = { navigate: vi.fn(), act: vi.fn(), end: vi.fn(), photo: vi.fn() }
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, events)
  const turn: InkTurn = { id, at: new Date().toISOString(), message: '更换头像', reply: {
    text: '要换成这张吗？', component: { kind: 'profileAvatar', url },
  } }
  list.render([turn])
  const [confirm, cancel] = Array.from(paper.querySelectorAll<HTMLButtonElement>('.message-options button'))
  const next = () => list.render([turn, { id: 'next', at: turn.at, message: '下一条', reply: { text: '收到' } }])
  return { list, events, paper, next, confirm, cancel }
}

describe('private avatar confirmation', () => {
  it('only confirms after decoding the authenticated preview and an explicit click', async () => {
    const { list, confirm, paper, events } = mount()
    expect(confirm.disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledWith(expect.stringContaining(path), expect.objectContaining({
      credentials: 'include', redirect: 'error', cache: 'no-store',
    }))
    expect(paper.querySelector('.avatar-preview img')?.getAttribute('src')).toBe('blob:preview')
    expect(paper.querySelector('.avatar-preview a, .avatar-preview button')).toBeNull()
    expect(events.act).not.toHaveBeenCalled()
    confirm.click()
    expect(events.act).toHaveBeenCalledWith({ kind: 'profileAvatarConfirm', offerId: id })
    list.dispose()
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it.each(['https://other.test' + path, path + '?a=b', path.replace('0bde', 'ffff'), '<img src=x>'])('rejects mismatched URLs %s before fetching', url => {
    const { events, paper, confirm, cancel, list } = mount(url)
    expect(read).not.toHaveBeenCalled()
    expect(paper.querySelector('img')).toBeNull()
    expect(confirm.disabled).toBe(true)
    cancel.click()
    expect(events.act).toHaveBeenCalledWith({ kind: 'profileAvatarCancel', offerId: id })
    list.dispose()
  })

  it.each(['gone', 'HTML', 'malformed', 'expired'])('does not display a broken or expired preview for %s', async reason => {
    if (reason === 'gone') read.mockResolvedValueOnce(preview(false))
    if (reason === 'HTML') read.mockResolvedValueOnce(preview(true, 'text/html'))
    if (reason === 'malformed') decode.mockRejectedValueOnce(Error())
    const { confirm, paper, list } = mount()
    await vi.advanceTimersByTimeAsync(reason === 'expired' ? 300_000 : 0)
    expect(paper.querySelector('img')).toBeNull()
    expect(paper.textContent).toContain('预览已失效')
    expect(confirm.disabled).toBe(true)
    list.dispose()
  })

  it('discards a late decode as soon as the offer stops being the newest message', async () => {
    let done!: () => void
    decode.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve }))
    const { next, paper, list } = mount()
    await vi.advanceTimersByTimeAsync(0)
    next()
    done()
    await vi.advanceTimersByTimeAsync(0)
    expect(read.mock.calls[0][1].signal.aborted).toBe(true)
    expect(paper.querySelector('.avatar-preview, img, .message-options')).toBeNull()
    expect(revoke).toHaveBeenCalledTimes(1)
    list.dispose()
  })
})
