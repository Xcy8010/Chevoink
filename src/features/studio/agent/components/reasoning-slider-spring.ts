import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

// Springs used by the authorized Codex Desktop power slider, with mass 1.
export const positionSpring = { stiffness: 300, damping: 27, restDelta: 0.0001, restSpeed: 0.001 }
export const growSpring = { stiffness: 420, damping: 38, restDelta: 0.005, restSpeed: 0.01 }
export const shrinkSpring = { stiffness: 220, damping: 26, restDelta: 0.005, restSpeed: 0.01 }

export function useSliderSpring(node: RefObject<HTMLDivElement | null>, property: string, target: number,
  spring: typeof positionSpring, immediate: boolean, bounds?: readonly [number, number]) {
  const motion = useRef({ value: target, speed: 0 })
  const frame = useRef<number>()
  const write = useCallback((value: number, speed: number) => {
    motion.current = { value, speed }
    node.current?.style.setProperty(property, String(bounds ? Math.max(bounds[0], Math.min(bounds[1], value)) : value))
  }, [node, property, bounds])
  const stop = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
  }, [])
  const snap = useCallback((value: number) => {
    stop()
    write(value, 0)
  }, [stop, write])
  useLayoutEffect(() => {
    if (!node.current) return
    const { value: from, speed: startSpeed } = motion.current
    if (immediate || (from === target && startSpeed === 0)) {
      write(target, 0)
      return
    }
    const decay = spring.damping / 2
    const frequency = Math.sqrt(spring.stiffness - decay ** 2)
    const displacement = from - target
    const oscillation = (startSpeed + decay * displacement) / frequency
    const start = performance.now()
    function update(now: number) {
      const elapsed = (now - start) / 1000
      const sine = Math.sin(frequency * elapsed)
      const cosine = Math.cos(frequency * elapsed)
      const envelope = Math.exp(-decay * elapsed)
      const wave = displacement * cosine + oscillation * sine
      const offset = envelope * wave
      const speed = envelope * (frequency * (oscillation * cosine - displacement * sine) - decay * wave)
      if (Math.abs(offset) <= spring.restDelta && Math.abs(speed) <= spring.restSpeed) {
        frame.current = undefined
        write(target, 0)
        return
      }
      write(target + offset, speed)
      frame.current = requestAnimationFrame(update)
    }
    frame.current = requestAnimationFrame(update)
    return stop
  }, [node, target, spring, immediate, stop, write])
  return snap
}
