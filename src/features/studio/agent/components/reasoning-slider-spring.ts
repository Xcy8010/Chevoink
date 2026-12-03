import { useLayoutEffect, useRef, type RefObject } from 'react'

// Springs used by the authorized Codex Desktop power slider, with mass 1.
export const positionSpring = { stiffness: 300, damping: 27, restDelta: 0.0001, restSpeed: 0.001 }
export const growSpring = { stiffness: 420, damping: 38, restDelta: 0.005, restSpeed: 0.01 }
export const shrinkSpring = { stiffness: 220, damping: 26, restDelta: 0.005, restSpeed: 0.01 }

export function useSliderSpring(node: RefObject<HTMLDivElement | null>, property: string, target: number,
  spring: typeof positionSpring, immediate: boolean, bounds?: readonly [number, number]) {
  const motion = useRef({ value: target, speed: 0 })
  useLayoutEffect(() => {
    const element = node.current
    if (!element) return
    function write(value: number, speed: number) {
      motion.current = { value, speed }
      element!.style.setProperty(property, String(bounds ? Math.max(bounds[0], Math.min(bounds[1], value)) : value))
    }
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
    let frame = 0
    function update(now: number) {
      const elapsed = (now - start) / 1000
      const sine = Math.sin(frequency * elapsed)
      const cosine = Math.cos(frequency * elapsed)
      const envelope = Math.exp(-decay * elapsed)
      const wave = displacement * cosine + oscillation * sine
      const offset = envelope * wave
      const speed = envelope * (frequency * (oscillation * cosine - displacement * sine) - decay * wave)
      if (Math.abs(offset) <= spring.restDelta && Math.abs(speed) <= spring.restSpeed) {
        write(target, 0)
        return
      }
      write(target + offset, speed)
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [node, property, target, spring, immediate, bounds])
}
