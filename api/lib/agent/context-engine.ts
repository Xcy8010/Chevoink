import { createHash, randomUUID } from 'node:crypto'
import { AGENT_CONTEXT_TARGET_TOKENS, AGENT_CONTEXT_USABLE_TOKENS } from '../../../shared/agent-context-window.js'
import { Prisma } from '@prisma/client'

import type {
  AgentMessagePart,
  AgentStreamEventBody,
  ContextCheckpoint,
  ContextCheckpointSummary,
  ContextDetail,
  ContextDetailRecord,
  ContextState,
  TaskSpec,
  UserDirective,
} from '../../../shared/contracts/index.js'
import { contextUsageSchema } from '../../../shared/contracts/context-compaction-contracts.js'
import { DataAccessError, prisma } from '../prisma.js'
import { attachmentHistoryUrl, estimateChatMessagesTokens, estimateTextTokens } from './context-budget.js'
import { extractDirectiveCandidates } from './task-spec.js'
import { MAIN_RUN_FILTER } from './runtime-child.js'
import { planSemanticCompaction, SEMANTIC_HISTORY_EXCERPT_CHAR_LIMIT, SEMANTIC_HISTORY_EXCERPT_HEADING, trySemanticCompaction } from './semantic-compaction.js'
import type { ChatMessage } from '../ai-service.js'

const WARNING_THRESHOLD = 0.65
const RECENT_TAIL_MESSAGES = 24
const compactionJobs = new Map<string, Promise<ContextCheckpoint | null>>()

export type ContextCheckpointBoundary = { createdAt: Date; messageId: string | null }

function lastSourceMessageId(sourceMessageIds: unknown): string | null {
  if (!Array.isArray(sourceMessageIds)) return null
  const value = sourceMessageIds.at(-1)
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function isAfterCheckpointBoundary(record: { id: string; createdAt: Date }, boundary: ContextCheckpointBoundary | null): boolean {
  if (!boundary) return true
  const timestampDelta = record.createdAt.getTime() - boundary.createdAt.getTime()
  if (timestampDelta !== 0) return timestampDelta > 0
  return boundary.messageId ? record.id > boundary.messageId : false
}

/** Recover the bounded transcript plus the task's own author inputs. Large
 * display reasoning, rollback copies and manuscript write arguments stay in
 * storage. A saved plan's content still supplies its exact version hash. */
export async function readResumedHistoryWindow(sessionId: string, runId: string, authorRunIds: readonly string[], after: ContextCheckpointBoundary | null) {
  type Row = { id: string; runId: string; role: string; createdAt: Date; parts: Prisma.JsonValue; hasEarlier: boolean }
  const boundary = after ? Prisma.sql`AND (run_id = ${runId} OR created_at > ${after.createdAt}
    OR (created_at = ${after.createdAt} AND id > ${after.messageId}))` : Prisma.empty
  const rows = await prisma.$queryRaw<Row[]>`
    WITH recent AS (
      SELECT id, created_at FROM agent_messages WHERE session_id = ${sessionId} AND role IN ('user', 'assistant') ${boundary}
      ORDER BY created_at DESC, id DESC LIMIT 501
    ), task_tools AS (
      SELECT m.id, m.created_at, p->>'status' AS status, p->>'subagentCallId' AS parent, chapter->>'chapterId' AS chapter_id, chapter->'revision' AS revision
      FROM agent_messages m CROSS JOIN LATERAL jsonb_array_elements(m.parts) AS part(p)
      CROSS JOIN LATERAL (SELECT CASE WHEN p->>'status' = 'success' AND p->>'subagentCallId' IS NULL THEN
        CASE WHEN p #>> '{display,kind}' = 'chapterRef' OR (p #>> '{display,kind}' = 'chapterDiff' AND p #> '{display,appliedDirectly}' = 'true')
          THEN p->'display' ELSE p->'reviewedChapter' END END AS chapter) AS source
      WHERE EXISTS(SELECT 1 FROM recent OFFSET 500) AND m.session_id = ${sessionId} AND m.run_id IN (${Prisma.join(authorRunIds)})
        AND m.role = 'assistant' AND p->>'type' = 'tool-call'
    ), versions AS (
      SELECT DISTINCT ON (chapter_id) id FROM task_tools WHERE chapter_id IS NOT NULL AND jsonb_typeof(revision) = 'number'
      ORDER BY chapter_id, revision DESC, created_at DESC, id DESC
    ), latest_failure AS (
      SELECT id FROM task_tools WHERE parent IS NULL AND status IN ('failed', 'denied') ORDER BY created_at DESC, id DESC LIMIT 1
    ), chosen AS (
      (SELECT id FROM recent ORDER BY created_at DESC, id DESC LIMIT 500)
      UNION SELECT id FROM agent_messages WHERE session_id = ${sessionId} AND role = 'user' AND run_id IN (${Prisma.join(authorRunIds)})
      UNION SELECT id FROM task_tools WHERE status = 'running'
      UNION SELECT id FROM versions
      UNION SELECT id FROM latest_failure
    )
    SELECT m.id, m.run_id AS "runId", m.role, m.created_at AS "createdAt", EXISTS(SELECT 1 FROM recent OFFSET 500) AS "hasEarlier",
      COALESCE((SELECT jsonb_agg(CASE WHEN p->>'type' <> 'tool-call' THEN p ELSE
        (p - 'args' - 'snapshot' - 'display' - 'subagentProgress')
        || CASE WHEN p->>'toolName' = 'read_file' THEN jsonb_build_object('args', jsonb_build_object('url', p #> '{args,url}')) ELSE '{}' END
        || CASE WHEN p #>> '{display,kind}' IN ('chapterDiff', 'chapterRef', 'coverImages', 'planDiff', 'planFile', 'readSources')
          THEN jsonb_build_object('display', CASE p #>> '{display,kind}' WHEN 'chapterDiff' THEN (p->'display') - 'before' - 'after'
            WHEN 'planDiff' THEN (p->'display') - 'before' ELSE p->'display' END) ELSE '{}' END
        END ORDER BY ord) FROM jsonb_array_elements(m.parts) WITH ORDINALITY AS parts(p, ord)
        WHERE p->>'type' IN ('text', 'attachment', 'activity-title', 'tool-call', 'context-compaction')), '[]') AS parts
    FROM chosen JOIN agent_messages m ON m.id = chosen.id ORDER BY m.created_at DESC, m.id DESC
  `
  return { rows, hasEarlier: rows[0]?.hasEarlier ?? false }
}

/** A transcript row may be inserted late with its original turn-start time. Only
 * rows actually included in one of the selected checkpoint's sources were folded. */
export async function coveredHistoryMessageIds(sessionId: string, version: number, oldest: Date): Promise<Set<string>> {
  const snapshots = await prisma.contextCheckpoint.findMany({
    where: { sessionId, version: { lte: version }, sourceEndedAt: { gte: oldest } },
    select: { sourceMessageIds: true },
  })
  const covered = new Set<string>()
  for (const snapshot of snapshots) {
    if (Array.isArray(snapshot.sourceMessageIds)) {
      for (const id of snapshot.sourceMessageIds) if (typeof id === 'string') covered.add(id)
    }
  }
  return covered
}

/** A tool result may update an already covered message without changing the
 * message's creation time. RunEventBus timestamps the event before its async
 * journal flush. Older entries without that timestamp use their insertion time. */
export async function lateCheckpointToolResults(sessionId: string, runId: string, version: number) {
  return prisma.$queryRaw<Array<{ createdAt: Date; payload: Extract<AgentStreamEventBody, { type: 'tool.result' }> }>>`
    SELECT arrival AS "createdAt", e.payload
    FROM agent_run_events e JOIN agent_messages m ON m.id = e.payload->>'messageId' AND m.run_id = e.run_id
    CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(e.payload->>'ts', '')::timestamptz AT TIME ZONE 'UTC', e.created_at) AS arrival) AS event_time
    WHERE e.run_id = ${runId} AND m.session_id = ${sessionId} AND e.type = 'tool.result'
      AND EXISTS (
        SELECT 1 FROM context_checkpoints c WHERE c.session_id = m.session_id AND c.version <= ${version}
          AND c.source_message_ids @> jsonb_build_array(m.id)
          AND CASE WHEN c.validation ? 'settledToolResults' THEN NOT ((c.validation->'settledToolResults') @>
            jsonb_build_array(jsonb_build_object('messageId', m.id, 'callId', e.payload->>'callId',
              'parent', e.payload->>'subagentCallId', 'ok', e.payload->'ok')))
          ELSE arrival > c.created_at OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(m.parts) AS source(p) WHERE p->>'type' = 'tool-call'
              AND p->>'callId' = e.payload->>'callId' AND (p->>'subagentCallId') IS NOT DISTINCT FROM (e.payload->>'subagentCallId')
              AND p->>'status' IN ('success', 'failed', 'denied')
          ) END
      )
    ORDER BY arrival, e.seq
  `
}

function checkpointBoundary(record: { sourceEndedAt: Date; sourceMessageIds: unknown } | null | undefined): ContextCheckpointBoundary | null {
  return record ? { createdAt: record.sourceEndedAt, messageId: lastSourceMessageId(record.sourceMessageIds) } : null
}

function jsonText(value: unknown): string {
  return JSON.stringify(value)
}

function directiveRecord(record: {
  id: string; novelId: string; sessionId: string | null; volumeId: string | null; chapterId: string | null
  taskSpecId: string | null; scope: string; kind: string; text: string; status: string; sourceMessageId: string
  supersededBy: string | null; createdAt: Date; updatedAt: Date
}): UserDirective {
  return {
    ...record,
    scope: record.scope as UserDirective['scope'],
    kind: record.kind as UserDirective['kind'],
    status: record.status as UserDirective['status'],
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }
}

export async function captureUserDirectives(input: {
  userId: string
  novelId: string
  sessionId: string
  chapterId: string | null
  sourceMessageId: string
  taskSpec: TaskSpec
  prompt: string
}): Promise<UserDirective[]> {
  const candidates = extractDirectiveCandidates(input.prompt)
  const created: UserDirective[] = []
  for (const candidate of candidates) {
    // Extraction identifies wording, not permission to apply it to future tasks.
    const scope = /以后|今后|长期|始终|永久|后续所有章节|整部作品都|全书都/.test(candidate.text) ? 'global' as const : 'task' as const
    const existing = await prisma.userDirective.findFirst({
      where: { userId: input.userId, novelId: input.novelId, status: 'active', kind: candidate.kind, text: candidate.text, scope,
        ...(scope === 'task' ? { sessionId: input.sessionId, taskSpecId: input.taskSpec.id } : {}) },
    })
    if (existing) {
      created.push(directiveRecord(existing))
      continue
    }
    const record = await prisma.userDirective.create({
      data: {
        userId: input.userId,
        novelId: input.novelId,
        sessionId: input.sessionId,
        chapterId: input.chapterId,
        taskSpecId: input.taskSpec.id,
        scope,
        kind: candidate.kind,
        text: candidate.text,
        sourceMessageId: input.sourceMessageId,
      },
    })
    created.push(directiveRecord(record))
  }
  return created
}

export async function listActiveDirectives(userId: string, novelId: string,
  scope?: { sessionId: string; chapterId?: string | null; taskSpecId?: string; runId?: string },
  db: Prisma.TransactionClient = prisma): Promise<UserDirective[]> {
  let applicable: Prisma.UserDirectiveWhereInput[] | undefined
  if (scope) {
    applicable = [{ scope: 'global' }]
    const chapter = scope.chapterId ? await db.chapter.findFirst({ where: { id: scope.chapterId, novelId, authorId: userId }, select: { id: true, volumeId: true } }) : null
    if (chapter) applicable.push({ scope: 'chapter', chapterId: chapter.id }, { scope: 'volume', volumeId: chapter.volumeId })
    const run = !scope.taskSpecId && scope.runId ? await db.agentRun.findFirst({ where: { id: scope.runId, userId, novelId, sessionId: scope.sessionId }, select: { taskRootId: true, taskSpec: true } }) : null
    const spec = run?.taskSpec && typeof run.taskSpec === 'object' && !Array.isArray(run.taskSpec) ? run.taskSpec : null
    const taskSpecId = scope.taskSpecId ?? run?.taskRootId ?? (typeof spec?.id === 'string' ? spec.id : undefined)
    if (taskSpecId) applicable.push({ scope: 'task', sessionId: scope.sessionId, taskSpecId })
    // Older directive_save records used the run ID as provenance, not a task ID.
    // They may apply to that exact run, never every later run in the session.
    if (scope.runId) applicable.push({ scope: 'task', sessionId: scope.sessionId, taskSpecId: null, sourceMessageId: scope.runId })
  }
  const records = await db.userDirective.findMany({
    where: { userId, novelId, status: 'active', ...(applicable ? { OR: applicable } : {}) },
    orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }],
  })
  return records.map(directiveRecord)
}

export async function saveDirective(input: {
  userId: string; novelId: string; sessionId: string; chapterId: string | null; sourceMessageId: string
  text: string; kind: UserDirective['kind']; scope: UserDirective['scope']
  taskSpecId?: string
}, db: Prisma.TransactionClient = prisma): Promise<UserDirective> {
  const existing = await db.userDirective.findFirst({ where: { userId: input.userId, novelId: input.novelId, scope: input.scope,
    kind: input.kind, text: input.text, status: 'active',
    ...(input.scope === 'task' ? { sessionId: input.sessionId, ...(input.taskSpecId ? { taskSpecId: input.taskSpecId } : { taskSpecId: null, sourceMessageId: input.sourceMessageId }) }
      : input.scope === 'chapter' ? { chapterId: input.chapterId } : {}),
  }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  if (existing) return directiveRecord(existing)
  const record = await db.userDirective.create({ data: { ...input, volumeId: null } })
  return directiveRecord(record)
}

export async function supersedeDirective(userId: string, novelId: string, directiveId: string, replacement?: string, transaction?: Prisma.TransactionClient): Promise<UserDirective> {
  if (!transaction) return prisma.$transaction(tx => supersedeDirective(userId, novelId, directiveId, replacement, tx))
  const current = await transaction.userDirective.findFirst({ where: { id: directiveId, userId, novelId, status: 'active' } })
  if (!current) throw new DataAccessError(404, 'DIRECTIVE_NOT_FOUND', '指令不存在、已失效或不属于当前作品。')
  const text = replacement?.trim()
  const nextId = randomUUID()
  const changed = await transaction.userDirective.updateMany({ where: { id: current.id, userId, novelId, status: 'active', updatedAt: current.updatedAt },
    data: text ? { status: 'superseded', supersededBy: nextId } : { status: 'cancelled' } })
  if (changed.count !== 1) throw new DataAccessError(409, 'DIRECTIVE_CHANGED', '指令已变化，请重新读取后处理。')
  if (!text) return directiveRecord(await transaction.userDirective.findUniqueOrThrow({ where: { id: current.id } }))
  const next = await transaction.userDirective.create({
      data: {
        id: nextId, userId, novelId, sessionId: current.sessionId, volumeId: current.volumeId,
        chapterId: current.chapterId, taskSpecId: current.taskSpecId, scope: current.scope, kind: current.kind,
        text, sourceMessageId: current.sourceMessageId,
      },
    })
  return directiveRecord(next)
}

export function renderDirectiveDigest(directives: UserDirective[]): string | null {
  if (!directives.length) return null
  return `[系统] 作者长期有效指令账本（优先级高于旧对话；仅 active 生效）：\n${directives.map((item) => `- [${item.kind}/${item.scope}] ${item.text} (directiveId=${item.id})`).join('\n')}`
}

// Session summaries may carry book rules, but never another session's task directives.
export async function sessionDirectives(userId: string, novelId: string, sessionId: string, db: Pick<Prisma.TransactionClient, 'userDirective'> = prisma) {
  const rows = await db.userDirective.findMany({ where: { userId, novelId, status: 'active',
    OR: [{ scope: { not: 'task' } }, { sessionId, scope: 'task' }] }, orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }] })
  return rows.map(directiveRecord)
}

function messageText(parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  return (parts as AgentMessagePart[]).map((part) => {
    if (part.type === 'text') return part.text
    if (part.type === 'attachment') return `[附件 ${part.name}]`
    if (part.type === 'tool-call') {
      return `[工具 ${part.toolName}${part.summary ? `：${part.summary}` : ''}]`
    }
    return ''
  }).filter(Boolean).join('\n')
}

function mergeUnique(...lists: string[][]): string[] {
  return [...new Set(lists.flat().map((item) => item.trim()).filter(Boolean))]
}

function checkpointRecord(record: {
  id: string; sessionId: string; runId: string | null; sourceMessageCount: number; sourceTokens: number
  summaryTokens: number; model: string; version: number; sourceHash: string; summary: unknown; validation: unknown; createdAt: Date
}): ContextCheckpoint {
  const validation = record.validation as ContextCheckpoint['validation']
  return {
    id: record.id, sessionId: record.sessionId, runId: record.runId, sourceMessageCount: record.sourceMessageCount,
    sourceTokens: record.sourceTokens, summaryTokens: record.summaryTokens, model: record.model, version: record.version,
    sourceHash: record.sourceHash, summary: record.summary as ContextCheckpointSummary,
    validation: validation && { hardConstraintRetention: validation.hardConstraintRetention, missingDirectiveIds: validation.missingDirectiveIds,
      valid: validation.valid }, createdAt: record.createdAt.toISOString(),
  }
}

export function renderCheckpointDigest(checkpoint: Pick<ContextCheckpoint, 'id' | 'summary'>, current?: { runId: string; directives: UserDirective[] }): string {
  const s = current ? { ...checkpoint.summary,
    // A session checkpoint can span prior tasks. Keep their completed work and
    // receipts as history, but never carry their pending objectives forward.
    goals: [], pending: [],
    constraints: current.directives.filter(item => item.kind === 'must' || item.kind === 'must_not').map(item => item.text),
    decisions: current.directives.filter(item => item.kind === 'decision').map(item => item.text),
  } : checkpoint.summary
  const excerpts = s.assistantExcerpts?.length ? '\n' + SEMANTIC_HISTORY_EXCERPT_HEADING + '\n' + s.assistantExcerpts.join('\n') : ''
  return `[系统] 已验证的历史上下文检查点（checkpointId=${checkpoint.id}）：\n目标：${s.goals.join('；') || '无'}\n约束：${s.constraints.join('；') || '无'}\n决策：${s.decisions.join('；') || '无'}\n已完成：${s.completed.join('；') || '无'}\n待处理：${s.pending.join('；') || '无'}\n工具凭据：${s.toolReceipts.map((item) => `${item.toolName}:${item.summary}${item.artifactId ? `(${item.artifactId})` : ''}`).join('；') || '无'}。如需原文细节请重新调用读取工具，禁止凭摘要补写事实。${excerpts}`
}

async function compactSessionContextInternal(userId: string, sessionId: string, target: true | 'manual' | number, activeRunId?: string): Promise<ContextCheckpoint | null> {
  const session = await prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true, novelId: true, updatedAt: true } })
  if (!session) throw new DataAccessError(404, 'AGENT_SESSION_NOT_FOUND', 'Agent 会话不存在。')
  const previous = await prisma.contextCheckpoint.findFirst({ where: { sessionId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }] })
  const boundary = checkpointBoundary(previous)
  const after = boundary ? Prisma.sql`AND (m.created_at > ${boundary.createdAt} OR (m.created_at = ${boundary.createdAt} AND m.id > ${boundary.messageId}))` : Prisma.empty
  const [directives, records] = await Promise.all([
    sessionDirectives(userId, session.novelId, sessionId),
    prisma.$queryRaw<Array<{ id: string; runId: string; role: string; createdAt: Date; parts: AgentMessagePart[]; run: { status: string; outputSummary: string | null } }>>`
      SELECT m.id, m.run_id AS "runId", m.role, m.created_at AS "createdAt", jsonb_build_object('status', r.status, 'outputSummary', r.output_summary) AS run,
        COALESCE((SELECT jsonb_agg(CASE p->>'type' WHEN 'text' THEN jsonb_build_object('type', 'text', 'text', p->'text')
          WHEN 'attachment' THEN jsonb_build_object('type', 'attachment', 'name', p->'name') ELSE
          jsonb_build_object('type', 'tool-call', 'toolName', p->'toolName', 'status', p->'status', 'summary', p->'summary',
            'callId', p->'callId', 'subagentCallId', p->'subagentCallId')
          || CASE WHEN p->>'toolName' = 'read_file' THEN jsonb_build_object('args', jsonb_build_object('url', p #> '{args,url}')) ELSE '{}' END
          END ORDER BY ord) FROM jsonb_array_elements(m.parts) WITH ORDINALITY AS source(p, ord)
          WHERE p->>'type' IN ('text', 'attachment', 'tool-call')), '[]') AS parts
      FROM agent_messages m JOIN agent_runs r ON r.id = m.run_id WHERE m.session_id = ${sessionId} ${after}
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
      ORDER BY m.created_at, m.id
    `,
  ])
  const active = (status: string) => ['queued', 'running', 'awaiting_approval'].includes(status)
  // Display rows are upserted with the turn's start time. A finished step and
  // its matching transcript identify a sealed prefix of this one live owner.
  // Leave that latest turn, any pending call, and every other live owner raw.
  let sealedUntil = -1
  if (activeRunId && records.some(item => item.runId === activeRunId && active(item.run.status))) {
    const finish = await prisma.agentRunEvent.findFirst({ where: { runId: activeRunId, type: 'step.finish' },
      orderBy: { seq: 'desc' }, select: { seq: true } })
    const start = finish && await prisma.agentRunEvent.findFirst({
      where: { runId: activeRunId, type: 'message.start', seq: { lt: finish.seq } },
      orderBy: { seq: 'desc' }, select: { payload: true },
    })
    const payload = start?.payload
    const id = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.messageId : undefined
    sealedUntil = records.findIndex(item => item.runId === activeRunId && item.id === id && item.role === 'assistant')
  }
  const firstActive = records.findIndex((item, index) => active(item.run.status) && (item.runId !== activeRunId
    || index >= sealedUntil || Array.isArray(item.parts) && (item.parts as unknown as AgentMessagePart[]).some(part => part.type === 'tool-call' && part.status === 'running')))
  const afterPrevious = firstActive < 0 ? records : records.slice(0, firstActive)
  const sizes = afterPrevious.map(item => estimateTextTokens(messageText(item.parts)))
  const beforeTokens = sizes.reduce((sum, count) => sum + count, previous?.summaryTokens ?? 0)
  const tailBudget = typeof target === 'number' ? target : AGENT_CONTEXT_TARGET_TOKENS
  let sourceCount = Math.max(0, afterPrevious.length - RECENT_TAIL_MESSAGES)
  if (typeof target === 'number' && !activeRunId || beforeTokens > tailBudget) {
    // Keep the newest complete conversation tail and make room for the summary.
    let retained = previous?.summaryTokens ?? 0
    sourceCount = afterPrevious.length
    while (sourceCount > 0 && (sourceCount > afterPrevious.length - 2 || retained + sizes[sourceCount - 1] <= tailBudget)) {
      retained += sizes[--sourceCount]
    }
  }
  const source = afterPrevious.slice(0, sourceCount)
  // 强制压缩也必须有新的可压缩消息；返回旧检查点会让前端误报“生成了新版本”。
  if (source.length === 0) return null

  const priorSummary = previous?.summary as ContextCheckpointSummary | undefined
  const goals = source.filter((item) => item.role === 'user').map((item) => messageText(item.parts).slice(0, 240))
  const completedRuns = source.filter(item => item.role === 'assistant' && item.run.status === 'completed')
  const completed = completedRuns.flatMap(item => item.run.outputSummary ? [item.run.outputSummary] : [])
  const receipts = source.flatMap((item) => {
    if (!Array.isArray(item.parts)) return []
    return (item.parts as unknown as AgentMessagePart[]).flatMap((part) => part.type === 'tool-call' && part.status === 'success'
      ? [{ toolName: part.toolName, summary: part.summary ?? '执行成功', artifactId: part.toolName === 'read_file' ? attachmentHistoryUrl(part.args) ?? null : null }]
      : [])
  })
  const constraints = directives.filter((item) => item.kind === 'must' || item.kind === 'must_not').map((item) => item.text)
  const decisions = directives.filter((item) => item.kind === 'decision').map((item) => item.text)
  const summary: ContextCheckpointSummary = {
    goals: mergeUnique(priorSummary?.goals ?? [], goals).slice(-30),
    // 约束与决策以 active 账本重建，避免已 superseded/cancelled 的旧要求从历史摘要复活。
    constraints: mergeUnique(constraints),
    decisions: mergeUnique(decisions),
    completed: mergeUnique(priorSummary?.completed ?? [], completed).slice(-40),
    ...(priorSummary?.assistantExcerpts && { assistantExcerpts: priorSummary.assistantExcerpts }),
    pending: priorSummary?.pending ?? [],
    toolReceipts: [...(priorSummary?.toolReceipts ?? []), ...receipts].slice(-60),
    directiveIds: directives.map((item) => item.id),
  }
  const retainedTokens = estimateTextTokens(afterPrevious.slice(source.length).map(item => messageText(item.parts)).join('\n'))
  const hardIds = directives.filter((item) => item.kind === 'must' || item.kind === 'must_not').map((item) => item.id)
  const missingDirectiveIds = hardIds.filter((id) => !summary.directiveIds.includes(id))
  const validation = {
    hardConstraintRetention: hardIds.length === 0 ? 1 : (hardIds.length - missingDirectiveIds.length) / hardIds.length,
    missingDirectiveIds,
    valid: missingDirectiveIds.length === 0,
    // Record what the extracted transcript actually contained: receipt events
    // and the message they eventually update can commit in either order.
    settledToolResults: source.flatMap(row => row.parts.flatMap(part => part.type === 'tool-call' && part.callId
      && ['success', 'failed', 'denied'].includes(part.status) ? [{ messageId: row.id, callId: part.callId,
        parent: part.subagentCallId ?? null, ok: part.status === 'success' }] : [])),
  }
  if (!validation.valid) throw new DataAccessError(409, 'CONTEXT_COMPACTION_VALIDATION_FAILED', '上下文压缩未完整保留硬约束，已拒绝生成检查点。')
  const sourceText = source.map((item) => `${item.id}:${item.role}:${messageText(item.parts)}`).join('\n')
  const sourceHash = createHash('sha256').update(`${previous?.sourceHash ?? ''}\n${sourceText}`).digest('hex')
  const manualSourceIsCurrent = async (tx: Prisma.TransactionClient) => {
    const [locked] = await tx.$queryRaw<{ updatedAt: Date }[]>`SELECT updated_at AS "updatedAt" FROM agent_sessions WHERE id = ${sessionId} AND user_id = ${userId} FOR UPDATE`
    if (locked?.updatedAt.getTime() !== session.updatedAt.getTime()) return false
    return !await tx.agentRun.findFirst({ where: { sessionId, userId,
      status: { in: ['queued', 'running', 'awaiting_approval'] } }, select: { id: true } })
  }
  const latestCheckpoint = (tx: Prisma.TransactionClient) => tx.contextCheckpoint.findFirst({
    where: { sessionId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  })
  let model = 'deterministic-v2'
  let summaryTokens = estimateTextTokens(jsonText(summary))
  let hasSummaryInProgress: ((tx: Prisma.TransactionClient) => Promise<boolean>) | undefined
  let ownClaimId: string | undefined
  if (target === 'manual') {
    const history = completedRuns.flatMap((row): ChatMessage[] => {
      const text = row.parts.filter(part => part.type === 'text').map(part => part.text).join('\n')
      return text ? [{ role: 'assistant', content: text, historySourceId: `${row.id}:text` }] : []
    })
    const plan = planSemanticCompaction(history, AGENT_CONTEXT_TARGET_TOKENS, estimateChatMessagesTokens, true)
    if (plan) {
      const { hasSessionSummaryInProgress, summarizeSessionContext } = await import('./session-context-summary.js')
      const sessionSource = { userId, sessionId, novelId: session.novelId, sourceHash }
      hasSummaryInProgress = tx => hasSessionSummaryInProgress(tx, sessionSource, ownClaimId)
      let summarizedBy: string | undefined
      const semantic = await trySemanticCompaction(plan, async () => {
        const result = await summarizeSessionContext({ ...sessionSource,
          system: plan.system, content: plan.content,
          onClaim: id => { ownClaimId = id },
          sourceStillCurrent: async tx => await manualSourceIsCurrent(tx) && (await latestCheckpoint(tx))?.id === previous?.id })
        summarizedBy = result?.model
        return result?.content ?? null
      })
      if (semantic.status === 'applied' && summarizedBy) {
        const excerpts = semantic.digest.notes.map(note => `[${semantic.digest.sourceIds[note.source - 1].split(':')[0]}] ${note.quote}`)
        const assistantExcerpts: string[] = []
        let characters = 0
        for (const excerpt of mergeUnique(excerpts, summary.assistantExcerpts ?? [])) {
          characters += excerpt.slice(excerpt.indexOf('] ') + 2).length
          if (characters > SEMANTIC_HISTORY_EXCERPT_CHAR_LIMIT) break
          assistantExcerpts.push(excerpt)
        }
        const tokens = estimateTextTokens(jsonText({ ...summary, assistantExcerpts }))
        if (tokens + retainedTokens < beforeTokens) {
          summary.assistantExcerpts = assistantExcerpts
          summaryTokens = tokens
          model = summarizedBy
        }
      }
    }
  }
  if (summaryTokens + retainedTokens >= beforeTokens) return null
  return prisma.$transaction(async tx => {
    // Manual and automatic callers on different workers can choose different
    // tail sizes. Only append if the checkpoint we built on is still current.
    if (target === 'manual') {
      if (!await manualSourceIsCurrent(tx)) return null
    } else await tx.$queryRaw`SELECT id FROM agent_sessions WHERE id = ${sessionId} AND user_id = ${userId} FOR UPDATE`
    const current = await latestCheckpoint(tx)
    if (current && current.id !== previous?.id) return checkpointRecord(current)
    if (model === 'deterministic-v2' && await hasSummaryInProgress?.(tx)) return null
    const created = await tx.contextCheckpoint.create({
      data: {
        sessionId, runId: source.at(-1)?.runId ?? null, sourceMessageCount: source.length,
        sourceMessageIds: source.map((item) => item.id), sourceStartedAt: source[0].createdAt,
        sourceEndedAt: source.at(-1)!.createdAt, sourceTokens: estimateTextTokens(sourceText),
        summaryTokens, model, version: (previous?.version ?? 0) + 1,
        sourceHash,
        summary: summary as unknown as object, validation,
      },
    })
    return checkpointRecord(created)
  })
}

/** 同一进程内按会话单飞，避免自动压缩与手动压缩同时生成重复版本。 */
export async function compactSessionContext(userId: string, sessionId: string, target: true | 'manual' | number, activeRunId?: string): Promise<ContextCheckpoint | null> {
  const key = `${userId}:${sessionId}`
  const active = compactionJobs.get(key)
  if (active) return active
  const job = compactSessionContextInternal(userId, sessionId, target, activeRunId).finally(() => {
    if (compactionJobs.get(key) === job) compactionJobs.delete(key)
  })
  compactionJobs.set(key, job)
  return job
}

export async function getContextState(userId: string, sessionId: string, preferRequest = false): Promise<ContextState> {
  const session = await prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { novelId: true } })
  if (!session) throw new DataAccessError(404, 'AGENT_SESSION_NOT_FOUND', 'Agent 会话不存在。')
  const [checkpoint, directives, event] = await Promise.all([
    prisma.contextCheckpoint.findFirst({ where: { sessionId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }] }),
    sessionDirectives(userId, session.novelId, sessionId),
    preferRequest ? prisma.agentRunEvent.findFirst({
      where: { type: 'context.usage', run: { userId, sessionId, ...MAIN_RUN_FILTER } },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }, { id: 'desc' }],
      select: { runId: true, seq: true, createdAt: true, payload: true },
    }) : null,
  ])
  const base = { contextWindowTokens: AGENT_CONTEXT_USABLE_TOKENS, compactionThreshold: 1, warningThreshold: WARNING_THRESHOLD, activeDirectiveCount: directives.length,
    checkpoint: checkpoint ? checkpointRecord(checkpoint) : null }
  if (event && (!checkpoint || event.createdAt > checkpoint.createdAt)) {
    const sample = contextUsageSchema.safeParse(event.payload)
    if (sample.success) {
      const { estimatedTokens } = sample.data
      return { ...base, requestSample: { runId: event.runId, seq: event.seq, sampledAt: event.createdAt.toISOString() },
        estimatedTokens, usageRatio: estimatedTokens / AGENT_CONTEXT_USABLE_TOKENS }
    }
  }
  // Historical clients and sessions without a measured request use saved history.
  const recent = await prisma.agentMessage.findMany({ where: windowMessagesWhere(sessionId, checkpointBoundary(checkpoint)),
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { parts: true } })
  const estimatedTokens = estimateTextTokens(recent.map((item) => messageText(item.parts)).join('\n')) + (checkpoint?.summaryTokens ?? 0)
  return { ...base, estimatedTokens, usageRatio: estimatedTokens / AGENT_CONTEXT_USABLE_TOKENS }
}

export async function loadContextCheckpoint(sessionId: string): Promise<{ checkpoint: ContextCheckpoint | null; sourceEndedAt: Date | null; sourceEndMessageId: string | null }> {
  const record = await prisma.contextCheckpoint.findFirst({ where: { sessionId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }] })
  return {
    checkpoint: record ? checkpointRecord(record) : null,
    sourceEndedAt: record?.sourceEndedAt ?? null,
    sourceEndMessageId: lastSourceMessageId(record?.sourceMessageIds),
  }
}

function detailRecord(record: { id: string; role: string; parts: unknown; createdAt: Date }, boundary: ContextCheckpointBoundary | null): ContextDetailRecord {
  const text = messageText(record.parts)
  return {
    id: record.id,
    role: record.role,
    createdAt: record.createdAt.toISOString(),
    estimatedTokens: estimateTextTokens(text),
    excerpt: text.slice(0, 160),
    inWindow: isAfterCheckpointBoundary(record, boundary),
  }
}

function windowMessagesWhere(sessionId: string, boundary: ContextCheckpointBoundary | null): Prisma.AgentMessageWhereInput {
  if (!boundary) return { sessionId }
  return { sessionId, OR: [
    { createdAt: { gt: boundary.createdAt } },
    ...(boundary.messageId ? [{ createdAt: boundary.createdAt, id: { gt: boundary.messageId } }] : []),
  ] }
}

/** The detail view describes retained conversation history, independently of the current model request. */
export async function getContextDetail(
  userId: string,
  sessionId: string,
  view: 'records' | 'checkpoints' | 'final',
  page: number,
  pageSize: number,
): Promise<ContextDetail> {
  const session = await prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { novelId: true } })
  if (!session) throw new DataAccessError(404, 'AGENT_SESSION_NOT_FOUND', 'Agent 会话不存在。')
  const skip = (page - 1) * pageSize

  if (view === 'checkpoints') {
    const [total, rows] = await Promise.all([
      prisma.contextCheckpoint.count({ where: { sessionId } }),
      prisma.contextCheckpoint.findMany({ where: { sessionId }, orderBy: { createdAt: 'desc' }, skip, take: pageSize }),
    ])
    return { view, items: rows.map(checkpointRecord), total, page, pageSize }
  }

  const checkpoint = await prisma.contextCheckpoint.findFirst({ where: { sessionId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }] })
  const boundary = checkpointBoundary(checkpoint)

  if (view === 'records') {
    const [total, rows] = await Promise.all([
      prisma.agentMessage.count({ where: { sessionId } }),
      prisma.agentMessage.findMany({
        where: { sessionId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
        select: { id: true, role: true, parts: true, createdAt: true },
      }),
    ])
    return { view, items: rows.map((item) => detailRecord(item, boundary)), total, page, pageSize }
  }

  const [directives, windowRows] = await Promise.all([
    sessionDirectives(userId, session.novelId, sessionId),
    prisma.agentMessage.findMany({
      where: windowMessagesWhere(sessionId, boundary),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, role: true, parts: true, createdAt: true },
    }),
  ])
  const items = windowRows.map((item) => detailRecord(item, boundary))
  const windowTokens = estimateTextTokens(windowRows.map((item) => messageText(item.parts)).join('\n'))
  const checkpointTokens = checkpoint?.summaryTokens ?? 0
  return {
    view: 'final',
    estimatedTokens: windowTokens + checkpointTokens,
    checkpointTokens,
    checkpointDigest: checkpoint ? renderCheckpointDigest(checkpointRecord(checkpoint)) : null,
    directiveDigest: renderDirectiveDigest(directives),
    window: { items: items.slice(skip, skip + pageSize), total: items.length, page, pageSize },
  }
}
