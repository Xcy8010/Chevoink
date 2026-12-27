import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { EyeOff, Settings, Sparkles } from 'lucide-react'
import { useInk } from './ink-context'
import { InkShadow } from './InkShadow'
import { player, type Actor } from './motion/player.js'
import { trip } from './motion/trip.js'
import { touchPet } from './motion/touch.js'
import { behavior } from './motion/behavior.js'
import workspace from './motion/workspace.css?inline'
import poses from './motion/player.css?inline'

const Chat = lazy(() => import('./InkChat'))
function Companion() {
  const state = useInk()!
  const { profile } = state.identity!
  const navigate = useNavigate()
  const latest = useRef(state)
  latest.current = state
  const ref = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const actor = useRef<Actor | null>(null)
  const [menu, setMenu] = useState<{ left: number; top: number }>()
  const moving = useRef(false)
  const perform = useRef<() => void>()
  const reposition = useRef<() => void>()
  const [x, y] = state.pet.point ?? []
  const fish = profile?.look === 'fish'

  useLayoutEffect(() => {
    const host = ref.current!
    const paint = host.querySelector<HTMLElement>('.paint')!
    const size = () => Math.round(Math.min(154, innerWidth * .38, innerHeight * .34))
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let point = latest.current.pet.point
    function position() {
      const n = size(), compact = innerWidth < 650
      const active = location.pathname.startsWith('/studio')
      const left = point ? point[0] * innerWidth - n/2 : innerWidth - n - (compact ? 9 : active ? 64 : 22)
      const top = point ? point[1] * innerHeight - n/2 : innerHeight - n - (active ? compact ? 168 : 145 : compact ? 102 : 32)
      host.style.setProperty('--size', n + 'px')
      host.style.left = Math.max(0, Math.min(innerWidth - n, left)) + 'px'
      host.style.top = Math.max(0, Math.min(innerHeight - n, top)) + 'px'
    }
    function commit() {
      const rect = host.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      point = [(rect.x + rect.width / 2) / innerWidth, (rect.y + rect.height / 2) / innerHeight]
      position()
      latest.current.setPet({ point })
    }
    const blocked = () => moving.current || !!menuRef.current || !!document.querySelector('dialog[open], [aria-modal="true"]')
    const travel = trip(host, paint, () => ({ x: host.offsetLeft, min: 0, max: innerWidth - size(), distance: size() * .95 }),
      commit, () => moving.current)
    const art = actor.current = player(paint, undefined, travel.step, fish ? 3 : 0)
    const mind = behavior(art, {
      quiet: () => latest.current.pet.quiet || reduce.matches, blocked, chat: () => false,
      canWalk: () => innerWidth > 910 && !document.activeElement?.matches('textarea,[contenteditable="true"]'),
    })
    const pin = () => { if (art.action === 'walk') travel.pin() }
    const release = touchPet(host, art, {
      chat: () => latest.current.changeMini(true), busy: gesture => { moving.current = !!gesture },
      start: pin,
      move({ rect }, dx, dy) {
        point = [(rect.x + dx + rect.width/2)/innerWidth, (rect.y + dy + rect.height/2)/innerHeight]
        position()
      },
      finish() { commit(); travel.resume() },
    })
    perform.current = () => { pin(); art.perform() }
    function resize() { position(); travel.resize(); setMenu(undefined) }
    reposition.current = () => {
      if (moving.current) return
      point = latest.current.pet.point
      resize()
    }
    const update = () => art.pause(document.hidden || reduce.matches)
    position()
    update()
    document.addEventListener('visibilitychange', update)
    reduce.addEventListener('change', update)
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      reduce.removeEventListener('change', update)
      document.removeEventListener('visibilitychange', update)
      release()
      mind.dispose()
      art.dispose()
      actor.current = null
    }
  }, [fish])
  useLayoutEffect(() => { reposition.current?.() }, [x, y, state.novelId])
  useLayoutEffect(() => { actor.current?.calm(state.pet.quiet) }, [state.pet.quiet, fish])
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
  return <div id="float">
    <button id="buddy" type="button" ref={ref} aria-label={'与' + profile?.name + '聊天'} aria-expanded="false" aria-haspopup="dialog"
      onContextMenu={e => {
        e.preventDefault()
        if (moving.current) return
        const r = e.currentTarget.getBoundingClientRect()
        setMenu({ left: Math.max(6, Math.min(innerWidth - 174, e.clientX || r.left)), top: Math.max(6, Math.min(innerHeight - 142, e.clientY || r.top)) })
      }}><span className="paint"/></button>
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
  if (ink.mini) return <Suspense fallback={null}><Chat/></Suspense>
  if (!showPet || !ink.identity?.profile) return null
  return <InkShadow id="ink-companion" css={workspace + poses}><Companion/></InkShadow>
}
