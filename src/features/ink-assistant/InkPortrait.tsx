import { useLayoutEffect, useRef } from 'react'
import { player, portraitStill, type Actor } from './motion/player.js'
import { touchPet } from './motion/touch.js'
import css from './motion/player.css?inline'

export function InkPortrait({ fish, quiet, size, onPress, working, preview, still }: {
  fish: boolean; quiet?: boolean; size?: number; onPress?: () => void; working?: boolean; preview?: boolean; still?: boolean
}) {
  const target = useRef<HTMLSpanElement>(null)
  const art = useRef<Actor | null>(null)
  const latest = useRef(onPress)
  latest.current = onPress
  const interactive = !!onPress
  useLayoutEffect(() => {
    if(still)return
    const node = target.current!
    const paint = node.querySelector<HTMLElement>('.paint')!
    const actor = player(paint, undefined, undefined, fish ? 3 : 0, preview)
    art.current = actor
    const onPress = () => latest.current?.()
    const release = interactive ? touchPet(node, actor, { chat: onPress }) : undefined
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let offScreen = false
    const update = () => actor.pause(document.hidden || offScreen || reduce.matches)
    const visibility = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      offScreen = !entries[0].isIntersecting
      update()
    }) : null
    visibility?.observe(node)
    document.addEventListener('visibilitychange', update)
    reduce.addEventListener('change', update)
    update()
    return () => {
      release?.()
      visibility?.disconnect()
      document.removeEventListener('visibilitychange', update)
      reduce.removeEventListener('change', update)
      actor.dispose()
      art.current = null
    }
  }, [fish, interactive, preview, still])
  useLayoutEffect(() => {
    art.current?.calm(!!quiet)
    art.current?.base(working ? 'think' : 'idle')
  }, [quiet, working, fish, interactive, preview, still])
  return <span ref={target} className="ink-portrait" aria-hidden="true" style={{ position: 'relative', display: 'block',
    width: size ?? '100%', height: size ?? '100%', flex: 'none', touchAction: interactive ? 'none' : undefined }}>
    <style>{css.replace(/\.paint/g, '.ink-portrait .paint')}</style><span className="paint" style={still ? portraitStill(fish ? 3 : 0) : undefined}/>
  </span>
}
