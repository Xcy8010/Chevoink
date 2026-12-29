import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Ellipsis } from 'lucide-react'
import { activityCopy, type ActivityState, type InkActivity } from '../../../../shared/ink-activity'
import type { PanelActions } from '../InkActivityPanel'
import { type EventItem, timestamp, stateLabels } from './activity-item'

type Step = InkActivity['steps'][number] & { summary?: string; nonNavigable?: true }

export function Mark({ state }: { state?: ActivityState }) {
  return <span aria-hidden="true" className={'event-mark ' + (state ?? 'reply')}>{state === 'done' && <Check/>}</span>
}

function Options({ item, controls }: { item: EventItem; controls: PanelActions }) {
  const { row, state, queued } = item
  const { jump, resume, thread } = controls
  const [open, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const waiting = !!row.withdrawing
  const disabled = waiting || thread.sending || !!thread.pending || !!thread.retry || thread.reconnect || !thread.view
  const answered = !row.pending && !!(row.answeredBy || row.reply.text || row.reply.component)
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (root.current && !event.composedPath().includes(root.current)) toggle(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open])
  function close() {
    toggle(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return <div className="event-options" ref={root}>
    <button className="ib event-more" ref={trigger} aria-expanded={open} aria-label="更多活动操作"
      onClick={() => toggle(!open)}><Ellipsis/></button>
    {open && <div className="event-menu" role="group" aria-label="活动操作">
      <button onClick={() => { close(); jump(row.resultOf ?? row.id, 'user') }}>回到委托</button>
      {answered && !waiting && <button onClick={() => { close(); jump(row.answeredBy ?? row.id, 'ink') }}>
        {!state || state === 'done' || state === 'attention' ? '查看结果' : '查看回复'}
      </button>}
      {queued && <button disabled={disabled} onClick={() => {
        if (!disabled && thread.send({ kind: 'withdraw', deliveryId: row.id })) { close(); resume() }
      }}>{waiting ? '撤回中…' : '撤回委托'}</button>}
    </div>}
  </div>
}

export function ActivityDetail({ item, controls }: { item: EventItem; controls: PanelActions }) {
  const { row, title, state, summary, reply } = item
  const [expanded, expand] = useState(true)
  const [all, reveal] = useState(false)
  const progress = useRef<HTMLButtonElement>(null)
  const steps: Step[] = row.activity?.steps ?? []
  const start = !all && steps.length > 6 ? steps.length - 5 : 1
  const answered = !row.pending && !!(row.answeredBy || row.reply.text || row.reply.component)
  const status = state ? stateLabels[state] : '近期回复'
  const request = activityCopy(row.message ?? '')
  return <>
    <Options item={item} controls={controls}/>
    <div className="event-scroll">
      <h3>{title}</h3>
      <p>{status}{summary && summary !== status ? ' · ' + summary : ''}</p>
      {!!steps.length && <>
        <button ref={progress} className="progress-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>进度<ChevronDown/></button>
        {expanded && <div className="event-path">
          {steps.map(({ side, title, state, summary: description, nonNavigable }, index) => {
            if (index > 0 && index < start) return index === 1 ?
              <button className="event-older" key="older" onClick={() => {
                progress.current?.focus({ preventScroll: true })
                reveal(true)
              }}>显示更早的更新</button> : null
            const navigable = !nonNavigable && (side !== 'ink' || answered) &&
              (side !== 'ack' || !!row.acknowledgement && index === 1)
            const hint = navigable && state === 'attention' ? side === 'ink' ? '查看需关注的回复' : side === 'ack' ? '查看进度消息' : '查看原始委托' : undefined
            const copy = description ?? (nonNavigable ? undefined : side === 'user' ? request :
              side === 'ack' ? index === 1 && row.acknowledgement : summary)
            const at = !nonNavigable && (side === 'user' ? row.at : side === 'ink' && reply?.at)
            // A single acknowledgement can be followed by several public updates.
            return <button key={side + ':' + index} className="event-step" disabled={!navigable}
              title={hint ? undefined : at ? timestamp(at) : undefined} data-hint={hint}
              aria-description={hint}
              onClick={() => controls.jump(side === 'ink' ? row.answeredBy ?? row.id : row.id, side)}>
              <Mark state={state}/>
              <span className="step-copy"><b>{title}</b>{copy && copy !== title && <small>{copy}</small>}</span>
            </button>
          })}
        </div>}
      </>}
    </div>
  </>
}
