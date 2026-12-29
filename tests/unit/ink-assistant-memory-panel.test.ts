// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/app/api-client'
import { InkMemoryPanel } from '@/features/ink-assistant/InkMemoryPanel'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { inkApi } from '@/features/ink-assistant/ink-client'
import type { InkThread } from '@/features/ink-assistant/use-ink-thread'
import { inkCommand, type InkMemories, type InkMemory, type InkView } from '../../shared/contracts/ink-assistant'

const book: InkMemory = {
  id: crypto.randomUUID(), origin: crypto.randomUUID(), scope: { kind: 'work', novelId: 'book' },
  label: '第一章', value: '船只周二离港。', workTitle: '海港', updated: Date.parse('2026-10-01T00:00:00Z'),
}
const author: InkMemory = { id: crypto.randomUUID(), scope: { kind: 'personal' }, label: '称呼', value: '小禾', updated: book.updated }
const view: InkView = {
  version: 3, epoch: 2, profile: { name: '小墨', look: 'ink' }, silence: null,
  inbox: { epoch: 2, received: 1, seen: 1 }, turns: [],
}
const page: InkMemories = { epoch: 2, version: 3, items: [book] }
const clients: QueryClient[] = []

afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  vi.restoreAllMocks()
})

function panel(data: InkMemories = page, flags: Partial<InkThread> = {}) {
  const client = new QueryClient()
  clients.push(client)
  const send = vi.fn()
  const jump = vi.fn()
  const refresh = vi.fn()
  const read = vi.spyOn(inkApi, 'memories').mockResolvedValue(data)
  const write = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '', memoryChanged: true })
  function renderPanel(owner = 'author', identity = view) {
    const state = { owner, identity, refresh } as unknown as InkSessionState
    const thread = { view: identity, send, ...flags } as InkThread
    return createElement(QueryClientProvider, { client }, createElement(InkContext.Provider, { value: state },
      createElement(InkMemoryPanel, { key: owner + ':' + identity.epoch, thread, jump })))
  }
  const ui = render(renderPanel())
  return { jump, refresh, read, write, send, client, ...ui, change: (owner: string, identity = view) => ui.rerender(renderPanel(owner, identity)) }
}

describe('companion memory management', () => {
  it('reads a private page and a cursor without browser caching', async () => {
    const read = vi.spyOn(api, 'requestJson').mockResolvedValue(page)
    const signal = new AbortController().signal
    await inkApi.memories(signal)
    await inkApi.memories(signal, book.id)
    expect(read.mock.calls).toEqual([
      ['/api/ink-assistant/memories', { signal, cache: 'no-store' }],
      ['/api/ink-assistant/memories?before=' + book.id, { signal, cache: 'no-store' }],
    ])
  })
  it('shows scope and provenance, follows the original message, and paginates separately from chat', async () => {
    const { read, jump, write } = panel({ ...page, before: book.id })
    await screen.findByText('仅限《海港》')
    fireEvent.click(screen.getByText('查看原对话'))
    expect(jump).toHaveBeenCalledWith(book.origin)
    read.mockResolvedValue({ ...page, items: [author], before: book.id })
    fireEvent.click(screen.getByText('查看更早的记忆'))
    await screen.findByText('个人偏好')
    expect(read.mock.calls[1][1]).toBe(book.id)
    expect(screen.getAllByText('查看原对话')).toHaveLength(1)
    expect(screen.getAllByText(/2026年/)).toHaveLength(2)
    expect(screen.queryByText('查看更早的记忆')).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })
  it.each([true, false])('toggles long-term memory with the current account version (disabled=%s)', async disabled => {
    const { write, refresh, send } = panel(page, { view: { ...view, assistantMemoryDisabled: disabled } })
    const toggle = await screen.findByRole('switch', { name: '长期记忆' })
    expect(toggle.getAttribute('aria-checked')).toBe(String(!disabled))
    fireEvent.click(toggle)
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(true))
    expect(write.mock.calls[0][0]).toMatchObject({ epoch: 2, action: { kind: 'assistantMemory', enabled: disabled, version: 3 } })
    expect(send).not.toHaveBeenCalled()
  })
  it('corrects just the existing note with its scope, label, epoch and exact version', async () => {
    const { write, send, refresh } = panel()
    fireEvent.click(await screen.findByText('更正'))
    const input = screen.getByRole('textbox')
    const submit = screen.getByText('保存更正')
    expect(submit.matches(':disabled')).toBe(true)
    fireEvent.change(input, { target: { value: ' ' } })
    expect(submit.matches(':disabled')).toBe(true)
    fireEvent.change(input, { target: { value: ' 改为周三离港。 ' } })
    fireEvent.click(submit)
    fireEvent.click(submit)
    await screen.findByText('已更新这条记忆。')
    expect(write).toHaveBeenCalledTimes(1)
    expect(inkCommand.parse(write.mock.calls[0][0])).toMatchObject({ epoch: 2, action: {
      kind: 'remember', noteId: book.id, version: 3, label: '第一章', scope: book.scope, value: '改为周三离港。',
    } })
    expect(refresh).toHaveBeenCalledWith(true)
    expect(send).not.toHaveBeenCalled()
  })
  it('requires explicit confirmation before an unchanged stale note can be used again', async () => {
    const { write } = panel({ ...page, items: [{ ...book, stale: true }] })
    await screen.findByText('原文有改动，确认后再参考。')
    fireEvent.click(screen.getByText('核对并更正'))
    expect(write).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认参考'))
    await screen.findByText('已更新这条记忆。')
    expect(write.mock.calls[0][0].action).toMatchObject({ noteId: book.id, value: book.value })
  })
  it('cancels without sending, then forgets with a silent management command', async () => {
    const { write, send } = panel()
    fireEvent.click(await screen.findByText('忘记'))
    fireEvent.click(screen.getByText('取消'))
    expect(write).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('忘记'))
    fireEvent.click(screen.getByText('确认忘记'))
    await screen.findByText('已忘记这条记忆。')
    expect(inkCommand.parse(write.mock.calls[0][0]).action).toEqual({ kind: 'forget', noteId: book.id, manage: true, version: 3 })
    expect(send).not.toHaveBeenCalled()
  })
  it.each(['rejected', 'unknown'])('does not claim or replay a change when the result is %s', async outcome => {
    const { write, refresh } = panel()
    if (outcome === 'rejected') write.mockResolvedValueOnce({ text: '请重新核对。' })
    else write.mockRejectedValueOnce(Error('offline'))
    fireEvent.click(await screen.findByText('忘记'))
    fireEvent.click(screen.getByText('确认忘记'))
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(true))
    expect(screen.queryByText('已忘记这条记忆。')).toBeNull()
    expect(write).toHaveBeenCalledTimes(1)
  })
  it('clears a work and the editor immediately when permission is lost', async () => {
    const { client } = panel()
    fireEvent.click(await screen.findByText('更正'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '待更正的内容' } })
    await act(async () => {
      await client.fetchQuery({ queryKey: ['novel-detail', 'book'], retry: false,
        queryFn: () => Promise.reject(new api.ApiClientError('forbidden', 403)) }).catch(() => undefined)
    })
    await screen.findByText('暂时无法查看记忆。')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText('仅限《海港》')).toBeNull()
    await waitFor(() => expect(client.getQueriesData({ queryKey: ['ink', 'author', 'memories'] })).toEqual([]))
  })
  it('does not restore drafts across revisions, resets or accounts', async () => {
    const { read, change, write } = panel()
    fireEvent.click(await screen.findByText('更正'))
    read.mockResolvedValue({ ...page, version: 4 })
    change('author', { ...view, version: 4 })
    await screen.findByText(book.value)
    expect(screen.queryByRole('textbox')).toBeNull()
    read.mockResolvedValue({ ...page, epoch: 3, items: [] })
    change('author', { ...view, epoch: 3 })
    await screen.findByText('还没有记忆。')
    read.mockResolvedValue({ ...page, items: [author] })
    change('other')
    await screen.findByText(author.value)
    expect(screen.queryByText(book.value)).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })
  it('rejects a mixed-version page and requests a fresh account view', async () => {
    const { read, refresh } = panel({ ...page, before: book.id })
    read.mockResolvedValue({ ...page, version: 4, items: [author] })
    fireEvent.click(await screen.findByText('查看更早的记忆'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(screen.queryByText(author.value)).toBeNull()
    expect(screen.queryByText(book.value)).toBeNull()
  })
})
