// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type PropsWithChildren } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as api from '@/app/api-client'
import { ToastContext } from '@/components/ui/toast-context'
import { inkApi } from '@/features/ink-assistant/ink-client'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkThread } from '@/features/ink-assistant/use-ink-thread'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'
import type { InkReply, InkTurn, InkView } from '../../shared/contracts/ink-assistant'

const failed: InkReply = { text: '', delivery: 'not-sent', retryAttempt: 'attempt' }
const saved = (id: string, reply = failed): InkTurn =>
  ({ id, message: '你好', reply, at: '2026-12-26T12:00:00Z', stamp: id + '-stamp' })
function mount(turns: InkTurn[] = [], older?: InkTurn) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const page: InkView = { epoch: 4, version: 3, profile: { name: '小墨', look: 'ink' }, silence: null, turns,
    history: { before: older && turns[0].id }, inbox: { epoch: 4, received: 1, seen: 1 } }
  const value = { owner: 'writer', identity: { ...page }, refresh: vi.fn(), updated: vi.fn() } as unknown as InkSessionState
  const toast = { toast: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), pinSuccess: vi.fn() }
  client.setQueryData(['ink', 'writer', 'thread', 4], { ...page })
  const read = vi.spyOn(inkApi, 'view').mockImplementation(async (_, before) =>
    before && older ? { ...page, history: {}, turns: [older] } : { ...page })
  const post = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '收到。' })
  const status = vi.spyOn(inkApi, 'status').mockResolvedValue(failed)
  const retry = vi.spyOn(inkApi, 'retryOne').mockResolvedValue({ text: '你好！' })
  const wrapper = ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client },
    createElement(ToastContext.Provider, { value: toast }, createElement(InkContext.Provider, { value }, children)))
  const ui = renderHook(useInkThread, { wrapper, reactStrictMode: true })
  return { ...ui, read, post, status, retry, toast, page }
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

it('checks only the original attachment attempt when the author sent no caption', async () => {
  const ui = mount([{ ...saved('doc'), message: '', attachmentNames: ['片段.txt'] }])
  await act(async () => { await ui.result.current.retryOne('doc') })
  expect(ui.status).toHaveBeenCalledExactlyOnceWith('doc', 4)
  expect(ui.retry).toHaveBeenCalledExactlyOnceWith(4, 'doc', 'attempt')
  expect(ui.post).not.toHaveBeenCalled()
})

it('checks the selected saved attempt once, then reloads that same message without submitting a command', async () => {
  const ui = mount([saved('first'), saved('second')])
  ui.retry.mockImplementation(async () => {
    const reply = { text: '收到。' }
    ui.page.turns = [saved('first'), saved('second', reply)]
    return reply
  })
  await act(async () => { await Promise.all([ui.result.current.retryOne('second'), ui.result.current.retryOne('second')]) })
  expect(ui.status).toHaveBeenCalledExactlyOnceWith('second', 4)
  expect(ui.retry).toHaveBeenCalledExactlyOnceWith(4, 'second', 'attempt')
  expect(ui.post).not.toHaveBeenCalled()
  await waitFor(() => expect(ui.result.current.turns[1].reply.text).toBe('收到。'))
  expect(ui.result.current.turns.map(t => t.id)).toEqual(['first', 'second'])
  expect(ui.result.current.turns[0].reply).toEqual(failed)
})

it.each([3, 4])('reconciles a retried older turn by stamp at version %i without fetching its page twice', async version => {
  const ui = mount([saved('recent')], saved('old'))
  const check = vi.spyOn(inkApi, 'checkHistory').mockResolvedValue({ epoch: 4, version, inbox: ui.page.inbox,
    changed: [{ ...saved('old', { text: '收到。' }), stamp: 'updated' }], missing: [] })
  await act(async () => { await ui.result.current.older?.() })
  expect(ui.result.current.turns.map(t => t.id)).toEqual(['old', 'recent'])
  ui.retry.mockImplementation(async () => { ui.page.version = version; return { text: '收到。' } })
  await act(async () => { await ui.result.current.retryOne('old') })
  expect(ui.retry).toHaveBeenCalledExactlyOnceWith(4, 'old', 'attempt')
  await waitFor(() => expect(ui.result.current.view?.version).toBe(version))
  await waitFor(() => expect(check).toHaveBeenCalledOnce())
  expect(check.mock.calls[0][0]).toEqual({ epoch: 4, items: [{ id: 'old', stamp: 'old-stamp' }] })
  await waitFor(() => expect(ui.result.current.turns.map(t => t.reply.text)).toEqual(['收到。', '']))
  expect(ui.read.mock.calls.filter(([, before]) => before)).toHaveLength(1)
})

it.each([
  [failed, { ...failed, retryAttempt: 'new' }],
  [failed, { text: '', absent: true }],
] satisfies [InkReply, InkReply][])('does not consume a changed attempt or reconstruct a missing saved command %#', async (initial, response) => {
  const ui = mount([saved('one', initial)])
  ui.status.mockResolvedValue(response)
  await act(async () => { await ui.result.current.retryOne('one') })
  expect(ui.status).toHaveBeenCalledExactlyOnceWith('one', 4)
  expect(ui.post).not.toHaveBeenCalled()
  expect(ui.retry).not.toHaveBeenCalled()
})

it.each([{ text: '', delivery: 'unanswered' }, { text: '', component: { kind: 'recheck' } },
  { ...failed, failure: 'unknown' }] satisfies InkReply[])('consumes a newly verified retry ticket for the same originally uncertain message', async initial => {
  const ui = mount([saved('one', initial)])
  ui.status.mockResolvedValue(failed)
  await act(async () => { await ui.result.current.retryOne('one') })
  expect(ui.status).toHaveBeenCalledExactlyOnceWith('one', 4)
  expect(ui.retry).toHaveBeenCalledExactlyOnceWith(4, 'one', 'attempt')
  expect(ui.post).not.toHaveBeenCalled()
  expect(ui.toast.error).not.toHaveBeenCalled()
})

it('checks an unresolved receipt finitely, then retains the original retry and avoids an internal-status toast', async () => {
  vi.useFakeTimers()
  const ui = mount([saved('one', { text: '', delivery: 'unanswered' })])
  ui.status.mockResolvedValue({ text: '', delivery: 'unanswered', component: { kind: 'recheck' } })
  let clicked!: Promise<void>
  act(() => { clicked = ui.result.current.retryOne('one') })
  expect(ui.result.current.turns[0].pending).toBe(true)
  expect(ui.result.current.turns.map(t => t.id)).toEqual(['one'])
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); await clicked })
  expect(ui.status).toHaveBeenCalledTimes(4)
  expect(ui.retry).not.toHaveBeenCalled()
  expect(ui.post).not.toHaveBeenCalled()
  expect(ui.result.current.turns[0].pending).toBeUndefined()
  expect(ui.toast.error).toHaveBeenCalledExactlyOnceWith('这次还没能核实原消息，没有重复发送。你可以再次重试。')
})

it('continues a single manual click until a safe ticket appears, then updates the same message', async () => {
  const ui = mount([saved('one', { text: '', delivery: 'unanswered' })])
  ui.status.mockResolvedValueOnce({ text: '', delivery: 'unanswered', component: { kind: 'recheck' } }).mockResolvedValueOnce(failed)
  ui.retry.mockImplementation(async () => {
    const reply = { text: '收到。' }; ui.page.turns = [saved('one', reply)]; return reply
  })
  await act(async () => { await ui.result.current.retryOne('one') })
  expect(ui.status).toHaveBeenCalledTimes(2)
  expect(ui.retry).toHaveBeenCalledExactlyOnceWith(4, 'one', 'attempt')
  expect(ui.post).not.toHaveBeenCalled()
  expect(ui.toast.error).not.toHaveBeenCalled()
  expect(ui.result.current.turns).toHaveLength(1)
  expect(ui.result.current.turns[0].reply.text).toBe('收到。')
})

it('reconciles an already accepted receipt without consuming a new ticket', async () => {
  const ui = mount([saved('one', { text: '', delivery: 'unanswered' })])
  ui.status.mockResolvedValueOnce({ text: '', delivery: 'unanswered', component: { kind: 'recheck' } })
    .mockImplementationOnce(async () => { const reply = { text: '原结果' }; ui.page.turns = [saved('one', reply)]; return reply })
  await act(async () => { await ui.result.current.retryOne('one') })
  expect(ui.status).toHaveBeenCalledTimes(2)
  expect(ui.retry).not.toHaveBeenCalled()
  expect(ui.post).not.toHaveBeenCalled()
  expect(ui.result.current.turns[0].reply.text).toBe('原结果')
})

it('retains a not-sent HTTP 200 command and original document, reposting only after explicit absence', async () => {
  const ui = mount()
  ui.post.mockResolvedValueOnce({ text: '', delivery: 'not-sent' })
  ui.status.mockResolvedValue({ text: '', absent: true })
  act(() => { ui.result.current.send({ kind: 'chat', text: '看看这段', document: { name: '片段.txt', text: '雨停了。' } }) })
  await waitFor(() => expect(ui.result.current.retry).toBeDefined())
  const original = ui.post.mock.calls[0][0]
  expect(ui.status).not.toHaveBeenCalled()
  expect(ui.toast.error).toHaveBeenCalledExactlyOnceWith('发送失败，请稍后重试。')
  await act(async () => { await ui.result.current.retryOne(original.id) })
  await waitFor(() => expect(ui.post).toHaveBeenCalledTimes(2))
  expect(ui.status).toHaveBeenCalledExactlyOnceWith(original.id, 4)
  expect(ui.post.mock.calls[1][0]).toBe(original)
  expect(ui.result.current.turns.map(t => t.id)).toEqual([original.id])
  expect(ui.retry).not.toHaveBeenCalled()
})

it('retains a lost original after unknown verification, then safely reposts its UUID when absent', async () => {
  const ui = mount()
  ui.post.mockRejectedValueOnce(new TypeError('private details'))
  ui.status.mockResolvedValueOnce({ text: '', delivery: 'unanswered', component: { kind: 'recheck' } })
  act(() => { ui.result.current.send({ kind: 'chat', text: '你好' }) })
  await waitFor(() => expect(ui.result.current.retry).toBeDefined())
  const original = ui.post.mock.calls[0][0]
  ui.status.mockResolvedValueOnce({ text: '', absent: true })
  await act(async () => { await ui.result.current.retryOne(original.id) })
  await waitFor(() => expect(ui.result.current.sending).toBe(false))
  expect(ui.status).toHaveBeenCalledTimes(2)
  expect(ui.post).toHaveBeenCalledTimes(2)
  expect(ui.post.mock.calls[1][0]).toEqual(original)
  expect(ui.retry).not.toHaveBeenCalled()
})

it.each([[401, '登录'], [403, '无权'], [404, '未找到'], [405, '不支持'], [409, '状态已变化'],
  [429, '频繁'], [504, '核实原消息'], [500, '服务暂时不可用']] as const)('shows a safe toast for %i', async (status, reason) => {
  const ui = mount([saved('one')])
  ui.status.mockRejectedValue(new api.ApiClientError('private details', status))
  await act(async () => { await ui.result.current.retryOne('one') })
  expect(ui.toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason))
  expect(ui.toast.error.mock.calls[0][0]).not.toContain('private details')
  expect(ui.retry).not.toHaveBeenCalled()
})

it('binds the controls and epoch for status and sends only the original id and approved attempt', async () => {
  const request = vi.spyOn(api, 'requestJson').mockResolvedValue(failed)
  await inkApi.status('first', 0)
  await inkApi.retryOne(0, 'first', 'attempt')
  const headers = { 'X-Ink-Controls': '3' }
  expect(request.mock.calls).toEqual([
    ['/api/ink-assistant/status/first?epoch=0', { headers, cache: 'no-store' }, { retryRead: false }],
    ['/api/ink-assistant/retry', { headers, method: 'POST', body: JSON.stringify({ epoch: 0, request: 'first', attempt: 'attempt' }) }],
  ])
})

it('keeps an authoritative running server message active without a second submission or error', async () => {
  const ui = mount([saved('one', { text: '', delivery: 'unanswered' })])
  ui.status.mockImplementationOnce(async () => {
    ui.page.turns = [{ ...saved('one', { text: '', delivery: 'unanswered', component: { kind: 'recheck' } }), pending: true }]
    return { text: '', delivery: 'unanswered', component: { kind: 'recheck' } }
  })
  await act(async () => { await ui.result.current.retryOne('one') })
  expect(ui.status).toHaveBeenCalledExactlyOnceWith('one', 4)
  expect(ui.retry).not.toHaveBeenCalled()
  expect(ui.post).not.toHaveBeenCalled()
  expect(ui.toast.error).not.toHaveBeenCalled()
  expect(ui.result.current.turns[0].pending).toBe(true)
})

it('clicking the real retry control keeps the same bubble until its safe receipt is consumed', async () => {
  const ui = mount([saved('one', { text: '', delivery: 'unanswered' })])
  let resolve!: (reply: InkReply) => void
  ui.status.mockReturnValueOnce(new Promise<InkReply>(done => { resolve = done }))
  ui.retry.mockImplementation(async () => {
    const reply = { text: '已恢复。' }; ui.page.turns = [saved('one', reply)]; return reply
  })
  const paper = document.createElement('div')
  document.body.append(paper)
  const actions = { replyTarget: vi.fn(), paint: vi.fn(), record: vi.fn(), forget: vi.fn() } as unknown as ReturnType<typeof messageActions>
  const list = transcript(paper, actions, { act: vi.fn(), navigate: vi.fn(), photo: vi.fn(), end: vi.fn(),
    retryOne: id => ui.result.current.retryOne(id) })
  const draw = () => { const { turns, ephemeral, profileChoice, composing, considering } = ui.result.current
    list.render(turns, ephemeral, profileChoice, composing, false, considering) }
  draw()
  const retry = paper.querySelector<HTMLButtonElement>('.retry-one')!
  expect(retry).toBeTruthy()
  act(() => retry.click())
  expect(retry.disabled).toBe(true)
  draw()
  expect(paper.querySelectorAll('.bubble.user')).toHaveLength(1)
  expect(ui.result.current.turns[0].pending).toBe(true)
  expect(paper.querySelector('.waiting')).toBeNull()
  await act(async () => { resolve(failed) })
  await waitFor(() => expect(ui.result.current.turns[0].reply.text).toBe('已恢复。'))
  draw()
  expect(paper.querySelectorAll('.bubble.user')).toHaveLength(1)
  expect(paper.querySelector('.retry-one,.waiting')).toBeNull()
  expect(ui.retry).toHaveBeenCalledExactlyOnceWith(4, 'one', 'attempt')
  expect(ui.post).not.toHaveBeenCalled()
  list.dispose(); paper.remove()
})
