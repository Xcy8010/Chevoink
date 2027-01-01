import { useLayoutEffect, useRef } from 'react'
import { renderWorkFile } from './work-file'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useInk } from '../ink-context'
import { inkDestination } from '../ink-destinations'
import { statusOnlyTask } from './timeline'
import type { InkThread } from '../use-ink-thread'
import type { InkSource } from '../../../../shared/contracts/ink-assistant'
import { chatFlow } from './chat-flow.js'
import { messageActions } from './chat-actions.js'
import { photoViewer } from './photo-viewer.js'
import { rail } from './rail.js'
import { mountActivity, type Conversation } from './activity-conversation'
import { transcript } from './transcript'
import { liveArrivals, outgoingMotion, prepareArrival } from './message-motion'
import { historyRetention } from './use-ink-history'
import { visibleReceipts } from './use-message-sequence'
import type { DraftScope } from './use-ink-draft'

export function visibleModal(root: Document | ShadowRoot) {
  // The chat host is not a native modal. Inside its shadow tree only a
  // genuinely opened dialog can cover the underlying conversation.
  const selector = root instanceof ShadowRoot ? 'dialog[open]' : 'dialog[open],[aria-modal="true"]'
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .some(el => !el.closest('[aria-hidden="true"],[hidden],[inert]') && el.getClientRects().length > 0)
}

export function visibleBubbleKeys(container: HTMLElement, nodes: Iterable<HTMLElement>, start = 0) {
  const bounds = container.getBoundingClientRect()
  const viewport = window.visualViewport
  const top = Math.max(start, bounds.top, viewport?.offsetTop ?? 0)
  const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : innerHeight)
  const left = Math.max(bounds.left, viewport?.offsetLeft ?? 0)
  const right = Math.min(bounds.right, viewport ? viewport.offsetLeft + viewport.width : innerWidth)
  const keys = new Set<string>()
  for (const node of nodes) {
    const key = node.dataset.msg ?? node.dataset.receiptKey
    if (!key || !node.isConnected || !container.contains(node)) continue
    const rect = node.getBoundingClientRect()
    if (Math.min(rect.bottom, bottom) > Math.max(rect.top, top) &&
      Math.min(rect.right, right) > Math.max(rect.left, left)) keys.add(key)
  }
  return keys
}

type Anchor = { line: string; offset: number; at: number }
const anchors = new WeakMap<DraftScope, Anchor>()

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
  escapeOverlay(): boolean
  escape(): boolean
  latest(force?: boolean): void
  jump(id: string, side?: InkSource['side']): void
}
export function useThreadSurface(thread: InkThread, blocked: boolean, drawer: boolean,
  toggleDrawer: (open: boolean) => void, editImage: (text: string, file: File, reference?: File) => string | undefined,
  activityId?: string, activity?: Conversation, parked = false) {
  const ink = useInk()!
  const navigate = useNavigate()
  const client = useQueryClient()
  const current = useRef({ ink, thread, blocked, drawer, toggleDrawer, navigate, editImage, activityId, activity, parked })
  current.current = { ink, thread, blocked, drawer, toggleDrawer, navigate, editImage, activityId, activity, parked }
  const sheetRef = useRef<HTMLElement>(null)
  const surface = useRef<Surface | null>(null)
  const { owner, draft } = ink
  const full = ink.full || parked
  useLayoutEffect(() => {
    const sheet = sheetRef.current!
    const main = sheet.querySelector<HTMLElement>('.thread')!
    const side = sheet.querySelector<HTMLElement>('.drawer')!
    const paper = main.querySelector<HTMLElement>('.paper')!
    const log = main.querySelector<HTMLElement>('.history')!
    const input = main.querySelector('textarea')!
    const flow = chatFlow({ sheet, log, paper, onLatest: check })
    const reduced = () => document.documentElement.dataset.studioReducedMotion === 'true' || matchMedia('(prefers-reduced-motion:reduce)').matches
    const position = placement(sheet, owner, full)
    let opened = current.current.drawer
    const panel = rail(sheet, side, log, { ...position, open: () => opened, reduced })
    const overlay = () => !full || innerWidth <= 900
    const moving = () => !side.hidden && (side.inert || side.getAnimations?.().some(a => a.pending || a.playState === 'running'))
    function layout() {
      panel.layout()
      position.place()
      sheet.classList.toggle('split', opened)
      side.hidden = !opened
    }
    function open(on: boolean) {
      if (on === opened) return
      const root = sheet.getRootNode()
      const restore = !on && side.contains(root instanceof ShadowRoot ? root.activeElement : document.activeElement)
      panel.animate(on, () => {
        opened = on
        layout()
        current.current.toggleDrawer(on)
        if (restore) sheet.querySelector<HTMLButtonElement>('#inspector')?.focus({ preventScroll: true })
      })
      void Promise.allSettled(side.getAnimations?.().map(a => a.finished) ?? []).then(() => {
        if (!signal.aborted) check()
      })
    }
    layout()
    let checkFrame = 0
    let shown = false
    let previewImages: HTMLImageElement[] | undefined
    let viewer: (() => void) | undefined
    const covers = new MutationObserver(check)
    const inView = new Set<HTMLElement>()
    const receipts = visibleReceipts()
    const bubbles = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement
        if (entry.isIntersecting && node.isConnected) inView.add(node)
        else inView.delete(node)
      }
      check()
    }, { root: log })
    function check() {
      cancelAnimationFrame(checkFrame)
      checkFrame = requestAnimationFrame(() => {
        const { thread, ink, blocked, parked } = current.current
        covers.disconnect()
        if (parked) return
        const visible = log.inert && !focused ? actions.focusedMessages() : undefined
        const ids = visible ? Array.from(visible, key => key.split(':')[0]) : []
        const target = actions.replyTarget()
        if (target) ids.push(target.turnId)
        if (shown && !log.inert && !(opened && overlay())) for (const node of inView) {
          if (node.dataset.turn) ids.push(node.dataset.turn)
          if (node.dataset.topic) ids.push(node.dataset.topic.split(':')[0])
        }
        // A selected older activity may be far outside the visible chat.
        // Reuse the history scanner's revocation checks without marking it read.
        if (opened && current.current.activityId) ids.push(current.current.activityId)
        if (opened && current.current.activity) for (const row of current.current.activity.turns) ids.push(row.id)
        thread.watchHistory(ids)
        if (focused) return
        const displayed = thread.displayed
        if (!shown || !displayed || displayed.received <= displayed.seen || blocked || viewer ||
          (opened && overlay()) || moving() || !document.hasFocus() ||
          document.visibilityState !== 'visible' || !sheet.isConnected) return
        const root = sheet.getRootNode()
        const pageModal = visibleModal(document)
        const shadowModal = root instanceof ShadowRoot && visibleModal(root)
        if (pageModal || shadowModal) {
          // Observe only while an actual cover blocks an unread message.
          // A document observer cannot see a shadow dialog's open/close.
          const options = { childList: true, subtree: true, attributes: true,
            attributeFilter: ['aria-hidden', 'aria-modal', 'hidden', 'inert', 'open'] }
          if (pageModal) covers.observe(document.body, options)
          if (shadowModal) covers.observe(root, options)
          return
        }
        const active = log.inert ? main.querySelector<HTMLElement>('.rx-focus:not([inert]) .rx-transcript') : log
        if (!active) return
        const keys = active === log ? visibleBubbleKeys(log, inView, startOfReading())
          : visibleBubbleKeys(active, active.querySelectorAll<HTMLElement>('.rx-stack > [data-msg]'))
        // Collect evidence while scrolling. Preserve the existing read boundary
        // at the end of the main conversation or the focused reply.
        const receipt = receipts(displayed, thread.unread, keys)
        if (receipt && (log.inert ? visible : flow.following())) ink.viewed(receipt)
      })
    }
    function photo(img: HTMLImageElement, button: HTMLElement) {
      if (viewer || !img.complete || !img.naturalWidth) return
      const source = img.closest('.event-paper')
      const images = Array.from((source ?? paper).querySelectorAll<HTMLImageElement>('.picture img'))
      previewImages = source ? images : undefined
      viewer = photoViewer({
        sheet, selected: img, trigger: button, images,
        onClose() { viewer = undefined; previewImages = undefined; check() },
        onSend: ({ text, file, reference }) => current.current.editImage(text, file, reference),
      })
    }
    let incoming: ReadonlySet<string> | undefined
    const actions = messageActions({
      paper, log, thread: main, input, openPhoto: photo, onViewport: check,
      live: () => incoming,
      name: () => current.current.ink.identity?.profile?.name || '小墨',
      onReaction: (target, emoji) => void current.current.thread.react(target, emoji),
    })
    let focused: ReturnType<typeof mountActivity> | undefined
    const events: Parameters<typeof transcript>[2] = {
      preview(id) {
        const slot = draft?.outbox.read().slots.get(id)
        const action = (slot?.sending ?? slot?.retry)?.command.action
        return action?.kind === 'chat' ? action.image?.data : undefined
      },
      watch(node) {
        bubbles.observe(node)
        return () => { bubbles.unobserve(node); inView.delete(node) }
      },
      end() { flow.end(); check() },
      repaint() { surface.current?.render() },
      async retryOne(id) {
        if (!sheet.isConnected || current.current.ink.owner !== owner || current.current.ink.identity?.epoch !== ink.identity?.epoch) return
        await current.current.thread.retryOne(id)
      },
      act(action) { if (!current.current.thread.send(action)) return false; actions.hide(); flow.end(true); return true },
      workFile(node, link) {
        return renderWorkFile(node, link, { owner, draft }, () => sheet.isConnected && current.current.ink.owner === owner &&
          current.current.ink.identity?.epoch === ink.identity?.epoch, events.navigate)
      },
      navigate(path, sessionId) {
        const live = current.current.ink
        if (!sheet.isConnected || live.owner !== owner || live.identity?.epoch !== ink.identity?.epoch) return false
        const handled = live.binding?.current?.follow?.(path, sessionId)
        if (handled === 'blocked') return false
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
        live.changeMini(false)
        if (handled !== 'selected') current.current.navigate(path)
        return true
      },
      photo,
    }
    const list = transcript(paper, actions, events)
    const visibility = new IntersectionObserver(entries => { shown = entries[0].isIntersecting; check() })
    visibility.observe(log)
    const resize = new ResizeObserver(() => { panel.layout(); position.place(); list.scroll(); check() })
    resize.observe(sheet)
    const intent = new AbortController()
    const { signal } = intent
    const arrivals = liveArrivals(signal, current.current.thread.snapshotAt)
    const obscured = new MutationObserver(() => { list.scroll(); check() })
    obscured.observe(log, { attributes: true, attributeFilter: ['inert'] })
    window.addEventListener('resize', layout, { signal })
    window.addEventListener('focus', check, { signal })
    document.addEventListener('visibilitychange', () => surface.current?.render(), { signal })
    let first = ''
    let loaded = false
    let lastArrival = draft?.outbox.read().arrival
    const outgoing = outgoingMotion(paper, log)
    const startOfReading = () => Math.max(log.getBoundingClientRect().top, sheet.querySelector('.identity')!.getBoundingClientRect().bottom)
    function rememberPosition() {
      if (!draft || !loaded) return
      anchors.delete(draft)
      if (flow.following()) return
      const top = startOfReading()
      let best: Anchor | undefined
      for (const item of inView) {
        const box = item.getBoundingClientRect()
        if (!item.dataset.msg || box.bottom < top || !item.isConnected) continue
        const offset = box.top - top
        if (!best || Math.abs(offset) < Math.abs(best.offset)) best = { line: item.dataset.msg, offset, at: Date.now() }
      }
      if (best) anchors.set(draft, best)
    }
    function restorePosition() {
      const mark = draft && anchors.get(draft)
      if (!mark) return
      anchors.delete(draft)
      if (Date.now() - mark.at >= historyRetention) return
      const node = list.line(mark.line)
      if (!node) return
      log.scrollTop += node.getBoundingClientRect().top - startOfReading() - mark.offset
      // A different window width changes line wrapping in nearby blocks.
      // Reconcile those measurements before the first visible frame.
      list.scroll()
      if (node.isConnected) log.scrollTop += node.getBoundingClientRect().top - startOfReading() - mark.offset
      flow.interrupt()
      previousTop = log.scrollTop
    }
    let previousTop = log.scrollTop
    let jumpFrame = 0
    let destination: InkSource | undefined
    let navigating = false
    let latest = false
    const stopJump = () => { destination = undefined; navigating = latest = false; cancelAnimationFrame(jumpFrame) }
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      log.addEventListener(type, stopJump, { passive: true, signal })
      log.addEventListener(type, outgoing.cancel, { passive: true, signal })
    }
    log.addEventListener('scrollend', () => { navigating = false }, { signal })
    log.addEventListener('scroll', () => {
      list.scroll()
      check()
      const top = log.scrollTop
      if (!current.current.parked && !destination && !navigating && !latest && top < previousTop && top <= 40 && !moving() && !flow.following()) void current.current.thread.older?.()
      previousTop = top
    }, { passive: true, signal })
    function locate() {
      if (!destination && !latest) return
      cancelAnimationFrame(jumpFrame)
      jumpFrame = requestAnimationFrame(() => {
        // The drawer keeps the previous reading distance during its slide.
        // Position the requested message after that anchor is released.
        if (moving()) { locate(); return }
        if (latest) { latest = false; flow.end(true); check(); return }
        if (!destination) return
        const { turnId, side } = destination
        const target = list.find(turnId, side)
        const { older, loadingOlder, olderFailed, turns } = current.current.thread
        if (!target && loadingOlder) return
        if (!target && older && !olderFailed && !turns.some(t => t.id === turnId)) { void older(); return }
        destination = undefined
        if (!target) {
          // The ordinary chat has no status row to scroll to. For an explicit
          // activity jump use the same readable session as its detail link.
          const { thread, parked } = current.current
          if (side !== 'ink' || parked || !thread.view || thread.reconnect) return
          const card = statusOnlyTask(turns.find(t => t.id === turnId)?.reply)
          const link = card && inkDestination({ kind: 'session', ...card.target })
          if (link) events.navigate(link.to, link.sessionId)
          return
        }
        flow.interrupt()
        navigating = true
        const far = Math.abs(target.getBoundingClientRect().top - log.getBoundingClientRect().top) > log.clientHeight * 4
        target.scrollIntoView({ block: 'center', behavior: reduced() || far ? 'instant' : 'smooth' })
        target.focus({ preventScroll: true })
        if (!reduced()) target.animate([{ outline: '2px solid transparent' }, { outline: '2px solid #91b2db' },
          { outline: '2px solid transparent' }], { duration: 1400 })
      })
    }
    surface.current = {
      open, target: actions.replyTarget,
      render() {
        const { activity, thread } = current.current
        incoming = arrivals(thread.snapshotAt, thread.view?.turns ?? [],
          !!thread.view && !current.current.parked && !thread.reconnect, thread.refreshing)
        const playback = { head: thread.view?.turns ?? [], live: !!incoming, scope: draft, full, hidden: document.hidden,
          paused: current.current.parked || thread.reconnect || !navigator.onLine }
        if (reduced() || !shown || current.current.blocked || viewer || opened && overlay()) incoming = undefined
        if (focused?.id !== activity?.id) {
          focused?.dispose()
          focused = undefined
          if (activity) {
            stopJump()
            flow.interrupt()
            focused = mountActivity(log, actions, events, activity.id)
          }
        }
        if (activity) focused?.render(activity, thread)
        if (previewImages?.some(img => !img.isConnected)) viewer?.()
        const { work, workTitle, considering, reconnect, turns, ephemeral, profileChoice, composing, opening } = current.current.thread
        const before = first && turns[0]?.id !== first ? paper.querySelector<HTMLElement>('[data-turn]') : null
        const offset = before?.getBoundingClientRect().top
        const arrival = draft?.outbox.read().arrival
        const sentId = arrival !== lastArrival ? arrival?.id : undefined
        lastArrival = arrival
        if (sentId && log.inert && !reduced()) actions.arrive(sentId)
        const captured = outgoing.take(arrival)
        const animate = !current.current.parked && loaded && !before && !log.inert && !reduced() && !document.hidden && (sentId || incoming)
          ? captured ?? (flow.following() ? prepareArrival(paper, log, sentId, incoming) : undefined) : undefined
        const { older, loadingOlder } = current.current.thread
        const paged = !!older || loadingOlder
        const openingPage = !current.current.thread.view && !turns.length && !reconnect
        log.classList.toggle('has-older', paged || openingPage)
        log.setAttribute('aria-busy', String(loadingOlder || openingPage))
        const waiting = list.render(turns, ephemeral, profileChoice, composing, paged, considering, playback)
        first = turns[0]?.id || ''
        if (before?.isConnected && offset !== undefined) log.scrollTop += before.getBoundingClientRect().top - offset
        const thinking = considering || !opening && waiting
        flow.work(work === 'thinking' && !waiting ? '' : work || (thinking ? 'thinking' : ''), workTitle)
        flow.reconnect(reconnect)
        flow.end()
        if (!loaded && current.current.thread.view) restorePosition()
        loaded = !!current.current.thread.view
        animate?.()
        check()
        locate()
      },
      escapeOverlay() {
        if (viewer) { viewer(); return true }
        return actions.escape()
      },
      escape() {
        if (this.escapeOverlay()) return true
        if (opened) { open(false); return true }
        return false
      },
      latest(force = true) {
        outgoing.cancel()
        if (!force && !flow.following()) return
        if (!force && loaded && !log.inert && !reduced()) {
          const arrival = draft?.outbox.read().arrival
          if (arrival && arrival !== lastArrival) outgoing.capture(arrival)
        }
        stopJump()
        if (moving()) { latest = true; locate() }
        else { flow.end(true); check() }
      },
      jump(id, side = 'user') {
        outgoing.cancel()
        stopJump()
        actions.hide()
        if (overlay()) open(false)
        destination = { turnId: id, side }
        locate()
      },
    }
    // Re-evaluate relative dates when a long-open chat crosses local midnight.
    let midnight: number
    function scheduleDay() {
      window.clearTimeout(midnight)
      const day = new Date()
      day.setHours(24, 0, 0, 0)
      midnight = window.setTimeout(() => { surface.current?.render(); scheduleDay() }, Math.max(1, day.getTime() - Date.now()))
    }
    scheduleDay()
    return () => {
      window.clearTimeout(midnight)
      rememberPosition()
      viewer?.()
      surface.current = null
      intent.abort()
      covers.disconnect()
      obscured.disconnect()
      resize.disconnect()
      visibility.disconnect()
      bubbles.disconnect()
      inView.clear()
      cancelAnimationFrame(jumpFrame)
      cancelAnimationFrame(checkFrame)
      focused?.dispose()
      list.dispose()
      actions.dispose()
      panel.cancel()
      position.dispose()
      flow.dispose()
    }
  }, [owner, full, draft, client, ink.identity?.epoch])
  useLayoutEffect(() => { surface.current?.render() })
  return { sheetRef, surface }
}
