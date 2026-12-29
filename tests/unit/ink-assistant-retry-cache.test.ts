import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InkCommand, InkTurn } from '../../shared/contracts/ink-assistant'
import { createInkOutbox, projectOutbox } from '../../src/features/ink-assistant/thread/ink-outbox'
import { keepFailedChats } from '../../src/features/ink-assistant/thread/ink-retry-cache'

const cache = vi.hoisted(() => ({
  read: vi.fn<() => Promise<string | undefined>>(),
  save: vi.fn<(raw: string) => Promise<void>>(),
  clear: vi.fn(),
}))
vi.mock('../../src/features/ink-assistant/thread/retry-envelope', () => ({ retryEnvelope: () => cache, retryLifetime: 1_800_000 }))

const chat = (text: string): InkCommand => ({ id: randomUUID(), epoch: 3, action: { kind: 'chat', text, surface: 'web' } })
const open = () => createInkOutbox('owner', 3)
const recorded = (box: ReturnType<typeof open>) => projectOutbox([], new Map(), box.read()).retries.map(item => item.command)
function fail(box: ReturnType<typeof open>, command: InkCommand) {
  const submission = { command }
  expect(box.start(submission, false)).toBe(true)
  box.finish(submission, 'uncertain')
}
const ready = () => new Promise<void>(resolve => setTimeout(resolve, 0))

describe('tab-scoped failed assistant submissions', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    cache.read.mockResolvedValue(undefined)
    cache.save.mockResolvedValue(undefined)
  })

  it('restores the exact input, reference, order and IDs without starting a send', async () => {
    const box = open()
    const stop = keepFailedChats(box, 'browser')
    await ready()
    const first = chat('对照下原文。')
    const second = chat('有没有时间冲突？')
    first.action = { kind: 'chat', text: '对照下原文。', document: { name: '草稿.txt', text: '初春的雨。' }, novelId: 'novel-1', sessionId: 'thread-1' }
    second.action = { kind: 'chat', text: '有没有时间冲突？', image: { data: 'data:image/webp;base64,YWJj', revise: false } }
    fail(box, first)
    fail(box, second)
    const later = chat('还有一件事。')
    box.start({ command: later }, false)
    const echo: InkTurn = { id: later.id, at: new Date().toISOString(), message: '还有一件事。', reply: { text: '你说。' } }
    box.reconcile(new Map([[echo.id, echo]]))
    cache.read.mockResolvedValueOnce(cache.save.mock.calls.at(-1)![0])
    stop?.()
    const next = open()
    const close = keepFailedChats(next, 'browser')
    await vi.waitFor(() => expect(recorded(next)).toEqual([first, second]))
    expect(projectOutbox([echo], new Map([[echo.id, echo]]), next.read()).rows.map(row => row.id))
      .toEqual([first.id, second.id, later.id])
    expect(next.read().sending).toBe(false)
    expect(next.active(first.id)).toBe(false)
    expect(next.read().slots.get(first.id)?.turn.at).toBe(box.read().slots.get(first.id)?.turn.at)
    next.reconcile(new Map([[first.id, { ...echo, id: first.id }]]))
    expect(recorded(next)).toEqual([second])
    next.clear()
    expect(cache.clear).toHaveBeenCalled()
    close?.()
  })

  it('restores only the original text of an interrupted device handshake and never persists the receipt', async () => {
    const box = open()
    const stop = keepFailedChats(box, 'browser')
    await ready()
    const command = chat('设置问题')
    command.action = { kind: 'chat', text: '设置问题', deviceCheck: true }
    const request = { command, prepare: vi.fn() }
    box.start(request, false)
    const raw = cache.save.mock.calls.at(-1)![0]
    expect(JSON.parse(raw)[0].command).toEqual({ ...command, action: { kind: 'chat', text: '设置问题' } })
    expect(command.action.deviceCheck).toBe(true)
    cache.save.mockClear()
    box.finish({ command, deviceApplied: true }, 'uncertain')
    expect(cache.save).not.toHaveBeenCalled()
    expect(cache.clear).toHaveBeenCalled()
    stop?.()
  })

  it('persists a first send while the POST is still in flight without exposing a second send button', async () => {
    const box = open()
    const stop = keepFailedChats(box, 'browser')
    await ready()
    const command = chat('读一下')
    command.action = { kind: 'chat', text: '读一下', document: { name: '第一份.txt', text: '春水初生。' } }
    const item = { command }
    expect(box.start(item, false)).toBe(true)
    expect(recorded(box)).toEqual([])
    expect(cache.save).toHaveBeenCalledOnce()
    const raw = cache.save.mock.calls[0][0]
    expect(JSON.parse(raw)[0].command).toEqual(command)
    cache.read.mockResolvedValueOnce(raw)
    const reload = open()
    const close = keepFailedChats(reload, 'browser')
    await vi.waitFor(() => expect(recorded(reload)).toEqual([command]))
    expect(reload.read().sending).toBe(false)
    box.finish(item, { text: '看完了。' })
    expect(cache.clear).toHaveBeenCalled()
    stop?.()
    close?.()
  })

  it('retains the failed attachment throughout a status check and repost, retiring it only on receipt', async () => {
    const box = open()
    const stop = keepFailedChats(box, 'browser')
    await ready()
    const command = chat('读一下')
    command.action = { kind: 'chat', text: '读一下', document: { name: '春天.txt', text: '薄雾。' } }
    fail(box, command)
    const projected = () => projectOutbox([], new Map(), box.read())
    const [failed] = projected().retries
    expect(box.start(failed, true)).toBe(true)
    expect(projected().retries).toEqual([])
    expect(cache.clear).not.toHaveBeenCalled()
    expect(cache.save).toHaveBeenCalledOnce()
    expect(JSON.parse(cache.save.mock.calls[0][0])[0].command).toEqual(command)
    expect(box.start(failed, true)).toBe(false)
    box.finish(failed, 'uncertain')
    expect(projected().retries).toEqual([failed])
    expect(cache.clear).not.toHaveBeenCalled()
    expect(box.start(failed, true)).toBe(true)
    box.finish(failed, { text: '我读完了。' })
    expect(cache.clear).toHaveBeenCalledOnce()
    expect(projected().retries).toEqual([])
    stop?.()
  })

  it('retires successful sends and does not persist credentials, device actions or approvals', async () => {
    const box = open()
    const stop = keepFailedChats(box, 'browser')
    await ready()
    const done = chat('成功')
    box.start({ command: done }, false)
    box.finish({ command: done }, { text: '谢谢。' })
    expect(cache.clear).toHaveBeenCalledOnce()
    expect(cache.save).toHaveBeenCalledOnce()
    cache.save.mockClear()
    fail(box, chat('验证码 037598'))
    fail(box, { ...chat('检查'), action: { kind: 'chat', text: '查一下', document: { name: 'a.txt', text: 'password: abcdef' } } })
    fail(box, { ...chat('改字体'), action: { kind: 'chat', text: '改字体', deviceCheck: true } })
    expect(cache.save).not.toHaveBeenCalled()
    stop?.()
    const confirm = open()
    const close = keepFailedChats(confirm, 'browser')
    await ready()
    fail(confirm, { ...chat('确认'), action: { kind: 'chat', text: '确认', coverQuestionId: randomUUID() } })
    expect(cache.save).not.toHaveBeenCalled()
    close?.()
  })

  it('rejects stale, malformed or non-chat records and discards a delayed read after reset', async () => {
    const box = open()
    const original = chat('暂未送达')
    const at = new Date().toISOString()
    cache.read.mockResolvedValueOnce(JSON.stringify([{ command: { ...original, epoch: 2 }, at }, { command: {}, at },
      { command: chat('过期'), at: new Date(Date.now() - 1_810_000).toISOString() },
      { command: { ...original, action: { kind: 'adopt', name: '小墨', look: 'ink' } }, at }, { command: original, at }]))
    const stop = keepFailedChats(box, 'browser')
    await vi.waitFor(() => expect(recorded(box)).toEqual([original]))
    stop?.()
    let release!: (value: string) => void
    cache.read.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const next = open()
    const close = keepFailedChats(next, 'browser')
    await ready()
    next.clear()
    release(JSON.stringify([{ command: original, at }]))
    await ready()
    expect(recorded(next)).toEqual([])
    close?.()
  })
})
