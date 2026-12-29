import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import type { ModelReasoningEffort } from '../../../../../shared/contracts/index.js'
import { ReasoningMaxBurst, ReasoningMaxFill, ReasoningMaxParticles } from './ReasoningMaxEffects'
import { growSpring, positionSpring, shrinkSpring, useSliderSpring } from './reasoning-slider-spring'
import './reasoning-slider.css'

const labels: Record<ModelReasoningEffort, string> = { none: '关闭', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }
const pocketSpring={stiffness:735,damping:45,restDelta:.0004,restSpeed:.004}
const positionBounds = [0, 1] as const
const motionPreference = '(prefers-reduced-motion: reduce)'
function reducedMotionSnapshot() {
  return window.matchMedia?.(motionPreference).matches ?? false
}
function subscribeMotionPreference(listener: () => void) {
  const media = window.matchMedia?.(motionPreference)
  media?.addEventListener('change', listener)
  return () => media?.removeEventListener('change', listener)
}

/** Shared interaction and effects. Touch changes only the hit area and scroll gesture. */
export function ReasoningSlider({ efforts, value, modelLabel, defaultValue, onChange, onPreview, touch = false }: {
  efforts: ModelReasoningEffort[]; value: ModelReasoningEffort; modelLabel: string
  onPreview?: (v:ModelReasoningEffort)=>void; defaultValue?: ModelReasoningEffort; touch?: boolean; onChange: (value: ModelReasoningEffort) => void
}) {
  const thumbInset = onPreview ? 27 : 13
  const index = Math.max(0, efforts.indexOf(value))
  const last = Math.max(0, efforts.length - 1)
  const position = last ? index / last : 0.5
  const [dragPosition, setDragPosition] = useState<number | null>(null)
  const livePosition = useRef<number | null>(null)
  const [thumbHovered, setThumbHovered] = useState(false)
  const drag = useRef<{ id: number; start: number; length: number; offset: number; onThumb: boolean } | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLSpanElement>(null)
  const reducedMotion = useSyncExternalStore(subscribeMotionPreference, reducedMotionSnapshot, () => false)
  const visiblePosition = dragPosition === null ? position : livePosition.current ?? dragPosition
  const visibleIndex = Math.round(visiblePosition * last)
  const visibleValue = efforts[visibleIndex] ?? value
  useEffect(()=>{onPreview?.(visibleValue)},[visibleValue,onPreview])
  const isMaximum = last > 0 && visibleIndex === last
  const [retainingMaximum, setRetainingMaximum] = useState(isMaximum)
  const seenLowerEffort = useRef(!isMaximum)
  useEffect(() => {
    if (isMaximum) {
      setRetainingMaximum(true)
      return
    }
    seenLowerEffort.current = true
    const timer = window.setTimeout(() => setRetainingMaximum(false), reducedMotion ? 0 : 300)
    return () => window.clearTimeout(timer)
  }, [isMaximum, reducedMotion])
  const expandThumb = last > 0 && (thumbHovered || dragPosition !== null) && !reducedMotion
  const snapPosition = useSliderSpring(trackRef, '--reasoning-position', visiblePosition, onPreview?pocketSpring:positionSpring, reducedMotion || Boolean(drag.current?.onThumb), positionBounds)
  useSliderSpring(trackRef, '--reasoning-thumb-scale', expandThumb ? 32 / 28 : 1, expandThumb ? growSpring : shrinkSpring, reducedMotion)

  function positionAt(event: PointerEvent<HTMLInputElement>) {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return null
    const next = Math.max(0, Math.min(1, (event.clientX - active.start - active.offset) / active.length))
    return active.onThumb || onPreview ? next : Math.round(next * last) / last
  }

  function showDrag(next: number | null) {
    if (next === null) return
    if (!onPreview) { setDragPosition(next); return }
    // The phone dial follows the finger continuously. Only a different
    // selected level needs to render labels/ticks/particles; the precise
    // continuous position goes straight to the existing spring surface.
    livePosition.current = next
    snapPosition(next)
    setDragPosition(previous => previous === null || Math.round(previous * last) !== Math.round(next * last) ? next : previous)
  }
  function startDrag(event: PointerEvent<HTMLInputElement>) {
    if (event.button !== 0 || drag.current || last === 0) return
    const node = event.currentTarget
    const bounds = node.getBoundingClientRect()
    const start = bounds.left + thumbInset
    const length = bounds.width - 2 * thumbInset
    if (length <= 0) return
    const thumb = thumbRef.current?.getBoundingClientRect()
    const offset = thumb ? event.clientX - (thumb.left + thumb.width / 2) : 0
    const onThumb = Boolean(thumb && Math.abs(offset) <= thumb.width / 2 + 3)
    drag.current = { id: event.pointerId, start, length, offset: onThumb ? offset : 0, onThumb:onThumb||Boolean(onPreview) }
    event.preventDefault()
    node.focus({ preventScroll: true })
    node.setPointerCapture(event.pointerId)
    showDrag(positionAt(event))
  }

  function endDrag(event: PointerEvent<HTMLInputElement>, commit: boolean) {
    const nextPosition = positionAt(event)
    if (nextPosition === null) return
    drag.current = null
    livePosition.current = null
    setDragPosition(null)
    if (commit) {
      const next = efforts[Math.round(nextPosition * last)]
      if (next && next !== value) onChange(next)
    }
    setThumbHovered(false)
  }

  return <div className="reasoning-control" data-touch={touch || undefined} data-maximum={isMaximum || undefined}>
    <div className="flex min-h-5 items-center justify-between gap-3 text-xs text-[var(--text-secondary)]">
      <span>推理强度</span><span className="reasoning-level ml-auto">{labels[visibleValue]}</span>
      {defaultValue && efforts.includes(defaultValue) ? <button type="button" aria-label="恢复默认推理强度" title="恢复默认推理强度" onClick={() => onChange(defaultValue)} disabled={value === defaultValue} className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] disabled:opacity-30"><RotateCcw className="h-4 w-4" /></button> : null}
    </div>
    <div className="reasoning-range" ref={trackRef} data-dragging={dragPosition !== null || undefined} style={{ '--reasoning-inset': `${thumbInset}px` } as CSSProperties}>
      <div className="reasoning-track" aria-hidden="true">
        <div className="reasoning-fill">
          {isMaximum || retainingMaximum ? <span className="reasoning-max-effects" data-active={isMaximum || undefined}>
            <ReasoningMaxFill reveal={seenLowerEffort.current && !reducedMotion} reducedMotion={reducedMotion} />
            {!reducedMotion && <ReasoningMaxParticles />}
          </span> : null}
        </div>
        {efforts.map((effort, i) => <span key={effort} className="reasoning-tick" data-passed={i <= visibleIndex || undefined}
          style={{ '--reasoning-stop': last ? i / last : 0.5 } as CSSProperties} />)}
      </div>
      <span className="reasoning-thumb" ref={thumbRef} aria-hidden="true">
        {isMaximum && seenLowerEffort.current && !reducedMotion ? <ReasoningMaxBurst /> : null}
      </span>
      <input type="range" min={0} max={last} step={1} value={index} disabled={last === 0} aria-label="调整当前模型推理强度" aria-valuetext={`${labels[visibleValue]} · ${modelLabel}`}
        onChange={event => { if (!drag.current) onChange(efforts[Number(event.target.value)] ?? value) }}
        onPointerDown={startDrag}
        onPointerMove={event => {
          const next = positionAt(event)
          if (next !== null) {
            showDrag(next)
          } else if (event.pointerType === 'mouse' && thumbRef.current) {
            const thumb = thumbRef.current.getBoundingClientRect()
            setThumbHovered(event.clientX >= thumb.left - 3 && event.clientX <= thumb.right + 3)
          }
        }}
        onPointerLeave={() => setThumbHovered(false)}
        onPointerUp={event => endDrag(event, true)}
        onPointerCancel={event => endDrag(event, false)}
        onLostPointerCapture={event => endDrag(event, false)} />
    </div>
  </div>
}
