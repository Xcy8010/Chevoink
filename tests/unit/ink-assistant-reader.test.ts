import { describe, expect, it, vi } from 'vitest'
import { inboxReader, inboxSync } from '../../src/features/ink-assistant/inbox-reader'

const snapshot = (received: number, seen = 0, epoch = 1) => ({ epoch, received, seen })
const setup = () => {
  const changed = vi.fn()
  const signal = vi.fn()
  const seen = vi.fn<(value: { epoch: number; through: number }) => Promise<ReturnType<typeof snapshot>>>()
  const inbox = inboxReader({ changed, signal, seen })
  return { changed, signal, seen, inbox }
}

describe('personal assistant sidebar', () => {
  it('checks again after a stale first read even if there was just one notification', async () => {
    const reload = vi.fn(async () => {})
    const sync = inboxSync(() => true, reload)
    await sync.request()
    expect(reload).toHaveBeenCalledTimes(2)
  })
  it('coalesces incoming notifications without losing the tail of a slow response', async () => {
    let resolve!: () => void
    const reload = vi.fn(async () => {})
      .mockImplementationOnce(() => new Promise<void>(done => { resolve = done }))
    const sync = inboxSync(() => false, reload)
    const first = sync.request()
    for (let i = 0; i < 100; i++) void sync.request()
    expect(reload).toHaveBeenCalledOnce()
    resolve()
    await first
    expect(reload).toHaveBeenCalledTimes(2)
    await sync.request()
    expect(reload).toHaveBeenCalledTimes(3)
  })
  it('discards queued refreshes at sign-out or account switch', async () => {
    const reload = vi.fn(async () => {})
    const sync = inboxSync(() => true, reload)
    const first = sync.request()
    sync.stop()
    await first
    await sync.request()
    expect(reload).toHaveBeenCalledOnce()
  })
  it('clears only a visible, rendered snapshot and merges a new delivery over the pending receipt', async () => {
    const { inbox, seen, signal } = setup()
    let settle!: (v: ReturnType<typeof snapshot>) => void
    seen.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
    inbox.receive(snapshot(4, 1))
    expect(inbox.unread()).toBe(3)
    expect(seen).not.toHaveBeenCalled()
    const commit = inbox.viewed(snapshot(3, 0))
    expect(inbox.unread()).toBe(1)
    inbox.receive(snapshot(6, 2))
    settle(snapshot(4, 3))
    await commit
    expect(signal).toHaveBeenCalledOnce()
    expect(inbox.unread()).toBe(3)
    expect(seen).toHaveBeenCalledWith({ epoch: 1, through: 3 })
    inbox.receive(snapshot(6, 6))
    inbox.receive(snapshot(4, 1))
    expect(inbox.unread()).toBe(0)
  })
  it('coalesces overlapping small and expanded chat receipts and resends only the latest after reconnect', async () => {
    const { inbox, seen } = setup()
    seen.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(snapshot(6, 5))
    inbox.receive(snapshot(5))
    const pending = inbox.viewed(snapshot(1))
    void inbox.viewed(snapshot(3))
    void inbox.viewed(snapshot(5))
    await pending
    expect(seen).toHaveBeenCalledOnce()
    expect(inbox.unread()).toBe(0)
    await inbox.flush()
    expect(seen).toHaveBeenLastCalledWith({ epoch: 1, through: 5 })
    expect(inbox.unread()).toBe(1)
    await inbox.flush()
    expect(seen).toHaveBeenCalledTimes(2)
  })
  it('drops a stale tab after reset, and never publishes a receipt after disposal', async () => {
    const { inbox, seen, signal } = setup()
    seen.mockResolvedValueOnce(snapshot(8, 8))
    inbox.receive(snapshot(8))
    const old = inbox.viewed(snapshot(8))
    inbox.receive(snapshot(1, 0, 2))
    await old
    await inbox.viewed(snapshot(9))
    expect(inbox.unread()).toBe(1)
    expect(seen).toHaveBeenCalledOnce()
    expect(signal).not.toHaveBeenCalled()
    inbox.stop()
    await inbox.viewed(snapshot(1, 0, 2))
    expect(seen).toHaveBeenCalledOnce()
  })
  it('sends one follow-up when another message is actually seen during an acknowledgement', async () => {
    const { inbox, seen } = setup()
    seen.mockResolvedValueOnce(snapshot(4, 1)).mockResolvedValueOnce(snapshot(4, 4))
    const first = inbox.viewed(snapshot(1))
    void inbox.viewed(snapshot(4))
    await first
    expect(seen).toHaveBeenCalledTimes(2)
    expect(seen).toHaveBeenLastCalledWith({ epoch: 1, through: 4 })
    expect(inbox.unread()).toBe(0)
  })
})
