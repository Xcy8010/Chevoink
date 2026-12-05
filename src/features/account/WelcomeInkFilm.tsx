import { useEffect, useRef, useState } from 'react'
import { isMobileClientPlatform } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { useShellStore } from '@/store/useShellStore'

export default function WelcomeInkFilm({ src, poster }: { src: string; poster: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const reduced = useShellStore(state => state.studioAppearance.reducedMotion)
  const [desktopPlayback, setDesktopPlayback] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    // The section already paints its poster. Omitting the video on phones
    // also prevents browser shells from picking up its URL as playable media.
    if (isMobileClientPlatform() || isNativeApp() || typeof window.matchMedia !== 'function'
      || typeof IntersectionObserver === 'undefined' || !('playsInline' in HTMLVideoElement.prototype)) return
    const media = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)')
    const sync = () => setDesktopPlayback(media.matches)
    sync()
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync)
      return () => media.removeEventListener('change', sync)
    }
    media.addListener(sync)
    return () => media.removeListener(sync)
  }, [])

  const showFilm = desktopPlayback && !reduced && !failed
  useEffect(() => {
    const player = video.current
    if (!showFilm || !player) return
    player.defaultMuted = true
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void player.play().catch(() => { /* The poster remains visible. */ })
      else player.pause()
    })
    observer.observe(player)
    return () => {
      observer.disconnect()
      player.pause()
    }
  }, [showFilm, src])

  if (!showFilm) return null
  return <video ref={video} className="welcome-ink-film" src={src} poster={poster}
    muted loop playsInline disablePictureInPicture disableRemotePlayback preload="none"
    onError={() => setFailed(true)} aria-hidden="true" />
}
