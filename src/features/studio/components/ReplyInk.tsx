import { Fragment } from 'react'
import '../agent/components/activity-tool-motion.css'

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null
export function ReplyInk({ text, from, stagger }: { text: string; from: number; stagger?: number }) {
  const start = graphemes?.segment(text).containing(from)?.index ?? from
  const tail = text.slice(start)
  const letters = graphemes ? Array.from(graphemes.segment(tail), g => g.segment) : Array.from(tail)
  let index = start
  return <>{text.slice(0, start)}{letters.map((letter, ordinal) => {
    const key = index
    index += letter.length
    return /\s/u.test(letter) ? <Fragment key={key}>{letter}</Fragment>
      : <span key={key} className="agent-reply-ink" style={stagger ? { animationDelay: `${ordinal * stagger}ms` } : undefined}>{letter}</span>
  })}</>
}
