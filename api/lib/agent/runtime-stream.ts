import { historyFrame } from './stream-sync.js'
import type { ChapterSnapshot } from './chapter-preview.js'
import { readAgentWait, type AgentWait } from './runtime-wait.js'
import type { AgentStreamEvent } from '../../../shared/contracts/index.js'
import { omitAgentCreditAmounts } from '../public-credit-privacy.js'
import { publicAgentProgressEvent } from '../../../shared/agent-progress.js'
import { publicReviewExecution } from '../../../shared/review-lifecycle.js'
import { setTimeout as delay } from 'node:timers/promises'
import type { Response } from 'express'
import { publishDurableEvents, loadDurableEvents, isDurablePauseResumed } from './runtime-event-projection.js'
import { loadMessageTimings } from './message-timing.js'
import { prisma } from '../prisma.js'
import { runtimeError } from './runtime-common.js'
import type { AgentRunTiming } from '../../../shared/contracts/index.js'

const publishing = new Map<string, ReturnType<typeof publishDurableEvents>>()
function publishForReaders(userId: string, runId: string) {
  const key = JSON.stringify([userId, runId])
  const pending = publishing.get(key)
  if (pending) return pending
  const work = publishDurableEvents(userId, runId, 200).finally(() => publishing.delete(key))
  publishing.set(key, work)
  return work
}

/** DB-backed live/replay; no process-local bus or synthetic failure fallback. */
export async function streamDurableRun(userId: string, runId: string, sinceSeq: number, res: Response, sessionId?: string, syncing = false, pulse = false): Promise<void> {
  // Ordinary callers supply the session after authenticating the run. Confirm
  // its cursor without waiting behind the projection lock just to open SSE.
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) return runtimeError('RUNTIME_INPUT_INVALID', '事件游标无效。')
  if (sessionId && sinceSeq > 0 && !await prisma.agentRunEvent.findUnique({
    where: { runId_seq: { runId, seq: sinceSeq } }, select: { id: true },
  })) return runtimeError('RUNTIME_EVENT_CURSOR_AHEAD', '事件游标超过已保存位置，请重新同步当前任务。')
  const verifiedPage = sessionId ? undefined : await readPage()
  const session = sessionId ?? (await prisma.agentRun.findFirst({ where: { id: runId, userId }, select: { sessionId: true } }))?.sessionId
  async function readPage() {
    await publishForReaders(userId, runId)
    return loadDurableEvents(userId, runId, sinceSeq)
  }
  const readTiming = async (): Promise<AgentRunTiming | null> => {
    const timings = session ? await loadMessageTimings(userId, session, [runId]).catch(() => null) : null
    const timing = timings?.get(runId)
    return timing?.sourceRunId === runId ? timing : null
  }
  const controller = new AbortController()
  const closed = () => controller.abort()
  res.once('close', closed)
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  const write = async (data: string) => {
    if (controller.signal.aborted || res.writableEnded || res.destroyed) return false
    if (!res.write(data)) {
      // One bounded batch in memory; never continue polling while client is blocked.
      await new Promise<void>(resolve => {
        const timeout = setTimeout(() => controller.abort(), 30000)
        timeout.unref?.()
        const finish = () => { clearTimeout(timeout); res.off('drain', finish); controller.signal.removeEventListener('abort', finish); resolve() }
        res.once('drain', finish)
        controller.signal.addEventListener('abort', finish, { once: true })
        if (controller.signal.aborted || res.writableEnded || res.destroyed) finish()
      })
    }
    ;(res as Response & { flush?: () => void }).flush?.()
    return !controller.signal.aborted
  }
  const ping = pulse ? 'event: agent_ping\ndata: 1\n\n' : ': ping\n\n'
  let cursor = sinceSeq, lastPing = Date.now()
  let clockObserved = false
  let waiting: AgentWait | null | undefined
  let lastDraft = '', sentLength = 0
  let firstPoll = true
  try {
    if (pulse && !await write(ping)) return
    let page = verifiedPage ?? await readPage()
    while (!controller.signal.aborted && !res.writableEnded && !res.destroyed) {
      if (Date.now() - lastPing >= 20_000) {
        if (!await write(ping)) return
        lastPing = Date.now()
      }
      const restored: AgentStreamEvent[] = []
      if (page.length === 0 && cursor > 0) {
        const previous = (await loadDurableEvents(userId, runId, cursor - 1, 1))[0]
        if (previous?.seq === cursor && (previous.type === 'run.paused' && !await isDurablePauseResumed(userId, runId, previous.seq) || previous.type === 'run.finished'
          || (previous.type === 'error' && !previous.recoverable))) return
      }
      let timing: AgentRunTiming | null | undefined
      let sentTiming = false
      for (const event of page) {
        if (event.type === 'run.paused' && await isDurablePauseResumed(userId, runId, event.seq)) { cursor = event.seq; continue }
        const boundary = event.type === 'run.started' || event.type === 'run.question_wait' || event.type === 'run.paused'
          || event.type === 'run.finished' || event.type === 'error' && !event.recoverable
        // The durable model scheduling frame is projected before supplier output.
        const activation = !clockObserved && !sentTiming && event.type === 'execution.progress'
        if ((boundary || activation) && timing === undefined) timing = await readTiming()
        if (timing && (timing.activeSince || timing.status === 'finished' || timing.status === 'waiting')) clockObserved = true
        const visible = publicAgentProgressEvent(publicReviewExecution(boundary || activation ? { ...event, durableTiming: timing ?? null } : event))
        if (boundary || activation) sentTiming = true
        if (syncing) restored.push(visible)
        else if (!await write(`id: ${visible.seq}\nevent: ${visible.type}\ndata: ${JSON.stringify(visible, omitAgentCreditAmounts)}\n\n`)) return
        cursor = event.seq
        if (event.type === 'run.paused' || event.type === 'run.finished' || (event.type === 'error' && !event.recoverable)) {
          if (syncing) await write(historyFrame(runId, restored, true))
          return
        }
      }
      if (syncing) {
        const done = page.length < 200
        if (!await write(historyFrame(runId, restored, done))) return
        if (!done) {
          // Drain already projected pages first. No re-projection or idle poll per page.
          page = await loadDurableEvents(userId, runId, cursor)
          continue
        }
        syncing = false
      }
      let preview: { id: string; snapshot: ChapterSnapshot } | undefined
      const reason = await readAgentWait(prisma, runId, { userId, receive(id, snapshot) { preview = { id, snapshot } } })
      if (preview) {
        const { id, snapshot: { callId, messageId, draft, preface } } = preview
        // A chapter id/title can arrive after content in streamed arguments.
        // A new binding must start at zero, even for an unchanged text length.
        const key = JSON.stringify([id, messageId, callId, draft.toolName, draft.targetId, draft.title])
        const offset = key === lastDraft ? sentLength : 0
        if (draft.content.length > offset) {
          const data = { runId, callId, messageId, offset, restored: firstPoll, ...(!offset && preface ? { preface } : {}), draft: {
            kind: 'chapter', toolName: draft.toolName, targetId: draft.targetId, title: draft.title, content: draft.content.slice(offset),
          } }
          if (!await write(`event: chapter.preview\ndata: ${JSON.stringify(data)}\n\n`)) return
          lastDraft = key
          sentLength = draft.content.length
        }
      }
      firstPoll = false
      if (waiting !== reason) {
        if (!await write(`event: agent_wait\ndata: ${JSON.stringify({ runId, reason })}\n\n`)) return
        waiting = reason
      }
      if (!page.length) await delay(preview ? 500 : 1000, undefined, { signal: controller.signal })
      if (controller.signal.aborted) return
      await publishForReaders(userId, runId)
      page = await loadDurableEvents(userId, runId, cursor)
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      // Closing permits client reconnect to the same saved cursor; no fake terminal event.
      res.destroy(error instanceof Error ? error : undefined)
    }
  } finally {
    controller.abort()
    res.off('close', closed)
    if (!res.writableEnded && !res.destroyed) res.end()
  }
}
