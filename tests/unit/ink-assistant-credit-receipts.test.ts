// @vitest-environment jsdom
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { inkApi } from '@/features/ink-assistant/ink-client'
import * as context from '@/features/ink-assistant/ink-context'
import { useInkThread } from '@/features/ink-assistant/use-ink-thread'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../shared/contracts'
import type { InkReply, InkView } from '../../shared/contracts/ink-assistant'

const owner = 'writer'
const shell = useShellStore.getState()
const login = (id: string) => useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id } as User })
const redeem = { kind: 'redeem', offerId: crypto.randomUUID(), confirm: '确认使用一张重置卡' } as const
const success: InkReply = { text: '已使用', creditsChanged: true }
const key = ['ink', owner, 'thread', 1]
const affected = [['summary'], ['summary', owner], ['usage'], ['activity', 14], ['activity', 'profile', owner], ['card-history']]
const other = [['summary', 'other'], ['activity', 'profile', 'other'], ['custom-models'], ['public-policy']]
const receipt = (id: string, reply = success) => ({ id, at: '2026-01-03T08:00:00Z', reply })
const initial: InkView = { epoch: 1, version: 1, profile: { name: '小墨', look: 'ink' }, silence: null,
  turns: [receipt('older')], inbox: { epoch: 1, received: 1, seen: 1 } }
let client: QueryClient
const mount = () => renderHook(() => useInkThread(), {
  wrapper: ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children),
})
beforeEach(() => {
  login(owner)
  client = getSessionQueryScope().client
  vi.spyOn(context, 'useInk').mockReturnValue({
    owner, identity: initial, refresh: vi.fn(), updated: vi.fn(),
  } as unknown as context.InkSessionState)
  vi.spyOn(inkApi, 'view').mockResolvedValue(initial)
  client.setQueryData(key, initial)
  for (const part of [...affected, ...other]) client.setQueryData(['credits', ...part], { cached: true })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useShellStore.setState(shell, true)
})

describe('credit reset receipts', () => {
  it('prewarms a real thread page without applying receipts, reconciling commands, or triggering a hidden refresh', async () => {
    const delivery = { id: crypto.randomUUID(), ticket: crypto.randomUUID() }
    const page = { ...initial, inbox: { ...initial.inbox, received: 2 }, deliveries: [delivery] }
    const updated = vi.fn(), refresh = vi.fn()
    vi.spyOn(context, 'useInk').mockReturnValue({ owner, identity: page, refresh, updated } as unknown as context.InkSessionState)
    vi.mocked(inkApi.view).mockResolvedValue(page)
    client.removeQueries({ queryKey: key, exact: true })
    const applyReceipt = vi.spyOn(inkApi, 'receipt').mockResolvedValue({ ok: true })
    const post = vi.spyOn(inkApi, 'execute').mockResolvedValue(success)
    const ui = renderHook(({ parked }) => useInkThread(parked), {
      initialProps: { parked: true },
      wrapper: ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children),
    })
    await waitFor(() => expect(ui.result.current.view?.inbox.received).toBe(2))
    expect(inkApi.view).toHaveBeenCalledTimes(1)
    expect(ui.result.current.turns[0].id).toBe('older')
    expect(applyReceipt).not.toHaveBeenCalled()
    expect(updated).not.toHaveBeenCalled()
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(refresh).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    ui.rerender({ parked: false })
    await waitFor(() => expect(applyReceipt).toHaveBeenCalledExactlyOnceWith({ epoch: 1, version: 1, items: [delivery] }))
    expect(updated).toHaveBeenCalled()
    expect(ui.result.current.turns[0].id).toBe('older')
    ui.rerender({ parked: true })
    ui.rerender({ parked: false })
    expect(applyReceipt).toHaveBeenCalledTimes(1)
    expect(post).not.toHaveBeenCalled()
  })

  it('refreshes the account, Studio and card history once for the direct receipt and its echo', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const post = vi.spyOn(inkApi, 'execute').mockResolvedValue(success)
    const thread = mount()
    expect(invalidate).not.toHaveBeenCalled()
    act(() => {
      expect(thread.result.current.send(redeem)).toBe(true)
      expect(thread.result.current.send(redeem)).toBe(false)
    })
    await waitFor(() => expect(thread.result.current.sending).toBe(false))
    expect(post).toHaveBeenCalledTimes(1)
    for (const part of affected) expect(client.getQueryState(['credits', ...part])?.isInvalidated).toBe(true)
    for (const part of other) expect(client.getQueryState(['credits', ...part])?.isInvalidated).toBe(false)
    const { id } = post.mock.calls[0][0]
    act(() => { client.setQueryData(key, { ...initial, turns: [receipt(id)] }) })
    await waitFor(() => expect(thread.result.current.view?.turns[0].id).toBe(id))
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it.each(['timeout', 'verifying'])('recovers %s after reconnecting and reopening the thread without repeating the command', async failure => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const post = vi.spyOn(inkApi, 'execute')
    if (failure === 'timeout') post.mockRejectedValueOnce(Error('timeout'))
    else post.mockResolvedValue({ text: '核对中', delivery: 'unanswered', component: { kind: 'recheck' } })
    const thread = mount()
    act(() => { thread.result.current.send(redeem) })
    await waitFor(() => expect(thread.result.current.sending).toBe(false))
    const { id } = post.mock.calls[0][0]
    act(() => { window.dispatchEvent(new Event('offline')) })
    thread.unmount()
    client.setQueryData(key, { ...initial, turns: [receipt('other'), { ...receipt(id), pending: true }] })
    const resumed = mount()
    expect(invalidate).not.toHaveBeenCalled()
    act(() => {
      window.dispatchEvent(new Event('online'))
      client.setQueryData(key, { ...initial, turns: [receipt(id)] })
    })
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1))
    expect(resumed.result.current.retry).toBeUndefined()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('ignores a declined card even if its text resembles a successful receipt', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: success.text })
    const thread = mount()
    act(() => { thread.result.current.send(redeem) })
    await waitFor(() => expect(thread.result.current.sending).toBe(false))
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('ignores a delayed receipt after leaving and returning to the same account', async () => {
    let deliver!: (reply: InkReply) => void
    vi.spyOn(inkApi, 'execute').mockImplementation(() => new Promise(resolve => { deliver = resolve }))
    const old = vi.spyOn(client, 'invalidateQueries')
    const thread = mount()
    act(() => { thread.result.current.send(redeem) })
    thread.unmount()
    login('other')
    login(owner)
    const current = vi.spyOn(getSessionQueryScope().client, 'invalidateQueries')
    await act(async () => { deliver(success) })
    expect(old).not.toHaveBeenCalled()
    expect(current).not.toHaveBeenCalled()
  })
})
