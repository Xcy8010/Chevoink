import type { InkInbox } from '../../../shared/contracts/ink-assistant'

type Hooks = {
  changed: () => void
  signal: () => void
  seen: (receipt: { epoch: number; through: number }) => Promise<InkInbox>
}

// Only a visible chat may call viewed. Polling the sidebar, prefetching a
// thread, or receiving a background event must never acknowledge a message.
export function inboxReader({ changed, signal, seen }: Hooks) {
  let state: InkInbox = { epoch: 0, received: 0, seen: 0 }
  let displayed = 0
  let sending = false
  let stopped = false
  const unread = () => Math.max(0, state.received - Math.max(displayed, state.seen))

  function receive(value: InkInbox) {
    if (stopped || value.epoch < state.epoch) return
    const before = unread()
    if (value.epoch > state.epoch) {
      displayed = 0
      state = { ...value }
    } else {
      state.received = Math.max(state.received, value.received)
      state.seen = Math.max(state.seen, value.seen)
    }
    if (unread() !== before) changed()
  }

  async function flush() {
    if (sending || stopped) return
    sending = true
    try {
      while (!stopped && displayed > state.seen) {
        const { epoch } = state
        const through = displayed
        const result = await seen({ epoch, through })
        if (stopped) return
        receive(result)
        if (state.epoch !== epoch) continue
        if (state.seen < through) break
        signal()
      }
    } catch {
      // A lost acknowledgement is idempotent. Retry on the next successful
      // sync, not on every animation frame or while the network is down.
    } finally {
      sending = false
    }
  }

  function viewed(rendered: InkInbox) {
    if (stopped || rendered.epoch < state.epoch) return
    receive(rendered)
    if (rendered.received <= Math.max(displayed, state.seen)) return
    displayed = rendered.received
    changed()
    return flush()
  }

  return { unread, receive, viewed, flush, stop() { stopped = true } }
}

// An SSE event can arrive while the first identity read or a refresh is
// still returning an older snapshot. TanStack reuses that in-flight request.
// Coalesce the burst, then read once more after that snapshot has settled.
export function inboxSync(busy: () => boolean, reload: () => Promise<void>) {
  let running = false
  let queued = false
  let stopped = false
  async function request() {
    if (stopped) return
    if (running) { queued = true; return }
    running = true
    queued = busy()
    try {
      await reload()
      while (!stopped && queued) {
        queued = false
        await reload()
      }
    } finally {
      running = false
    }
  }
  return { request, stop() { stopped = true } }
}
