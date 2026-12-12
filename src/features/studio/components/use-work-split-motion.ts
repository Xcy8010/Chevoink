import { useLayoutEffect, useRef, useState } from 'react'

export type WorkPaneSizes = { rail: number; chat: number; viewer: number; inspector: number; dock: number }
export const WORK_FOLD_DURATION = 220

/** Ease the task card in gently. Keep the original fast start for pane folds. */
function foldProgress(progress: number, dockOnly: boolean) {
  const x1 = dockOnly ? .32 : .22
  const x2 = dockOnly ? .18 : .36
  let low = 0
  let high = 1
  for (let step = 0; step < 12; step++) {
    const t = (low + high) / 2
    const x = 3 * (1 - t) * t * (x1 * (1 - t) + x2 * t) + t ** 3
    if (x < progress) low = t
    else high = t
  }
  const t = (low + high) / 2
  return dockOnly ? t * t * (3 - 2 * t) : 1 - (1 - t) ** 3
}

/** A fold has one fixed deadline. Pointer updates retarget it without restarting it. */
export function useWorkSplitMotion(target: WorkPaneSizes, phase: string): WorkPaneSizes {
  const targetRef = useRef(target)
  targetRef.current = target
  const displayed = useRef(target)
  const previousPhase = useRef(phase)
  const frame = useRef(0)
  const [animated, setAnimated] = useState<WorkPaneSizes | null>(null)
  const result = animated ?? target
  useLayoutEffect(() => {
    if (previousPhase.current === phase) return
    previousPhase.current = phase
    cancelAnimationFrame(frame.current)
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setAnimated(null); return }
    const origin = displayed.current
    const end = targetRef.current
    const dockOnly = origin.dock !== end.dock && origin.chat === end.chat && origin.rail === end.rail
      && origin.viewer === end.viewer && origin.inspector === end.inspector
    const started = performance.now()
    setAnimated(origin)
    const tick = () => {
      const progress = Math.min(1, (performance.now() - started) / WORK_FOLD_DURATION)
      const eased = foldProgress(progress, dockOnly)
      const next = { ...targetRef.current }
      for (const key of Object.keys(next) as (keyof WorkPaneSizes)[]) next[key] = origin[key] + (next[key] - origin[key]) * eased
      if (progress === 1) { frame.current = 0; setAnimated(null); return }
      setAnimated(next)
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame.current)
  }, [phase])
  useLayoutEffect(() => { displayed.current = result }, [result])
  return result
}
