// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InkComposer, type Revision } from '../../src/features/ink-assistant/InkComposer'
import { InkContext, type InkSessionState } from '../../src/features/ink-assistant/ink-context'
import { useInkDraftScope } from '../../src/features/ink-assistant/thread/use-ink-draft'
import type { InkThread } from '../../src/features/ink-assistant/use-ink-thread'

const image = (name = '插图.png') => new File(['image'], name, { type: 'image/png' })
const revision = (): Revision => ({ text: '把船帆改为白色', file: image(), reference: image('参考图.png') })
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '发送消息' })
const type = (text: string) => fireEvent.change(field(), { target: { value: text } })
const submit = () => fireEvent.click(screen.getByRole('button', { name: '发送' }))
const select = (file: File) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } })
const bitmap = () => ({ width: 10, height: 10, close: vi.fn() })

type Props = { owner?: string | null; epoch?: number; layout?: string; version?: number; change?: Revision; question?: string }
function session() {
  const send = vi.fn(() => true)
  const latest = vi.fn()
  const notify = vi.fn()
  const processed = vi.fn()
  const target = vi.fn(() => undefined)
  function Host({ owner = 'a', epoch = 1, layout = 'small', version = 1, change, question }: Props) {
    const draft = useInkDraftScope(owner, epoch)
    const value = { owner, draft, identity: { epoch, version }, binding: { current: null } } as unknown as InkSessionState
    const thread = { view: { epoch, version }, send, setNotice: notify, coverQuestionId: question } as unknown as InkThread
    return <InkContext.Provider value={owner ? value : null}>
      {!!owner && layout !== 'closed' && <InkComposer key={layout} thread={thread} processed={processed}
        revision={change} target={target} latest={latest}/>}
    </InkContext.Provider>
  }
  const ui = render(<Host question="original"/>, { reactStrictMode: true })
  return { send, latest, processed, target, show: (props: Props) => ui.rerender(<Host {...props}/>) }
}

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap()))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,AAAA')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('private in-memory drafts in the assistant composer', () => {
  it('keeps the original picker, text and attachment across remounts without sending or storing anything', async () => {
    const saved = vi.spyOn(Storage.prototype, 'setItem')
    const ui = session()
    type('灯塔以北')
    ui.show({ layout: 'large', version: 2, question: 'new' })
    expect(field().value).toBe('灯塔以北')
    submit()
    expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ text: '灯塔以北', coverQuestionId: 'original' }))
    type('等我补一句')
    select(image())
    await screen.findByText('插图.png')
    ui.show({ layout: 'closed' })
    ui.show({ layout: 'small', version: 3 })
    expect(field().value).toBe('等我补一句')
    expect(screen.getByText('插图.png')).toBeTruthy()
    expect(ui.send).toHaveBeenCalledOnce()
    expect(saved).not.toHaveBeenCalled()
  })
  it.each(['cancel', 'send'] as const)('restores an unsent document and prose after image edit %s', async mode => {
    const ui = session()
    type('这是未发的书稿')
    const doc = Object.assign(new File(['original'], '旧稿.txt'), { text: async () => '没有发送的内容' })
    select(doc)
    await screen.findByText('旧稿.txt')
    ui.show({ change: revision() })
    await screen.findByText('插图.png')
    expect(screen.queryByText('旧稿.txt')).toBeNull()
    type('白色的三角帆')
    ui.show({ layout: 'large' })
    expect(field().value).toBe('白色的三角帆')
    if (mode === 'cancel') {
      fireEvent.click(screen.getByRole('button', { name: /取消改图/u }))
      expect(ui.send).not.toHaveBeenCalled()
    } else {
      ui.send.mockReturnValueOnce(false)
      submit()
      expect(field().value).toBe('白色的三角帆')
      submit()
      expect(ui.send).toHaveBeenLastCalledWith(expect.objectContaining({ text: '白色的三角帆',
        image: expect.objectContaining({ reference: expect.any(String), revise: true }), document: undefined, coverQuestionId: undefined }))
      expect(ui.latest).toHaveBeenCalledOnce()
    }
    expect(field().value).toBe('这是未发的书稿')
    expect(screen.getByText('旧稿.txt')).toBeTruthy()
    expect(screen.queryByText('插图.png')).toBeNull()
    submit()
    expect(ui.send).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '这是未发的书稿', image: undefined, document: { name: '旧稿.txt', text: '没有发送的内容' },
    }))
    ui.show({ layout: 'small' })
    expect(field().value).toBe('')
  })
  it('never converts a failed edit into an ordinary text request', async () => {
    const ui = session()
    type('仍是旧草稿')
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('decode failed'))
    await act(async () => ui.show({ change: revision() }))
    expect(field().value).toBe('仍是旧草稿')
    expect(screen.queryByText('插图.png')).toBeNull()
    expect(ui.send).not.toHaveBeenCalled()
  })
  it('retains the original book question and the edit being decoded across a window change', async () => {
    const ui = session()
    type('等风来')
    let resolve!: (value: ImageBitmap) => void
    vi.mocked(createImageBitmap).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    ui.show({ change: revision(), question: 'later' })
    ui.show({ layout: 'large', question: 'later' })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发送' }).disabled).toBe(true)
    await act(async () => resolve(bitmap() as unknown as ImageBitmap))
    expect(field().value).toBe('把船帆改为白色')
    expect(ui.processed).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: /取消改图/u }))
    expect(field().value).toBe('等风来')
    submit()
    expect(ui.send).toHaveBeenCalledOnce()
    expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ text: '等风来', coverQuestionId: 'original' }))
  })
  it('keeps the latest text during a slow file import and does not restore a removed attachment', async () => {
    const ui = session()
    let resolve!: (value: string) => void
    const doc = Object.assign(new File(['old'], '慢速文件.txt'), { text: () => new Promise<string>(done => { resolve = done }) })
    select(doc)
    type('文件读完之前继续写的句子')
    ui.show({ layout: 'large' })
    await act(async () => resolve('内容'))
    expect(field().value).toBe('文件读完之前继续写的句子')
    fireEvent.click(screen.getByRole('button', { name: '移除文档' }))
    ui.show({ layout: 'small' })
    expect(screen.queryByText('慢速文件.txt')).toBeNull()
    expect(field().value).toBe('文件读完之前继续写的句子')
    expect(ui.send).not.toHaveBeenCalled()
  })
  it.each([{ owner: 'b' }, { owner: null }, { epoch: 2 }])('erases both layers on owner or epoch boundary %j', async props => {
    const ui = session()
    type('个人草稿')
    ui.show({ change: revision() })
    await screen.findByText('插图.png')
    ui.show({ ...props, layout: 'closed' })
    ui.show({})
    expect(field().value).toBe('')
    expect(screen.queryByText('插图.png')).toBeNull()
    expect(ui.send).not.toHaveBeenCalled()
  })
  it('discards late file completion after a reset even when the account is unchanged', async () => {
    const ui = session()
    let resolve!: (value: ImageBitmap) => void
    vi.mocked(createImageBitmap).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    ui.show({ change: revision() })
    ui.show({ epoch: 2 })
    type('重置以后的草稿')
    await act(async () => resolve(bitmap() as unknown as ImageBitmap))
    expect(field().value).toBe('重置以后的草稿')
    expect(screen.queryByText('插图.png')).toBeNull()
    expect(ui.send).not.toHaveBeenCalled()
  })
})
