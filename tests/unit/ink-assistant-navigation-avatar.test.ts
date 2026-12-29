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
const preview = (ok = true, type = 'image/webp') => ({ ok, status: ok ? 200 : 404, headers: new Headers(), blob: async () => new Blob(['photo'], { type }) })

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

function mount(url = path, resultOf?: string, component: InkTurn['reply']['component'] = { kind: 'profileAvatar', url }, coverId = id) {
  const paper = document.createElement('div')
  const events = { navigate: vi.fn(), act: vi.fn(), end: vi.fn(), photo: vi.fn() }
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, events)
  const turn: InkTurn = { id, resultOf, at: new Date().toISOString(), ...(!resultOf && { message: '更换头像' }), reply: {
    text: '请确认', component,
  } }
  list.render([turn], undefined, { nickname: '', version: 1, coverQuestionId: component.kind === 'books' ? coverId : undefined })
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
    // The shared transport has already delivered all bytes; disposal must
    // immediately revoke the image and prevent a late decode from rendering.
    expect(revoke).toHaveBeenCalledTimes(1)
    done()
    await vi.advanceTimersByTimeAsync(0)
    expect(paper.querySelector('.avatar-preview, img, .message-options')).toBeNull()
    expect(revoke).toHaveBeenCalledTimes(1)
    list.dispose()
  })
})

const parent = 'a12dacfa-3ca2-4b34-bbd8-e2266621d386'
it.each(['Confirm', 'Cancel'])('loads and submits the delivered avatar preview on %s', async suffix => {
  const { list, events, confirm, cancel } = mount(path, parent)
  await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledWith(expect.stringContaining(path), expect.anything())
  expect(confirm.disabled).toBe(false)
  const button = suffix === 'Confirm' ? confirm : cancel
  button.click()
  expect(events.act).toHaveBeenCalledExactlyOnceWith({ kind: 'profileAvatar' + suffix, offerId: id })
  list.dispose()
})

it.each([
  [{ kind: 'communitySend', label: '发布' }, 'communitySendConfirm', 'communitySendCancel'],
  [{ kind: 'authorModel', label: '更改', cancellable: true }, 'authorModelConfirm', 'authorModelCancel'],
  [{ kind: 'global-memory', label: '固定', id: parent }, 'global-memory', 'global-memory'],
  [{ kind: 'draftBook' }, 'draftBook', 'draftBook'],
  [{ kind: 'studio', label: '交办' }, 'studioConfirm', 'studioCancel'],
  [{ kind: 'action', label: '执行', detail: '确认执行' }, 'actionConfirm', 'actionCancel'],
  [{ kind: 'books', url: path, options: [{ id: 'b', title: '书', public: false }] }, 'apply-cover', 'actionCancel'],
  [{ kind: 'craft', label: '学习' }, 'craftConfirm', undefined],
  [{ kind: 'studio-limit', next: ['confirm-card'] }, 'redeem', undefined],
  [{ kind: 'picture', url: path }, 'choose-book', undefined],
] satisfies [NonNullable<InkTurn['reply']['component']>, string, string | undefined][])(
  'routes late %s controls to their authoritative row', (component, yes, no) => {
    const { list, events, confirm, cancel } = mount(path, parent, component)
    const source = ['craft', 'studio-limit', 'picture'].includes(component.kind) ? parent : id
    const target = component.kind === 'picture' ? { imageId: source } : { offerId: source }
    confirm.click()
    expect(events.act).toHaveBeenCalledWith(expect.objectContaining({ kind: yes, ...target }))
    if (no) {
      cancel.click()
      expect(events.act).toHaveBeenLastCalledWith(expect.objectContaining({ kind: no, ...target, ...(yes === no && { accept: false }) }))
    }
    list.dispose()
  })

it('retains the active cover selection when the picker was delivered after other turns', () => {
  const { events, list, confirm, cancel } = mount(path, parent, {
    kind: 'books', url: path, options: [{ id: 'book', title: '书', public: false }],
  }, parent)
  confirm.click()
  expect(events.act).toHaveBeenCalledWith(expect.objectContaining({ kind: 'apply-cover', offerId: parent }))
  cancel.click()
  expect(events.act).toHaveBeenLastCalledWith({ kind: 'actionCancel', offerId: parent })
  list.dispose()
})
