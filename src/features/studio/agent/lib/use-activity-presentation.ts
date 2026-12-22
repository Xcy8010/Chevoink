import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { projectAgentAuthorParts } from '../../../../../shared/agent-author-view.js'
import type { AgentUIMessage } from '../../../../../shared/contracts/index.js'
import { activityReportVisibility, projectActivityGroups } from './activity-groups'

/** The snapshot and the journal are polled separately. Complete only an
 * unfinalized prefix from the same live opening, without editing the journal. */
export function previewPreface(parts: AgentUIMessage['parts'], preface: string | undefined, streaming: boolean) {
  const visible = [...parts]
  if (!preface) return visible
  const index = parts.findIndex(p => p.type === 'text')
  const part = parts[index]
  if (index < 0) visible.push({ type: 'text', text: preface })
  else if (streaming && part?.type === 'text' && part.text && preface.startsWith(part.text) && preface !== part.text
    && !parts.some((p, i) => p.type === 'tool-call' || p.type === 'text' && i !== index)) {
    visible[index] = { ...part, text: preface }
  }
  return visible
}

export type ActivityMotion = {
  groupId?: string
  suspended?: true
  text?: string
  ticket?: string
  messageId?: string
  settle: (groupId: string, ticket: string) => void
}

function latestInRunReply(messages: AgentUIMessage[], activeRunId: string | null | undefined, plainContinuationId?: string) {
  let replyIndex = -1
  let inputId: string | undefined
  if (!activeRunId) return replyIndex
  for (const [index, message] of messages.entries()) {
    if ((message.runTiming?.sourceRunId ?? message.runId) !== activeRunId) continue
    if (message.role === 'user' && !message.goalContinuation) {
      inputId = message.liveInput ? message.id : undefined
    } else if (inputId && message.role === 'assistant' && (message.id.startsWith('live-reply-')
      || inputId === plainContinuationId && message.id.startsWith('dm-'))
      && projectAgentAuthorParts(message.parts).some(part => part.type === 'text' && part.text.trim())) {
      replyIndex = index
      inputId = undefined
    }
  }
  return replyIndex
}

/** Keep a painted preparation until the stream advances or the turn ends. */
export function usePreparationHandoff<T extends AgentUIMessage>(messages: T[], activeRunId?: string | null, turn?: number) {
  const previous = useRef<{ message?: T; turn?: number }>({})
  const tail = messages.at(-1)
  const prior = previous.current.message
  // The stream ends all proposed calls together. The transcript projects
  // these adjacent preparations into one row even when several were proposed.
  const removed = useMemo(() => prior && tail && prior.parts.length > tail.parts.length
    ? prior.parts.slice(tail.parts.length) : undefined, [prior, tail])
  const hold = activeRunId && tail && prior && previous.current.turn === turn && prior.id === tail.id
    && (tail.runTiming?.sourceRunId ?? tail.runId) === activeRunId
    && removed?.every(part => part.type === 'tool-call' && part.preparing && !part.subagentCallId)
    && tail.parts.every((part, index) => {
      const earlier = prior.parts[index]
      // text.final replaces the prose object even when it confirms the last delta.
      return part === earlier || (part.type === 'text' && earlier.type === 'text' && part.afterTools === earlier.afterTools)
    })
  useLayoutEffect(() => {
    if (!hold) previous.current = { message: tail, turn }
  }, [hold, tail, turn])
  return useMemo(() => hold && removed
    ? [...messages.slice(0, -1), { ...tail, parts: [...tail.parts, ...removed] }]
    : messages, [hold, removed, tail, messages])
}

/** Present one live report or activity label at a time. The underlying stream,
 * approvals and tool receipts continue independently of the reading cursor. */
export function useActivityPresentation<T extends AgentUIMessage>(incoming: T[], targets: Readonly<Record<string, string>> | undefined,
  activeRunId?: string | null, approvalId?: string, liveReceipts?: ReadonlySet<string>, openReportIds?: readonly string[], plainContinuationId?: string,
  liveDraft?: { runId: string; messageId: string; callId: string } | null) {

  // Once the new answer has real prose, finish the previous segment's ink
  // in place. The reply starts its own reveal below the author's interjection.
  const replyIndex = useMemo(() => latestInRunReply(incoming, activeRunId, plainContinuationId), [incoming, activeRunId, plainContinuationId])
  const revealTargets = useMemo(() => {
    if (!targets) return targets
    let remaining: Record<string, string> | undefined
    // A real chapter snapshot can arrive in the same batch as its preface.
    // Finish just this introduction. The ordinary paint barrier below still
    // places it ahead of the writing row, including on throttled displays.
    if (liveDraft && liveDraft.runId === activeRunId && liveDraft.messageId in targets &&
      incoming.some(m => m.id === liveDraft.messageId && m.runId === activeRunId && m.parts.some(p =>
        p.type === 'tool-call' && p.callId === liveDraft.callId && p.preparing && p.status === 'running'))) {
      remaining = { ...targets }
      delete remaining[liveDraft.messageId]
    }
    for (let index = 0; index < replyIndex; index++) {
      const message = incoming[index]
      if ((message.runTiming?.sourceRunId ?? message.runId) !== activeRunId || targets[message.id] === undefined) continue
      remaining ??= { ...targets }
      delete remaining[message.id]
    }
    return remaining ?? targets
  }, [incoming, targets, replyIndex, activeRunId, liveDraft])

  // A final and the last delta can share a React commit. Give the final
  // text one painted frame before handing the transcript to the next row.
  const [paintedOpenIds, setPaintedOpenIds] = useState(openReportIds)
  useLayoutEffect(() => {
    if (paintedOpenIds === openReportIds) return
    if (!openReportIds || openReportIds.some(id => !paintedOpenIds?.includes(id))) {
      setPaintedOpenIds(openReportIds)
      return
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPaintedOpenIds(openReportIds))
    })
    return () => cancelAnimationFrame(frame)
  }, [openReportIds, paintedOpenIds])
  const [settled, setSettled] = useState<Record<string, string>>({})
  // A late call may be inserted into an earlier message. Keep the transcript
  // that started the visible ink until the renderer acknowledges its last glyph.
  const reading = useRef<{ messages: T[]; id: string; text: string; run?: string | null } | undefined>(undefined)
  const prior = reading.current
  const priorIndex = prior ? incoming.findIndex(message => message.id === prior.id) : -1
  const messages = prior && prior.run === activeRunId && revealTargets?.[prior.id]?.includes(prior.text)
    && !settled[prior.id]?.startsWith(prior.text) && !approvalId
    && priorIndex >= Math.max(0, replyIndex)
    && !incoming.some(message => message.role === 'user' && !prior.messages.some(old => old.id === message.id))
    && !incoming.some(message => message.runId === activeRunId && message.parts.some(part =>
      part.type === 'tool-call' && part.status === 'running' && (part.toolName === 'ask_user' || part.importWaiting)))
    ? prior.messages : incoming
  const complete = useMemo(() => projectActivityGroups(messages), [messages])
  const [played, setPlayed] = useState<Record<string, string>>({})
  const onVisibleTextSettled = useCallback((id: string, text: string) => {
    setSettled(previous => previous[id] === text ? previous : { ...previous, [id]: text })
  }, [])
  const settle = useCallback((id: string, ticket: string) => {
    setPlayed(previous => previous[id] === '*' || previous[id] === ticket ? previous : { ...previous, [id]: ticket })
  }, [])
  useEffect(() => {
    setSettled(previous => Object.keys(previous).some(id => !revealTargets || !(id in revealTargets))
      ? Object.fromEntries(Object.entries(previous).filter(([id]) => revealTargets && id in revealTargets)) : previous)
  }, [revealTargets])
  useEffect(() => {
    if (!liveReceipts?.size) setPlayed(previous => Object.keys(previous).length ? {} : previous)
  }, [liveReceipts])

  const previousProse = useRef<{ shown: Map<string, string>; beforeTool: Map<string, string>; groups: Set<string>; waiting?: string }>({ shown: new Map(), beforeTool: new Map(), groups: new Set() })
  const [paintedProse, setPaintedProse] = useState<string>()
  const frame = useMemo(() => {
    const shownProse = new Map<string, string>()
    const shownGroups = new Set<string>()
    const beforeTool = new Map<string, string>()
    let waitingForPaint: string | undefined
    let precedingProse: { id: string; text: string; run?: string | null } | undefined
    const passed = new Set<string>()
    let lastVisibleGroup: string | undefined
    let owner: Omit<ActivityMotion, 'settle'> | undefined
    const liveRuns = new Set(messages.filter(m => revealTargets && m.id in revealTargets).map(m => m.runTiming?.sourceRunId ?? m.runId))
    if (activeRunId) liveRuns.add(activeRunId)
    const shown: T[] = []
    let clipped = false
    for (const [index, message] of messages.entries()) {
      const run = message.runTiming?.sourceRunId ?? message.runId
      if (message.role !== 'assistant' || !liveRuns.has(run) || run === activeRunId && index < replyIndex) {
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
          shownGroups.add(group.id)
          if (visible) beforeTool.set(message.id, visible)
          if (lastVisibleGroup && lastVisibleGroup !== group.id) passed.add(lastVisibleGroup)
          lastVisibleGroup = group.id
          if (owner) continue
          // A later append updates the existing row. Admit its motion at its
          // own transcript position, after any report between the two writes.
          if (group.writeSegments?.has(group.callKeys.at(-1)!) && group.receiptKeys.at(-1) !== JSON.stringify([message.id, null, part.callId])) continue
          const liveReceipt = liveReceipts?.size && group.receiptKeys.some(key => liveReceipts.has(key))
          const runningIcon = liveReceipts !== undefined && run === activeRunId && part.status === 'running'
          if (!liveReceipt && !runningIcon) { precedingProse = undefined; continue }
          const latest = group.calls.at(-1)!
          const ticket = JSON.stringify([group.receiptKeys.at(-1), latest.preparing, latest.status, group.unsettled?.callId])
          const playReceipt = liveReceipt && played[group.id] !== ticket && played[group.id] !== '*'
          // Historical prose has no glyph callbacks. An already running tool
          // can still animate its icon even if its receipt predates the replay cursor.
          if (!previousProse.current.groups.has(group.id) && (playReceipt || runningIcon) &&
            precedingProse && precedingProse.run === run && !revealTargets?.[precedingProse.id]) {
            const key = JSON.stringify([run, precedingProse.id, group.id, precedingProse.text])
            if (paintedProse !== key && (previousProse.current.waiting === key || previousProse.current.shown.get(precedingProse.id) !== precedingProse.text)) {
              waitingForPaint = key
              shownGroups.delete(group.id)
              end = index
              clipped = true
              break
            }
          }
          if (playReceipt) owner = { groupId: group.id, messageId: group.messageId, ticket }
          precedingProse = undefined
        } else if (part.type === 'text') {
          const [projected] = projectAgentAuthorParts([part])
          if (projected?.type !== 'text' || visibility?.hidden.has(ordinal++)) continue
          if (owner) { end = index; clipped = true; break }
          if (lastVisibleGroup) passed.add(lastVisibleGroup)
          lastVisibleGroup = undefined
          visible += projected.text
          shownProse.set(message.id, visible)
          precedingProse = { id: message.id, text: visible, run }
          // A new paragraph may start revealing in a message whose earlier
          // prose and tools were already painted as restored history.
          if (revealTargets && message.id in revealTargets && !settled[message.id]?.startsWith(visible)
            && !previousProse.current.beforeTool.get(message.id)?.startsWith(visible)) owner = { messageId: message.id, text: visible }
        }
      }
      // A quiet interval between text deltas can outlast the glyph animation.
      // Replayed deltas can also grow the paragraph without starting any ink.
      if (!owner && visible && run === activeRunId && openReportIds && (openReportIds.includes(message.id) || paintedOpenIds?.includes(message.id))
        && message.parts.at(-1)?.type === 'text') owner = { messageId: message.id, text: visible }
      if (end === message.parts.length) shown.push(message)
      else if (end) shown.push({ ...message, parts: message.parts.slice(0, end) })
    }
    return { shown: clipped ? shown : messages, passed, owner, shownProse, beforeTool, shownGroups, waitingForPaint }
  }, [messages, revealTargets, replyIndex, complete, activeRunId, approvalId, settled, played, liveReceipts, openReportIds, paintedOpenIds, paintedProse])
  useLayoutEffect(() => {
    previousProse.current = { shown: frame.shownProse, beforeTool: frame.beforeTool, groups: frame.shownGroups, waiting: frame.waitingForPaint }
  }, [frame])
  useLayoutEffect(() => {
    const key = frame.waitingForPaint
    if (!key) return
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const skip = () => {
      if (document.visibilityState === 'hidden' || media?.matches) setPaintedProse(key)
    }
    skip()
    document.addEventListener('visibilitychange', skip)
    media?.addEventListener('change', skip)
    let next = requestAnimationFrame(() => { next = requestAnimationFrame(() => setPaintedProse(key)) })
    return () => {
      cancelAnimationFrame(next)
      document.removeEventListener('visibilitychange', skip)
      media?.removeEventListener('change', skip)
    }
  }, [frame.waitingForPaint])
  useLayoutEffect(() => {
    const { owner } = frame
    reading.current = owner?.text && owner.messageId
      ? { messages, id: owner.messageId, text: owner.text, run: activeRunId } : undefined
  }, [frame, messages, activeRunId])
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
  return { messages: frame.shown, groups, reports: complete.reportsByMessage, revealTargets, onVisibleTextSettled, motion,
    waitingAfterFailure: Boolean(activeRunId && complete.waitingAfterFailureByRun.has(activeRunId)) }
}
