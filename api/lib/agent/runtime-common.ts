import { reportText } from './report-continuation.js'
import { createHash } from 'node:crypto'
import { setTimeout as contentionDelay } from 'node:timers/promises'
import { z } from 'zod'
import { isNovelSetupPredictionTurn, NEXT_PROMPT_MAX_LENGTH } from './next-prompt.js'
import { responsesContinuationSchema } from '../ai-responses-continuation.js'
import { Prisma } from '@prisma/client'
import { DataAccessError, prisma } from '../prisma.js'
import { parentContentionGate, type ParentContentionScope } from './runtime-parent-contention.js'

export const DURABLE_RUNTIME_VERSION = 1
export type RuntimeTx = Prisma.TransactionClient

export function runtimeError(code: string, message: string): never {
  throw new DataAccessError(409, code, message)
}

export function runtimeId(value: unknown, max = 64): asserts value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > max) {
    runtimeError('RUNTIME_INPUT_INVALID', '持久执行请求身份无效。')
  }
}

function canonical(input: unknown): string {
  const parts: string[] = [], keys = new Map<string, string>()
  // One call-local buffer avoids rebuilding each nested object string. Only
  // immutable key encodings are shared; values/proofs are always visited anew.
  const append = (value: unknown, depth: number): void => {
    if (depth > 32) return runtimeError('RUNTIME_INPUT_INVALID', '持久执行数据嵌套过深。')
    if (value === null) { parts.push('null'); return }
    if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) {
      parts.push(JSON.stringify(value)); return
    }
    if (Array.isArray(value)) {
      parts.push('[')
      Array.from(value, (item, index) => { if (index) parts.push(','); append(item, depth + 1) })
      parts.push(']'); return
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      parts.push('{'); let index = 0
      for (const key of Object.keys(value).sort()) {
        if (index++) parts.push(',')
        let quoted = keys.get(key)
        if (quoted === undefined) { quoted = JSON.stringify(key); keys.set(key, quoted) }
        parts.push(quoted, ':'); append((value as Record<string, unknown>)[key], depth + 1)
      }
      parts.push('}'); return
    }
    return runtimeError('RUNTIME_INPUT_INVALID', '持久执行数据不是合法JSON。')
  }
  append(input, 0)
  return parts.join('')
}

function runtimeJsonText(value: unknown): string {
  const text = canonical(value)
  if (Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) runtimeError('RUNTIME_PAYLOAD_TOO_LARGE', '持久执行回执超过允许大小，需要分块交付。')
  // JSON null at the top level has a distinct Prisma sentinel; use an object envelope instead.
  if (value === null) runtimeError('RUNTIME_INPUT_INVALID', '回执必须使用非空JSON信封。')
  return text
}

/** Verification needs the identical frozen bytes, not another parsed copy of
 * the snapshot. Keep the original canonical/size/type validation unchanged. */
export function runtimeJsonHash(value: unknown): string {
  return createHash('sha256').update(runtimeJsonText(value)).digest('hex')
}

export function runtimeJson(value: unknown): { value: Prisma.InputJsonValue; hash: string } {
  const text = runtimeJsonText(value)
  return { value: JSON.parse(text), hash: createHash('sha256').update(text).digest('hex') }
}

/** Diagnostics may contain codes and a source location, never SQL, inputs,
 * provider bodies, URLs or the raw exception. Keep the first failure even
 * when cleanup later reports an independent lease conflict. */
export function runtimeFailureDetail(error: unknown) {
  const code = error instanceof DataAccessError || error instanceof Prisma.PrismaClientKnownRequestError
    ? error.code : error instanceof z.ZodError ? 'INVALID_RUNTIME_DATA' : 'UNEXPECTED_RUNTIME_ERROR'
  const site = error instanceof Error ? error.stack?.split('\n').filter(line => !/\bat (?:Object\.)?runtimeError \(/u.test(line)).find(line => /^\s+at .*[/\\]api[/\\]lib[/\\]agent[/\\]/u.test(line))
    ?.match(/[/\\]api[/\\]lib[/\\]agent[/\\]([a-z0-9-]+\.[cm]?[jt]s:\d+:\d+)\)?$/u)?.[1] : undefined
  return { code: /^[A-Z0-9_]{1,96}$/.test(code) ? code : 'UNEXPECTED_RUNTIME_ERROR', ...(site && { site }) }
}

export function isRuntimeSerializationConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError
    && (error.code === 'P2034' || error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))
}

/** The callback is database-only: it may retry. Never put a provider/network call here. */
export async function runtimeTransaction<T>(work: (tx: RuntimeTx) => Promise<T>, options: {
  contentionBackoff?: boolean; contentionScope?: ParentContentionScope; signal?: AbortSignal; deadline?: number; timeoutMs?: 20000
  transactionDeadline?: number; stagnationProof?: boolean; progressRecovery?: boolean
} = {}): Promise<T> {
  options = { ...options, ...(options.contentionScope ? { contentionScope: { ...options.contentionScope } } : {}) }
  const recovery = options.progressRecovery || options.stagnationProof
  const retryDeadline = recovery
    ? Math.min(Date.now() + 45_000, options.deadline ?? Infinity, options.transactionDeadline ?? Infinity) : undefined
  if (recovery) options.deadline = retryDeadline
  for (let attempt = 0; attempt < (recovery ? 6 : 4); attempt++) {
    if (recovery) options.signal?.throwIfAborted()
    let entered = false
    let rolledBackTimeout: unknown
    try {
      // Permit wait and connection acquisition share the original 5s allowance.
      // No Serializable snapshot exists while queued. Each retry releases its
      // permit after rollback, before the unchanged contention delay below.
      const deadline = Math.min(Date.now() + 5000, options.deadline ?? Infinity, options.transactionDeadline ?? Infinity)
      const permit = options.contentionScope ? await parentContentionGate.acquire(options.contentionScope, { deadline, signal: options.signal }) : undefined
      try {
        if ((permit || recovery) && options.signal?.aborted) runtimeError('RUNTIME_CONTENTION_ABORTED', '数据库等待已取消，尚未执行。')
        const now = Date.now()
        const remaining = ((recovery ? retryDeadline : options.transactionDeadline) ?? Infinity) - now
        const maxWait = Math.min(permit ? Math.floor(deadline - now) : 5000, remaining)
        if (maxWait <= 0) runtimeError('RUNTIME_CONTENTION_TIMEOUT', '数据库等待已超时，尚未执行。')
        const timeout = Math.min(options.timeoutMs ?? 10000, remaining)
        return await prisma.$transaction(async tx => {
          entered = true
          try { return await work(tx) }
          catch (error) {
            // Only a query failure escaping the DB-only callback proves that
            // this attempt never reached commit. Never replay a lost commit reply.
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') rolledBackTimeout = error
            throw error
          }
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait, timeout })
      } finally { permit?.release() }
    } catch (error) {
      // Raw SELECT ... FOR UPDATE can surface PostgreSQL serialization/deadlock
      // failures as P2010, not P2034. Retry the entire DB-only transaction with a
      // fresh snapshot; never classify by localized message text.
      const conflict = isRuntimeSerializationConflict(error)
        || error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
      // Pool exhaustion before entering the callback cannot have produced
      // any effect. Allow one fresh acquisition. Never infer a failed commit.
      const noConnection = !entered && attempt === 0 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2024'
      const expired = noConnection || (rolledBackTimeout !== undefined && error === rolledBackTimeout)
      const canRetry = !options.signal?.aborted && Date.now() < Math.min(options.deadline ?? Infinity, options.transactionDeadline ?? Infinity)
      // Progress proofs and saved frames share the same limit of
      // five retries in 45s, only after a confirmed serialization rollback.
      // Each attempt reacquires the lease and reads any existing receipt.
      if (canRetry && attempt >= 2 && attempt < (recovery ? 5 : 3)
        && retryDeadline !== undefined && isRuntimeSerializationConflict(error)) {
        const delay = (500 + Math.floor(Math.random() * 501)) * (attempt - 1)
        if (Date.now() + delay >= retryDeadline) throw error
        await contentionDelay(delay)
        if (options.signal?.aborted || Date.now() >= retryDeadline) throw error
        options.transactionDeadline = retryDeadline
        continue
      }
      if (canRetry && (conflict || (expired && options.transactionDeadline === undefined)) && attempt < 2) {
        // First three DB-only attempts and fresh snapshots. Child workers can
        // desynchronize bounded SSI contention; never retry a paid HTTP call.
        // Maximum combined delay: 150 + 300 = 450ms.
        if (options.contentionBackoff) await contentionDelay(attempt === 0 ? 50 + Math.floor(Math.random() * 101) : 100 + Math.floor(Math.random() * 201))
        // A single ordinary conflict still retries immediately. Break a
        // repeated collision before the last attempt, outside the transaction.
        else if (attempt === 1 && isRuntimeSerializationConflict(error) && !options.transactionDeadline)
          await contentionDelay(50 + Math.floor(Math.random() * 101))
        if (options.signal?.aborted || Date.now() >= (options.deadline ?? Infinity)) throw error
        continue
      }
      throw error
    }
  }
  return runtimeError('RUNTIME_CONCURRENCY_CONFLICT', '执行状态更新冲突，请核对后重试。')
}

export async function databaseNow(tx: RuntimeTx): Promise<Date> {
  const [row] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`
  return row.now
}

async function readOwnedLockedRun<T>(tx: RuntimeTx, userId: string, runId: string, readLocked: () => Promise<T | null>) {
  runtimeId(userId); runtimeId(runId)
  // Read identity first, then take parent locks before the child. All common
  // effect/lease/control paths share this order, including paused recovery.
  const delegated = await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: runId } })
  if (delegated) {
    if (await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: delegated.currentParentRunId } })) return runtimeError('RUNTIME_CHILD_RECURSION_DENIED', '不支持嵌套子任务执行。')
    const parent = await lockRunRoot(tx, userId, delegated.currentParentRunId)
    if (parent.root.id !== delegated.parentRootId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '子任务父级范围不匹配。')
  }
  const run = await readLocked()
  if (!run) return runtimeError('RUNTIME_SCOPE_MISMATCH', '任务不存在或不属于当前用户。')
  return run
}

export async function lockOwnedRun(tx: RuntimeTx, userId: string, runId: string) {
  return readOwnedLockedRun(tx, userId, runId, async () => {
    await tx.$queryRaw`SELECT id FROM agent_runs WHERE id = ${runId} AND user_id = ${userId} FOR UPDATE`
    return tx.agentRun.findFirst({ where: { id: runId, userId } })
  })
}

type LeaseRunRow = { id: string; userId: string; sessionId: string; novelId: string; taskRootId: string | null; runtimeProtocolVersion: number; status: string }
type LeaseRootRow = { id: string; userId: string; sessionId: string; novelId: string; protocolVersion: number; status: string; authorizationMode: string; executionLocation: string | null; placementProtocolVersion: number | null }
function checkedRoot<T extends Pick<LeaseRootRow, 'userId' | 'sessionId' | 'novelId' | 'protocolVersion'>>(run: Pick<LeaseRunRow, 'sessionId' | 'novelId'>, root: T | null, userId: string): T {
  if (!root || root.userId !== userId || root.sessionId !== run.sessionId || root.novelId !== run.novelId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '持久任务范围不匹配。')
  if (root.protocolVersion !== DURABLE_RUNTIME_VERSION) runtimeError('RUNTIME_VERSION_MISMATCH', '持久任务需要兼容版本的执行器。')
  return root
}

export async function lockRunRoot(tx: RuntimeTx, userId: string, runId: string) {
  const run = await lockOwnedRun(tx, userId, runId)
  if (run.runtimeProtocolVersion !== DURABLE_RUNTIME_VERSION || !run.taskRootId) runtimeError('RUNTIME_VERSION_MISMATCH', '任务尚未建立兼容的持久执行协议。')
  await tx.$queryRaw`SELECT id FROM agent_task_roots WHERE id = ${run.taskRootId} FOR UPDATE`
  const root = checkedRoot(run, await tx.agentTaskRoot.findUnique({ where: { id: run.taskRootId } }), userId)
  return { run, root }
}

/** The lease fence needs identity/status, never whole frozen request JSON.
 * Read those columns in the original ordered row-lock statements themselves. */
export async function lockRunRootForLease(tx: RuntimeTx, userId: string, runId: string) {
  const run = await readOwnedLockedRun(tx, userId, runId, async () => {
    const [row] = await tx.$queryRaw<LeaseRunRow[]>`SELECT id, user_id AS "userId", session_id AS "sessionId", novel_id AS "novelId",
      task_root_id AS "taskRootId", runtime_protocol_version AS "runtimeProtocolVersion", status::text AS status
      FROM agent_runs WHERE id = ${runId} AND user_id = ${userId} FOR UPDATE`
    return row ?? null
  })
  if (run.runtimeProtocolVersion !== DURABLE_RUNTIME_VERSION || !run.taskRootId) runtimeError('RUNTIME_VERSION_MISMATCH', '任务尚未建立兼容的持久执行协议。')
  const [row] = await tx.$queryRaw<LeaseRootRow[]>`SELECT id, user_id AS "userId", session_id AS "sessionId", novel_id AS "novelId",
    protocol_version AS "protocolVersion", status::text AS status, authorization_mode::text AS "authorizationMode",
    execution_location AS "executionLocation", placement_protocol_version AS "placementProtocolVersion"
    FROM agent_task_roots WHERE id = ${run.taskRootId} FOR UPDATE`
  const root = checkedRoot(run, row ?? null, userId)
  return { run, root }
}

const count = z.number().int().nonnegative().max(2147483647)
export const durableChatResultSchema = z.object({
  content: z.string(), reasoning: z.string(), finishReason: z.enum(['stop', 'tool_calls', 'length']),
  responsesContinuation: responsesContinuationSchema.optional(),
  nextPrompt: z.string().min(1).max(NEXT_PROMPT_MAX_LENGTH).optional(),
  nextPromptSuppressed: z.literal(true).optional(),
  toolCalls: z.array(z.object({ id: z.string(), name: z.string(), arguments: z.string(), incomplete: z.boolean().optional() })),
  usage: z.object({ promptTokens: count, completionTokens: count, totalTokens: count, promptCacheHitTokens: count.nullable(), promptCacheMissTokens: count.nullable() }),
}).strict()

/** Both the reducer and tool provenance checks bind this same assistant turn to the provider receipt. */
export function projectDurableAssistantResult(result: z.infer<typeof durableChatResultSchema>, reportDraft?: string) {
  const acceptsPrediction = result.finishReason === 'stop' && !result.toolCalls.length
    || isNovelSetupPredictionTurn(result.finishReason, result.toolCalls)
  return { role: 'assistant' as const, content: (result.finishReason === 'stop' && !result.toolCalls.length
    ? reportText(reportDraft, result.content) : result.content) || null, reasoning: result.reasoning,
    ...(result.responsesContinuation ? { responsesContinuation: result.responsesContinuation } : {}),
    ...(acceptsPrediction && result.nextPrompt ? { nextPrompt: result.nextPrompt } : {}),
    ...(result.nextPromptSuppressed ? { nextPromptSuppressed: true as const } : {}),
    ...(result.toolCalls.length ? { toolCalls: result.toolCalls } : {}) }
}

/** Shared wire format. Kept independent of dispatch/reduction to avoid a cycle. */
export const formatDurableToolObservation = (action: string, output: string) => `<tool_output tool="${action}">\n${output}\n</tool_output>`

export const TOOL_OBSERVATION_INLINE_BYTES = 64 * 1024
export function formatReferencedToolObservation(action: string, output: string, source: { operationId: string; resultHash: string }) {
  return formatDurableToolObservation(action, JSON.stringify({ archivedToolOutput: true, ...source, totalChars: output.length,
    instruction: '结果原文已保存。使用 execution_context_read 传入operationId、resultHash、offset和limit分页回读。此引用不是已读取原文，不授予修改基线，也不表示任务完成。' }))
}

export function matchesToolObservation(action: string, output: string, observed: string, source: { operationId: string; resultHash: string }) {
  return observed === formatDurableToolObservation(action, output) || observed === formatReferencedToolObservation(action, output, source)
}

export const STRUCTURE_MUTATIONS = ['volume_update', 'volume_move', 'volume_delete', 'chapter_move', 'chapter_move_to_volume', 'chapter_split', 'chapter_merge'] as const
/** DB-only task artifacts; none of these is manuscript write authority. */
export const TASK_ARTIFACT_ACTIONS = ['directive_save', 'directive_supersede', 'research_report_save', 'quality_finding_feedback',
  'character_voice_save', 'experience_anchor_save', 'style_profile_extract', 'style_learn', 'style_create', 'style_apply', 'first_three_prototype_build',
  'skill_catalog', 'skill_load', 'skill_run_explain', 'skill_shared_invites', 'skill_install_writing', 'skill_create_draft', 'skill_test',
  'skill_enable', 'skill_install_shared', 'skill_rollback', 'skill_publish'] as const

export function structureContentTargets(action: string, args: Record<string, unknown>): string[] {
  return action === 'chapter_split' ? [String(args.chapterId)] : action === 'chapter_merge' ? [String(args.targetChapterId), String(args.sourceChapterId)] : []
}

export const durablePauseSchema = z.discriminatedUnion('reason', [
  z.object({ reason: z.literal('user_stop'), runIds: z.array(z.string()) }).strict(),
  z.object({ reason: z.enum(['needs_input', 'server_timeout', 'save_conflict', 'model_configuration_changed', 'custom_model_not_found', 'child_incomplete', 'operation_pending', 'connection_lost', 'review_retry_decision', 'review_receipt_pending', 'provider_routes_exhausted', 'provider_auth_error', 'provider_service_unavailable', 'model_receipt_pending']), runIds: z.array(z.string()),
    sourceRevision: z.number().int().nonnegative(), sourceHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ reason: z.literal('model_stalled'), runIds: z.array(z.string()),
    sourceRevision: z.number().int().nonnegative(), sourceHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
])
export { MODEL_STALLED_MESSAGE } from '../../../shared/agent-interruption.js'
