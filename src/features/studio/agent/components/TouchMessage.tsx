import { isStudioPocketViewport, subscribeStudioViewport } from '@/lib/handheld'
import { useEffect, type RefObject } from 'react'

const interactive = 'a,button,input,textarea,select,summary,[contenteditable],[role=button],[role=link]'
const messageText = '[data-message-bubble],[data-agent-quote],[data-author-progress]'
type Press = { id: number; x: number; y: number; row: HTMLElement; text: HTMLElement; held: boolean }

// Delegate to this transcript so streaming text, pagination and keyboard focus
// keep their original DOM nodes. No gesture ever invokes a message operation.
export function useTouchMessage(view: RefObject<HTMLElement | null>, scope: string) {
  useEffect(() => {
    const list = view.current
    if (!list || typeof window.matchMedia !== 'function') return
    const phone = isStudioPocketViewport
    const controller = new AbortController()
    const capture = { capture: true, signal: controller.signal }
    let current: HTMLElement | undefined
    let press: Press | undefined
    let timer: number | undefined
    function cancel() {
      window.clearTimeout(timer)
      if (press) delete press.text.dataset.messageHeld
      press = undefined
    }
    function hide() {
      if (!current) return
      delete current.dataset.messageOpen
      delete current.dataset.messageFloating
      current.style.removeProperty('--message-offset')
      current = undefined
    }
    function reset() { cancel(); hide() }
    function reveal(touch: Press, mode: 'time' | 'actions') {
      const row = touch.row
      if (!row.isConnected || !list?.contains(row)) return
      if (current === row && mode === 'time') return hide()
      hide()
      current = row
      row.dataset.messageOpen = mode
      // Large replies can put their original toolbar below the composer.
      // Move the same controls up inside their message, without shifting text.
      const box = row.getBoundingClientRect()
      const edge = list.getBoundingClientRect().bottom - parseFloat(getComputedStyle(list).paddingBottom)
      if (box.bottom > edge || box.top > touch.y + 220) {
        const y = Math.max(touch.text.getBoundingClientRect().top,
          Math.min(touch.y + 24, edge - box.height))
        if (y < box.top) {
          row.dataset.messageFloating = ''
          row.style.setProperty('--message-offset', (y - box.top) + 'px')
        }
      }
    }
    function down(e: PointerEvent) {
      if (!phone()) return
      cancel()
      if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return hide()
      if (current?.contains(e.target)) return
      const text = e.target.closest<HTMLElement>(messageText)
      if (!text || !list?.contains(text) || e.target.closest(interactive)) return hide()
      const turn = text.closest('[data-agent-author-turn],.agent-reading-column[id]')
      const row = turn?.querySelector<HTMLElement>('[data-message-tools]')
      if (!row) return hide()
      if (row !== current) hide()
      const touch: Press = { id: e.pointerId, x: e.clientX, y: e.clientY, row, text, held: false }
      press = touch
      timer = window.setTimeout(() => {
        if (press !== touch || !text.isConnected || !row.isConnected) return
        touch.held = true
        text.dataset.messageHeld = ''
        reveal(touch, row.querySelector('button') ? 'actions' : 'time')
      }, 420)
    }
    function track(e: PointerEvent) {
      if (!press || e.pointerId !== press.id) return
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9) return reset()
      if (e.type === 'pointerup') {
        if (!press.held) reveal(press, 'time')
        cancel()
      }
    }
    document.addEventListener('pointerdown', down, capture)
    document.addEventListener('pointermove', track, capture)
    document.addEventListener('pointerup', track, capture)
    document.addEventListener('pointercancel', reset, capture)
    document.addEventListener('keydown', e => { if (e.key === 'Escape') reset() }, capture)
    list.addEventListener('contextmenu', e => {
      if (phone() && e.target instanceof Element && !e.target.closest(interactive) &&
          e.target.closest(messageText) && (press || current && e instanceof PointerEvent && e.pointerType === 'touch')) e.preventDefault()
    }, capture)
    list.addEventListener('scroll', reset, capture)
    window.addEventListener('blur', reset, { signal: controller.signal })
    let pocket = phone()
    const releaseViewport = subscribeStudioViewport(() => {
      const next = phone()
      if (next !== pocket) { pocket = next; reset() }
    })
    return () => { releaseViewport(); controller.abort(); reset() }
  }, [view, scope])
}
