import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { assertFrozenWritingContract } from './writing-contract.js'
import { DataAccessError } from '../prisma.js'
import { runtimeJson } from './runtime-common.js'
import { activeChapterScope } from '../data/internal.js'

type Subject = { userId: string; novelId: string; runId: string }
type OriginalRequest = { prompt: string | null; spec: unknown; taskId: string; sourceRunId: string; parentRunId: string | null }
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
export function originalPrompt(value: unknown): string | null {
  const object = record(value)
  if (typeof object?.prompt === 'string') return object.prompt
  const texts = Array.isArray(value) ? value.flatMap(part => {
    const item = record(part)
    return item?.type === 'text' && typeof item.text === 'string' ? [item.text] : []
  }) : []
  return texts.length ? texts.join('\n') : null
}

/** Read the authenticated admission lineage, never a tool answer, summary or
 * child's generated brief. Saved inputs and their hashes are left untouched. */
export async function readOriginalTaskRequest(tx: Prisma.TransactionClient, subject: Subject): Promise<OriginalRequest> {
  // Native lineage reads use the authenticated root below. Do not repeatedly
  // deserialize its duplicated run taskSpec/startRequest and unrelated usage.
  const identity = await tx.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId },
    select: { id: true, sessionId: true, taskRootId: true } })
  if (!identity) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '原任务身份无法核实。')
  const rootSelect = { id: true, userId: true, novelId: true, inputHash: true, specSnapshot: true, requestSnapshot: true,
    runs: { where: { userId: subject.userId, novelId: subject.novelId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1, select: { id: true } } } satisfies Prisma.AgentTaskRootSelect
  // Native roots have a real relation to read as one database request. Keep the
  // separate legacy lookups for historical runs without that persisted root.
  const lineage = identity.taskRootId ? await tx.agentRun.findFirst({ where: { id: identity.id, userId: subject.userId,
    novelId: subject.novelId, taskRootId: identity.taskRootId }, select: { incomingChildGrant: true,
    session: { select: { userId: true, novelId: true, spawnedFromRunId: true, spawnedFromSessionId: true } }, taskRoot: { select: rootSelect } } }) : null
  if (identity.taskRootId && !lineage) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '原任务身份无法核实。')
  const incoming = lineage ? lineage.incomingChildGrant : await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: identity.id } })
  if (incoming && runtimeJson(incoming.snapshot).hash !== incoming.snapshotHash) throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '子任务授权来源损坏。')
  if (incoming) (await import('./runtime-child.js')).verifyChildGrant(incoming)
  const session = lineage ? (lineage.session.userId === subject.userId && lineage.session.novelId === subject.novelId ? lineage.session : null)
    : await tx.agentSession.findFirst({ where: { id: identity.sessionId, userId: subject.userId, novelId: subject.novelId }, select: { spawnedFromRunId: true, spawnedFromSessionId: true } })
  if (!incoming && session?.spawnedFromRunId) {
    const parent = await tx.agentRun.findFirst({ where: { id: session.spawnedFromRunId, sessionId: session.spawnedFromSessionId ?? undefined,
      userId: subject.userId, novelId: subject.novelId }, select: { id: true, session: { select: { spawnedFromRunId: true } } } })
    if (!parent || parent.session.spawnedFromRunId) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '派生任务原授权链无法核实。')
    const original = await readOriginalTaskRequest(tx, { ...subject, runId: parent.id })
    return { ...original, parentRunId: parent.id }
  }
  const rootId = incoming?.parentRootId ?? identity.taskRootId
  if (rootId) {
    // One Prisma read carries native identity and its original related rows.
    // Child authority still resolves the distinct authenticated parent root.
    const root = incoming ? await tx.agentTaskRoot.findFirst({ where: { id: rootId, userId: subject.userId, novelId: subject.novelId }, select: rootSelect }) : lineage?.taskRoot
    if (!root || root.id !== rootId || root.userId !== subject.userId || root.novelId !== subject.novelId) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '原任务范围无法核实。')
    if (runtimeJson({ spec: root.specSnapshot, request: root.requestSnapshot }).hash !== root.inputHash) throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原任务输入损坏。')
    return { prompt: originalPrompt(root.requestSnapshot),
      spec: root.specSnapshot, taskId: root.id, parentRunId: incoming?.currentParentRunId ?? null, sourceRunId: root.runs[0]?.id ?? identity.id }
  }
  // Legacy tasks retain their original source-row interpretation.
  let run = await tx.agentRun.findFirstOrThrow({ where: { id: identity.id, userId: subject.userId, novelId: subject.novelId } })
  const taskId = record(run.taskSpec)?.id
  if (typeof taskId === 'string') {
    run = await tx.agentRun.findFirstOrThrow({ where: { userId: subject.userId, novelId: subject.novelId, sessionId: run.sessionId,
      taskSpec: { path: ['id'], equals: taskId }, incomingChildGrant: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  }
  const request = record(run.startRequest)
  const admissionMessage = request?.prompt ? null : await tx.agentMessage.findFirst({ where: { runId: run.id, role: 'user', NOT: { id: { startsWith: 'live-' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { parts: true } })
  const textParts = Array.isArray(admissionMessage?.parts) ? admissionMessage.parts.flatMap(part => {
    const value = record(part)
    return value?.type === 'text' && typeof value.text === 'string' ? [value.text] : []
  }) : []
  const prompt = typeof request?.prompt === 'string' ? request.prompt : textParts.length ? textParts.join('\n') : null
  return { prompt, spec: run.taskSpec, taskId: typeof taskId === 'string' ? taskId : run.id, sourceRunId: run.id, parentRunId: null }
}

/** Audit only runs whose owned admission/child lineage resolves to this same
 * human request. Child briefs and unrelated runs in the session add no scope. */
export async function originalTaskRunIds(tx: Prisma.TransactionClient, subject: Subject, original: OriginalRequest): Promise<string[]> {
  const source = await tx.agentRun.findFirstOrThrow({ where: { id: original.sourceRunId, userId: subject.userId, novelId: subject.novelId } })
  const main = source.taskRootId
    ? await tx.agentRun.findMany({ where: { taskRootId: source.taskRootId, userId: subject.userId, novelId: subject.novelId }, select: { id: true } })
    : await tx.agentRun.findMany({ where: { id: { in: await (await import('./task-lineage.js')).getTaskRunIds(source.sessionId, source.id, tx) },
        userId: subject.userId, novelId: subject.novelId }, select: { id: true } })
  const ids = new Set([source.id, ...main.map(run => run.id)])
  if (source.taskRootId) {
    const grants = await tx.agentChildExecutionGrant.findMany({ where: { parentRootId: source.taskRootId }, include: { childRun: true } })
    for (const grant of grants) {
      (await import('./runtime-child.js')).verifyChildGrant(grant)
      if (grant.childRun.userId !== subject.userId || grant.childRun.novelId !== subject.novelId) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '子任务原授权身份不一致。')
      const childOriginal = await readOriginalTaskRequest(tx, { ...subject, runId: grant.childRunId })
      if (childOriginal.sourceRunId !== source.id) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '子任务不属于原章节请求。')
      ids.add(grant.childRunId)
    }
  } else {
    const children = await tx.agentRun.findMany({ where: { userId: subject.userId, novelId: subject.novelId,
      session: { spawnedFromRunId: { in: [...ids] }, userId: subject.userId, novelId: subject.novelId } }, select: { id: true } })
    for (const child of children) {
      if ((await readOriginalTaskRequest(tx, { ...subject, runId: child.id })).sourceRunId !== source.id) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '派生任务不属于原章节请求。')
      ids.add(child.id)
    }
  }
  return [...ids]
}

export function hasOriginalRepairAuthority(prompt: string | null): boolean {
  if (!prompt) return false
  return prompt.replace(/([零〇一二两三四五六七八九十百千0-9]+\s*(?:章)?)\s*[，,]\s*(?=第?\s*[零〇一二两三四五六七八九十百千0-9]+)/gu, '$1、')
    .split(/[。！？!?；;\n，,]+/u).some(clause => !/(?:不要|无需|不用|不必|禁止|不得|不能|(?<!分)别|只读|不改|不修改|不修订|do not|don't|must not|read.only)/iu.test(clause)
    && !/^\s*(?:请问|如何|怎么|怎样|能否解释|解释|what\b|why\b|how\b)/iu.test(clause)
    && /(?:修复|修正|修订|纠正|纠错|改写|修改|润色|重写|整改|优化|(?:开始|从|逐章|帮我|请你).{0,20}改(?:[，,。\s]|$|一下|正文|第|这|当前)|(?:^|请|帮我)改(?:第|这|当前|全书|一下)|(?:帮我|请你|直接)解决|解决.{0,12}(?:问题|错误)|repair|revise|rewrite|polish|fix\b)/iu.test(clause
      .replace(/(?:提出|给出|提供|列出|说明|输出|讲解).{0,32}(?:建议|方案|思路|方法|报告)/gu, '')
      .replace(/(?:修复|修正|修订|纠正|纠错|改写|修改|润色|重写|整改|优化)(?:的)?(?:建议|方案|思路|方法|情况)/gu, '')))
}

export async function assertOriginalRepairAuthority(tx: Prisma.TransactionClient, subject: Subject, chapterId?: string) {
  const original = await readOriginalTaskRequest(tx, subject)
  if (!await effectiveOriginalRepairAuthority(tx, subject, original, chapterId)) {
    // An explicit repair of the current request's new draft is frozen before
    // its chapter ID exists. Only the canonical create binding may fill it.
    const spec = taskSpecSchema.safeParse(original.spec).data
    if (chapterId && spec?.scope.writingActions && spec.scope.localEditBoundary?.version !== 3
      && !spec.scope.writingInterpretation?.revisionDenied) {
      const chapter = await tx.chapter.findFirst({ where: { id: chapterId, authorId: subject.userId, ...activeChapterScope(subject.novelId) },
        select: { id: true, orderIndex: true } })
      if (chapter && spec.scope.writingActions.operations.some(operation => operation.kind === 'revise' && operation.resolution === 'bound'
        && operation.targets.some(target => target.chapterId === null && target.orderIndex === chapter.orderIndex))
        && await (await import('./writing-scope.js')).readNewDraftWritingAuthority(tx, subject, chapter)) return
    }
    throw new DataAccessError(409, 'REPAIR_NOT_AUTHORIZED', '原始请求未授权检查后改写正文；保留报告与当前正文。')
  }
}

/** Reuse the authenticated effective target for old binder corrections and
 * real clarification receipts. The saved author request is never rewritten. */
export async function effectiveOriginalRepairAuthority(tx: Prisma.TransactionClient, subject: Subject,
  original: { prompt: string | null; spec: unknown }, chapterId?: string): Promise<boolean> {
  if (originalRepairAuthority(original, chapterId)) return true
  const parsed = taskSpecSchema.safeParse(original.spec)
  if (!parsed.success || !parsed.data.scope.agentWritingProtocol
    && (parsed.data.scope.writing?.kind !== 'needs_input' || !parsed.data.scope.authorEffects?.manuscript)) return false
  const effective = await (await import('./writing-scope.js')).effectiveWritingTaskSpec(tx, subject, parsed.data)
  return originalRepairAuthority({ ...original, spec: effective }, chapterId)
}

/** Fresh author interpretation is the authority; recovery never substitutes a
 * truncated goal or a second lexical classifier for its frozen decision. */
export function originalRepairAuthority(original: { prompt: string | null; spec: unknown }, chapterId?: string): boolean {
  const raw = record(original.spec), scope = record(raw?.scope)
  if (scope?.agentWritingProtocol === 1) {
    const parsed = taskSpecSchema.safeParse(original.spec)
    const writing = parsed.success ? parsed.data.scope.writing : undefined
    return !!(parsed.success && parsed.data.scope.agentWritingBinding && parsed.data.intent === 'revise'
      && writing?.kind === 'bounded' && writing.repairAuthorized
      && (chapterId ? writing.targets.some(target => target.chapterId === chapterId) : writing.targets.length))
  }
  if (scope && 'authorEffects' in scope) {
    const parsed = taskSpecSchema.safeParse(original.spec)
    if (!parsed.success || !original.prompt || !parsed.data.scope.authorEffects
      || parsed.data.scope.authorEffects.requestHash !== createHash('sha256').update(original.prompt).digest('hex')) {
      throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原作者操作解释与请求不匹配，不能重新猜测修订授权。')
    }
    if (!parsed.data.scope.authorEffects.manuscript || scope.writingTargetProtocol !== 2) return false
  }
  if (scope?.writingTargetProtocol !== 2) return hasOriginalRepairAuthority(original.prompt)
  const parsed = taskSpecSchema.safeParse(original.spec)
  if (!parsed.success || !original.prompt || !parsed.data.scope.writingInterpretation
    || parsed.data.scope.writingInterpretation.requestHash !== createHash('sha256').update(original.prompt).digest('hex')) {
    throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原作者操作解释与请求不匹配，不能重新猜测修订授权。')
  }
  assertFrozenWritingContract(parsed.data)
  if (parsed.data.scope.writingActions) {
    if (parsed.data.scope.localEditBoundary?.version === 3 || parsed.data.scope.writing?.kind !== 'bounded'
      || parsed.data.scope.writingInterpretation.revisionDenied) return false
    const revised = parsed.data.scope.writingActions.operations.filter(operation => operation.kind === 'revise' && operation.resolution === 'bound')
    return chapterId ? revised.some(operation => operation.targets.some(target => target.chapterId === chapterId))
      : parsed.data.scope.writing.targets.length > 0 && parsed.data.scope.writing.targets.every(target => revised.some(operation =>
        operation.targets.some(item => item.chapterId === target.chapterId && item.orderIndex === target.orderIndex)))
  }
  return parsed.data.scope.localEditBoundary?.version !== 3 && parsed.data.scope.writing?.kind !== 'needs_input' && !!parsed.data.scope.writing?.repairAuthorized
    && parsed.data.scope.writingInterpretation.operations.some(operation => operation.kind === 'revise' && operation.polarity === 'affirmative')
}
