import type { AgentToolDraft } from '../../../../shared/contracts/agent-events'
import { useEffect, useRef, useState } from 'react'

/** The viewer keeps its immediate completion flush; live chat may drain received text independently. */
export function useStreamingTextState(text: string, streaming: boolean, identity: string, animateInitial = false) {
  const { text: shown, pending } = useTextReveal(text, streaming, identity, animateInitial, 'default')
  return { text: shown, pending }
}

export function useWritingText(text: string, identity: string, restored = false) {
  return useTextReveal(text, !restored, identity, true, 'writing')
}

function useTextReveal(text: string, streaming: boolean, identity: string, animateInitial: boolean, pace: 'default' | 'writing') {
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden')
  const [visible, setVisible] = useState({ text: streaming && animateInitial && !hidden ? '' : text, identity })
  const current = useRef(visible)
  const pending = useRef({ text, identity })
  const wasStreaming = useRef(streaming)
  const timer = useRef<number | null>(null)
  useEffect(() => {
    const update = () => {
      if (timer.current !== null) cancelAnimationFrame(timer.current)
      timer.current = null
      current.current = pending.current
      setVisible(current.current)
      setHidden(document.visibilityState === 'hidden')
    }
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!media) return
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    pending.current = { text, identity }
    const started = streaming && !wasStreaming.current
    wasStreaming.current = streaming
    if ((started && (!animateInitial || !current.current.text)) || !streaming || reduced || hidden || current.current.identity !== identity || !text.startsWith(current.current.text)) {
      if (timer.current !== null) cancelAnimationFrame(timer.current)
      timer.current = null
      const continuing = current.current.identity === identity && current.current.text.length > 0 && text.startsWith(current.current.text)
      const restart = animateInitial && streaming && !hidden && !reduced && !continuing && (started || current.current.identity !== identity)
      current.current = { text: restart ? '' : text, identity }
      setVisible(current.current)
      if (!restart) return
    }
    let lastFrame = performance.now()
    let credit = 0
    const tick = (now: number) => {
      timer.current = null
      const target = pending.current
      const length = current.current.text.length
      // Use the original 32 ms foreground animation pacing. A genuinely
      // throttled tab still catches up instead of replaying stale prose.
      const elapsed = now - lastFrame
      const frameMs = Math.max(8, Math.min(pace === 'writing' && elapsed >= 500 ? 1000 : 32, elapsed))
      lastFrame = now
      const remaining = target.text.length - length
      if (remaining <= 0) return
      let count: number
      if (pace === 'writing') {
        // Carry fractional characters between frames instead of draining a small
        // network chunk immediately. Catch up when a whole document arrives.
        const rate = Math.min(Math.max(0.045, remaining / 140), Math.max(0.24, target.text.length / 1500))
        credit = Math.min(remaining, credit + rate * frameMs)
        count = Math.floor(credit)
        credit -= count
        if (!count) {
          timer.current = requestAnimationFrame(tick)
          return
        }
      } else {
        const step = animateInitial ? Math.min(remaining / 180, Math.max(0.25, target.text.length / 1000)) : remaining / 180
        count = Math.max(1, Math.ceil(step * frameMs))
      }
      let end = Math.min(target.text.length, length + count)
      // Do not split an astral Unicode character between animation frames.
      if (end < target.text.length && /[\uD800-\uDBFF]/.test(target.text[end - 1])) end++
      current.current = { text: target.text.slice(0, end), identity: target.identity }
      setVisible(current.current)
      if (end < target.text.length) timer.current = requestAnimationFrame(tick)
    }
    if (timer.current === null && current.current.text !== text) timer.current = requestAnimationFrame(tick)
  }, [text, identity, streaming, reduced, hidden, animateInitial, pace])
  useEffect(() => () => { if (timer.current !== null) cancelAnimationFrame(timer.current); timer.current = null }, [])
  const shown = !streaming || reduced || hidden ? text : visible.identity !== identity
    ? animateInitial ? '' : text : !text.startsWith(visible.text) ? text : visible.text
  return { text: shown, pending: shown !== text, motion: streaming && !reduced && !hidden }
}

export function useStreamingText(text: string, streaming: boolean, identity: string) {
  return useStreamingTextState(text, streaming, identity).text
}

/** Resolve complete provisional text. A range delta is only a replacement fragment. */
export function resolveStreamingChapterText(chapter: { id: string; content: string }, draft: AgentToolDraft | null): string | undefined {
  if (draft?.kind !== 'chapter' || draft.targetId !== chapter.id || !draft.content) return undefined
  if (draft.toolName === 'chapter_edit_range' || (draft.toolName === 'chapter_write' && chapter.content.trim())) return undefined
  if (draft.toolName === 'chapter_append' && chapter.content.trim()) return chapter.content.trimEnd() + '\n\n' + draft.content
  return draft.content
}
