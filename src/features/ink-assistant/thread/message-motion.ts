// Snapshot only the visible end. A reply replacing the typing indicator
// expands from its left edge. Text is translated, never stretched.
function tail(container: HTMLElement, viewport: HTMLElement) {
  const visible = new Map<string, { node: HTMLElement; y: number }>()
  const max = Math.ceil(viewport.clientHeight / 24) + 2
  for (let group = container.lastElementChild; group instanceof HTMLElement && visible.size < max; group = group.previousElementSibling) {
    const page = group.classList.contains('history-page')
    const offset = page ? group.offsetTop : 0
    let child = page ? group.lastElementChild : group
    while (child instanceof HTMLElement && visible.size < max) {
      const key = child.dataset.line
      if (key) visible.set(key, { node: child, y: offset + child.offsetTop - viewport.scrollTop })
      child = page ? child.previousElementSibling : null
    }
  }
  return visible
}

function send(node: HTMLElement, width: number) {
  node.style.setProperty('--ink-start-width', Math.min(252, width * .78) + 'px')
  node.classList.add('ink-sending')
  const flight = node.animate([
    { transform: 'translateY(43px)', opacity: .55, easing: 'cubic-bezier(.2,0,.2,1)' },
    { transform: 'translateY(-2px)', opacity: 1, offset: .61, easing: 'ease-out' },
    { transform: 'translateY(0)', opacity: 1 },
  ], { duration: 462 })
  flight.onfinish = flight.oncancel = () => {
    node.classList.remove('ink-sending')
    node.style.removeProperty('--ink-start-width')
  }
}

function enter(node: HTMLElement, replacing: boolean, delay: number) {
  node.animate([
    { opacity: replacing ? .78 : 0, transform: replacing ? 'translateX(-3px)' : 'translateY(9px)' },
    { opacity: 1, transform: 'translate(0)' },
  ], { duration: replacing ? 145 : 220, easing: 'cubic-bezier(.2,.72,.26,1)', delay, fill: 'backwards' })
}

export function prepareArrival(container: HTMLElement, viewport: HTMLElement) {
  const before = tail(container, viewport)
  return () => {
    const after = tail(container, viewport)
    const width = container.clientWidth
    // A no-op revalidation or a new page of older messages must not start
    // a second animation on an already moving bubble.
    const fellSilent = before.has('status:waiting') && !after.has('status:waiting')
    if (!fellSilent && ![...after].some(([key, { node }]) => before.get(key)?.node !== node)) return
    let replies = 0
    for (const [key, { node, y }] of [...after].reverse()) {
      const prev = before.get(key)
      if (prev?.node === node) {
        const dy = Math.min(104, Math.max(-72, prev.y - y))
        if (Math.abs(dy) > 1 && !node.classList.contains('ink-sending')) node.animate([
          { transform: 'translateY(' + dy + 'px)' }, { transform: 'translateY(0)' },
        ], { duration: 213, easing: 'cubic-bezier(.4,0,.2,1)' })
      } else if (node.matches('.bubble.user')) {
        if (!prev) send(node, width)
      } else if (node.matches('.message-options')) {
        Array.from(node.children).forEach((button, index) => {
          if (button instanceof HTMLElement) enter(button, false, 88 + Math.min(index, 4) * 32)
        })
      } else if (node.matches('.bubble.ink')) {
        const wasTyping = before.has('status:waiting')
        enter(node, wasTyping || !!prev, Math.min(replies++, 6) * 105)
      }
    }
  }
}
