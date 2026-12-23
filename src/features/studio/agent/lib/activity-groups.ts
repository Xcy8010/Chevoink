import { joinAgentAuthorText, projectAgentAuthorParts } from '../../../../../shared/agent-author-view.js'
import { activityAttemptKey, activityReviewVersion } from '../../../../../shared/agent-activity-receipts.js'
import { visibleAgentActivityTitle } from '../../../../../shared/agent-activity-title.js'
import { getAgentToolPresentation, sameAgentToolStage } from '../../../../../shared/agent-tool-presentation.js'
import type { AgentMessagePart, AgentUIMessage } from '../../../../../shared/contracts/index.js'

export type ActivityCall = Extract<AgentMessagePart, { type: 'tool-call' }> & { partialWrite?: boolean }

export type ActivityGroup = {
  id: string
  runId: string
  messageId: string
  firstCallId: string
  calls: ActivityCall[]
  callKeys: string[]
  receiptKeys: string[]
  stageStart: number
  childrenByCall: Map<string, ActivityCall[]>
  reportsAfterCall: Map<string, ActivityReport[]>
  writeSegments?: Map<string, string>
  readLabel?: string
  title?: string
  authoredTitle?: string
  serial?: boolean
  closed?: boolean
  completed?: boolean
  paused?: boolean
  unfinished?: boolean
  unsettled?: ActivityCall
  retriedBy?: ActivityCall
  staleReviewCalls?: Set<ActivityCall>
  reviewChapterRevisions?: ReadonlyMap<string, number>
}

/** These are presentation receipts, separate from the assistant's reply and
 * from the run's completion status. Never infer saving from a tool's title. */
function savedReply(part: ActivityCall) {
  if (part.status !== 'success') return undefined
  const display = part.display
  if (part.toolName === 'plan_save' && (display?.kind === 'planFile' || display?.kind === 'planDiff')) {
    return `已完成《${display.title}》的更新。`
  }
  if (display?.kind === 'chapterDiff' && (display.appliedDirectly || part.accepted) && display.before !== display.after) {
    return part.toolName === 'chapter_write' || part.toolName === 'chapter_append'
      ? `已写入《${display.chapterTitle}》的正文。` : `已完成《${display.chapterTitle}》的修改。`
  }
}

export function activityAnswerText(parts: readonly AgentMessagePart[]) {
  const visible = projectAgentAuthorParts(parts)
  const lastTool = visible.reduce((last, part, index) => part.type === 'tool-call' ? index : last, -1)
  return joinAgentAuthorText(visible.slice(lastTool + 1))
}

export type MessageActivityGroups = ReadonlyMap<string, ActivityGroup>

type ActivityReport = {
  id: string
  text: string
  group: ActivityGroup
  terminal: boolean
  waitForTools: boolean
  followingCallId?: string
  beforeWriteSegment?: boolean
}

export type ActivityReportVisibility = { hidden: ReadonlySet<number>; deferred: boolean }

export function isActivityDetailReport(report: ActivityReport, runActive: boolean, awaitingApprovalCallId?: string) {
  return report.followingCallId !== undefined && (!runActive || report.followingCallId !== awaitingApprovalCallId)
}

/** Keep pending text in its original slot. Only a report bracketed by actual
 * reads under the same explicit title belongs in details permanently. */
export function activityReportVisibility(reports: ReadonlyMap<number, ActivityReport> | undefined, runActive: boolean,
  awaitingApprovalCallId?: string): ActivityReportVisibility | undefined {
  if (!reports?.size) return undefined
  const hidden = new Set<number>()
  let deferred = false
  for (const [index, report] of reports) {
    const { group } = report
    if (isActivityDetailReport(report, runActive, awaitingApprovalCallId)) {
      hidden.add(index)
      continue
    }
    if (!runActive || report.beforeWriteSegment) continue
    const waitingForAuthor = group.calls.some(call => call.status === 'running' && !call.preparing
      && (call.toolName === 'ask_user' || call.callId === awaitingApprovalCallId || call.importWaiting))
    const pending = report.terminal ? report.waitForTools
      : group.calls.some(call => !call.preparing && call.status === 'running') || Boolean(group.title && !group.closed && !group.completed)
    if (!waitingForAuthor && pending) {
      hidden.add(index)
      deferred = true
    }
  }
  return hidden.size ? { hidden, deferred } : undefined
}

export function hasVisibleActivityText(parts: readonly AgentMessagePart[], visibility?: ActivityReportVisibility) {
  let index = 0
  return projectAgentAuthorParts(parts).some(part => part.type === 'text' && !visibility?.hidden.has(index++))
}

export function activityChapterId(part: ActivityCall): string | undefined {
  const display = part.display
  if (display && 'chapterId' in display) return display.chapterId
  const args = part.args as { chapterId?: unknown; chapter_id?: unknown } | null
  const id = args?.chapterId ?? args?.chapter_id
  return typeof id === 'string' ? id : undefined
}

export function activityReviewProblem(part: ActivityCall): 'stale' | 'incomplete' | undefined {
  if (part.toolName === 'quality_analyze' && part.summary === '质量检查跳过空正文') return 'incomplete'
  if (part.reviewOutcome === 'stale') return 'stale'
  if (part.reviewOutcome === 'provider_unresolved' || part.reviewOutcome === 'provider_failed' || part.reviewOutcome === 'evidence_repair_required') return 'incomplete'
  if (part.display?.kind === 'qualityReport') {
    if (part.display.status === 'stale') return 'stale'
    if (part.display.status === 'analyzing' || part.display.status === 'failed') return 'incomplete'
  }
  if (part.display?.kind === 'storyCompiler' && part.display.chapterReview?.status === 'incomplete') return 'incomplete'
  if (part.display?.kind === 'reviewBatch' && part.display.chapters.some(chapter => chapter.status === 'incomplete')) return 'incomplete'
}

function hasActivityFailure(part: ActivityCall) {
  return part.status === 'failed' || part.status === 'denied'
    || activityReviewProblem(part) === 'incomplete'
    || part.display?.kind === 'webSearch' && part.display.provider === 'unavailable'
}

function observedChapterVersion(part: ActivityCall) {
  const display = part.display
  if (part.status === 'success' && display && (display.kind === 'chapterRef' || display.kind === 'chapterDiff' && (display.appliedDirectly || part.accepted)) && display.revision !== undefined) {
    return { chapterId: display.chapterId, revision: display.revision }
  }
  if (part.status === 'success' && display?.kind === 'qualityReport' && display.appliedBodyChange) {
    const { chapterId, targetRevision } = display.appliedBodyChange
    return { chapterId, revision: targetRevision }
  }
  return activityReviewVersion(part)
}

/** A later durable report can retry a failed tool. Keep its original receipt
 * in details and project the confirmed outcome onto the earlier headline. */
function recoveredDurableCalls(groups: Array<{ group: ActivityGroup; scope: string }>) {
  const recovered = new Map<ActivityCall, ActivityCall>()
  const pending = new Map<string, Map<string, ActivityCall[]>>()
  for (const { group, scope } of groups) {
    const owner = JSON.stringify([scope, group.runId])
    for (const call of group.calls) {
      // Only serial receipts can reconcile arbitrary calls across groups.
      // A bound cover selection or the current book's single field is also
      // identifiable in streamed messages, before durable history arrives.
      if (!group.serial && !['cover_prompt_set', 'cover_apply'].includes(call.toolName)
        && getAgentToolPresentation(call.toolName).phase !== 'read') continue
      if (call.preparing || activityReviewVersion(call) || activityReviewProblem(call)) continue
      const failed = call.status === 'failed'
      if (!failed && (!pending.has(owner) || call.status !== 'success' || hasActivityFailure(call) || call.display?.kind === 'question')) continue
      const keys = [activityAttemptKey(call)]
      // A rejected append can be resubmitted with corrected link metadata.
      // Reconcile only the identical segment, revision and explicit file batch.
      if (call.toolName === 'plan_save' && writeBatchId(call)) {
        const input = call.args as Record<string, unknown>
        const result = call.display
        if (input.mode === 'append' && typeof input.planId === 'string' && input.planId
          && typeof input.expectedContentHash === 'string' && input.expectedContentHash
          && typeof input.content === 'string' && input.content.trim()
          && (failed || result?.kind === 'planDiff' && result.artifactId === input.planId
            && result.after.startsWith(result.before.trimEnd())
            && result.after.slice(result.before.trimEnd().length).trim() === input.content.trim())) {
          keys.push(JSON.stringify(['plan-append', writeBatchId(call), input.planId, input.expectedContentHash, input.content]))
        }
      }
      const args = call.args as { memoryId?: unknown; section?: unknown } | undefined
      // Invalid arguments never reached storage. A confirmed write to this
      // same card section supplies the missing outcome even after a correction.
      if (call.toolName === 'memory_save' && typeof args?.section === 'string' &&
        (failed ? call.summary === '参数校验失败' : call.display?.kind === 'memoryCard')) {
        const card = call.display?.kind === 'memoryCard' ? call.display.memoryId : args.memoryId
        if (typeof card === 'string' && card && args.section.trim()) keys.push(JSON.stringify(['memory-section', card, args.section.trim()]))
      }
      for (const key of keys) {
        if (!key) continue
        if (failed) {
          const entries = pending.get(owner) ?? new Map<string, ActivityCall[]>()
          const attempts = entries.get(key) ?? []
          attempts.push(call)
          entries.set(key, attempts)
          pending.set(owner, entries)
        } else {
          const entries = pending.get(owner)!
          for (const attempt of entries.get(key) ?? []) recovered.set(attempt, call)
          entries.delete(key)
          if (!entries.size) { pending.delete(owner); break }
        }
      }
    }
  }
  return recovered
}

function findUnsettledCall(calls: ActivityCall[], stale: ReadonlySet<ActivityCall>, recovered: ReadonlyMap<ActivityCall, ActivityCall>) {
  // Concurrent attempts have their own receipts. An already settled sibling
  // cannot substitute for a call that is still executing.
  const running = calls.find(part => !part.preparing && part.status === 'running')
  if (running) return running
  const incomplete = (part: ActivityCall) => hasActivityFailure(part) || stale.has(part)
    || part.display?.kind === 'question' && (part.display.unanswered || part.display.cancelled)
  if (!calls.some(part => !part.preparing && incomplete(part))) return undefined

  const successes = new Map<string, ActivityCall>()
  for (let index = calls.length - 1; index >= 0; index--) {
    const part = calls[index]
    if (part.preparing || recovered.has(part)) continue
    const key = activityAttemptKey(part)
    if (!incomplete(part)) {
      if (key && !successes.has(key)) successes.set(key, part)
      continue
    }
    const retry = key ? successes.get(key) : undefined
    if (!retry || part.reviewOutcome === 'provider_unresolved') return part
    const version = activityReviewVersion(part)
    const retryVersion = activityReviewVersion(retry)
    if (version && (!retryVersion || retryVersion.chapterId !== version.chapterId || retryVersion.revision < version.revision)) return part
  }
}

const activityFamilies = new Map([
  ['cover_prompt_set', 'cover'], ['cover_generate', 'cover'],
  ['chapter_write', 'chapter-body'], ['chapter_append', 'chapter-body'],
])
const creationReadLabels = new Set(['核对前文', '查看创作设定', '查看创作资料', '查看作品结构'])

function writeTarget(part: ActivityCall) {
  if (part.toolName === 'chapter_write' || part.toolName === 'chapter_append'
    || part.toolName === 'chapter_create' && part.display?.kind === 'chapterDiff') return activityChapterId(part)
  if (part.toolName !== 'plan_save') return undefined
  const display = part.display
  if (display?.kind === 'planFile' || display?.kind === 'planDiff') return display.artifactId
  const id = (part.args as { planId?: unknown } | null)?.planId
  return typeof id === 'string' ? id : undefined
}

function writeBatchId(part: ActivityCall) {
  if (part.toolName !== 'plan_save' && part.toolName !== 'chapter_write' && part.toolName !== 'chapter_append') return
  const id = (part.args as { writeBatchId?: unknown } | null)?.writeBatchId
  return typeof id === 'string' && id.trim() ? id : undefined
}

function sectionWriteRelation(previous: ActivityCall | undefined, next: ActivityCall) {
  if (!previous) return
  const plan = next.toolName === 'plan_save' && previous.toolName === 'plan_save'
  const chapter = (next.toolName === 'chapter_append' || next.toolName === 'chapter_write')
    && (previous.toolName === 'chapter_write' || previous.toolName === 'chapter_append'
      || previous.toolName === 'chapter_create' && previous.display?.kind === 'chapterDiff')
  if (!plan && !chapter) return
  const prevBatch = writeBatchId(previous)
  const nextBatch = writeBatchId(next)
  if ((previous.args as { writeBatchFinal?: unknown } | null)?.writeBatchFinal === true) return 'different'
  // A preparation carries neither a batch nor a target. Defer attributing it
  // to a file until the actual call arrives.
  if (next.preparing && !nextBatch && prevBatch) return 'unbound'
  const previousId = writeTarget(previous)
  const nextId = writeTarget(next)
  const append = plan ? (next.args as { mode?: unknown } | null)?.mode === 'append' : next.toolName === 'chapter_append'
  if (!prevBatch && !nextBatch) {
    if (!previousId || previousId !== nextId || previous.status !== 'success') return
    const a = previous.display, b = next.display
    if (b?.kind === 'chapterDiff' || b?.kind === 'planDiff') {
      const end = a?.kind === 'planFile' ? a.content : a?.kind === 'planDiff' || a?.kind === 'chapterDiff' ? a.after : undefined
      if (end !== b.before || !b.after.startsWith(b.before.trimEnd())
        || (a?.kind === 'chapterDiff' && b.kind === 'chapterDiff' && a.appliedDirectly !== b.appliedDirectly)) return
      return 'continued'
    }
    if (append && !b) return 'continued'
    return
  }
  if (append && prevBatch && prevBatch === nextBatch
    && previousId && (nextId === previousId || !nextId && chapter && next.status === 'running')) return 'continued'
  return 'different'
}

/** Build the file view from verified successive snapshots. Never span another
 * edit or mix proposed chapter changes with already applied changes. */
function batchWriteDisplay(writes: ActivityCall[]) {
  let display: ActivityCall['display']
  for (const call of writes) {
    if (call.status !== 'success' || !call.display) continue
    const next = call.display
    if (display?.kind === 'planFile' && next.kind === 'planDiff' && display.artifactId === next.artifactId && display.content === next.before) {
      display = { ...display, title: next.title, content: next.after }
    } else if (display?.kind === 'planDiff' && next.kind === 'planDiff' && display.artifactId === next.artifactId && display.after === next.before) {
      display = { ...next, before: display.before, beforeTitle: display.beforeTitle }
    } else if (display?.kind === 'chapterDiff' && next.kind === 'chapterDiff' && display.chapterId === next.chapterId
      && display.after === next.before && display.appliedDirectly === next.appliedDirectly) {
      display = { ...next, before: display.before }
    } else display = next
  }
  return display
}

/** Render successive segments of one file with the ordinary one-call UI.
 * The store, receipt keys, event order and persisted calls remain authoritative. */
export function presentWriteBatches(group: ActivityGroup, runActive: boolean): ActivityGroup {
  const anchors = group.writeSegments
  if (!anchors) return group
  const batches = new Map<string, ActivityCall[]>()
  group.calls.forEach((call, i) => {
    const anchor = anchors.get(group.callKeys[i])
    if (!anchor) return
    const writes = batches.get(anchor)
    if (writes) writes.push(call)
    else batches.set(anchor, [call])
  })
  const calls: ActivityCall[] = [], callKeys: string[] = []
  let stageStart = 0
  let unsettled = group.unsettled
  group.calls.forEach((call, i) => {
    const key = group.callKeys[i]
    if (i === group.stageStart) stageStart = calls.length
    const anchor = anchors.get(key)
    if (anchor && anchor !== key) return
    const writes = batches.get(key)
    if (writes) {
      const last = writes.at(-1)!
      const unresolved = group.unsettled && writes.includes(group.unsettled) ? group.unsettled : undefined
      const latest = unresolved ?? last
      const finished = !writeBatchId(last) || (last.args as { writeBatchFinal?: unknown } | null)?.writeBatchFinal === true
      const pending = latest.status === 'running' || latest.status === 'success' && !finished
      const showRunning = pending && runActive && !group.closed && !group.completed
      // Progress belongs to the active segment. The file detail keeps the
      // cumulative receipt until another segment actually succeeds.
      const display = batchWriteDisplay(writes)
      call = { ...latest, toolName: call.toolName, callId: call.callId, title: call.title,
        status: showRunning ? 'running' : latest.status, display,
        partialWrite: Boolean(display && !showRunning && (latest.status !== 'success' || pending)) }
      if (unresolved || showRunning || call.partialWrite) unsettled = call
    }
    callKeys.push(key)
    calls.push(call)
  })
  return { ...group, calls, callKeys, stageStart, unsettled, unfinished: group.unfinished || Boolean(unsettled) }
}

function canGroup(current: ActivityGroup, next: ActivityCall, afterText: boolean): boolean {
  const first = current.calls[current.stageStart]
  const family = activityFamilies.get(first.toolName)
  if (afterText) return family === 'cover' && first.toolName === 'cover_prompt_set' && next.toolName === 'cover_generate'
  if (family === 'chapter-body') {
    const chapterId = activityChapterId(next)
    return activityFamilies.get(next.toolName) === family && chapterId !== undefined && chapterId === activityChapterId(first)
  }
  if (creationReadLabels.has(getAgentToolPresentation(first.toolName).label)
    && creationReadLabels.has(getAgentToolPresentation(next.toolName).label)) return true
  return first.toolName === next.toolName || family !== undefined && family === activityFamilies.get(next.toolName)
}

/** Only presentation is grouped. Individual tool receipts retain their identity
 * and order, even when a preview is upgraded or a result is replayed. */
// A rejected input has no effect. Only join the immediately following
// correction from the same run, never two successful actions or distinct targets.
function correctsInput(previous: ActivityCall, next: ActivityCall) {
  if (!previous.argumentRejected || previous.status !== 'failed' || previous.toolName !== next.toolName) return false
  const before = previous.args as Record<string, unknown> | null
  const after = next.args as Record<string, unknown> | null
  return !Object.keys(before ?? {}).some(key => /Id$/u.test(key) && before?.[key] && after?.[key] && before[key] !== after[key])
}

// A concrete delivery keeps its receipt while the panel takes over the wait.
// Reading a chapter returns a reference too, but the visible step is still a lookup.
function keepsReceipt(call: ActivityCall) {
  if (call.preparing || call.status !== 'success' || call.partialWrite) return false
  if (writeBatchId(call) && (call.args as { writeBatchFinal?: boolean }).writeBatchFinal !== true) return false
  const display = call.display
  return call.toolName === 'ask_user' || display?.kind === 'question'
    || display?.kind === 'chapterDiff' || display?.kind === 'chapterRef' && call.toolName !== 'chapter_read'
    || display?.kind === 'qualityReport' || display?.kind === 'reviewBatch'
    || display?.kind === 'storyCompiler' && display.phase === 'check'
    || display?.kind === 'planDiff' || display?.kind === 'planFile' && call.toolName !== 'plan_read'
    || display?.kind === 'exportReady'
}

export function projectActivityGroups(messages: readonly Pick<AgentUIMessage, 'id' | 'role' | 'runId' | 'goalId' | 'parts' | 'runTiming' | 'completedAt' | 'goalContinuation' | 'liveInput'>[]) {
  const byMessage = new Map<string, Map<string, ActivityGroup>>()
  const reportsByMessage = new Map<string, Map<number, ActivityReport>>()
  const runningByRun = new Map<string, ActivityGroup>()
  const activeByRun = new Map<string, ActivityGroup>()
  const authorSpokeByRun = new Set<string>()
  const savedReplyByRun = new Map<string, string>()
  const lastGroupByRun = new Map<string, ActivityGroup>()
  const groups: Array<{ group: ActivityGroup; scope: string }> = []
  const seen = new Map<string, { group?: ActivityGroup; calls: ActivityCall[]; index: number }>()
  const branches = new Map<string, ActivityCall[]>()
  const transcript = messages.map(message => {
    const parts = message.role === 'assistant'
      ? projectAgentAuthorParts(message.parts.filter(part => part.type !== 'reasoning'), false, { includePreparing: true })
      : []
    return {
      message,
      // Durable provider turns record one top-level operation at a time. The
      // turn's message can contain many sequential operations and reports.
      serial: /^(?:dm|live-reply)-[a-f0-9]{48}$/u.test(message.id),
      scope: JSON.stringify([message.runTiming?.scopeId ?? message.runId, message.goalId ?? null]),
      parts,
      // In-task conversation leaves the original write in place. A reply
      // with an actual tool call still projects its own tool receipt.
      interjection: message.liveInput || message.id.startsWith('live-reply-') && !parts.some(part => part.type === 'tool-call'),
    }
  })
  const callIdentity = (scope: string, messageId: string, part: ActivityCall) => JSON.stringify([scope, messageId, part.subagentCallId ?? null, part.callId])
  // Parameter deltas can describe several proposed calls in the same provider
  // turn. Only call/result events establish which operations have started.
  const reportedCalls = new Map<string, { scope: string; status: ActivityCall['status'] }>()
  for (const { message, scope, parts } of transcript) {
    for (const part of parts) {
      if (part.type !== 'tool-call' || part.preparing) continue
      const id = callIdentity(scope, message.id, part)
      if (part.status !== 'running' || !reportedCalls.has(id)) reportedCalls.set(id, { scope, status: part.status })
    }
  }
  const executingScopes = new Set([...reportedCalls.values()].filter(call => call.status === 'running').map(call => call.scope))
  const displayedPreparations = new Set<string>()
  const completedRuns = new Set<string>()
  const pausedRuns = new Map<string, boolean>()
  const runByScope = new Map<string, string>()
  let current: ActivityGroup | undefined
  let previousScope: string | undefined
  let publicTextSinceAction = false
  let hasPublicReport = false
  let hasActivityTitle = false
  let stageReports: ActivityReport[] = []
  let previousCall: { runId: string; messageId: string; group: ActivityGroup; key: string; wasRead: boolean; reports: ActivityReport[] } | undefined
  let openWrite: { call: ActivityCall; owner: NonNullable<typeof previousCall> } | undefined
  let proposedTitle: string | undefined

  for (const { message, scope, parts, interjection, serial } of transcript) {
    if (interjection) continue
    const newAuthorMessage = message.role !== 'assistant' && !message.goalContinuation
    if (newAuthorMessage && scope === previousScope && current) current.closed = true
    if (newAuthorMessage || scope !== previousScope) {
      current = undefined
      publicTextSinceAction = false
      hasPublicReport = false
      hasActivityTitle = false
      stageReports = []
      previousCall = undefined
      openWrite = undefined
      proposedTitle = undefined
    }
    previousScope = scope
    if (message.role !== 'assistant') continue

    const sourceRunId = message.runTiming?.sourceRunId ?? message.runId
    runByScope.set(scope, sourceRunId)
    // Resumes share the durable scope but have their own completion witness.
    // A message's old timestamp cannot override an explicitly open run timing.
    const completedAt = message.runTiming?.completedAt !== undefined ? message.runTiming.completedAt : message.completedAt
    if (completedAt) completedRuns.add(sourceRunId)
    if (message.runTiming && message.runTiming.status !== 'unknown') pausedRuns.set(sourceRunId, message.runTiming.status === 'paused')
    const messageGroups = new Map<string, ActivityGroup>()
    byMessage.set(message.id, messageGroups)
    let textIndex = 0
    for (const part of parts) {
      if (part.type !== 'tool-call') {
        if (part.type === 'context-compaction') {
          if (current) current.closed = true
          current = undefined
          previousCall = undefined
          openWrite = undefined
          proposedTitle = undefined
          stageReports = []
          publicTextSinceAction = false
          hasPublicReport = false
          hasActivityTitle = false
        }
        if (part.type === 'activity-title') {
          proposedTitle = visibleAgentActivityTitle(part.title)
          if (proposedTitle) hasActivityTitle = true
        }
        else if (part.type === 'text') {
          if (current) {
            const reports = reportsByMessage.get(message.id) ?? new Map<number, ActivityReport>()
            const terminal = part.afterTools === true
            const report: ActivityReport = { id: JSON.stringify([message.id, textIndex]), text: part.text,
              group: current, terminal, waitForTools: terminal && (current.serial
                ? current.calls.some(call => call.status === 'running' && !call.preparing) : executingScopes.has(scope)) }
            reports.set(textIndex, report)
            reportsByMessage.set(message.id, reports)
            if (terminal) { current.closed = true; openWrite = undefined }
            else {
              stageReports.push(report)
              if (previousCall?.group === current) previousCall.reports.push(report)
            }
          }
          textIndex++
          publicTextSinceAction ||= !part.afterTools
          hasPublicReport = true
          authorSpokeByRun.add(sourceRunId)
        }
        continue
      }
      const identity = callIdentity(scope, message.id, part)
      if (part.preparing) {
        if (part.subagentCallId || reportedCalls.has(identity) || executingScopes.has(scope) || displayedPreparations.has(scope)) continue
        displayedPreparations.add(scope)
      }
      const prior = seen.get(identity)
      if (prior) {
        const original = prior.calls[prior.index]
        if (original.status === 'running' || part.status !== 'running') prior.calls[prior.index] = part
        if (prior.group) messageGroups.set(part.callId, prior.group)
        continue
      }
      if (part.subagentCallId) {
        const parentKey = JSON.stringify([scope, message.id, null, part.subagentCallId])
        const calls = branches.get(parentKey) ?? []
        branches.set(parentKey, calls)
        seen.set(identity, { calls, index: calls.length })
        calls.push(part)
        continue
      }

      if (current && !current.closed && current.runId === message.runId && previousCall?.group === current
        && previousCall.messageId !== message.id && correctsInput(current.calls.at(-1)!, part)) {
        const index = current.calls.length - 1
        current.calls[index] = part
        current.receiptKeys.push(JSON.stringify([message.id, null, part.callId]))
        seen.set(identity, { group: current, calls: current.calls, index })
        messageGroups.set(part.callId, current)
        previousCall.messageId = message.id
        publicTextSinceAction = false
        proposedTitle = undefined
        continue
      }
      const nextStage = getAgentToolPresentation(part.toolName)
      const openBatch = openWrite?.owner.runId === sourceRunId ? openWrite : undefined
      const writeRelation = openBatch ? sectionWriteRelation(openBatch.call, part)
        : current && !current.closed && previousCall?.runId === sourceRunId ? sectionWriteRelation(current.calls.at(-1), part) : undefined
      // A report is visible prose, not a new file. Keep the original write row
      // for a verified append, even after an intervening read or correction.
      const serialStep = serial || current?.serial
      const startsReportedStep = serialStep && publicTextSinceAction && writeRelation !== 'continued'
      const batch = openBatch
      const relation = writeRelation
      if (relation === 'unbound') continue
      if (batch && relation === 'continued' && current !== batch.owner.group) {
        // A version check between chunks stays a separate read. The next
        // explicit append updates the original file operation in place.
        if (current) current.closed = true
        current = batch.owner.group
        current.closed = false
        previousCall = batch.owner
      }
      const leavingBatch = batch && current === batch.owner.group && relation !== 'continued'
      if (!serialStep && batch && relation !== 'continued' && nextStage.phase !== 'read') batch.owner.group.closed = true
      const changesStage = current && (publicTextSinceAction || previousCall?.messageId !== message.id && ['save', 'write', 'revise'].includes(nextStage.phase))
        && !sameAgentToolStage(getAgentToolPresentation(current.calls[current.stageStart].toolName), nextStage)
      // A batch has a specific check and coverage headline. A neighboring
      // check or edit must not replace it, even under one authored activity title.
      const separatesReviewBatch = part.toolName === 'chapter_review_batch' || current?.calls.at(-1)?.toolName === 'chapter_review_batch'
      const title = relation === 'continued' ? current?.title : (serial ? undefined : proposedTitle) ?? (changesStage || separatesReviewBatch ? undefined : current?.title)
      const separate = relation !== 'continued' && (title ? title !== current?.title : current && (changesStage || !canGroup(current, part, publicTextSinceAction)))
      if (!serial && !part.preparing && current?.title && !current.closed && !separate && nextStage.phase === 'read'
        && previousCall?.group === current && previousCall.wasRead && previousCall.reports.length) {
        for (const report of previousCall.reports) report.followingCallId = part.callId
        current.reportsAfterCall.set(previousCall.key, previousCall.reports)
      }
      // Related calls without a report belong to the same step. The progressing
      // receipt updates its label while earlier calls stay in the details.
      const previousTool = current?.calls.at(-1)
      const previousStage = previousTool && getAgentToolPresentation(previousTool.toolName)
      // A review has its own revision and verdict, even without a spoken transition.
      const reviewBoundary = previousStage && (previousStage.phase === 'review' || nextStage.phase === 'review')
        && previousStage.label !== nextStage.label
      const afterChapterChange = previousTool?.display?.kind === 'chapterDiff' && nextStage.phase === 'read'
      // A mixed search/save group otherwise shows only the last card's title.
      const memoryBoundary = previousTool?.toolName === 'memory_search' && part.toolName === 'memory_save'
      const startsStep = serialStep ? relation === 'different' || startsReportedStep || reviewBoundary || afterChapterChange || memoryBoundary
        : leavingBatch || relation === 'different' || separatesReviewBatch || separate && (stageReports.some(report => !report.followingCallId) || !hasPublicReport && !hasActivityTitle)
      if (!current || current.closed || startsStep) {
        if (current && !(leavingBatch && nextStage.phase === 'read')) current.closed = true
        current = { id: JSON.stringify([message.id, part.callId]), runId: message.runId, messageId: message.id,
          firstCallId: part.callId, calls: [], callKeys: [], receiptKeys: [], stageStart: 0, childrenByCall: new Map(), reportsAfterCall: new Map(), ...(serial ? { serial: true } : title ? { title } : {}) }
        groups.push({ group: current, scope })
        stageReports = []
      } else if (!serialStep && separate && (changesStage || proposedTitle)) {
        current.title = title
        current.stageStart = current.calls.length
        current.readLabel = undefined
        stageReports = []
      }
      const group = current
      if (group.serial && proposedTitle) group.authoredTitle = proposedTitle
      proposedTitle = undefined
      publicTextSinceAction = false
      if (writeBatchId(part) || relation === 'continued') {
        group.writeSegments ??= new Map()
        const writeOwner = batch?.owner ?? previousCall
        if (relation === 'continued' && writeOwner?.group === group) {
          const firstKey = group.writeSegments.get(writeOwner.key) ?? writeOwner.key
          group.writeSegments.set(firstKey, firstKey)
          group.writeSegments.set(identity, firstKey)
          for (const report of stageReports) report.beforeWriteSegment = true
          stageReports = []
        } else group.writeSegments.set(identity, identity)
      }
      const first = group.calls[group.stageStart]
      if (!group.title && first) {
        const next = getAgentToolPresentation(part.toolName)
        const firstTool = getAgentToolPresentation(first.toolName)
        if (next.phase !== 'read') group.readLabel = undefined
        else if (firstTool.label !== next.label && group.calls.slice(group.stageStart).every(call => getAgentToolPresentation(call.toolName).phase === 'read')) {
          group.readLabel = '查看创作资料'
        }
      }
      if (part.toolName === 'subagent_run' || part.toolName === 'subagent_delegate') {
        const calls = branches.get(identity) ?? []
        group.childrenByCall.set(identity, calls)
        branches.set(identity, calls)
      }
      seen.set(identity, { group, calls: group.calls, index: group.calls.length })
      group.calls.push(part)
      group.callKeys.push(identity)
      group.receiptKeys.push(JSON.stringify([message.id, null, part.callId]))
      if (!part.preparing) {
        previousCall = { runId: sourceRunId, messageId: message.id, group, key: identity, wasRead: nextStage.phase === 'read', reports: [] }
        if (nextStage.phase !== 'read') openWrite = writeBatchId(part) && (part.args as { writeBatchFinal?: unknown })?.writeBatchFinal !== true
          ? { call: part, owner: previousCall } : undefined
      }
      messageGroups.set(part.callId, group)
    }
  }
  const chaptersByScope = new Map<string, Map<string, number>>()
  for (const { group, scope } of groups) {
    const chapters = chaptersByScope.get(scope) ?? new Map<string, number>()
    chaptersByScope.set(scope, chapters)
    for (const part of [...group.calls, ...[...group.childrenByCall.values()].flat()]) {
      const version = observedChapterVersion(part)
      if (version) chapters.set(version.chapterId, Math.max(version.revision, chapters.get(version.chapterId) ?? version.revision))
      if (part.display?.kind === 'reviewBatch') {
        for (const chapter of part.display.chapters) {
          if (chapter.status === 'complete') chapters.set(chapter.chapterId, Math.max(chapter.revision, chapters.get(chapter.chapterId) ?? chapter.revision))
        }
      }
    }
  }
  const recovered = recoveredDurableCalls(groups)
  for (const { group, scope } of groups) {
    const sourceRunId = runByScope.get(scope) ?? group.runId
    lastGroupByRun.set(sourceRunId, group)
    if (group.calls.some(part => part.status === 'running')) runningByRun.set(sourceRunId, group)
    const chapters = chaptersByScope.get(scope)
    group.reviewChapterRevisions = chapters
    const stale = new Set(group.calls.filter(part => {
      const review = activityReviewVersion(part)
      return activityReviewProblem(part) === 'stale' || review && (chapters?.get(review.chapterId) ?? review.revision) > review.revision
    }))
    group.staleReviewCalls = stale
    const stageCalls = group.calls.slice(group.stageStart)
    group.unsettled = findUnsettledCall(stageCalls, stale, recovered)
    group.retriedBy = recovered.get(stageCalls.at(-1)!)
    group.unfinished = Boolean(group.unsettled) || group.calls.some(part => !part.preparing && part.status === 'running') || stageCalls.every(part => part.preparing)
    group.completed = completedRuns.has(sourceRunId)
    group.paused = pausedRuns.get(sourceRunId)
    for (const part of group.calls) {
      const reply = savedReply(part)
      if (reply) savedReplyByRun.set(group.runId, reply)
    }
  }
  for (const [runId, group] of runningByRun) activeByRun.set(runId, group)

  const continuingByRun = new Map<string, ActivityGroup>()
  const waitingAfterFailureByRun = new Set<string>()
  for (const { message, parts, interjection } of transcript) {
    if (interjection) continue
    const runId = message.runTiming?.sourceRunId ?? message.runId
    if (message.role !== 'assistant') {
      if (!message.goalContinuation) {
        if (!runningByRun.has(runId)) activeByRun.delete(runId)
        continuingByRun.delete(runId)
        waitingAfterFailureByRun.delete(runId)
      }
      continue
    }
    const hidden = activityReportVisibility(reportsByMessage.get(message.id), true)?.hidden
    const messageGroups = byMessage.get(message.id)
    let textIndex = 0
    for (const part of parts) {
      if (part.type === 'tool-call' && !part.subagentCallId) {
        const group = messageGroups?.get(part.callId)
        if (!group) continue
        if (!runningByRun.has(runId)) {
          if (group.title && !group.closed && !group.completed && !keepsReceipt(part)) activeByRun.set(runId, group)
          else activeByRun.delete(runId)
        }
        if (!part.preparing && hasActivityFailure(part) && !runningByRun.has(runId) && !completedRuns.has(runId)) {
          waitingAfterFailureByRun.add(runId)
        } else waitingAfterFailureByRun.delete(runId)
        // Only the most recent visible action can carry the wait for the next
        // step. Keep failures and individual tool receipts in their real state.
        if (!keepsReceipt(part) && !group.closed && !group.completed && !group.unfinished
          && !runningByRun.has(runId) && part.status === 'success') continuingByRun.set(runId, group)
        else continuingByRun.delete(runId)
      } else if (part.type === 'context-compaction' || (part.type === 'text' && !hidden?.has(textIndex))) {
        continuingByRun.delete(runId)
        waitingAfterFailureByRun.delete(runId)
      }
      if (part.type === 'text') textIndex++
    }
  }
  return { byMessage, reportsByMessage, runningByRun, activeByRun, continuingByRun, waitingAfterFailureByRun, authorSpokeByRun, savedReplyByRun, lastGroupByRun }
}
