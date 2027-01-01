import { lazyPage } from '@/app/lazy-page'
import { isStudioPocketViewport, subscribeStudioViewport } from '@/lib/handheld'
import { isNativeApp } from '@/lib/native-app'
import { Suspense, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { EyeOff, Settings, Sparkles } from 'lucide-react'
import { useInk } from './ink-context'
import { InkShadow } from './InkShadow'
import { maxPetSize, portraitJourney } from './motion/portrait-journey'
import { trip } from './motion/trip.js'
import { touchPet } from './motion/touch.js'
import { behavior } from './motion/behavior.js'
import { observePetControl, observeStudioPet, studioHeaderMotion, studioPetControl, studioPetSlot } from './motion/studio-pet'
import { measureSitePet, observeSitePet } from './motion/site-pet'
import './motion/studio-pet.css'
import workspace from './motion/workspace.css?inline'
import poses from './motion/player.css?inline'

const Chat = lazyPage(() => import('./InkChat'))
function Companion() {
  const state = useInk()!
  const { profile } = state.identity!
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const studio = /^\/studio(?:\/|$)/.test(pathname)
  const latest = useRef(state)
  latest.current = state
  const ref = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ left: number; top: number }>()
  const moving = useRef(false)
  const perform = useRef<() => void>()
  const reposition = useRef<() => void>()
  const [x, y] = state.pet.point ?? []
  const { portrait } = state

  useLayoutEffect(() => {
    const host = ref.current!
    const journey = portraitJourney(portrait)
    let site: ReturnType<typeof measureSitePet>
    const size = () => site?.size ?? Math.round(Math.min(maxPetSize, innerWidth * .38, innerHeight * .34))
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    const handheld = isStudioPocketViewport
    const frame = host.parentElement!
    const docked = () => studio && handheld()
    let slot: ReturnType<typeof studioPetSlot>
    let dockX: number | undefined
    let point = latest.current.pet.point
    function position() {
      host.hidden = docked() && !slot
      if (docked()) {
        if (!slot) return
        const x = dockX ?? (slot.left + slot.right) / 2
        host.style.setProperty('--size', slot.size + 'px')
        host.style.left = Math.max(slot.left, Math.min(slot.right, x)) + 'px'
        host.style.top = slot.top + 'px'
        return
      }
      if (site) {
        const { left, top } = site.position(point)
        host.style.setProperty('--size', site.size + 'px')
        host.style.left = left + 'px'
        host.style.top = top + 'px'
        return
      }
      const n = size(), compact = innerWidth < 650
      const active = location.pathname.startsWith('/studio')
      const left = point ? point[0] * innerWidth - n/2 : innerWidth - n - (compact ? 9 : active ? 64 : 22)
      const top = point ? point[1] * innerHeight - n/2 : innerHeight - n - (active ? compact ? 168 : 145 : compact ? 102 : 32)
      host.style.setProperty('--size', n + 'px')
      host.style.left = Math.max(0, Math.min(innerWidth - n, left)) + 'px'
      host.style.top = Math.max(0, Math.min(innerHeight - n, top)) + 'px'
    }
    function commit() {
      if (docked()) return
      const rect = host.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      point = [(rect.x + rect.width / 2) / innerWidth, (rect.y + rect.height / 2) / innerHeight]
      position()
      latest.current.setPet({ point })
    }
    const blocked = () => moving.current || host.hidden || !!menuRef.current ||
      !!document.querySelector('dialog[open], [aria-modal="true"]:not([inert] *)')
    // Window, visual viewport, insets and header observers can all fire for
    // a single keyboard/rotation frame. Read the final rectangles only once.
    let pending: number | undefined
    function scheduleMeasure() {
      if (pending !== undefined) return
      pending = requestAnimationFrame(() => {
        pending = undefined
        resize()
      })
    }
    const header = studioHeaderMotion(scheduleMeasure)
    // Both panes may stay mounted through a tab switch. The viewport can
    // stay still while the book title or the active set of actions changes.
    const tab = studio ? new MutationObserver(scheduleMeasure) : undefined
    const bounds = studio && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : undefined
    let watched: Element | null = null
    function watchHeader(actions: Element | null) {
      if (actions === watched) return
      tab?.disconnect()
      bounds?.disconnect()
      watched = actions
      const page = actions?.closest('[data-mobile-page]')
      if (page) tab?.observe(page, { attributes: true, attributeFilter: ['data-mobile-page'] })
      const workspace = page?.closest('[data-studio-rail], .studio-workspace')
      if (workspace) tab?.observe(workspace, { attributes: true, attributeFilter: ['data-studio-rail'] })
      if (actions && bounds) observePetControl(bounds, actions)
    }
    function measure() {
      slot = undefined
      site = studio ? undefined : measureSitePet()
      if (docked() && frame.offsetWidth) {
        const menu = document.querySelector('.studio-workspace > .ink-navigation-trigger')
        const page = document.querySelector('[data-mobile-page=assistant], [data-mobile-page=editor]')
        const rail = !!menu?.closest('[data-studio-rail]')
        const actions = page && studioPetControl(page, rail)
        watchHeader(actions)
        const movingHeader = header.moving(actions)
        if (menu && actions && !movingHeader) slot = studioPetSlot(menu.getBoundingClientRect(), actions.getBoundingClientRect(),
          window.visualViewport?.height ?? innerHeight, rail && !!page?.matches('[data-mobile-page=assistant]'))
      } else { header.clear(); watchHeader(null) }
      position()
    }
    measure()
    const travel = trip(host, journey.paint, () => ({
      x: host.offsetLeft, distance: size() * .95,
      ...(site?.limits(host.offsetTop) ?? { min: 0, max: innerWidth - size() }),
    }),
      commit, () => moving.current)
    const depart = journey.visit({ page: 'pet', target: host, step: travel.step })
    const art = journey.actor
    if (art.action === 'think' || art.action === 'write') art.base('idle')
    const mind = behavior(art, {
      quiet: () => latest.current.pet.quiet || reduce.matches, blocked, chat: () => false,
      canWalk: () => innerWidth > 910 && !document.activeElement?.matches('textarea,[contenteditable="true"]'),
    })
    const pin = () => { if (art.action === 'walk') travel.pin() }
    const release = touchPet(host, art, {
      chat: () => latest.current.changeMini(true), busy: gesture => { moving.current = !!gesture },
      start: pin,
      move({ rect }, dx, dy) {
        if (docked()) dockX = rect.left + dx
        else point = [(rect.x + dx + rect.width/2)/innerWidth, (rect.y + dy + rect.height/2)/innerHeight]
        position()
      },
      finish() { commit(); travel.resume() },
    })
    perform.current = () => { pin(); art.perform() }
    function resize() { measure(); travel.resize(); setMenu(undefined) }
    let unwatch: (() => void) | undefined
    let wasDocked: boolean | undefined
    function watchPhone() {
      const next = docked()
      if (next === wasDocked) return
      wasDocked = next
      unwatch?.()
      unwatch = next ? observeStudioPet(frame, scheduleMeasure) : undefined
    }
    watchPhone()
    const releaseViewport = studio ? subscribeStudioViewport(watchPhone) : undefined
    reposition.current = () => {
      if (moving.current) return
      point = latest.current.pet.point
      resize()
    }
    const onResize = studio ? scheduleMeasure : resize
    window.addEventListener('resize', onResize)
    return () => {
      if (pending !== undefined) cancelAnimationFrame(pending)
      header.clear()
      watchHeader(null)
      releaseViewport?.()
      unwatch?.()
      window.removeEventListener('resize', onResize)
      depart()
      release()
      mind.dispose()
    }
  }, [portrait, studio])
  useLayoutEffect(() => { reposition.current?.() }, [x, y, state.novelId])
  useLayoutEffect(() => {
    if (studio) return
    const resize = () => reposition.current?.()
    resize()
    return observeSitePet(resize)
  }, [studio, pathname, search])
  useLayoutEffect(() => { portrait.current?.actor.calm(state.pet.quiet) }, [state.pet.quiet, portrait])
  useLayoutEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector('button')?.focus()
    function dismiss(e: PointerEvent) { if (menuRef.current && !e.composedPath().includes(menuRef.current)) setMenu(undefined) }
    const blur = () => setMenu(undefined)
    document.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('blur', blur)
    }
  }, [menu])
  return <div id="float" data-studio={studio || undefined}>
    <button id="buddy" type="button" ref={ref} data-native-android={isNativeApp() && /Android/i.test(navigator.userAgent) || undefined} aria-label={'与' + profile?.name + '聊天'} aria-expanded="false" aria-haspopup="dialog"
      onContextMenu={e => {
        e.preventDefault()
        if (moving.current) return
        const r = e.currentTarget.getBoundingClientRect()
        setMenu({ left: Math.max(6, Math.min(innerWidth - 174, e.clientX || r.left)), top: Math.max(6, Math.min(innerHeight - 142, e.clientY || r.top)) })
      }}/>
    {menu && <div id="short" ref={menuRef} role="menu" aria-label="伙伴快捷菜单" className="shortcut" style={menu}
      onKeyDown={e => {
        if (e.key === 'Escape') { setMenu(undefined); ref.current?.focus() }
        if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
        const items = [...e.currentTarget.querySelectorAll('button')]
        e.preventDefault()
        items[(items.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : 2)) % 3]?.focus()
      }}>
      <button role="menuitem" onClick={() => {
        setMenu(undefined)
        if (state.binding.current) state.binding.current.settings()
        else navigate('/studio?settings=companion')
      }}><Settings/>设置</button>
      <button role="menuitem" onClick={() => { setMenu(undefined); perform.current?.(); ref.current?.focus() }}><Sparkles/>做一个动作</button>
      <button role="menuitem" onClick={state.togglePet}><EyeOff/>隐藏智能伙伴</button>
    </div>}
  </div>
}

export default function InkDock({ showPet }: { showPet: boolean }) {
  const ink = useInk()!
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => { if (ink.mini) setShown(true) }, [ink.mini])
  const closed = useCallback(() => setShown(false), [])
  return <>
    {(ink.mini || shown) && <Suspense fallback={null}><Chat closing={ink.mini ? undefined : closed}/></Suspense>}
    {!ink.mini && showPet && ink.identity?.profile && <InkShadow id="ink-companion" css={workspace + poses}><Companion/></InkShadow>}
  </>
}
