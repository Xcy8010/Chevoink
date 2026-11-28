import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { projectAgentAuthorParts } from '../../../../../shared/agent-author-view.js'
import type { AgentUIMessage } from '../../../../../shared/contracts/index.js'
import { activityReportVisibility, projectActivityGroups } from './activity-groups'

export type ActivityMotion = {
  groupId?: string
  ticket?: string
  messageId?: string
  settle: (groupId: string, ticket: string) => void
}

/** Keep the last painted preview in place across the short gap between withdrawal
 * of streamed arguments and admission of the tool. Only the view is retained. */
export function usePreparationHandoff<T extends AgentUIMessage>(messages: T[], activeRunId?: string | null) {
  const previous = useRef<T | undefined>(undefined)
  const [expired, setExpired] = useState<T>()
  const tail = messages.at(-1)
  const prior = previous.current
  const preview = prior?.parts.at(-1)
  const hold = Boolean(activeRunId && tail && prior && prior !== expired && prior.id === tail.id
    && (tail.runTiming?.sourceRunId ?? tail.runId) === activeRunId
    && preview?.type === 'tool-call' && preview.preparing && prior.parts.length === tail.parts.length + 1
    && prior.parts.slice(0, -1).every((part, index) => part === tail.parts[index]))
  useLayoutEffect(() => {
    if (!hold) {
      previous.current = tail
      return
    }
    // A replaced or skipped proposal must also disappear without another event.
    const timer = window.setTimeout(() => setExpired(prior), 320)
    return () => window.clearTimeout(timer)
  }, [hold, prior, tail])
  return useMemo(() => hold && prior ? [...messages.slice(0, -1), prior] : messages, [hold, prior, messages])
}

/** Present one live report or activity label at a time. The underlying stream,
 * approvals and tool receipts continue independently of the reading cursor. */
export function useActivityPresentation<T extends AgentUIMessage>(messages: T[], targets: Readonly<Record<string, string>> | undefined,
  activeRunId?: string | null, approvalId?: string, liveReceipts?: ReadonlySet<string>) {
  const complete = useMemo(() => projectActivityGroups(messages), [messages])
  const [settled, setSettled] = useState<Record<string, string>>({})
  const [played, setPlayed] = useState<Record<string, string>>({})
  const onVisibleTextSettled = useCallback((id: string, text: string) => {
    setSettled(previous => previous[id] === text ? previous : { ...previous, [id]: text })
  }, [])
  const settle = useCallback((id: string, ticket: string) => {
    setPlayed(previous => previous[id] === '*' || previous[id] === ticket ? previous : { ...previous, [id]: ticket })
  }, [])
  useEffect(() => {
    setSettled(previous => Object.keys(previous).some(id => !targets || !(id in targets))
      ? Object.fromEntries(Object.entries(previous).filter(([id]) => targets && id in targets)) : previous)
  }, [targets])
  useEffect(() => {
    if (!liveReceipts?.size) setPlayed(previous => Object.keys(previous).length ? {} : previous)
  }, [liveReceipts])

  const frame = useMemo(() => {
    const passed = new Set<string>()
    let lastVisibleGroup: string | undefined
    let owner: Omit<ActivityMotion, 'settle'> | undefined
    const liveRuns = new Set(messages.filter(m => targets && m.id in targets).map(m => m.runTiming?.sourceRunId ?? m.runId))
    if (activeRunId) liveRuns.add(activeRunId)
    const shown: T[] = []
    let clipped = false
    for (const message of messages) {
      const run = message.runTiming?.sourceRunId ?? message.runId
      if (message.role !== 'assistant' || !liveRuns.has(run)) {
        shown.push(message)
        continue
      }
      if (clipped) continue
      const visibility = activityReportVisibility(complete.reportsByMessage.get(message.id), run === activeRunId, approvalId)
      let ordinal = 0
      let visible = ''
      let end = message.parts.length
      for (const [index, part] of message.parts.entries()) {
        if (part.type === 'tool-call' && !part.subagentCallId) {
          const group = complete.byMessage.get(message.id)?.get(part.callId)
          if (!group || (part.preparing && run !== activeRunId)) continue
          if (owner && owner.groupId !== group.id) { end = index; clipped = true; break }
          if (lastVisibleGroup && lastVisibleGroup !== group.id) passed.add(lastVisibleGroup)
          lastVisibleGroup = group.id
          if (owner || !liveReceipts?.size || !group.receiptKeys.some(key => liveReceipts.has(key))) continue
          const latest = group.calls.at(-1)!
          const ticket = JSON.stringify([group.receiptKeys.at(-1), latest.preparing, latest.status, group.unsettled?.callId])
          if (played[group.id] !== ticket && played[group.id] !== '*') owner = { groupId: group.id, messageId: group.messageId, ticket }
        } else if (part.type === 'text') {
          const [projected] = projectAgentAuthorParts([part])
          if (projected?.type !== 'text' || visibility?.hidden.has(ordinal++)) continue
          if (owner) { end = index; clipped = true; break }
          if (lastVisibleGroup) passed.add(lastVisibleGroup)
          lastVisibleGroup = undefined
          visible += projected.text
          if (targets && message.id in targets && !settled[message.id]?.startsWith(visible)) owner = {}
        }
      }
      if (end === message.parts.length) shown.push(message)
      else if (end) shown.push({ ...message, parts: message.parts.slice(0, end) })
    }
    return { shown: clipped ? shown : messages, passed, owner }
  }, [messages, targets, complete, activeRunId, approvalId, settled, played, liveReceipts])
  // Finishing an earlier concurrent call must not rewind a later report that
  // has already started. Its final receipt still updates in the transcript.
  useLayoutEffect(() => {
    if (!liveReceipts?.size || !frame.passed.size) return
    setPlayed(previous => Array.from(frame.passed).every(id => previous[id] === '*') ? previous
      : { ...previous, ...Object.fromEntries(Array.from(frame.passed, id => [id, '*'])) })
  }, [frame, liveReceipts])
  const groups = useMemo(() => frame.shown === messages ? complete : projectActivityGroups(frame.shown), [complete, frame.shown, messages])
  const idleGroup = activeRunId ? (groups.activeByRun.get(activeRunId) ?? groups.continuingByRun.get(activeRunId))?.id : undefined
  const motion: ActivityMotion = { ...(frame.owner ?? { groupId: idleGroup }), settle }
  return { messages: frame.shown, groups, reports: complete.reportsByMessage, onVisibleTextSettled, motion }
}
