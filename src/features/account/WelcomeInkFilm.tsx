import { useEffect, useRef } from 'react'
import { useShellStore } from '@/store/useShellStore'

export default function WelcomeInkFilm({ src, poster }: { src: string; poster: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const reduced = useShellStore(state => state.studioAppearance.reducedMotion)
  useEffect(() => {
    const player = video.current
    if (!player || !('IntersectionObserver' in window)) return
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    let visible = false
    const syncPlayback = () => {
      if (!visible || reduced || preference.matches) player.pause()
      else void player.play().catch(() => { /* The poster stays visible if autoplay is unavailable. */ })
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; syncPlayback() })
    observer.observe(player)
    preference.addEventListener('change', syncPlayback)
    return () => {
      observer.disconnect()
      preference.removeEventListener('change', syncPlayback)
      player.pause()
    }
  }, [reduced])
  return <video ref={video} className="welcome-ink-film" src={src} poster={poster}
    muted loop playsInline preload="none" aria-hidden="true" />
}
