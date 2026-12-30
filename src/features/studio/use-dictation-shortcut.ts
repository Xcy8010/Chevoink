import { useLayoutEffect, useRef } from 'react'
import { shortcutAria, shortcutChord, shortcutLabel, useShortcuts } from './studio-shortcuts'

const layer = '[aria-modal="true"],dialog[open],.studio-settings-page,[role="menu"],.sheet .pop:not([hidden]),[data-studio-disclosure][open]'
const surfaces = new Set<HTMLButtonElement>()

function exposed(button: HTMLButtonElement) {
  const tree = button.getRootNode() as Document | ShadowRoot
  const host = tree instanceof ShadowRoot ? tree.host : button
  const ink = document.querySelector<HTMLElement>("#ink-dialog-layer:not([data-pocket-parked] #ink-dialog-layer)")
  if (document.getElementById('ink-character-editor') || ink && ink!==host && !ink.hasAttribute('data-docked')) return false
  if (!button.isConnected || host.closest('[inert],[aria-hidden=true]') || button.closest('[inert],[aria-hidden=true]')) return false
  for (const root of new Set([document,tree])) {
    for (const modal of root.querySelectorAll(layer)) {
      if (modal.getClientRects().length && !modal.contains(button) && !modal.contains(host) &&
          getComputedStyle(modal).visibility !== 'hidden') return false
    }
  }
  const rect = button.getBoundingClientRect()
  if (!document.elementFromPoint) return true
  const x = rect.left + rect.width/2, y = rect.top + rect.height/2
  return !!rect.width && !!rect.height && host.contains(document.elementFromPoint(x,y)) && button.contains(tree.elementFromPoint(x,y))
}

function targetFor(event: KeyboardEvent) {
  const target = event.composedPath()[0]
  const candidates = [...surfaces].filter(exposed)
  if (target instanceof Element) {
    const local = candidates.find(button => (button.closest('.composer,.agent-composer-glass') ?? button.parentElement)?.contains(target))
    if (local) return local
    if (target.closest('input,textarea,select,[contenteditable=true],[role=textbox]')) return
  }
  const active = candidates.filter(button => button.dataset.listening)
  if (active.length) return active.length===1 ? active[0] : undefined
  return candidates.length===1 ? candidates[0] : undefined
}

// Register the visible control itself. Keyboard activation uses its regular
// click path, including sign-in, scope checks, selection and pack consent.
export function useDictationShortcut(listening = false) {
  const ref = useRef<HTMLButtonElement>(null)
  const chord = useShortcuts().key('dictation')
  useLayoutEffect(() => {
    const button = ref.current
    if (!button) return
    surfaces.add(button)
    function keydown(event: KeyboardEvent) {
      if (!button || button.disabled || event.defaultPrevented || event.isComposing || event.keyCode===229 ||
          event.getModifierState?.('AltGraph')) return
      const key = shortcutChord(event)
      if (!key || !(key===chord || listening && key==='Esc') || targetFor(event)!==button) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) button.click()
    }
    window.addEventListener('keydown',keydown,true)
    return () => {
      surfaces.delete(button)
      window.removeEventListener('keydown',keydown,true)
    }
  })
  return { ref, 'data-listening': listening || undefined,
    title: listening ? '停止听写 Esc' : ['听写',shortcutLabel(chord)].filter(Boolean).join(' '),
    'aria-keyshortcuts': listening ? 'Escape' : shortcutAria(chord) }
}
