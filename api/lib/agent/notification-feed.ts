import { z } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import { DataAccessError, prisma } from '../prisma.js'
import { MAIN_RUN_FILTER } from './main-run-filter.js'
import { serverRunNotices } from './events.js'
import { projectAgentAuthorText } from '../../../shared/agent-author-view.js'
import { readSessionPendingQuestion } from './run-service.js'

const identifier = z.string().regex(/^[\w-]{1,64}$/u)
export const agentNoticeQuery = z.strictObject({
  since: z.string().datetime().optional(), after: z.string().min(1).max(512).optional(),
  runId: identifier.optional(), sessionId: identifier.optional(),
  throughSeq: z.coerce.number().int().positive().max(2147483647).optional(),
}).refine(q => !!q.runId === !!q.sessionId && (!q.throughSeq || !!q.runId), 'Invalid notification scope')
type Query = z.infer<typeof agentNoticeQuery>
const cursorShape = z.strictObject({ at: z.string().datetime(), id: identifier, until: z.string().datetime() })
type Kind = 'message' | 'done' | 'failed' | 'question' | 'approval'
export type AgentNotificationItem = {
  id: string; sessionId: string; novelId: string; runId: string; seq: number; kind: Kind; at: string; messageId?: string; title?: string; body?: string
}
export type AgentNotificationFeed = { serverAt: string; items: AgentNotificationItem[]; nextCursor?: string }
const pageSize = 100
const overlap = 120_000
const retention = 30 * 86_400_000
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
function cursor(value?: string) {
  if (!value) return
  try { return cursorShape.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))) } catch {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '通知位置已失效，请重新读取。')
  }
}

const eventKinds: Prisma.AgentRunEventWhereInput = { OR: [
  { type: 'run.finished' }, { type: 'permission.ask' },
  { type: 'text.final', payload: { path: ['asReasoning'], equals: false } },
  { type: 'tool.call', payload: { path: ['toolName'], equals: 'ask_user' } },
] }

// A bounded read of the committed journal. Hints only narrow this read;
// authentication, run/session/work ownership and the persisted event prove
// every notice. Only an authorized, visible bounded message summary is returned.
export async function listAgentNotifications(userId: string, input: Query, db: PrismaClient = prisma,
  now: () => number = Date.now): Promise<AgentNotificationFeed> {
  const prior = cursor(input.after)
  const serverAt = prior?.until ?? new Date(now()).toISOString()
  if (!input.since && !input.runId) return { serverAt, items: [] }
  const until = new Date(serverAt)
  const lower = new Date(Math.max(now() - retention, input.since ? Date.parse(input.since) - overlap : 0))
  const permitted: Prisma.AgentRunWhereInput = {
    ...MAIN_RUN_FILTER, userId, ...(input.runId && { id: input.runId, sessionId: input.sessionId }),
    session: { userId, status: 'active', novel: { authorId: userId } }, novel: { authorId: userId },
  }
  const dateRange = { createdAt: { gte: lower, lte: until } }
  const rows = await db.agentRunEvent.findMany({
    where: {
      AND: [eventKinds, { run: permitted },
        ...(input.throughSeq ? [{ OR: [dateRange, { seq: input.throughSeq }] }, { seq: { lte: input.throughSeq } }] : [dateRange]),
        ...(prior ? [{ OR: [{ createdAt: { gt: new Date(prior.at) } }, { createdAt: new Date(prior.at), id: { gt: prior.id } }] }] : []),
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: pageSize + 1,
    select: { id: true, runId: true, seq: true, type: true, createdAt: true, payload: true,
      run: { select: { id: true, sessionId: true, novelId: true, status: true, runtimeProtocolVersion: true, errorMessage: true, session: { select: { title: true } } } } },
  })
  const page = rows.slice(0, pageSize)
  const runIds = [...new Set(page.map(row => row.runId))]
  const messages = page.flatMap(row => {
    const body = object(row.payload)
    return row.type === 'text.final' && typeof body.messageId === 'string' && typeof body.text === 'string' &&
      body.text.trim() && projectAgentAuthorText(body.text).trim() ? [{ row, messageId: body.messageId }] : []
  })
  const messageIds = [...new Set(messages.map(message => message.messageId))]
  // Confirm a real visible assistant message and read only its bounded final text
  // part. Durable/legacy paths write this same message; old event text is not a current summary.
  const stored = messageIds.length ? await db.$queryRaw<{ id: string; runId: string; sessionId: string; visibleText: string }[]>`
    SELECT message.id, message.run_id AS "runId", message.session_id AS "sessionId", preview."visibleText"
    FROM agent_messages message
    CROSS JOIN LATERAL (
      SELECT left(part->>'text', 720) AS "visibleText"
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(message.parts) = 'array' THEN message.parts ELSE '[]'::jsonb END)
        WITH ORDINALITY AS parts(part, position)
      WHERE part->>'type' = 'text' AND btrim(coalesce(part->>'text','')) <> ''
      ORDER BY position DESC LIMIT 1
    ) preview
    WHERE message.id = ANY(${messageIds}::text[]) AND message.role = 'assistant'
  ` : []
  const storedById = new Map(stored.map(message => [message.id, message]))
  const ends = runIds.length ? await db.agentRunEvent.groupBy({ by: ['runId'], where: { runId: { in: runIds }, type: 'run.finished', run: permitted }, _max: { seq: true } }) : []
  const endByRun = new Map(ends.map(end => [end.runId, end._max.seq]))
  // Determine the latest authoritative text revision, and detect terminal
  // messages in the very same commit (one task completion, not two alerts).
  const textRows = messages.length ? await db.$queryRaw<{ runId: string; seq: number }[]>`
    SELECT candidate.run_id AS "runId", candidate.seq FROM unnest(
      ${messages.map(m => m.row.runId)}::text[], ${messages.map(m => m.row.seq)}::int[], ${messages.map(m => m.messageId)}::text[]
    ) candidate(run_id, seq, message_id)
    WHERE EXISTS (SELECT 1 FROM agent_run_events event WHERE event.run_id = candidate.run_id AND event.seq > candidate.seq
      AND event.type = 'text.final' AND event.payload->>'messageId' = candidate.message_id
      AND event.payload->>'asReasoning' = 'false')
  ` : []
  const superseded = new Set(textRows.map(row => JSON.stringify([row.runId, row.seq])))
  const neighbor = messages.length ? await db.agentRunEvent.findMany({
    where: { run: permitted, OR: messages.flatMap(({ row }) => [{ runId: row.runId, seq: { in: [row.seq - 1, row.seq + 1].filter(seq => seq > 0) } }]) },
    select: { runId: true, seq: true, type: true, payload: true, run: { select: { errorMessage: true } } },
  }) : []
  const failedNotices = serverRunNotices([...page, ...neighbor])
  const nextByRun = new Map(neighbor.map(row => [JSON.stringify([row.runId, row.seq]), row]))
  const visible = new Map(messages.map(message => [message.row.id, message.messageId]))
  const waiting = page.filter(row => row.type === 'permission.ask' || row.type === 'tool.call')
  const resolved = waiting.length ? await db.$queryRaw<{ runId: string; seq: number }[]>`
    SELECT candidate.run_id AS "runId", candidate.seq FROM unnest(
      ${waiting.map(row => row.runId)}::text[], ${waiting.map(row => row.seq)}::int[],
      ${waiting.map(row => typeof object(row.payload).callId === 'string' ? object(row.payload).callId as string : '')}::text[]
    ) candidate(run_id, seq, call_id)
    WHERE candidate.call_id <> '' AND EXISTS (SELECT 1 FROM agent_run_events event
      WHERE event.run_id = candidate.run_id AND event.seq > candidate.seq AND event.type IN ('tool.result', 'permission.resolved')
        AND event.payload->>'callId' = candidate.call_id)
  ` : []
  const resolvedIds = new Set(resolved.map(row => JSON.stringify([row.runId, row.seq])))
  const seen = new Set<string>()
  const items: AgentNotificationItem[] = []
  const questions = new Map<string, Awaited<ReturnType<typeof readSessionPendingQuestion>>['question']>()
  for (const row of page) {
    const body = object(row.payload)
    let kind: Kind | undefined, messageId: string | undefined, summaryText: string | undefined
    if (row.type === 'text.final') {
      messageId = visible.get(row.id)
      if (!messageId) continue
      const saved = storedById.get(messageId)
      if (saved?.runId !== row.runId || saved.sessionId !== row.run.sessionId || failedNotices.has(messageId) ||
          superseded.has(JSON.stringify([row.runId, row.seq]))) continue
      const next = nextByRun.get(JSON.stringify([row.runId, row.seq + 1]))
      if (next?.type === 'run.finished' && object(next.payload).status === 'succeeded' && !object(next.payload).authorEnded) continue
      kind = 'message'
      summaryText = saved.visibleText
    } else if (row.type === 'run.finished') {
      if (row.seq !== endByRun.get(row.runId) || body.authorEnded) continue
      if (body.status === 'succeeded' && row.run.status === 'completed') {
        kind = 'done'
        const last = messages.find(item => item.row.runId === row.runId && item.row.seq === row.seq - 1)
        const authorMessage = last && storedById.get(last.messageId)
        if (last && authorMessage?.runId === row.runId && authorMessage.sessionId === row.run.sessionId &&
            !superseded.has(JSON.stringify([last.row.runId, last.row.seq])) && !failedNotices.has(last.messageId)) {
          summaryText = authorMessage.visibleText
        }
      }
      else if (body.status === 'failed' && row.run.status === 'failed' || body.status === 'cancelled' && row.run.status === 'cancelled') kind = 'failed'
    } else {
      const callId = body.callId
      if (typeof callId !== 'string' || resolvedIds.has(JSON.stringify([row.runId, row.seq]))) continue
      if (row.type === 'permission.ask' && row.run.status === 'awaiting_approval' &&
          typeof body.expiresAt === 'string' && Date.parse(body.expiresAt) > now()) kind = 'approval'
      else if (row.type === 'tool.call' && body.toolName === 'ask_user') {
        if (row.run.runtimeProtocolVersion === 1 && db === prisma) {
          if (!questions.has(row.run.sessionId)) questions.set(row.run.sessionId, (await readSessionPendingQuestion(userId, row.run.sessionId)).question)
          const question = questions.get(row.run.sessionId)
          if (question?.runId === row.runId && question.callId === callId && question.state === 'waiting') kind = 'question'
        } else if (row.run.runtimeProtocolVersion === 0 && row.run.status === 'awaiting_approval') kind = 'question'
      }
    }
    if (!kind) continue
    const id = messageId ? 'agent:' + row.runId + ':message:' + messageId : 'agent:' + row.runId + ':' + row.seq
    if (seen.has(id)) continue
    seen.add(id)
    const abbreviate = (value: string, limit: number) => {
      const chars = Array.from(value.replace(/\s+/gu, ' ').trim())
      return chars.slice(0, limit).join('') + (chars.length > limit ? '…' : '')
    }
    const title = abbreviate(row.run.session.title, 80)
    const summary = summaryText ? abbreviate(projectAgentAuthorText(summaryText), 180) : undefined
    items.push({ id, runId: row.runId, sessionId: row.run.sessionId, novelId: row.run.novelId,
      seq: row.seq, kind, at: row.createdAt.toISOString(), ...(messageId && { messageId }),
      ...(title && { title }), ...(summary && { body: summary }) })
  }
  const last = page.at(-1)
  const nextCursor = rows.length > pageSize && last ? Buffer.from(JSON.stringify({ at: last.createdAt.toISOString(), id: last.id, until: serverAt })).toString('base64url') : undefined
  return { serverAt, items, ...(nextCursor && { nextCursor }) }
}
