import type { InkSource, InkTurn } from '../../../../shared/contracts/ink-assistant'
import type { ProfileChoice } from './message-options'

export type Ephemeral = string | ReadonlySet<string>
type Page = {
  render(turns: InkTurn[], ephemeral?: Ephemeral, profile?: ProfileChoice, paged?: boolean,
    previous?: InkTurn, latest?: boolean): void
  line(key: string): HTMLElement | undefined
  find(id: string, side?: InkSource['side']): HTMLElement | undefined
  dispose(): void
}
type Block = { start: number; end: number; height: number; view?: { node: HTMLElement; page: Page } }
type Controls = [Ephemeral | undefined, ProfileChoice | undefined, boolean]

// Retain only a measurement while the owning history retains this exact turn.
// No text, DOM, account identifier or reference back to the turn is stored.
const measured = new WeakMap<InkTurn, { height: number; count: number }>()
const blockSize = 12
const smallHistory = 125

export function historyWindow(paper: HTMLElement, reply: () => InkSource | undefined, create: (node: HTMLElement) => Page) {
  const log = paper.parentElement ?? paper
  const mounted = new Set<Block>()
  const spaces: HTMLElement[] = []
  let blocks: Block[] = []
  let index = new Map<string, Block>()
  let rows: InkTurn[] = []
  let controls: Controls

  // A prepend, a new tail or a revoked turn must not repartition the other
  // pages. Keep their nodes, heights and any active interaction intact.
  function group(turns: InkTurn[]) {
    const prior = index
    const used = new Set<Block>()
    index = new Map()
    blocks = []
    for (let start = 0; start < turns.length;) {
      const first = turns[start]
      const old = prior.get(first.id)
      let end = start + 1
      while (end < turns.length && end - start < blockSize) {
        const next = prior.get(turns[end].id)
        if (next ? next !== old : measured.has(turns[end])) break
        end++
      }
      const saved = measured.get(first)
      const height = saved?.count === end - start ? saved.height : (end - start) * 136
      // A delivery may land immediately before an optimistic outgoing row.
      // If that splits its old block, only the first half can reuse the view.
      const block = old && !used.has(old) ? old : { start, end, height }
      used.add(block)
      block.start = start
      block.end = end
      blocks.push(block)
      for (let i = start; i < end; i++) index.set(turns[i].id, block)
      start = end
    }
  }

  function measure() {
    for (const block of mounted) {
      const height = block.view!.node.getBoundingClientRect().height
      if (!height) continue
      block.height = height
      measured.set(rows[block.start], { height, count: block.end - block.start })
    }
  }

  function remove(block: Block) {
    block.view!.page.dispose()
    block.view!.node.remove()
    block.view = undefined
    mounted.delete(block)
  }

  function update(redraw = false, target?: Block) {
    const wanted = new Set<Block>()
    const viewport = log.clientHeight
    const padding = Math.max(1700, viewport * 2)
    const top = log.scrollTop
    const focus = reply?.()
    const selection = paper.ownerDocument.getSelection()
    let y = 0
    let anchor: HTMLElement | undefined
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      const node = block.view?.node
      // Keep both endpoints for the loading indicator and live tail, even
      // during a large jump. Nearby pages cover fast wheel/touch scrolling.
      if (rows.length <= smallHistory || !i || i >= blocks.length - 2 || block === target ||
        !redraw && target && (blocks[i - 1] === target || blocks[i + 1] === target) ||
        y + block.height >= top - padding && y <= top + viewport + padding ||
        node?.matches(':focus-within') || (selection && !selection.isCollapsed &&
          (node?.contains(selection.anchorNode) || node?.contains(selection.focusNode)))) wanted.add(block)
      if (node && y <= top + viewport / 2 && y + block.height >= top + viewport / 2) anchor = node
      y += block.height
    }
    if (focus) {
      const parent = index.get(focus.turnId)
      if (parent) wanted.add(parent)
      for (const row of rows) {
        if (row.replyTo?.turnId === focus.turnId && row.replyTo.side === focus.side) wanted.add(index.get(row.id)!)
      }
    }
    // A visible quote needs its authorised source, not a permanently copied
    // excerpt. Removing the source also removes the quote via actions.forget.
    for (const block of Array.from(wanted)) {
      for (let i = block.start; i < block.end; i++) {
        const source = rows[i].replyTo
        const parent = source && index.get(source.turnId)
        if (parent) wanted.add(parent)
      }
    }
    const changed = wanted.size !== mounted.size || Array.from(wanted).some(block => !mounted.has(block))
    if (!changed && !redraw) return
    const offset = !redraw && anchor?.getBoundingClientRect().top
    if (changed) {
      for (const space of spaces) space.remove()
      spaces.length = 0
      for (const block of mounted) if (!wanted.has(block)) remove(block)
    }
    let cursor = paper.firstElementChild
    let gap = 0
    for (const block of blocks) {
      if (!wanted.has(block)) { gap += block.height; continue }
      if (changed && gap) {
        const space = document.createElement('div')
        space.className = 'history-gap'
        space.setAttribute('aria-hidden', 'true')
        space.style.height = gap + 'px'
        paper.insertBefore(space, cursor)
        spaces.push(space)
        gap = 0
      }
      const entering = !block.view
      if (!block.view) {
        const node = document.createElement('div')
        node.className = 'history-page'
        block.view = { node, page: create(node) }
        mounted.add(block)
        paper.insertBefore(node, cursor)
      } else {
        if (cursor !== block.view.node) paper.insertBefore(block.view.node, cursor)
        cursor = block.view.node.nextElementSibling
      }
      if (redraw || entering) {
        block.view.node.setAttribute('aria-live', block.end === rows.length ? 'polite' : 'off')
        block.view.page.render(rows.slice(block.start, block.end), ...controls, rows[block.start - 1], block.end === rows.length)
      }
    }
    measure()
    if (anchor?.isConnected && typeof offset === 'number') {
      const shift = anchor.getBoundingClientRect().top - offset
      if (Math.abs(shift) > .5) log.scrollTop += shift
    }
  }

  function page(id: string) {
    const block = index.get(id)
    if (block && rows.length > smallHistory) update(false, block)
    return block?.view?.page
  }
  return {
    render(turns: InkTurn[], ephemeral?: Ephemeral, profile?: ProfileChoice, paged = false) {
      const first = rows[0] && index.get(rows[0].id)
      if (rows.length !== turns.length || turns.some((turn, i) => rows[i].id !== turn.id)) group(turns)
      rows = turns
      controls = [ephemeral, profile, paged]
      update(true, first)
    },
    scroll() { if (rows.length > smallHistory) update() },
    find(id: string, side?: InkSource['side']) { return page(id)?.find(id, side) },
    line(key: string) { return page(key.split(':', 1)[0])?.line(key) },
    dispose() {
      for (const block of mounted) remove(block)
      for (const space of spaces) space.remove()
      spaces.length = 0
      rows = []
      blocks = []
      index.clear()
    },
  }
}
