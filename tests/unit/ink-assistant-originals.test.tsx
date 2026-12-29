// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InkComposer } from '@/features/ink-assistant/InkComposer'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { bindDrawing, createInkOutbox, projectOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { InkThread } from '@/features/ink-assistant/use-ink-thread'
import { useShellStore } from '@/store/useShellStore'
import { inkCommand, type InkAction, type InkCommand, type InkSource } from '../../shared/contracts/ink-assistant'
import type { UploadAgentAttachmentRequest } from '../../shared/contracts/agent-attachments'

const { upload, image } = vi.hoisted(() => ({ upload: vi.fn(), image: vi.fn() }))
vi.mock('@/features/studio/agent/agentApi', () => ({ uploadAgentAttachment: upload }))
vi.mock('@/features/studio/agent/agent-attachments', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/studio/agent/agent-attachments')>(), prepareAgentImage: image,
}))
const initial = useShellStore.getState()
const share = () => fireEvent.click(screen.getByRole('checkbox', { name: '附带原件交给写作会话' }))
const submit = () => fireEvent.click(screen.getByRole('button', { name: '发送' }))
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '发送消息' })
const type = (value: string) => fireEvent.change(field(), { target: { value } })
const select = (...files: File[]) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })
const doc = (name = '提纲.pdf') => new File(['text'], name, { type: 'application/pdf' })
const picture = () => new File(['picture'], '场景.png', { type: 'image/png' })
const task = '把附件交给写作会话，整理大纲'
const receipt = ({ kind, name }: Pick<UploadAgentAttachmentRequest, 'kind' | 'name'>) =>
  ({ kind, name, id: name, url: '/api/uploads/agent-attachments/preview', size: 6 })
const login = (id: string) => useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id } as NonNullable<typeof initial.sessionUser> })

type Props = { owner?: string; epoch?: number; layout?: string; session?: string; busy?: boolean; quote?: InkSource }
function mount(props: Props = {}) {
  const send = vi.fn((_action: InkAction) => true)
  const setNotice = vi.fn()
  const latest = vi.fn()
  function Host({ owner = 'me', epoch = 1, session = 'current', layout = 'mini', busy, quote }: Props) {
    const draft = useInkDraftScope(owner, epoch)
    const context = { owner, draft, novelId: 'book', binding: { current: { sessionId: session } } } as unknown as InkSessionState
    const thread = { view: { epoch }, send, setNotice, sending: busy } as unknown as InkThread
    return <InkContext.Provider value={context}><InkComposer key={layout} thread={thread} target={() => quote}
      latest={latest} processed={vi.fn()}/></InkContext.Provider>
  }
  const ui = render(<Host {...props}/>, { reactStrictMode: true })
  return { send, setNotice, latest, show: (next: Props) => ui.rerender(<Host {...next}/>) }
}

beforeEach(() => {
  login('me')
  upload.mockImplementation(async args => receipt(args))
  image.mockResolvedValue('data:image/png;base64,AAAA')
  vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: vi.fn() }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,AAAA')
})
afterEach(() => {
  cleanup()
  useShellStore.setState(initial)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

describe('Studio originals in the assistant composer', () => {
  it('does not upload on selection or on a vague request, then sends authenticated metadata only', async () => {
    const ui = mount()
    const saved = vi.spyOn(Storage.prototype, 'setItem')
    select(doc(), picture())
    await screen.findByText('场景.png')
    ui.show({ layout: 'full' })
    type('请查看原件')
    submit()
    expect(ui.setNotice).toHaveBeenCalledWith(expect.stringContaining('把附件交给写作会话'))
    expect(upload).not.toHaveBeenCalled()
    expect(ui.send).not.toHaveBeenCalled()
    type(task)
    share()
    submit()
    submit()
    await waitFor(() => expect(ui.send).toHaveBeenCalledOnce())
    expect(upload).toHaveBeenCalledTimes(2)
    expect(image).toHaveBeenCalledOnce()
    expect(upload.mock.calls[0][0].dataUrl).toMatch(/^data:application\/pdf;base64,/u)
    const action = ui.send.mock.calls[0][0]
    expect(action).toMatchObject({ kind: 'chat', text: task, novelId: 'book', sessionId: 'current',
      attachments: [receipt({ kind: 'file', name: '提纲.pdf' }), receipt({ kind: 'image', name: '场景.png' })] })
    expect(JSON.stringify(action)).not.toMatch(/data:|"(?:image|drawing|document|replyTo|coverQuestionId)":/u)
    expect(inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action }).success).toBe(true)
    expect(ui.latest).toHaveBeenCalledOnce()
    expect(saved).not.toHaveBeenCalled()
    expect(field().value).toBe('')
  })

  it('keeps a short text inline and ordinary chat or public-avatar pictures on the image path', async () => {
    const ui = mount()
    const short = Object.assign(new File(['小段落'], '正文.md'), { text: async () => '小段落' })
    select(short)
    await screen.findByText('正文.md')
    type('看看这句话')
    submit()
    expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ document: { name: '正文.md', text: '小段落' } }))
    for (const value of ['请说说图中有什么', '把这张图设成我的公开头像']) {
      select(picture())
      await screen.findByText('场景.png')
      type(value)
      submit()
      expect(ui.send).toHaveBeenLastCalledWith(expect.objectContaining({ image: expect.objectContaining({ revise: false }) }))
    }
    expect(upload).not.toHaveBeenCalled()
    expect(image).not.toHaveBeenCalled()
  })

  it('never treats wording as original-file consent and submits the inline document together with an explicit original', async () => {
    const ui = mount()
    const short = Object.assign(new File(['节选'], '正文.md'), { text: async () => '节选' })
    select(short)
    await screen.findByText('正文.md')
    type(task)
    submit()
    expect(upload).not.toHaveBeenCalled()
    expect(ui.send.mock.calls[0][0]).not.toHaveProperty('attachments')
    select(short)
    await screen.findByText('正文.md')
    share()
    type('帮我处理这份')
    submit()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2))
    const action = ui.send.mock.calls[1][0]
    expect(action).toMatchObject({ document: { name: '正文.md', text: '节选' },
      attachments: [receipt({ kind: 'file', name: '正文.md' })] })
    expect(inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action }).success).toBe(true)
  })

  it('does not mix a quote, a negative instruction or a pending action into a transfer', async () => {
    const ui = mount({ quote: { turnId: crypto.randomUUID(), side: 'user' } })
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    share()
    submit()
    expect(ui.setNotice).toHaveBeenCalledWith(expect.stringContaining('取消引用'))
    ui.show({ busy: true })
    submit()
    ui.show({})
    type('不要把附件交给写作会话')
    submit()
    expect(upload).not.toHaveBeenCalled()
    expect(ui.send).not.toHaveBeenCalled()
    expect(screen.getByText('提纲.pdf')).toBeTruthy()
  })

  it('retries only the missing upload, including when the send was refused after the last receipt', async () => {
    const ui = mount()
    upload.mockResolvedValueOnce(receipt({ kind: 'file', name: '提纲.pdf' })).mockRejectedValueOnce(Error('internal detail'))
    select(doc(), doc('段落.docx'))
    await screen.findByText('段落.docx')
    type(task)
    share()
    submit()
    await screen.findByText(/附件上传未完成/u)
    expect(screen.queryByText(/internal detail/u)).toBeNull()
    ui.show({ layout: 'full' })
    ui.send.mockReturnValueOnce(false)
    submit()
    await screen.findByText(/请检查后重新发送/u)
    expect(field().value).toBe(task)
    submit()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2))
    expect(upload.mock.calls.map(([value]) => value.name)).toEqual(['提纲.pdf', '段落.docx', '段落.docx'])
    expect(ui.send.mock.calls[1]).toEqual(ui.send.mock.calls[0])
    expect(ui.latest).toHaveBeenCalledOnce()
  })

  it.each(['session', 'owner', 'epoch', 'edit', 'remove'] as const)('stops an upload batch on a %s change', async change => {
    const ui = mount()
    let finish!: () => void
    upload.mockImplementationOnce(args => new Promise(resolve => { finish = () => resolve(receipt(args)) }))
    select(doc(), doc('私稿.doc'))
    await screen.findByText('私稿.doc')
    type(task)
    share()
    submit()
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    if (change === 'session') ui.show({ session: 'other' })
    if (change === 'owner') { login('other'); ui.show({ owner: 'other' }) }
    if (change === 'epoch') ui.show({ epoch: 2 })
    if (change === 'edit') type('保留原稿')
    if (change === 'remove') fireEvent.click(screen.getByRole('button', { name: '移除附件 提纲.pdf' }))
    await act(async () => finish())
    expect(upload).toHaveBeenCalledOnce()
    expect(ui.send).not.toHaveBeenCalled()
    expect(field().value).toBe(change === 'owner' || change === 'epoch' ? '' : change === 'edit' ? '保留原稿' : task)
    if (change === 'remove') expect(screen.queryByText('提纲.pdf')).toBeNull()
  })

  it('checks the login generation again before using an earlier upload', async () => {
    const ui = mount()
    ui.send.mockReturnValueOnce(false)
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    share()
    submit()
    await screen.findByText(/请检查后重新发送/u)
    login('other')
    submit()
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: '发送' }).disabled).toBe(false))
    expect(upload).toHaveBeenCalledOnce()
    expect(ui.send).toHaveBeenCalledOnce()
    login('me')
    submit()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2))
    expect(upload).toHaveBeenCalledTimes(2)
  })

  it('checks a whole batch before uploading and keeps the previous attachment on an invalid selection', async () => {
    mount()
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    select(doc('2.docx'), doc('3.zip'), doc('4.pdf'))
    await screen.findByText(/最多添加 6 张图片和 3 个文件/u)
    select(doc('文件.exe'))
    await screen.findByText(/请选择 TXT/u)
    select(...Array.from({ length: 7 }, picture))
    await screen.findByText(/最多添加 6 张图片和 3 个文件/u)
    select(Object.defineProperty(doc('大文件.pdf'), 'size', { value: 10 * 1024 * 1024 + 1 }))
    await screen.findByText(/PDF 不能超过 10MB/u)
    select(Object.defineProperty(picture(), 'size', { value: 5 * 1024 * 1024 + 1 }))
    await screen.findByText(/图片每张不能超过 5MB/u)
    expect(screen.getByText('提纲.pdf')).toBeTruthy()
    expect(upload).not.toHaveBeenCalled()
  })

  it('keeps the original command on an uncertain receipt and shows filenames as inert text once', () => {
    const name = '<img src=x>.md'
    const command: InkCommand = { id: crypto.randomUUID(), epoch: 1, action: { kind: 'chat', text: '帮我生成一张图片',
      attachments: [receipt({ kind: 'file', name })] } }
    bindDrawing(command, [])
    const outbox = createInkOutbox('me', 1)
    const record = { command }
    expect(outbox.start(record, false)).toBe(true)
    outbox.finish(record, 'uncertain')
    const { rows, retries } = projectOutbox([], new Map(), outbox.read())
    expect(retries[0]).toBe(record)
    expect(outbox.start(retries[0], true)).toBe(true)
    expect(rows[0].drawing).toBeUndefined()
    const paper = document.createElement('div')
    const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
    const list = transcript(paper, actions, { navigate: vi.fn(), act: vi.fn(), end: vi.fn(), photo: vi.fn() })
    list.render(rows)
    list.render([{ ...rows[0], reply: { text: '收到' }, attachmentNames: [name] }])
    expect(paper.querySelectorAll('.ink-file-name')).toHaveLength(1)
    expect(paper.querySelector('.ink-file-name')?.textContent).toBe(name)
    expect(paper.querySelector('img, a')).toBeNull()
    list.dispose()
  })
})
