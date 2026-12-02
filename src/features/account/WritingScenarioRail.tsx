import WebPageLink from './WebPageLink'
import { useEffect, useRef } from 'react'
import { useShellStore } from '@/store/useShellStore'

const examples = [
  ['起草开场', '写一场久别重逢。从一句对白写起，再用一个动作交代两个人的关系。', '/account/docs?doc=quick-start#doc-first-chapter'],
  ['整理线索', '翻回前几章，把尚未回应的伏笔列出来，挑一条放进下一章。', '/account/docs?doc=memory'],
  ['核对时间线', '对照章节摘要，检查角色第二次到访时已经知道什么，又有哪些事还没发生。', '/account/docs?doc=novel-structure'],
  ['修一段对话', '保留原来的情节。让一句话停在半途，用另一个人的反应写出分歧。', '/account/docs?doc=approval'],
  ['准备发布', '校对一章正文，确认卷章顺序、可见范围和发布时间。', '/account/docs?doc=novel-structure#doc-chapter-states'],
] as const

export default function WritingScenarioRail() {
  const rail = useRef<HTMLDivElement>(null)
  const group = useRef<HTMLDivElement>(null)
  const reduced = useShellStore(s => s.studioAppearance.reducedMotion)

  useEffect(() => {
    if (!rail.current || !group.current || reduced) return
    const row = rail.current
    const cards = group.current
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let period = cards.getBoundingClientRect().width
    let position = 0
    let visible = false
    let hovering = false
    let touching = false
    let resumeAt = 0
    let frame = 0
    let previous = 0

    function advance(now: number) {
      const elapsed = Math.min(now - previous, 64)
      previous = now
      if (now >= resumeAt && period > 0) {
        position = (position + elapsed * 0.044) % period
        row.scrollLeft = position
      } else {
        position = row.scrollLeft
      }
      frame = requestAnimationFrame(advance)
    }

    function sync() {
      cancelAnimationFrame(frame)
      position = row.scrollLeft
      previous = performance.now()
      if (visible && !document.hidden && !hovering && !touching && !motion.matches && !row.matches(':focus-within')) {
        frame = requestAnimationFrame(advance)
      }
    }

    const enter = (e: PointerEvent) => { if (e.pointerType === 'mouse') { hovering = true; sync() } }
    const leave = () => { hovering = false; sync() }
    const touch = () => { touching = true; sync() }
    const release = () => { touching = false; resumeAt = performance.now() + 1000; sync() }
    const focusOut = () => queueMicrotask(() => { if (row.isConnected) sync() })
    const resize = new ResizeObserver(() => { period = cards.getBoundingClientRect().width; sync() })
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync() })
    resize.observe(cards)
    if (!motion.matches) row.scrollLeft = period / examples.length * 0.65
    observer.observe(row)
    row.addEventListener('pointerenter', enter)
    row.addEventListener('pointerleave', leave)
    row.addEventListener('touchstart', touch, { passive: true })
    row.addEventListener('touchend', release)
    row.addEventListener('touchcancel', release)
    row.addEventListener('focusin', sync)
    row.addEventListener('focusout', focusOut)
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      observer.disconnect()
      resize.disconnect()
      cancelAnimationFrame(frame)
      row.removeEventListener('pointerenter', enter)
      row.removeEventListener('pointerleave', leave)
      row.removeEventListener('touchstart', touch)
      row.removeEventListener('touchend', release)
      row.removeEventListener('touchcancel', release)
      row.removeEventListener('focusin', sync)
      row.removeEventListener('focusout', focusOut)
      motion.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [reduced])

  return <section className="fx-scenarios" id="writing-scenarios" aria-labelledby="fx-scenario-title">
    <header><h2 id="fx-scenario-title">你可以这样用墨域</h2><p>从手头的一段文字开始。</p></header>
    <div className="fx-rail" ref={rail}>
      {[false, true].map(copy => <div key={String(copy)} className="fx-rail-group" ref={copy ? undefined : group} aria-hidden={copy || undefined}>
        {examples.map(([title, text, to]) => <WebPageLink key={title} to={to} tabIndex={copy ? -1 : undefined}><h3>{title}</h3><p>{text}</p></WebPageLink>)}
      </div>)}
    </div>
  </section>
}
