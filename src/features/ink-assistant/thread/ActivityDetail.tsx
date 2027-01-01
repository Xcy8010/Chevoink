import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Ellipsis } from 'lucide-react'
import { activityCopy, type ActivityState, type InkActivity } from '../../../../shared/ink-activity'
import type { PanelActions } from '../InkActivityPanel'
import { type EventItem, timestamp, stateLabels } from './activity-item'

// Fold only adjacent, identical receipts in this view. The history,
// acknowledgement links and the current step retain their own identity.
function progressSteps(steps: InkActivity['steps']) {
  const visible: InkActivity['steps'] = []
  for (let i = 0; i < steps.length;) {
    const start = i
    const step = steps[i++]
    if (step.side === 'ack' && step.nonNavigable && step.state === 'done' && !step.summary) {
      while (steps[i]?.nonNavigable && steps[i].side === 'ack' && steps[i].state === 'done' &&
        steps[i].title === step.title && !steps[i].summary) i++
    }
    const count = i - start
    visible.push(count === 1 ? step : { ...step, title: step.title + '（' + count + '次）' })
  }
  return visible
}

export function Mark({ state }: { state?: ActivityState }) {
  return <span aria-hidden="true" className={'event-mark ' + (state ?? 'reply')}>{state === 'done' && <Check/>}</span>
}

function resultTarget({ row, state, speech }: EventItem) {
  if (speech && (state === 'running' || state === 'done')) return speech.id
  return row.answeredBy ?? row.id
}

function Options({ item, controls }: { item: EventItem; controls: PanelActions }) {
  const { row, state, queued } = item
  const { jump, resume, thread } = controls
  const [open, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const waiting = !!row.withdrawing
  const disabled = waiting || thread.sending || !!thread.pending || !!thread.retry || thread.reconnect || !thread.view
  const canLocate = !row.activity?.steps[0]?.nonNavigable && (!row.activity?.requestId || !!item.request)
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
      {canLocate && <button onClick={() => { close(); jump(item.request?.id ?? row.resultOf ?? row.id, 'user') }}>回到委托</button>}
      {answered && !waiting && <button onClick={() => { close(); jump(resultTarget(item), 'ink') }}>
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
  const steps = progressSteps(row.activity?.steps ?? [])
  const start = !all && steps.length > 6 ? steps.length - 5 : 1
  const answered = !row.pending && !!(row.answeredBy || row.reply.text || row.reply.component)
  const status = state ? stateLabels[state] : '近期回复'
  const source = row.activity?.requestId ? item.request : row
  const request = activityCopy(source?.message ?? '')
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
            const navigable = !nonNavigable && (side !== 'user' || !!source) && (side !== 'ink' || answered) &&
              (side !== 'ack' || !!row.acknowledgement && index === 1)
            const hint = navigable && state === 'attention' ? side === 'ink' ? '查看需关注的回复' : side === 'ack' ? '查看进度消息' : '查看原始委托' : undefined
            const copy = description ?? (nonNavigable ? undefined : side === 'user' ? request :
              side === 'ack' ? index === 1 && row.acknowledgement : summary)
            const at = !nonNavigable && (side === 'user' ? source?.at : side === 'ink' && reply?.at)
            // A single acknowledgement can be followed by several public updates.
            return <button key={side + ':' + index} className="event-step" disabled={!navigable}
              title={hint ? undefined : at ? timestamp(at) : undefined} data-hint={hint}
              aria-description={hint} aria-current={state === 'running' ? 'step' : undefined}
              onClick={() => controls.jump(side === 'ink' ? resultTarget(item) : side === 'user' ? source?.id ?? row.id : row.id, side)}>
              <Mark state={state}/>
              <span className="step-copy"><b>{title}</b>{copy && copy !== title && <small>{copy}</small>}</span>
            </button>
          })}
        </div>}
      </>}
    </div>
  </>
}
