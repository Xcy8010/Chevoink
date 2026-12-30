import { useEffect, useState } from 'react'
import sprite from './mobile/tool-icons.png'

// All eight tiles use the same sprite. Decode it once before revealing any crop.
export function useToolArtwork(mounted: boolean, visible: boolean) {
  const [state, setState] = useState<'pending' | 'ready' | 'fallback'>('pending')
  useEffect(() => {
    if (!mounted || state !== 'pending') return
    let active = true
    const image = new Image()
    const ready = () => { if (active) setState('ready') }
    const failed = () => { if (active) setState('fallback') }
    image.onerror = failed
    image.onload = () => {
      if (image.decode) void image.decode().then(ready, failed)
      else ready()
    }
    image.src = sprite
    return () => {
      active = false
      image.onerror = image.onload = null
    }
  }, [mounted, state])
  useEffect(() => {
    if (!mounted || !visible) return
    const retry = () => setState(current => current === 'fallback' ? 'pending' : current)
    retry()
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [mounted, visible])
  return state
}
