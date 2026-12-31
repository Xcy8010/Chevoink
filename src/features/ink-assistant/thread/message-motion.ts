// Snapshot only the visible end. A reply replacing the typing indicator
// expands from its left edge. Text is translated, never stretched.
function tail(container: HTMLElement, viewport: HTMLElement) {
  const visible = new Map<string, { node: HTMLElement; y: number; options: HTMLElement | null }>()
  const max = Math.ceil(viewport.clientHeight / 24) + 2
  for (let group = container.lastElementChild; group instanceof HTMLElement && visible.size < max; group = group.previousElementSibling) {
    const page = group.classList.contains('history-page')
    const offset = page ? group.offsetTop : 0
    let child = page ? group.lastElementChild : group
    while (child instanceof HTMLElement && visible.size < max) {
      const key = child.dataset.line
      if (key) visible.set(key, { node: child, y: offset + child.offsetTop - viewport.scrollTop, options: child.querySelector<HTMLElement>(':scope > .message-options') })
      child = page ? child.previousElementSibling : null
    }
  }
  return visible
}

// The phone reference grows from the lower-right corner in seven equal
// frame intervals. No independent backing layer, opacity ramp or overshoot.
const sendScales = [.015, .15, .57, .81, .89, .965, .99, 1]
const sendFlight = 'ink-bubble-send'
const sendOrigin = 'calc(100% + 12px) calc(100% + 7px)'

function send(node: HTMLElement) {
  node.animate(sendScales.map(scale => ({ transform: 'scale(' + scale + ')', transformOrigin: sendOrigin })),
    { id: sendFlight, duration: 182 })
}

function enter(node: HTMLElement, replacing: boolean, delay: number) {
  node.animate([
    { opacity: replacing ? .78 : 0, transform: replacing ? 'translateX(-3px)' : 'translateY(9px)' },
    { opacity: 1, transform: 'translate(0)' },
  ], { duration: replacing ? 145 : 220, easing: 'cubic-bezier(.2,.72,.26,1)', delay, fill: 'backwards' })
}

// A fast server update can add a receipt midway through the lift and the
// layout correction. Share those transform clocks without replaying the send
// or delaying the receipt. Leave its opacity and the bubble's text untouched.
function followBubble(receipt: HTMLElement, bubble: HTMLElement) {
  for (const motion of bubble.getAnimations?.() ?? []) {
    const effect = motion.effect
    if (!(effect instanceof KeyframeEffect) || effect.pseudoElement || motion.playState !== 'running') continue
    // Follow the lower edge of a growing message at normal text size.
    const frames = motion.id === sendFlight
      ? sendScales.map(scale => ({ transform: 'translateY(' + 7 * (1 - scale) + 'px)' }))
      : effect.getKeyframes().map(({ computedOffset, easing, transform }) =>
        ({ offset: computedOffset, easing, transform }))
    if (!frames.length || !frames.every(frame => typeof frame.transform === 'string')) continue
    const mirror = receipt.animate(frames, { ...effect.getTiming(), composite: 'add' })
    if (motion.startTime !== null) mirror.startTime = motion.startTime
  }
}

// The composer can briefly release its preview height during layout, clamping
// scrollTop before the collapse animation restores the initial footer height.
// Keep the original coordinates only for this local send, never for a receipt.
export function outgoingMotion(container: HTMLElement, viewport: HTMLElement) {
  type Arrival = { id: string }
  let pending: { arrival: Arrival; play: () => void } | undefined
  return {
    capture(arrival: Arrival) {
      pending = { arrival, play: prepareArrival(container, viewport, arrival.id) }
    },
    cancel() { pending = undefined },
    take(arrival?: Arrival) {
      const snapshot = pending
      pending = undefined
      return snapshot && snapshot.arrival === arrival ? snapshot.play : undefined
    },
  }
}

// Reopening can first render the cached page. Wait for a successful read
// after each gap, even if React renders several times before it settles.
export function liveArrivals(signal: AbortSignal, initial: number) {
  let baseline = initial
  let ready = false
  let opening = true
  let previous: readonly { id: string }[] = []
  const pause = () => { ready = false }
  window.addEventListener('offline', pause, { signal })
  window.addEventListener('online', pause, { signal })
  document.addEventListener('visibilitychange', pause, { signal })
  window.addEventListener('pageshow', event => { if (event.persisted) pause() }, { signal })
  window.addEventListener('chevoink:ink-updated', event => {
    if (event instanceof CustomEvent && event.detail === 'reconnect') pause()
  }, { signal })
  return (stamp: number, turns: readonly { id: string }[], active: boolean, refreshing: boolean) => {
    const visible = active && !document.hidden && navigator.onLine
    const live = visible && ready
    // A fresh cache may be the entire open operation. Do not force another
    // fetch or suppress the next actual event when no refresh is pending.
    ready = visible && (ready || stamp !== baseline || opening && !refreshing)
    opening = !active
    baseline = stamp
    const prior = previous
    previous = turns
    if (!live) return
    // Only compare the bounded, authoritative tail. Never include draft slots
    // or older pages mounted by scrolling the virtualized transcript.
    const ids = new Set<string>()
    if (prior !== turns) {
      const known = new Set(prior.map(row => row.id))
      for (const { id } of turns) if (!known.has(id)) ids.add(id)
    }
    return ids
  }
}

export function prepareArrival(container: HTMLElement, viewport: HTMLElement, sentId?: string, incoming?: ReadonlySet<string>) {
  const before = tail(container, viewport)
  return () => {
    const after = tail(container, viewport)
    // A no-op revalidation or a new page of older messages must not start
    // a second animation on an already moving bubble.
    const fellSilent = before.has('status:waiting') && !after.has('status:waiting')
    if (!fellSilent && ![...after].some(([key, { node, options }]) => {
      const prior = before.get(key)
      return !prior || prior.node !== node || prior.options !== options
    })) return
    let receipt: HTMLElement | undefined
    for (const [key, { node, y, options }] of [...after].reverse()) {
      const prev = before.get(key)
      if (prev?.node === node) {
        const dy = Math.min(sentId ? viewport.clientHeight : 104, Math.max(-72, prev.y - y))
        // Add a new layout delta to any lift still in progress. A second
        // message or a fast acknowledgement must not interrupt the first.
        if (Math.abs(dy) > 1) node.animate([
          { transform: 'translateY(' + dy + 'px)' }, { transform: 'translateY(0)' },
        ], { duration: sentId ? 233 : 213, easing: 'cubic-bezier(.4,0,.2,1)', composite: 'add' })
        if (options && prev.options !== options) enter(options, false, 0)
      } else if (node.dataset.read) {
        receipt = node
      } else if (node.matches('.bubble.user')) {
        if (!prev && sentId && node.dataset.turn === sentId) send(node)
        else if (!prev && node.dataset.turn && incoming?.has(node.dataset.turn)) enter(node, false, 0)
      } else if (node.matches('.bubble.ink')) {
        const wasTyping = before.has('status:waiting')
        enter(node, wasTyping || !!prev, 0)
      }
    }
    if (receipt?.dataset.read) {
      const bubble = after.get(receipt.dataset.read)?.node
      if (bubble) followBubble(receipt, bubble)
    }
  }
}
