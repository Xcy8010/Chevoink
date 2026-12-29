import { publicAgentProgressEvent } from '../../../shared/agent-progress.js'
import { publicReviewExecution } from '../../../shared/review-lifecycle.js'
import type { AgentStreamEvent, AgentStreamEventBody } from '../../../shared/contracts/index.js'
import { prisma } from '../prisma.js'
import { z } from 'zod'
import { privateJournalType, readJournalEvent } from './event-archive-codec.js'
import { studioEventsCommitted, type StudioSession } from './studio-events.js'
import type { AgentRun, Prisma } from '@prisma/client'

/**
 * run 级事件总线：发射 + 持久化 + SSE 桥接（plan/13 §4.6）。
 * - 所有事件按 seq 自增，写入 AgentRunEvent（replay/重连数据源）
 * - live 订阅者实时收到事件；重连用 Last-Event-ID 从 seq+1 续传
 * - 持久化走批量队列，避免 text.delta 高频事件逐条写库
 */

export const legacyExecutionFailureNotice = '任务执行遇到内部异常，已停止后续操作；已保存内容保留，请核对状态后再继续。'
type StoredNoticeEvent = { runId: string; seq: number; type: string; payload: unknown; run?: { errorMessage: string | null } }
type ServerRunNotice = { text: string; status: 'paused' | 'failed' | 'cancelled' }

/** Recognize the old server's adjacent start/text/stop transaction. This is a
 * display projection only; original messages and failure receipts stay intact. */
export function serverRunNotices(events: readonly StoredNoticeEvent[]): Map<string, ServerRunNotice> {
  const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const positions = new Map(events.map(event => [`${event.runId}:${event.seq}`, event])), notices = new Map<string, ServerRunNotice>()
  for (const event of events) {
    if (event.type !== 'text.final') continue
    const body = object(event.payload), before = positions.get(`${event.runId}:${event.seq - 1}`), after = positions.get(`${event.runId}:${event.seq + 1}`)
    const start = object(before?.payload), end = object(after?.payload)
    if (before?.type !== 'message.start' || start.role !== 'assistant' || start.messageId !== body.messageId
      || typeof body.messageId !== 'string' || typeof body.text !== 'string' || !body.text || body.asReasoning !== false) continue
    const status = after?.type === 'run.paused' ? 'paused'
      : after?.type === 'run.finished' && (end.status === 'failed' || end.status === 'cancelled') ? end.status : null
    const reason = event.run?.errorMessage ?? after?.run?.errorMessage
    const serverText = body.text === legacyExecutionFailureNotice || Boolean(reason && (body.text === reason
      || body.text === reason + '已保存的内容保留，本次工作尚未完成。'))
    if (status && serverText && end.outcome === undefined) notices.set(body.messageId, { text: body.text, status })
  }
  return notices
}

export async function loadServerRunNotices(userId: string, runIds: string[]) {
  if (!runIds.length) return new Map<string, ServerRunNotice>()
  const scope = { runId: { in: [...new Set(runIds)] }, run: { userId, runtimeProtocolVersion: 0, taskRootId: null } }
  const select = { runId: true, seq: true, type: true, payload: true, run: { select: { errorMessage: true } } } as const
  const endings = (await prisma.agentRunEvent.findMany({ where: { ...scope, type: { in: ['run.paused', 'run.finished'] } }, select }))
    .filter(event => event.type === 'run.paused' || ['failed', 'cancelled'].includes(String((event.payload as Record<string, unknown>)?.status)))
  if (!endings.length) return new Map<string, ServerRunNotice>()
  const neighbors = await prisma.agentRunEvent.findMany({ where: { ...scope, type: { in: ['message.start', 'text.final'] },
    OR: endings.map(event => ({ runId: event.runId, seq: { in: [event.seq - 2, event.seq - 1].filter(seq => seq > 0) } })) }, select })
  return serverRunNotices([...endings, ...neighbors])
}

export function publicRunEvent(event: AgentStreamEvent, notices: ReadonlyMap<string, ServerRunNotice>): AgentStreamEvent {
  const notice = event.type === 'text.final' ? notices.get(event.messageId) : null
  if (event.type === 'text.final' && notice?.text === event.text && notice.status === 'cancelled') return { ...event, text: '' }
  if (event.type === 'text.final' && notice?.text === event.text) return {
    seq: event.seq, runId: event.runId, ts: event.ts, type: 'error', code: `run_${notice.status}`,
    message: notice.text, recoverable: notice.status === 'paused',
  }
  return publicAgentProgressEvent(publicReviewExecution(event))
}

type EventListener = (event: AgentStreamEvent) => void

export class RunEventBus {
  readonly runId: string
  private seq = 0
  private history: AgentStreamEvent[] = []
  // Only the latest parameter preview per call is retained for live reconnects, never journaled.
  private previews = new Map<string, AgentStreamEvent>()
  private listeners = new Set<EventListener>()
  private pendingPersist: AgentStreamEvent[] = []
  private flushPromise: Promise<void> | null = null
  private closed = false
  private committingTerminal = false
  private terminalWrite: Promise<unknown> | null = null

  private readonly studio?: StudioSession

  constructor(runId: string, initialSeq = 0, studio?: StudioSession) {
    if (!Number.isSafeInteger(initialSeq) || initialSeq < 0) throw new Error('无效的事件序号')
    this.runId = runId
    this.seq = initialSeq
    this.studio = studio
  }

  emit(body: AgentStreamEventBody): AgentStreamEvent {
    if (this.closed || this.committingTerminal) {
      throw new Error(`事件总线已关闭：${this.runId}`)
    }

    const event: AgentStreamEvent = {
      seq: ++this.seq,
      runId: this.runId,
      ts: new Date().toISOString(),
      ...body,
    }

    this.reconcilePreviews(event)
    this.history.push(event)
    this.pendingPersist.push(event)
    // Live delivery is non-blocking; flush logs a sanitized failure and retains
    // the batch. close/dispose still observe rejection instead of claiming success.
    void this.flush().catch(() => {})

    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // 单个订阅者异常不影响其他订阅者
      }
    }

    return event
  }

  /** Only the legacy start transaction uses this: its status CAS and exact
   * event already committed together. Publish without another seq or DB write. */
  publishPersistedStart(event: Extract<AgentStreamEvent, { type: 'run.started' }>): void {
    if (this.closed || this.committingTerminal || event.runId !== this.runId || event.type !== 'run.started'
      || event.seq !== this.seq + 1 || !Number.isSafeInteger(event.seq) || event.seq > 2147483647
      || this.pendingPersist.length || this.flushPromise) throw new Error('已持久启动事件不匹配当前事件顺序')
    this.seq = event.seq
    this.history.push(event)
    studioEventsCommitted(this.studio, [event])
    for (const listener of this.listeners) {
      try { listener(event) } catch { /* Publication cannot undo committed start. */ }
    }
  }

  /**
   * 高频预览事件仅保留最新一份用于 SSE 重连。工具正文参数可能每几个 token 更新一次，
   * 不写 agent_run_events，避免把同一篇正文的所有中间副本反复落库；正式 tool.call/result 仍完整持久化。
   */
  emitTransient(body: AgentStreamEventBody): AgentStreamEvent {
    if (this.closed || this.committingTerminal) throw new Error(`事件总线已关闭：${this.runId}`)
    const event: AgentStreamEvent = { seq: ++this.seq, runId: this.runId, ts: new Date().toISOString(), ...body }
    this.reconcilePreviews(event)
    if (event.type === 'tool.delta') {
      this.previews.delete(event.callId)
      this.previews.set(event.callId, event)
      if (this.previews.size > 16) this.previews.delete(this.previews.keys().next().value!)
    }
    for (const listener of this.listeners) {
      try { listener(event) } catch { /* 单个订阅者异常不影响其它订阅者 */ }
    }
    return event
  }

  /** 订阅事件：先补发 sinceSeq 之后的内存历史，再接 live 流 */
  subscribe(listener: EventListener, sinceSeq = 0): () => void {
    // Seek in the ordered journal before merging its suffix with the bounded previews.
    const previews = [...this.previews.values()].filter(event => event.seq > sinceSeq).sort((a, b) => a.seq - b.seq)
    const end = this.history.length
    let index = 0
    let high = end
    while (index < high) {
      const mid = Math.floor((index + high) / 2)
      if (this.history[mid].seq <= sinceSeq) index = mid + 1
      else high = mid
    }
    let preview = 0
    while (index < end || preview < previews.length) {
      const next = previews[preview]
      const event = next && (index === end || next.seq < this.history[index].seq) ? previews[preview++] : this.history[index++]
      try { listener(event) } catch { /* A failed reader cannot interrupt another device. */ }
    }

    if (!this.closed) this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  get lastSeq(): number {
    return this.seq
  }

  /** A server admission must be durable before it can authorize paid work. */
  async persist(): Promise<void> {
    await this.flush()
  }

  /** State and terminal journal entry share one transaction. Publication stays
   * with the caller so existing post-run housekeeping retains its ordering. */
  async commitTerminal<T>(body: Extract<AgentStreamEventBody, { type: 'run.finished' | 'run.paused' }>,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    preceding: Array<Extract<AgentStreamEventBody, { type: 'message.start' | 'text.final' | 'error' }>> = [], options?: { timeout?: 20000 }): Promise<{ result: T; publish: () => void }> {
    if (this.closed || this.committingTerminal) throw new Error(`事件总线已关闭：${this.runId}`)
    this.committingTerminal = true
    try {
      await this.flush()
      if (this.seq + preceding.length >= 2147483647) throw new Error('事件序号已达上限，不能回绕')
      const events: AgentStreamEvent[] = [...preceding, body].map(item => ({ ...structuredClone(item), runId: this.runId, seq: ++this.seq, ts: new Date().toISOString() }))
      const transaction = prisma.$transaction(async tx => {
        const value = await work(tx)
        for (const event of events) await tx.agentRunEvent.create({ data: { runId: this.runId, seq: event.seq, type: event.type, payload: event as object } })
        return value
      }, options)
      this.terminalWrite = transaction
      const result = await transaction
      studioEventsCommitted(this.studio, events)
      let published = false
      return { result, publish: () => {
        if (published) return
        published = true
        this.committingTerminal = false
        this.closed = true
        this.previews.clear()
        this.history.push(...events)
        for (const event of events) for (const listener of this.listeners) {
          try { listener(event) } catch { /* A disconnected listener cannot undo the commit. */ }
        }
      } }
    } catch (error) {
      this.committingTerminal = false
      // Do not reuse the reserved seq after an ambiguous commit response.
      throw error
    } finally {
      this.terminalWrite = null
    }
  }

  /** run 结束后调用：等待落库完成并释放内存 */
  async close(): Promise<void> {
    this.closed = true
    this.previews.clear()
    await this.flush()
    await this.terminalWrite
    this.listeners.clear()
    this.history = []
  }

  private reconcilePreviews(event: AgentStreamEvent): void {
    if (event.type === 'tool.preparation.end') for (const callId of event.callIds) {
      const preview = this.previews.get(callId)
      if (preview?.type === 'tool.delta' && preview.messageId === event.messageId) this.previews.delete(callId)
    }
    if (event.type === 'tool.call' || event.type === 'tool.result' || event.type === 'tool.deferred') this.previews.delete(event.callId)
    if (event.type === 'step.finish' || event.type === 'run.paused' || event.type === 'run.finished'
      || (event.type === 'error' && !event.recoverable)) this.previews.clear()
  }

  private flush(): Promise<void> {
    if (this.flushPromise) return this.flushPromise
    if (this.pendingPersist.length === 0) return Promise.resolve()

    this.flushPromise = this.persistPending().then(() => {
      this.flushPromise = null
      // An emit can land after persistPending returns but before this microtask.
      // Join that tail as well, so a closer never observes a false empty flush.
      if (this.pendingPersist.length > 0) return this.flush()
    }, (error: unknown) => {
      this.flushPromise = null
      // Prisma errors can contain SQL, credentials or event payloads. Log only
      // operational identifiers; propagate the error to the explicit closer.
      console.error('[agent-events] 事件持久化失败，批次保留待重试', {
        runId: this.runId,
        pendingCount: this.pendingPersist.length,
      })
      throw error
    })
    return this.flushPromise
  }

  private async persistPending(): Promise<void> {
    while (this.pendingPersist.length > 0) {
      const batch = this.pendingPersist.slice()
      await prisma.agentRunEvent.createMany({
        data: batch.map((event) => ({
          runId: this.runId,
          seq: event.seq,
          type: event.type,
          payload: event as object,
        })),
        // Retry an ambiguous commit using the same (runId, seq), never a new ID.
        skipDuplicates: true,
      })
      // Only the confirmed prefix is removed; emits during await remain queued.
      this.pendingPersist.splice(0, batch.length)
      studioEventsCommitted(this.studio, batch)
    }
  }
}

const busByRun = new Map<string, RunEventBus>()

export function createRunEventBus(runId: string, initialSeq = 0, studio?: StudioSession): RunEventBus {
  if (busByRun.has(runId)) throw new Error('事件总线尚未完成清理，不能覆盖')
  const bus = new RunEventBus(runId, initialSeq, studio)
  busByRun.set(runId, bus)
  return bus
}

export function getRunEventBus(runId: string): RunEventBus | undefined {
  return busByRun.get(runId)
}

export async function disposeRunEventBus(runId: string, expectedBus?: RunEventBus): Promise<void> {
  const bus = busByRun.get(runId)
  if (expectedBus && bus !== expectedBus) return
  if (bus) {
    await bus.close()
    if (busByRun.get(runId) === bus) busByRun.delete(runId)
  }
}

/** Called only after admission has confirmed this run has no active executor.
 * A resume must flush the old journal before replacing it and continue its seq.
 * This is a single-process bridge; durable owner/epoch fencing is still required.
 */
export async function prepareRunEventResume(runId: string): Promise<number> {
  const memorySeq = busByRun.get(runId)?.lastSeq ?? 0
  await disposeRunEventBus(runId)
  const latest = await prisma.agentRunEvent.findFirst({
    where: { runId }, orderBy: { seq: 'desc' }, select: { seq: true },
  })
  return Math.max(memorySeq, latest?.seq ?? 0)
}

export const replayUsage = z.object({
  promptTokens: z.number().int().nonnegative(), completionTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
})

type ReplayOwner = Pick<AgentRun, 'id' | 'userId' | 'sessionId' | 'novelId' | 'taskRootId'>
type ReplayStatus = Pick<AgentRun, 'status' | 'outputSummary' | 'usage'>

// Only called when the streamed suffix has no outstanding terminal. Check
// the acknowledged prefix, the frozen high-water mark and the original
// MAIN_RUN_FILTER + session/novel ownership in ONE statement. A resume writes
// run.started in the same transaction as its status change (runtime-identity).
export async function readReplayFallback(owner: ReplayOwner, acknowledged: number, tail: number) {
  const rows = await prisma.$queryRaw<ReplayStatus[]>`
    SELECT r.status::text AS status, r.output_summary AS "outputSummary", r.usage
    FROM agent_runs r
    JOIN agent_sessions s ON s.id = r.session_id AND s.user_id = r.user_id AND s.novel_id = r.novel_id
    JOIN novels n ON n.id = r.novel_id AND n.author_id = r.user_id
    WHERE r.id = ${owner.id} AND r.user_id = ${owner.userId}
      AND r.session_id = ${owner.sessionId} AND r.novel_id = ${owner.novelId}
      AND r.engine = 'loop' AND r.runtime_protocol_version = 0
      AND r.task_root_id IS NOT DISTINCT FROM ${owner.taskRootId}::varchar
      AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
      AND r.status IN ('completed', 'cancelled', 'failed', 'paused')
      AND COALESCE((SELECT e.seq FROM agent_run_events e WHERE e.run_id = r.id ORDER BY e.seq DESC LIMIT 1), 0) = ${tail}
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT e.type, e.seq,
            CASE WHEN e.type = 'run.started' THEN
              e.payload->'runId' = to_jsonb(e.run_id) AND e.payload->'seq' = to_jsonb(e.seq) AND e.payload->'type' = to_jsonb(e.type)
            ELSE FALSE END AS started
          FROM agent_run_events e
          WHERE e.run_id = r.id AND e.seq <= ${acknowledged}
            AND CASE WHEN e.type = 'error' THEN (
              e.payload->'recoverable' = 'true'::jsonb AND e.payload->'runId' = to_jsonb(e.run_id)
              AND e.payload->'seq' = to_jsonb(e.seq) AND e.payload->'type' = to_jsonb(e.type)
            ) IS NOT TRUE ELSE e.type IN ('run.started', 'run.paused', 'run.finished') END
          ORDER BY e.seq DESC LIMIT 1
        ) boundary WHERE boundary.started IS NOT TRUE
      )`
  return rows[0] ?? null
}

function validateReplayTerminal(event: AgentStreamEvent) {
  if (event.type === 'run.finished' && (!['succeeded', 'failed', 'cancelled'].includes(event.status)
    || !replayUsage.safeParse(event.usage).success || !Array.isArray(event.artifacts) || typeof event.outputSummary !== 'string')
    || event.type === 'run.paused' && (typeof event.reason !== 'string' || !event.reason)
    || event.type === 'error' && typeof event.recoverable !== 'boolean') throw new Error('任务终态事件不完整。')
}

/** Freeze the replay boundary once. Transient preview gaps are valid. Never
 * hold an open database transaction across a slow client or chase a new run. */
export async function* readPersistedEventBatches(runId: string, sinceSeq = 0, owner?: Prisma.AgentRunWhereInput,
  closed: () => boolean = () => false, boundary?: (seq: number) => void): AsyncGenerator<AgentStreamEvent[]> {
  if (closed()) return
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) throw new Error('任务事件游标无效。')
  const scope = { runId, ...(owner ? { run: owner } : {}) }
  const last = await prisma.agentRunEvent.findFirst({ where: scope, orderBy: { seq: 'desc' }, select: { seq: true, type: true } })
  if (last && (!Number.isSafeInteger(last.seq) || last.seq < 1)) throw new Error('任务事件边界无效。')
  boundary?.(last?.seq ?? 0)
  if (!last || sinceSeq >= last.seq || closed()) return
  // The physical tail still fences status synthesis. Never fetch replacement
  // receipt bodies into a public reader, including a private-only last page.
  const visible = { ...scope, NOT: { type: { startsWith: 'review.replacement.' } } }
  const end = privateJournalType(last.type)
    ? await prisma.agentRunEvent.findFirst({ where: { ...visible, seq: { gt: sinceSeq, lt: last.seq } },
      orderBy: { seq: 'desc' }, select: { seq: true } }) : last
  let cursor = sinceSeq
  while (end && cursor < end.seq && !closed()) {
    const records = await prisma.agentRunEvent.findMany({
      where: { ...visible, seq: { gt: cursor, lte: end.seq } }, orderBy: { seq: 'asc' }, take: 256,
    })
    if (closed()) return
    if (!records.length) throw new Error('任务事件或归属已变更，请重新加载。')
    const batch: AgentStreamEvent[] = []
    for (const row of records) {
      if (row.runId !== runId || !Number.isSafeInteger(row.seq) || row.seq <= cursor || row.seq > end.seq)
        throw new Error('任务事件游标不一致。')
      cursor = row.seq
      if (privateJournalType(row.type)) continue
      const event = readJournalEvent(row)
      validateReplayTerminal(event)
      batch.push(event)
    }
    if (batch.length) yield batch
  }
}

export async function loadPersistedEvents(runId: string, sinceSeq = 0): Promise<AgentStreamEvent[]> {
  const events: AgentStreamEvent[] = []
  for await (const batch of readPersistedEventBatches(runId, sinceSeq)) events.push(...batch)
  return events
}
