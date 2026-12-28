// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { useLayoutEffect } from 'react'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepComposition } from '@/features/ink-assistant/thread/draft-storage'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { editImage } from '@/features/ink-assistant/thread/ink-originals'
import { storeDraftFile } from '@/features/ink-assistant/thread/draft-files'

const storage = vi.hoisted(() => ({
  files: new Map<string, File>(),
  key: undefined as CryptoKey | undefined,
  shell: { sessionUser: { id: 'owner' }, deviceSessionId: 'device' },
}))
vi.mock('@/app/session-query-cache', () => ({ getSessionQueryScope: vi.fn() }))
vi.mock('@/store/useShellStore', () => ({ useShellStore: { getState: () => storage.shell } }))
vi.mock('@/features/ink-assistant/thread/tab-storage', async original => ({
  ...await original<typeof import('@/features/ink-assistant/thread/tab-storage')>(), deviceKey: async () => storage.key,
}))
vi.mock('@/features/ink-assistant/thread/draft-files', () => ({
  storeDraftFile: vi.fn(async (_scope, _key, file: File) => {
    const id = crypto.randomUUID()
    storage.files.set(id, file)
    return id
  }),
  readDraftFile: async (_scope: string, _key: CryptoKey, id: string) => {
    if (!storage.files.has(id)) throw Error()
    return storage.files.get(id)
  },
  removeDraftFile: async (id: string) => storage.files.delete(id),
}))

const saved = () => sessionStorage.getItem('ink.composer.v1')
const image = (name: string) => new File(['picture'], name, { type: 'image/png' })
function mount(owner = 'owner', device = 'device', epoch = 1) {
  const ui = renderHook(() => {
    const draft = useInkDraftScope(owner, epoch, device)
    useLayoutEffect(() => keepComposition(draft, device), [draft])
    return draft
  }, { reactStrictMode: true })
  return { draft: ui.result.current, unmount: ui.unmount }
}
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  storage.key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  storage.shell.sessionUser.id = 'owner'
  storage.shell.deviceSessionId = 'device'
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10, close: vi.fn() })))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,AAAA')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  storage.files.clear()
})

describe('private composer reload', () => {
  it('keeps the text, picker and originals through a fresh mount without rewriting files on each keystroke', async () => {
    const current = mount()
    const files = [image('第一张.png'), image('第二张.png')]
    current.draft.change('第一句', 'original-choice')
    await current.draft.attach(async () => ({ files }))
    await waitFor(() => expect(storage.files.size).toBe(2))
    const before = saved()
    current.draft.change('第一句。\\n第二句 🐳')
    await waitFor(() => expect(saved()).not.toBe(before))
    expect(saved()).not.toContain('第一句')
    expect(saved()).not.toContain('第一张')
    expect(storeDraftFile).toHaveBeenCalledTimes(2)
    current.unmount()
    const { draft } = mount()
    await waitFor(() => expect(draft.read().reading).toBe(false))
    expect(draft.read().writing).toMatchObject({ value: '第一句。\\n第二句 🐳', picker: 'original-choice', files })
    expect(draft.outbox.read().slots.size).toBe(0)
    draft.sent()
    expect(saved()).toBeNull()
    await waitFor(() => expect(storage.files.size).toBe(0))
  })

  it('keeps the surviving originals in order when one older local file is gone', async () => {
    const first = mount()
    const files = [image('前.png'), image('过期.png'), image('后.png')]
    first.draft.change('核对前后两张图')
    await first.draft.attach(async () => ({ files }))
    await waitFor(() => expect(saved()).toBeTruthy())
    first.unmount()
    for (const [id, file] of storage.files) if (file === files[1]) storage.files.delete(id)
    const { draft } = mount()
    await waitFor(() => expect(draft.read().reading).toBe(false))
    expect(draft.read().writing.value).toBe('核对前后两张图')
    expect(draft.read().writing.files?.map(file => file.name)).toEqual(['前.png', '后.png'])
    expect(draft.read().issue).toContain('重新添加')
    expect(draft.outbox.read().slots.size).toBe(0)
  })

  it('preserves later typing and saved files if another file cannot be stored', async () => {
    const first = mount()
    const kept = image('保留.png')
    first.draft.change('第一版')
    await first.draft.attach(async () => ({ files: [kept] }))
    await waitFor(() => expect(saved()).toBeTruthy())
    const persist = vi.mocked(storeDraftFile).getMockImplementation()!
    const fail = image('空间不足.png')
    vi.mocked(storeDraftFile).mockImplementation((scope, key, file) =>
      file === fail ? Promise.reject(new DOMException('Full', 'QuotaExceededError')) : persist(scope, key, file))
    try {
      await first.draft.attach(async () => ({ files: [kept, fail] }))
      await waitFor(() => expect(first.draft.read().issue).toBeTruthy())
      expect(first.draft.read().writing.files).toHaveLength(2)
      const before = saved()
      first.draft.dismiss()
      first.draft.change('改完的文字。\n别丢失')
      await waitFor(() => expect(saved()).not.toBe(before))
      expect(saved()).not.toContain('改完')
      expect(first.draft.read().issue).toBeUndefined()
      expect(storeDraftFile).toHaveBeenCalledTimes(2)
      first.unmount()
      const { draft } = mount()
      await waitFor(() => expect(draft.read().reading).toBe(false))
      expect(draft.read().writing.value).toBe('改完的文字。\n别丢失')
      expect(draft.read().writing.files?.map(file => file.name)).toEqual(['保留.png'])
      expect(draft.read().issue).toContain('重新添加')
      expect(draft.outbox.read().slots.size).toBe(0)
    } finally {
      vi.mocked(storeDraftFile).mockImplementation(persist)
    }
  })

  it('keeps the original and the edit text if only the reference disappeared', async () => {
    const first = mount()
    first.draft.change('原来的草稿')
    await first.draft.attach(() => editImage([image('原图.png'), image('参考.png')]), '调整船帆的颜色')
    await waitFor(() => expect(saved()).toBeTruthy())
    first.unmount()
    for (const [id, file] of storage.files) if (file.name === '参考.png') storage.files.delete(id)
    const { draft } = mount()
    await waitFor(() => expect(draft.read().reading).toBe(false))
    expect(draft.read().edit?.value).toBe('调整船帆的颜色')
    expect(draft.read().edit?.photo).toMatchObject({ name: '原图.png', revise: true })
    expect(draft.read().edit?.photo?.reference).toBeUndefined()
    expect(draft.read().issue).toContain('参考图')
    expect(draft.outbox.read().slots.size).toBe(0)
    draft.remove()
    expect(draft.read().writing.value).toBe('原来的草稿')
  })

  it('never treats a reference as the original if the edited image is missing', async () => {
    const first = mount()
    first.draft.change('原来那条')
    await first.draft.attach(() => editImage([image('原图.png'), image('参考.png')]), '调整原图')
    await waitFor(() => expect(saved()).toBeTruthy())
    first.unmount()
    for (const [id, file] of storage.files) if (file.name === '原图.png') storage.files.delete(id)
    const { draft } = mount()
    await waitFor(() => expect(draft.read().reading).toBe(false))
    expect(draft.read().edit).toBeUndefined()
    expect(draft.read().writing.value).toBe('原来那条')
    expect(draft.read().issue).toContain('重新添加')
    expect(draft.outbox.read().slots.size).toBe(0)
  })

  it('restores the edit and the unsent message underneath, including reference and picker', async () => {
    const first = mount()
    first.draft.change('原来那条', 'original')
    await first.draft.attach(() => editImage([image('图.png'), image('参考.png')]), '保留远山')
    await waitFor(() => expect(storage.files.size).toBe(2))
    const before = saved()
    first.draft.change('船帆改成白色')
    await waitFor(() => expect(saved()).not.toBe(before))
    first.unmount()
    const { draft } = mount()
    await waitFor(() => expect(draft.read().edit?.value).toBe('船帆改成白色'))
    expect(draft.read().edit?.photo?.reference).toMatch(/^data:image/)
    draft.remove()
    expect(draft.read().writing).toMatchObject({ value: '原来那条', picker: 'original' })
    await waitFor(() => expect(storage.files.size).toBe(0))
  })

  it.each([['other', 'device', 1], ['owner', 'other', 1], ['owner', 'device', 2]] as const)(
    'does not cross account, login or reset boundaries %s / %s / %d', async (owner, device, epoch) => {
      const first = mount()
      first.draft.change('私人文稿')
      await waitFor(() => expect(saved()).toBeTruthy())
      first.unmount()
      const next = mount(owner, device, epoch)
      await waitFor(() => expect(next.draft.read().reading).toBe(false))
      expect(next.draft.read().writing).toEqual({ value: '' })
    })

  it('retires both draft and pending chat on a device-session change without unmounting the app', async () => {
    const ui = renderHook((device: string) => {
      const draft = useInkDraftScope('owner', 1, device)
      useLayoutEffect(() => keepComposition(draft, device), [draft, device])
      return draft
    }, { initialProps: 'device', reactStrictMode: true })
    const prior = ui.result.current
    prior.change('这一条属于之前的登录会话')
    await prior.attach(async () => ({ files: [image('之前的图片.png')] }))
    await waitFor(() => expect(saved()).toBeTruthy())
    prior.outbox.start({ command: { id: crypto.randomUUID(), epoch: 1, action: { kind: 'chat', text: '还未送达' } } }, false)
    storage.shell.deviceSessionId = 'replacement'
    ui.rerender('replacement')
    expect(ui.result.current).not.toBe(prior)
    expect(ui.result.current.read().writing).toEqual({ value: '' })
    expect(ui.result.current.outbox.read().slots.size).toBe(0)
    await waitFor(() => expect(storage.files.size).toBe(0))
    expect(saved()).toBeNull()
  })

  it('drops the backing entry on logout and fences files still being saved', async () => {
    const current = mount()
    let release!: (id: string) => void
    vi.mocked(storeDraftFile).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    current.draft.change('不要重新出现')
    await current.draft.attach(async () => ({ files: [image('甲.png')] }))
    await waitFor(() => expect(release).toBeTypeOf('function'))
    storage.shell.sessionUser.id = 'other'
    current.unmount()
    storage.files.set('delayed', image('甲.png'))
    release('delayed')
    await waitFor(() => expect(storage.files.size).toBe(0))
    expect(saved()).toBeNull()
  })
})
