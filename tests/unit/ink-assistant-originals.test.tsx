// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InkComposer } from '@/features/ink-assistant/InkComposer'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { useOriginals } from '@/features/ink-assistant/thread/ink-originals'
import { command, inkApi } from '@/features/ink-assistant/ink-client'
import { bindDrawing, createInkOutbox, projectOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import { useInkThread, type InkThread } from '@/features/ink-assistant/use-ink-thread'
import { useShellStore } from '@/store/useShellStore'
import { inkCommand, type InkAction, type InkCommand, type InkSource, type InkTurn, type InkView } from '../../shared/contracts/ink-assistant'
import type { UploadAgentAttachmentRequest } from '../../shared/contracts/agent-attachments'

const { upload, image } = vi.hoisted(() => ({ upload: vi.fn(), image: vi.fn() }))
vi.mock('@/features/studio/agent/agentApi', () => ({ uploadAgentAttachment: upload }))
vi.mock('@/features/studio/agent/agent-attachments', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/studio/agent/agent-attachments')>(), prepareAgentImage: image,
}))
const initial = useShellStore.getState()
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

type Props = { owner?: string; epoch?: number; layout?: string; session?: string; device?: string; busy?: boolean; quote?: InkSource }
function mount(props: Props = {}) {
  const send = vi.fn((_action: InkAction) => true)
  const setNotice = vi.fn()
  const latest = vi.fn()
  const turns: InkTurn[] = []
  const check = vi.spyOn(inkApi, 'checkHistory').mockImplementation(async ({ epoch, items }) => ({
    epoch, version: 1, inbox: { epoch, received: 1, seen: 0 }, missing: [],
    changed: turns.filter(row => row.id === items[0].id),
  }))
  let dispatch!: (action: InkAction) => boolean
  let source = ''
  let count = 0
  let offerId = ''
  function Host({ owner = 'me', epoch = 1, session = 'current', layout = 'mini', device = 'device', busy, quote }: Props) {
    const draft = useInkDraftScope(owner, epoch, device)
    const context = { owner, draft, novelId: 'book', binding: { current: { sessionId: session } } } as unknown as InkSessionState
    const post = useOriginals(context, turns, !!busy, next => {
      if (next.action.kind === 'chat') {
        source = next.id
        count = next.action.localOriginals ?? 0
      }
      return send(next.action)
    })
    dispatch = action => post(command(epoch, action))
    const thread = { view: { epoch }, send: dispatch, setNotice, sending: busy } as unknown as InkThread
    return <InkContext.Provider value={context}><InkComposer key={layout} thread={thread} target={() => quote}
      latest={latest} processed={vi.fn()}/></InkContext.Provider>
  }
  const ui = render(<Host {...props}/>, { reactStrictMode: true })
  function offer(files = count, original = source) {
    offerId = crypto.randomUUID()
    turns.push({ id: offerId, at: new Date().toISOString(), reply: { text: '', component: {
      kind: 'action', label: '确认', detail: '写作', localOriginals: files, originalsTurnId: original,
    } } })
    return offerId
  }
  function confirm(cancel = false, id?: string) {
    if (!offerId) offer()
    act(() => { dispatch({ kind: cancel ? 'actionCancel' : 'actionConfirm', offerId: id ?? offerId }) })
  }
  return { send, check, setNotice, latest, confirm, offer, show: (next: Props) => ui.rerender(<Host {...next}/>) }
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
  vi.useRealTimers()
  useShellStore.setState(initial)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

describe('Studio originals in the assistant composer', () => {
  it('recovers the initial UUID and reconciles an unknown confirmation without uploading or posting twice', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
    let view: InkView = { epoch: 1, version: 1, profile: { name: '小墨', look: 'ink' }, turns: [], silence: null,
      inbox: { epoch: 1, received: 0, seen: 0 } }
    client.setQueryData(['ink', 'me', 'thread', 1], view)
    vi.spyOn(inkApi, 'view').mockImplementation(async () => view)
    vi.spyOn(inkApi, 'checkHistory').mockImplementation(async () => ({ ...view, changed: view.turns.slice(-1), missing: [] }))
    const status = vi.spyOn(inkApi, 'status').mockResolvedValueOnce({ text: '', absent: true }).mockResolvedValueOnce({ text: '已确认' })
    const offerId = crypto.randomUUID()
    const post = vi.spyOn(inkApi, 'execute').mockRejectedValueOnce(new Error('lost'))
      .mockImplementationOnce(async ({ id }) => {
        const reply = { text: '', component: { kind: 'action' as const, label: '确认', detail: '写作', localOriginals: 1, originalsTurnId: id } }
        view = { ...view, version: 2, turns: [{ id, at: new Date().toISOString(), message: task, reply: { text: '' } },
          { id: offerId, at: new Date().toISOString(), reply }] }
        return reply
      }).mockRejectedValueOnce(new TypeError('lost'))
    let thread!: InkThread
    function Composer() {
      thread = useInkThread()
      return <InkComposer thread={thread} target={() => undefined} latest={vi.fn()} processed={vi.fn()}/>
    }
    function Host() {
      const draft = useInkDraftScope('me', 1)
      const ink = { owner: 'me', draft, identity: view, refresh: vi.fn(), updated: vi.fn(), novelId: 'book',
        binding: { current: { sessionId: 'current' } } } as unknown as InkSessionState
      return <InkContext.Provider value={ink}><Composer/></InkContext.Provider>
    }
    render(<QueryClientProvider client={client}><Host/></QueryClientProvider>)
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    submit()
    await waitFor(() => expect(thread.retry).toBeDefined())
    const first = post.mock.calls[0][0]
    expect(inkCommand.safeParse(first).success).toBe(true)
    expect(first.action).toMatchObject({ kind: 'chat', localOriginals: 1 })
    expect(first.action).not.toHaveProperty('deviceCheck')
    act(() => { thread.retry!() })
    await waitFor(() => expect(thread.turns.at(-1)?.id).toBe(offerId))
    expect(status).toHaveBeenCalledWith(first.id, 1)
    expect(post.mock.calls[1][0]).toEqual(first)
    expect(upload).not.toHaveBeenCalled()
    act(() => { thread.send({ kind: 'actionConfirm', offerId }) })
    await waitFor(() => expect(thread.retry).toBeDefined())
    const approval = post.mock.calls[2][0]
    expect(inkCommand.safeParse(approval).success).toBe(true)
    expect(approval.action).toMatchObject({ kind: 'actionConfirm', offerId, attachments: [receipt({ kind: 'file', name: '提纲.pdf' })] })
    act(() => { thread.retry!() })
    await waitFor(() => expect(thread.retry).toBeUndefined())
    expect(status).toHaveBeenLastCalledWith(approval.id, 1)
    expect(post).toHaveBeenCalledTimes(3)
    expect(upload).toHaveBeenCalledOnce()
  })

  it.each([task, task + '，好吗？', '这两份请让正在写作的搭档一起整理一下'])('sends only the words and count before approval: %s', async text => {
    const ui = mount()
    select(doc(), doc('私稿.doc'))
    await screen.findByText('私稿.doc')
    type(text)
    submit()
    expect(upload).not.toHaveBeenCalled()
    expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'chat', text, localOriginals: 2 }))
    expect(JSON.stringify(ui.send.mock.calls)).not.toMatch(/私稿|提纲|attachments|data:/u)
  })
  it('does not upload on selection or on a vague request, then sends authenticated metadata only', async () => {
    const ui = mount()
    const saved = vi.spyOn(Storage.prototype, 'setItem')
    select(doc(), picture())
    await screen.findByText('场景.png')
    ui.show({ layout: 'full' })
    type('请查看原件')
    submit()
    expect(ui.send).toHaveBeenCalledWith(expect.objectContaining({ text: '请查看原件', localOriginals: 2 }))
    expect(upload).not.toHaveBeenCalled()
    select(doc(), picture())
    await screen.findByText('场景.png')
    type(task)
    submit()
    expect(ui.send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'chat', text: task, novelId: 'book', sessionId: 'current', localOriginals: 2 }))
    expect(upload).not.toHaveBeenCalled()
    const offerId = ui.offer()
    ui.confirm()
    ui.confirm()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(3))
    expect(upload).toHaveBeenCalledTimes(2)
    expect(image).toHaveBeenCalledOnce()
    expect(upload.mock.calls[0][0].dataUrl).toMatch(/^data:application\/pdf;base64,/u)
    const action = ui.send.mock.calls[2][0]
    expect(action).toMatchObject({ kind: 'actionConfirm', offerId,
      attachments: [receipt({ kind: 'file', name: '提纲.pdf' }), receipt({ kind: 'image', name: '场景.png' })] })
    expect(JSON.stringify(action)).not.toMatch(/data:|"(?:image|drawing|document|replyTo|coverQuestionId)":/u)
    expect(inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action }).success).toBe(true)
    expect(ui.latest).toHaveBeenCalledTimes(2)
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

  it('only shares an original when the current send explicitly requests a writing handoff, not for ordinary inline chat', async () => {
    const ui = mount()
    const short = Object.assign(new File(['节选'], '正文.md'), { text: async () => '节选' })
    select(short)
    await screen.findByText('正文.md')
    expect(screen.queryByRole('checkbox')).toBeNull()
    type('帮我处理这份')
    submit()
    expect(upload).not.toHaveBeenCalled()
    expect(ui.send.mock.calls[0][0]).not.toHaveProperty('attachments')
    select(short)
    await screen.findByText('正文.md')
    type('小墨，' + task)
    submit()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2))
    const action = ui.send.mock.calls[1][0]
    expect(action).toMatchObject({ document: { name: '正文.md', text: '节选' }, localOriginals: 1 })
    expect(upload).not.toHaveBeenCalled()
    expect(inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action }).success).toBe(true)
    ui.confirm()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(3))
    expect(ui.send.mock.calls[2][0]).toMatchObject({ kind: 'actionConfirm', attachments: [receipt({ kind: 'file', name: '正文.md' })] })
  })

  it('does not mix a quote, a negative instruction or a pending action into a transfer', async () => {
    const ui = mount({ quote: { turnId: crypto.randomUUID(), side: 'user' } })
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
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
    submit()
    ui.confirm()
    await screen.findByText(/附件上传未完成/u)
    expect(screen.queryByText(/internal detail/u)).toBeNull()
    ui.show({ layout: 'full' })
    ui.send.mockReturnValueOnce(false)
    ui.confirm()
    await screen.findByText(/请检查后重新发送/u)
    expect(field().value).toBe('')
    ui.confirm()
    await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(3))
    expect(upload.mock.calls.map(([value]) => value.name)).toEqual(['提纲.pdf', '段落.docx', '段落.docx'])
    expect(ui.send.mock.calls[2]).toEqual(ui.send.mock.calls[1])
    expect(ui.latest).toHaveBeenCalledOnce()
  })

  it.each(['session', 'owner', 'epoch', 'edit', 'remove'] as const)('stops an upload batch on a %s change', async change => {
    const ui = mount()
    let finish!: () => void
    upload.mockImplementationOnce(args => new Promise(resolve => { finish = () => resolve(receipt(args)) }))
    select(doc(), doc('私稿.doc'))
    await screen.findByText('私稿.doc')
    type(task)
    submit()
    if (change === 'remove') {
      select(doc())
      await screen.findByText('提纲.pdf')
    }
    ui.confirm()
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    if (change === 'session') ui.show({ session: 'other' })
    if (change === 'owner') { login('other'); ui.show({ owner: 'other' }) }
    if (change === 'epoch') ui.show({ epoch: 2 })
    if (change === 'edit') type('保留原稿')
    if (change === 'remove') fireEvent.click(screen.getByRole('button', { name: '移除附件 提纲.pdf' }))
    await act(async () => finish())
    expect(upload).toHaveBeenCalledOnce()
    expect(ui.send).toHaveBeenCalledOnce()
    expect(ui.send.mock.calls[0][0].kind).toBe('chat')
    expect(field().value).toBe(change === 'edit' ? '保留原稿' : '')
    if (change === 'remove') expect(screen.queryByText('提纲.pdf')).toBeNull()
  })

  it.each(['cancel', 'expire', 'confirm'])('keeps the same originals for a second independent offer after %s', async decision => {
    const ui = mount()
    select(doc())
    await screen.findByText('提纲.pdf')
    type('整理附件大纲，核对附件人名。')
    submit()
    const first = ui.offer()
    const second = ui.offer()
    if (decision === 'expire') ui.check.mockResolvedValueOnce({
      epoch: 1, version: 2, inbox: { epoch: 1, received: 2, seen: 0 }, missing: [first], changed: [],
    })
    ui.confirm(decision === 'cancel', first)
    if (decision === 'expire') await screen.findByText(/请检查后重新发送/u)
    else await waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2))
    expect(upload).toHaveBeenCalledTimes(decision === 'confirm' ? 1 : 0)
    ui.show({ layout: 'full' })
    ui.confirm(false, first)
    ui.confirm(false, second)
    await waitFor(() => expect(ui.send).toHaveBeenLastCalledWith({
      kind: 'actionConfirm', offerId: second, attachments: [receipt({ kind: 'file', name: '提纲.pdf' })],
    }))
    ui.confirm(false, second)
    expect(ui.check.mock.calls.map(([query]) => query.items[0].id)).toEqual(decision === 'cancel' ? [second] : [first, second])
    expect(upload).toHaveBeenCalledOnce()
  })

  it('checks the login generation again before using an earlier upload', async () => {
    const ui = mount()
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    submit()
    ui.send.mockReturnValueOnce(false)
    ui.confirm()
    await screen.findByText(/请检查后重新发送/u)
    login('other')
    ui.confirm()
    expect(upload).toHaveBeenCalledOnce()
    expect(ui.send).toHaveBeenCalledTimes(2)
    login('me')
    ui.confirm()
    expect(ui.send).toHaveBeenCalledTimes(2)
    expect(upload).toHaveBeenCalledOnce()
  })

  it.each(['source', 'count', 'owner', 'epoch', 'session', 'device', 'logout', 'cancel', 'expired'] as const)('never submits an empty or mismatched confirmation after %s', async change => {
    const ui = mount()
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    if (change === 'expired') vi.useFakeTimers()
    try {
      submit()
      ui.offer(change === 'count' ? 2 : 1, change === 'source' ? crypto.randomUUID() : undefined)
      if (change === 'session') ui.show({ session: 'other' })
      if (change === 'owner') { login('other'); ui.show({ owner: 'other' }) }
      if (change === 'epoch') ui.show({ epoch: 2 })
      if (change === 'expired') act(() => { vi.advanceTimersByTime(11 * 60_000) })
      if (change === 'device') ui.show({ device: 'other' })
      if (change === 'logout') {
        useShellStore.setState({ authStatus: 'guest', sessionUser: null })
        ui.show({ owner: 'guest' })
        login('me')
        ui.show({})
      }
      if (change === 'cancel') ui.confirm(true)
      ui.confirm()
      expect(upload).not.toHaveBeenCalled()
      expect(ui.send.mock.calls.map(([action]) => action.kind)).toEqual(change === 'cancel' ? ['chat', 'actionCancel'] : ['chat'])
    } finally { vi.useRealTimers() }
  })

  it.each(['expired', 'unknown', 'changed', 'reset'] as const)('rechecks the visible offer before sending any bytes (%s)', async reason => {
    const ui = mount()
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    vi.useFakeTimers()
    submit()
    const id = ui.offer()
    const epoch = reason === 'reset' ? 2 : 1
    const at = new Date().toISOString()
    act(() => { vi.advanceTimersByTime(6 * 60_000) })
    if (reason === 'unknown') ui.check.mockRejectedValueOnce(new Error('unavailable'))
    else ui.check.mockResolvedValueOnce({ epoch, version: 1, inbox: { epoch, received: 1, seen: 0 }, missing: [],
      changed: [{ id, at, reply: { text: '', component: reason === 'expired' ? undefined : {
        kind: 'action', label: '确认', detail: '写作', localOriginals: 1, originalsTurnId: crypto.randomUUID(),
      } } }] })
    await act(async () => { ui.confirm() })
    expect(ui.check).toHaveBeenCalledExactlyOnceWith({ epoch: 1, items: [{ id, stamp: '' }] })
    expect(upload).not.toHaveBeenCalled()
    expect(ui.send).toHaveBeenCalledOnce()
  })

  it('keeps a refused first submission intact and never replaces a confirmed batch with a newer one', async () => {
    const ui = mount()
    select(doc())
    await screen.findByText('提纲.pdf')
    type(task)
    ui.send.mockReturnValueOnce(false)
    submit()
    expect(field().value).toBe(task)
    expect(screen.getByText('提纲.pdf')).toBeTruthy()
    expect(upload).not.toHaveBeenCalled()
    submit()
    const first = ui.offer()
    select(doc('另外一份.pdf'))
    await screen.findByText('另外一份.pdf')
    type('请看另一份')
    submit()
    type('新的草稿')
    ui.confirm()
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    expect(upload.mock.calls[0][0].name).toBe('提纲.pdf')
    expect(ui.send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'actionConfirm', offerId: first }))
    expect(field().value).toBe('新的草稿')
    ui.confirm()
    expect(ui.send).toHaveBeenCalledTimes(4)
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
