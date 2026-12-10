import { useEffect, useRef, useState } from 'react'
import { isMobileClientPlatform } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { useShellStore } from '@/store/useShellStore'

type Playback = 'poster' | 'image' | 'video'

type MobileFrames = readonly [string, string]

function MobileInkMotion({ frames, onError }: { frames: MobileFrames; onError: () => void }) {
  const [loaded, setLoaded] = useState(0)
  return <div className="welcome-ink-stills" data-playing={loaded === frames.length || undefined}>
    {frames.map(frame => <img key={frame} className="welcome-ink-film" src={frame} alt="" decoding="async"
      onLoad={() => setLoaded(count => count + 1)} onError={onError} />)}
  </div>
}

export default function WelcomeInkFilm({ src, poster, mobileFrames }: { src: string; poster: string; mobileFrames: MobileFrames }) {
  const layer = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const reduced = useShellStore(state => state.studioAppearance.reducedMotion)
  const [playback, setPlayback] = useState<Playback>('poster')
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (typeof window.matchMedia !== 'function' || typeof IntersectionObserver === 'undefined') return
    const motion = window.matchMedia('(prefers-reduced-motion: no-preference)')
    const pointer = window.matchMedia('(hover: hover) and (pointer: fine)')
    const mobile = isMobileClientPlatform() || isNativeApp()
    // Touch/mobile browsers use static source frames animated with composited transforms and opacity.
    const sync = () => setPlayback(!motion.matches ? 'poster'
      : mobile || !pointer.matches ? 'image'
      : 'playsInline' in HTMLVideoElement.prototype ? 'video' : 'poster')
    const queries = [motion, pointer]
    for (const query of queries) {
      if (typeof query.addEventListener === 'function') query.addEventListener('change', sync)
      else query.addListener(sync)
    }
    sync()
    return () => {
      for (const query of queries) {
        if (typeof query.removeEventListener === 'function') query.removeEventListener('change', sync)
        else query.removeListener(sync)
      }
    }
  }, [])

  const enabled = !reduced && !failed && playback !== 'poster'
  useEffect(() => {
    if (!enabled || !layer.current) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false))
    observer.observe(layer.current)
    return () => observer.disconnect()
  }, [enabled])

  useEffect(() => {
    const player = video.current
    if (!enabled || !visible || !player) return
    player.defaultMuted = true
    let active = true
    void player.play().catch(() => { if (active) setFailed(true) })
    return () => {
      active = false
      player.pause()
    }
  }, [enabled, visible, playback, src])

  if (!enabled) return null
  return <div ref={layer} className="welcome-ink-layer" aria-hidden="true">
    {playback === 'video'
      ? <video ref={video} className="welcome-ink-film" src={src} poster={poster}
          muted loop playsInline disablePictureInPicture disableRemotePlayback preload="none" onError={() => setFailed(true)} />
      : visible && <MobileInkMotion frames={mobileFrames} onError={() => setFailed(true)} />}
  </div>
}
