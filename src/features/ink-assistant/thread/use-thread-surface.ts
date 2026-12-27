import { useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useInk } from '../ink-context'
import type { InkThread } from '../use-ink-thread'
import type { InkSource } from '../../../../shared/contracts/ink-assistant'
import { chatFlow } from './chat-flow.js'
import { messageActions } from './chat-actions.js'
import { photoViewer } from './photo-viewer.js'
import { rail } from './rail.js'
import { transcript } from './transcript'
import { prepareArrival } from './message-motion'

function placement(sheet: HTMLElement, owner: string, full: boolean) {
  const prefix = 'chevoink:ink:placement:' + owner + ':'
  function read(key: string, fallback: number) {
    try {
      const saved = localStorage.getItem(prefix + key)
      if (saved !== null && Number.isFinite(Number(saved))) return Number(saved)
    } catch { /* optional preference */ }
    return fallback
  }
  function store(key: string, value: number) {
    try { localStorage.setItem(prefix + key, String(value)) } catch { /* no storage */ }
  }
  function position(x: number, y: number) {
    sheet.style.setProperty('--x', Math.max(4, Math.min(x, innerWidth - sheet.offsetWidth - 4)) + 'px')
    sheet.style.setProperty('--y', Math.max(4, Math.min(y, innerHeight - sheet.offsetHeight - 4)) + 'px')
  }
  function place() {
    if (!full) position(read('x', innerWidth - sheet.offsetWidth - 30), read('y', innerHeight - sheet.offsetHeight - 32))
  }
  const controller = new AbortController()
  const { signal } = controller
  if (!full) {
    const header = sheet.querySelector('header')!
    let grab: { x: number; y: number; ox: number; oy: number; id: number } | undefined
    let suppress = false
    header.addEventListener('pointerdown', e => {
      suppress = false
      if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('.tools,.topLeft')) return
      const { left, top } = sheet.getBoundingClientRect()
      grab = { x: e.clientX, y: e.clientY, ox: left, oy: top, id: e.pointerId }
      const target = (e.target as Element).closest('.identity') ?? header
      target.setPointerCapture(e.pointerId)
    }, { signal })
    header.addEventListener('pointermove', e => {
      if (!grab || grab.id !== e.pointerId) return
      const dx = e.clientX - grab.x, dy = e.clientY - grab.y
      if (!suppress && Math.hypot(dx, dy) < 4) return
      suppress = true
      sheet.classList.add('moving')
      position(grab.ox + dx, grab.oy + dy)
    }, { signal })
    function end(e: PointerEvent) {
      if (!grab || grab.id !== e.pointerId) return
      grab = undefined
      sheet.classList.remove('moving')
      if (suppress) { store('x', sheet.offsetLeft); store('y', sheet.offsetTop) }
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) header.addEventListener(type, end, { signal })
    header.addEventListener('click', e => {
      if (suppress && e.detail) { e.preventDefault(); e.stopPropagation() }
      suppress = false
    }, { capture: true, signal })
  }
  return { read, store, place, dispose: () => controller.abort() }
}

type Surface = {
  open(value: boolean): void
  target(): InkSource | undefined
  render(): void
  escape(): boolean
  latest(): void
  jump(id: string): void
}
export function useThreadSurface(thread: InkThread, blocked: boolean, drawer: boolean,
  toggleDrawer: (open: boolean) => void, editImage: (text: string, file: File, reference?: File) => string | undefined) {
  const ink = useInk()!
  const navigate = useNavigate()
  const client = useQueryClient()
  const current = useRef({ ink, thread, blocked, drawer, toggleDrawer, navigate, editImage })
  current.current = { ink, thread, blocked, drawer, toggleDrawer, navigate, editImage }
  const sheetRef = useRef<HTMLElement>(null)
  const surface = useRef<Surface | null>(null)
  const { owner, full } = ink
  useLayoutEffect(() => {
    const sheet = sheetRef.current!
    const main = sheet.querySelector<HTMLElement>('.thread')!
    const side = sheet.querySelector<HTMLElement>('.drawer')!
    const paper = main.querySelector<HTMLElement>('.paper')!
    const log = main.querySelector<HTMLElement>('.history')!
    const input = main.querySelector('textarea')!
    const flow = chatFlow({ sheet, log, paper, onLatest: check })
    const reduced = () => matchMedia('(prefers-reduced-motion:reduce)').matches
    const position = placement(sheet, owner, full)
    let opened = current.current.drawer
    const panel = rail(sheet, side, log, { ...position, open: () => opened, reduced })
    function layout() {
      panel.layout()
      position.place()
      sheet.classList.toggle('split', opened)
      side.hidden = !opened
    }
    function open(on: boolean) {
      if (on === opened) return
      panel.animate(on, () => {
        opened = on
        layout()
        current.current.toggleDrawer(on)
      })
    }
    layout()
    let checkFrame = 0
    let shown = false
    let viewer: (() => void) | undefined
    const covers = new MutationObserver(check)
    function check() {
      cancelAnimationFrame(checkFrame)
      checkFrame = requestAnimationFrame(() => {
        const { thread, ink, blocked } = current.current
        covers.disconnect()
        const displayed = thread.displayed
        if (!shown || !displayed || displayed.received <= displayed.seen || blocked || viewer ||
          (opened && (!full || sheet.clientWidth < 680)) || !document.hasFocus() ||
          document.visibilityState !== 'visible' || !sheet.isConnected || (!log.inert && !flow.following())) return
        const modal = Array.from(document.querySelectorAll<HTMLElement>('dialog[open],[aria-modal="true"]'))
          .some(el => !el.closest('[aria-hidden="true"],[hidden],[inert]') && el.getClientRects().length > 0)
        if (modal) {
          // The native navigation drawer can remain mounted after it closes.
          // Observe only while an actual cover blocks an unread message.
          covers.observe(document.body, { childList: true, subtree: true, attributes: true,
            attributeFilter: ['aria-hidden', 'aria-modal', 'hidden', 'inert', 'open'] })
          return
        }
        if (!log.inert) return ink.viewed(displayed)
        const visible = actions.focusedMessages()
        if (!visible) return
        let through = displayed.seen
        for (const item of thread.view?.unread ?? []) {
          if (item.sequence !== through + 1 || !visible.has(item.key)) break
          through = item.sequence
        }
        if (through > displayed.seen) ink.viewed({ ...displayed, received: through })
      })
    }
    function photo(img: HTMLImageElement, button: HTMLElement) {
      if (viewer || !img.complete || !img.naturalWidth) return
      viewer = photoViewer({
        sheet, selected: img, trigger: button, images: Array.from(paper.querySelectorAll<HTMLImageElement>('.picture img')),
        onClose() { viewer = undefined; check() },
        onSend: ({ text, file, reference }) => current.current.editImage(text, file, reference),
      })
    }
    const actions = messageActions({
      paper, log, thread: main, input, openPhoto: photo, onViewport: check,
      name: () => current.current.ink.identity?.profile?.name || '小墨',
      onReaction: (target, emoji) => void current.current.thread.react(target, emoji),
    })
    const list = transcript(paper, actions, {
      end() { flow.end(); check() },
      act(action) { if (current.current.thread.send(action)) { actions.hide(); flow.end(true) } },
      navigate(path, sessionId) {
        if (sessionId) {
          // Studio can stay mounted behind the assistant. Wake just this
          // observer so a completed handoff needn't wait for its next poll.
          // AgentPanel uses the server revision and guards the live stream.
          const filter = { queryKey: ['agent-queue', sessionId], exact: true }
          const initial = client.isFetching(filter) && client.getQueryData(filter.queryKey) === undefined
          void client.invalidateQueries(filter).then(() => {
            if (initial) void client.invalidateQueries(filter, { cancelRefetch: false })
          })
        }
        current.current.ink.changeMini(false)
        current.current.navigate(path)
      },
      photo,
    })
    const visibility = new IntersectionObserver(entries => { shown = entries[0].isIntersecting; check() })
    visibility.observe(log)
    const resize = new ResizeObserver(() => { panel.layout(); position.place(); check() })
    resize.observe(sheet)
    const intent = new AbortController()
    const { signal } = intent
    const obscured = new MutationObserver(check)
    obscured.observe(log, { attributes: true, attributeFilter: ['inert'] })
    window.addEventListener('resize', layout, { signal })
    window.addEventListener('focus', check, { signal })
    document.addEventListener('visibilitychange', check, { signal })
    let first = ''
    let loaded = false
    log.addEventListener('scroll', () => {
      check()
      if (log.scrollTop <= 40 && !flow.following()) void current.current.thread.older?.()
    }, { passive: true, signal })
    let jumpFrame = 0
    surface.current = {
      open, target: actions.replyTarget,
      render() {
        const { pending, reconnect, turns, ephemeral, profileChoice, composing, opening } = current.current.thread
        const before = first && turns[0]?.id !== first ? paper.querySelector<HTMLElement>('[data-turn]') : null
        const offset = before?.offsetTop
        const animate = loaded && !before && !log.inert && !reduced() && flow.following()
          ? prepareArrival(paper, log) : undefined
        list.render(turns, ephemeral, profileChoice, composing)
        loaded = !!current.current.thread.view
        first = turns[0]?.id || ''
        if (before?.isConnected && offset !== undefined) log.scrollTop += before.offsetTop - offset
        flow.work(pending?.activity?.kind || (pending && !opening && !composing ? 'thinking' : ''))
        flow.reconnect(reconnect)
        flow.end()
        animate?.()
        check()
      },
      escape() {
        if (viewer) { viewer(); return true }
        if (actions.escape()) return true
        if (opened) { open(false); return true }
        return false
      },
      latest() { flow.end(true); check() },
      jump(id) {
        actions.hide()
        if (!full || sheet.clientWidth < 680) open(false)
        cancelAnimationFrame(jumpFrame)
        jumpFrame = requestAnimationFrame(() => {
          const target = Array.from(paper.querySelectorAll<HTMLElement>('[data-turn]')).find(node => node.dataset.turn === id)
          if (!target) return
          flow.interrupt()
          target.scrollIntoView({ block: 'center', behavior: reduced() ? 'instant' : 'smooth' })
          target.focus({ preventScroll: true })
          if (!reduced()) target.animate([{ outline: '2px solid transparent' }, { outline: '2px solid #91b2db' },
            { outline: '2px solid transparent' }], { duration: 1400 })
        })
      },
    }
    return () => {
      viewer?.()
      surface.current = null
      intent.abort()
      covers.disconnect()
      obscured.disconnect()
      resize.disconnect()
      visibility.disconnect()
      cancelAnimationFrame(jumpFrame)
      cancelAnimationFrame(checkFrame)
      list.dispose()
      actions.dispose()
      panel.cancel()
      position.dispose()
      flow.dispose()
    }
  }, [owner, full, client])
  useLayoutEffect(() => { surface.current?.render() })
  return { sheetRef, surface }
}
