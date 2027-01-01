// @vitest-environment jsdom
import userEvent from '@testing-library/user-event'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InkComposer } from '@/features/ink-assistant/InkComposer'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import type { InkThread } from '@/features/ink-assistant/use-ink-thread'

function mount() {
  let draftScope!: ReturnType<typeof useInkDraftScope>
  const send = vi.fn((_action: unknown) => true)
  const thread = { view: { epoch: 1 }, send, setNotice: vi.fn() } as unknown as InkThread
  function Host({ layout }: { layout: string }) {
    const draft = useInkDraftScope('me', 1)
    draftScope = draft
    const state = { owner: 'me', draft, binding: { current: null } } as unknown as InkSessionState
    return <InkContext.Provider value={state}>
      <InkComposer key={layout} thread={thread} latest={vi.fn()} processed={vi.fn()} target={() => undefined}/>
    </InkContext.Provider>
  }
  const ui = render(<Host layout="mini"/>, { reactStrictMode: true })
  return { send, draft: draftScope, expand: () => ui.rerender(<Host layout="full"/>) }
}

const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '发送消息' })
const remove = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const picture = () => new File(['pixels'], '风景.png', { type: 'image/png' })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sends an inline attachment without inventing instructions, never forwarding an original without words', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 20, height: 10, close: vi.fn() }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,AAAA')
  const ui = mount()
  const submit = () => fireEvent.click(screen.getByRole('button', {name:'发送'}))
  submit()
  expect(ui.send).not.toHaveBeenCalled()
  fireEvent.paste(field(), { clipboardData: { files: [picture()] } })
  await screen.findByRole('img', {name:'待发送图片'})
  expect(screen.queryByRole('checkbox')).toBeNull()
  submit()
  expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ text:'', image:expect.objectContaining({ revise:false }) }))
  expect(ui.send.mock.calls[0]?.[0]).not.toHaveProperty('attachments')
  const file = Object.assign(new File(['正文'], '笔记.md'), { text: async () => '正文' })
  fireEvent.paste(field(), { clipboardData: { files: [file] } })
  await screen.findByRole('button', {name:'移除文档'})
  ui.expand()
  submit()
  expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({text:'', document:{ name:'笔记.md', text:'正文' }}))
  expect(ui.send).toHaveBeenCalledTimes(2)
})

it('pastes a picture without a visible filename and restores the same plain composer on removal', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 20, height: 10, close: vi.fn() }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,AAAA')
  const ui = mount()
  const input = field()
  fireEvent.change(input, { target: { value: '看这张图' } })
  expect(fireEvent.paste(input, { clipboardData: { files: [picture()] } })).toBe(false)
  const image = await screen.findByRole('img', { name: '待发送图片' })
  const description = screen.getByText('风景.png')
  expect(description.hidden).toBe(true)
  expect(image.getAttribute('aria-describedby')).toBe(description.id)
  expect(input.form?.classList.contains('withAttachments')).toBe(true)
  remove('移除图片')
  expect(field()).toBe(input)
  expect(input.value).toBe('看这张图')
  expect(input.form?.className).toBe('composer')
  expect(screen.queryByRole('group', { name: '待发送附件' })).toBeNull()
  expect(ui.send).not.toHaveBeenCalled()
})

it('releases mixed previews across windows and sends the remaining text file inline', async () => {
  const live = new Map<string, Blob>()
  let next = 0
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL(file: Blob) {
      const url = 'blob:preview-' + ++next
      live.set(url, file)
      return url
    }
    static revokeObjectURL(url: string) { live.delete(url) }
  })
  const ui = mount()
  const image = picture()
  const name = '笔记'.repeat(35) + '.md'
  const file = Object.assign(new File(['正文'], name), { text: async () => '正文' })
  fireEvent.change(field(), { target: { value: '提炼重点' } })
  fireEvent.paste(field(), { clipboardData: { files: [image, file] } })
  const first = await screen.findByRole<HTMLImageElement>('img', { name: '待发送图片' })
  expect(live.get(first.src)).toBe(image)
  expect(screen.getByText('风景.png').hidden).toBe(true)
  expect(screen.getByText(name).title).toBe(name)
  ui.expand()
  expect(first.isConnected).toBe(false)
  expect(live.has(first.src)).toBe(false)
  expect([...live.values()]).toEqual([image])
  expect(field().value).toBe('提炼重点')
  expect(ui.send).not.toHaveBeenCalled()
  remove('移除附件 风景.png')
  await waitFor(() => expect(live.size).toBe(0))
  expect(screen.getByRole('button', { name: '移除文档' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ text: '提炼重点', document: { name, text: '正文' } }))
  expect(field().form?.className).toBe('composer')
})

it('keeps multiline text and reference offsets on mobile until the author taps send', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')
  const ui = mount()
  act(() => ui.draft.change('前后', undefined, [
    { id: 'plan', kind: 'plan', name: '大纲', text: '章节', startLine: 1, endLine: 1, offset: 2 },
  ]))
  const rich = screen.getByRole('textbox', { name: '发送消息' })
  expect(rich.getAttribute('enterkeyhint')).toBe('enter')
  rich.focus()
  window.getSelection()!.collapse(rich.firstChild, 1)
  fireEvent.keyDown(rich, { key: 'Enter' })
  expect(ui.draft.read().writing.value).toBe('前\n后')
  fireEvent(rich, new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true }))
  expect(ui.draft.read().writing).toMatchObject({ value: '前\n\n后', references: [{ id: 'plan', offset: 4 }] })
  expect(ui.send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(ui.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '前\n\n后' }))
})

it('keeps Android Enter in the draft and dismisses the keyboard after the accepted button send', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15; Tablet) ChevoinkApp/1.0.20')
  const ui = mount()
  const input = field()
  fireEvent.change(input, { target: { value: '继续写作' } })
  input.focus()
  expect(document.activeElement).toBe(input)
  expect(input.getAttribute('enterkeyhint')).toBe('enter')
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
  await userEvent.setup().keyboard('{Enter}a')
  expect(input.value).toBe('继续写作\na')
  expect(document.activeElement).toBe(input)
  expect(ui.send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(ui.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '继续写作\na' }))
  expect(input.value).toBe('')
  expect(document.activeElement).not.toBe(input)
})

it('preserves an unaccepted draft and its focus on Android', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15; Tablet)')
  const ui = mount()
  ui.send.mockReturnValue(false)
  const input = field()
  fireEvent.change(input, { target: { value: '保留草稿' } })
  input.focus()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(ui.send).toHaveBeenCalledTimes(1)
  expect(input.value).toBe('保留草稿')
  expect(document.activeElement).toBe(input)
})

it('keeps existing desktop keyboard focus after an accepted send', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  const ui = mount()
  const input = field()
  fireEvent.change(input, { target: { value: '继续写作' } })
  input.focus()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(ui.send).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(input)
})
