import { readRetiredReviewUsageIds } from './cancelled-review-recovery.js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AiUsageLog, Prisma } from '@prisma/client'
import type { AgentReviewFailureReconciliation } from '../../../shared/contracts/index.js'
import type { PendingReviewCall } from './checkpoint.js'
import { activeChapterScope } from '../data/internal.js'
import { originalTaskRunIds, readOriginalTaskRequest } from './original-request.js'
import { readQualityReviewAdmission } from './quality-review-admission.js'
import { qualityReportCheckedCurrentContent } from './quality-report-contract.js'
import { isKnownTextRequestBilling } from './text-request-billing.js'
import { runtimeJson } from './runtime-common.js'
import { applyTerminalCandidatePatch, hasLegacyTerminalCallEvidence, terminalCandidatePatchSchema, terminalCandidateReplacementIssue } from './terminal-candidate-patch.js'
import { readTerminalCandidate, terminalCandidateSchema } from './terminal-state-review.js'
import { prepareCompilerTerminalProposals } from './terminal-proposal-context.js'
import { readCompilerContinuitySource } from './compiler-continuity-source.js'
import { terminalEvidenceContext, terminalEvidenceVersion, terminalQuoteAddressVersion } from './terminal-evidence-context.js'
import { terminalCoverageInput, terminalCoverageProofs } from './terminal-fact-coverage.js'
import { DataAccessError } from '../prisma.js'

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const explicitStateArgs = z.object({ compilationId: z.string().min(1), terminalState: terminalCandidateSchema }).strict()
const reviewers = ['quality_analyze', 'continuity_validate']
const sensitive = [...reviewers, 'chapter_write', 'chapter_edit_range', 'chapter_append']

export type ReviewRequestRecoveryEvidence = PendingReviewCall & {
  notDispatched?: true
  initialAssessmentUnspent?: true
  changedReviewInput?: { chapterId: string; revision: number }
  resultAt: Date
  receipt: Omit<AgentReviewFailureReconciliation, 'admissionId'>
}

/** Read only persisted request/accounting facts. This never grants admission,
 * clears a pending call, changes accounting or certifies a failed report. */
export async function readReviewRequestRecoveryEvidence(tx: Prisma.TransactionClient,
  subject: { userId: string; novelId: string; runId: string }, pending: readonly PendingReviewCall[] = []) {
  const recovered: ReviewRequestRecoveryEvidence[] = []
  const relatedByCall = new Map<string, AiUsageLog[]>()
  const authenticatedZeroUsage = new Set<string>()
  const run = await tx.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId } })
  if (!run) return recovered
  const original = await readOriginalTaskRequest(tx, subject), ids = await originalTaskRunIds(tx, subject, original)
  const retiredUsageIds = await readRetiredReviewUsageIds(tx, subject, ids)
  const first = await tx.agentRun.findFirstOrThrow({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } })
  if (await tx.agentProviderAttempt.count({ where: { runId: { in: ids }, status: { in: ['prepared', 'dispatching', 'unknown'] } } })) return recovered
  const history = await tx.agentRunEvent.findMany({ where: { runId: { in: ids }, type: { in: ['tool.call', 'tool.result'] } },
    orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }] })
  const candidates = [...pending]
  for (const result of history) {
    const payload = object(result.payload), proof = object(payload.reviewRequestFinished)
    if (result.type !== 'tool.result' || payload.ok !== false || !reviewers.includes(String(payload.toolName))
      || typeof payload.callId !== 'string'
      || candidates.some(item => item.callId === payload.callId)) continue
    const call = history.find(row => row.type === 'tool.call' && row.runId === result.runId && object(row.payload).callId === payload.callId)
    if (!call) continue
    const args = object(object(call.payload).args)
    if (proof.version === 1 && Array.isArray(proof.usageIds) && typeof proof.chapterId === 'string' && Number.isSafeInteger(proof.revision)) {
      candidates.push({ callId: payload.callId, toolName: payload.toolName as PendingReviewCall['toolName'], chapterId: proof.chapterId,
        revision: Number(proof.revision), compilationId: typeof args.compilationId === 'string' ? args.compilationId : null })
    } else if (payload.toolName === 'continuity_validate' && typeof args.compilationId === 'string'
      && (payload.failureCode === 'CONTINUITY_INPUT_STALE' && terminalCandidatePatchSchema.safeParse(args.terminalPatch).success
        || payload.failureCode === 'TERMINAL_STATE_REVIEW_REQUIRED' && (Object.keys(args).length === 1 || explicitStateArgs.safeParse(args).success)
        || payload.failureCode === 'UNEXPECTED_TOOL_ERROR' && Object.keys(args).length === 1
          && object(object(original.spec).scope).continuityReportProtocol === 5)) {
      // Discover old local refusals even after their pending checkpoint entry
      // was reconciled. The exact same ownership/journal/usage proof below
      // authenticates them; a missing usage row alone proves nothing.
      const compiler = await tx.storyCompilation.findFirst({ where: { id: args.compilationId, userId: subject.userId,
        novelId: subject.novelId, runId: { in: ids } }, select: { chapterId: true, validation: true } })
      // A full candidate can be proposed after a body edit; the old report is
      // still bound to its own checkedRevision, not this refused request.
      const initialCompilerFailure = payload.failureCode === 'UNEXPECTED_TOOL_ERROR'
        && object(object(original.spec).scope).continuityReportProtocol === 5 && Object.keys(args).length === 1
      const revision = (initialCompilerFailure || explicitStateArgs.safeParse(args).success) && compiler?.chapterId
        ? (await tx.chapter.findFirst({ where: { id: compiler.chapterId, authorId: subject.userId, ...activeChapterScope(subject.novelId) },
          select: { revision: true } }))?.revision : object(compiler?.validation).checkedRevision
      if (compiler?.chapterId && Number.isSafeInteger(revision)) candidates.push({ callId: payload.callId, toolName: 'continuity_validate',
        chapterId: compiler.chapterId, revision: Number(revision), compilationId: args.compilationId })
    }
  }
  for (const item of candidates) {
    const events = history.filter(row => object(row.payload).callId === item.callId)
    const calls = events.filter(row => row.type === 'tool.call'), results = events.filter(row => row.type === 'tool.result')
    if (calls.length !== 1 || results.length !== 1) continue
    const call = calls[0], result = results[0], payload = object(result.payload), args = object(object(call.payload).args), proof = object(payload.reviewRequestFinished)
    if (call.runId !== result.runId || result.seq <= call.seq || result.createdAt < call.createdAt
      || payload.ok !== false || payload.toolName !== item.toolName || object(call.payload).toolName !== item.toolName
      || !reviewers.includes(item.toolName) || args.chapterId !== undefined && args.chapterId !== item.chapterId
      || args.compilationId !== undefined && args.compilationId !== item.compilationId
      || args.chapterId !== item.chapterId && args.compilationId !== item.compilationId) continue
    const chapter = await tx.chapter.findFirst({ where: { id: item.chapterId, authorId: subject.userId, ...activeChapterScope(subject.novelId) } })
    if (!chapter || chapter.revision < item.revision) continue
    const scope = object(object(original.spec).scope), writing = object(scope.writing)
    if (scope.novelId !== subject.novelId || !(writing.kind === 'bounded' ? Array.isArray(writing.targets) && writing.targets.some(value => {
      const target = object(value)
      return target.orderIndex === chapter.orderIndex && (target.chapterId == null || target.chapterId === chapter.id)
    }) : writing.kind === 'unbounded' || Array.isArray(scope.chapterIds) && scope.chapterIds.includes(chapter.id))) continue
    if (item.compilationId && !await tx.storyCompilation.findFirst({ where: { id: item.compilationId, userId: subject.userId,
      novelId: subject.novelId, runId: { in: ids }, chapterId: item.chapterId } })) continue
    const contentHash = createHash('sha256').update(chapter.content).digest('hex')
    const typed = proof.version === 1 && proof.chapterId === item.chapterId && proof.revision === item.revision
      && typeof proof.contentHash === 'string' && /^[a-f0-9]{64}$/.test(proof.contentHash)
      && (chapter.revision !== item.revision || proof.contentHash === contentHash
        || item.toolName === 'continuity_validate' && proof.contentHash === runtimeJson({ content: chapter.content }).hash)
      && Array.isArray(proof.usageIds) && proof.usageIds.length > 0 && proof.usageIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 64)
      && new Set(proof.usageIds).size === proof.usageIds.length
    const source = await tx.agentRun.findUniqueOrThrow({ where: { id: call.runId } })
    // terminalPatch was introduced with reserve-before-send journaling. A
    // closed local stale refusal on that producer can prove zero dispatch,
    // unlike an arbitrary legacy stale/provider error or an absent usage row.
    let localPatchRefusal = !typed && proof.version === 1 && proof.chapterId === chapter.id && proof.revision === chapter.revision
      && proof.contentHash === contentHash && Array.isArray(proof.usageIds) && proof.usageIds.length === 0
      && item.toolName === 'continuity_validate' && !source.taskRootId && source.runtimeProtocolVersion === 0
      && !await hasLegacyTerminalCallEvidence(tx, { runId: call.runId, callId: item.callId })
    const patch = terminalCandidatePatchSchema.safeParse(args.terminalPatch)
    if (!typed && item.toolName === 'continuity_validate' && ['CONTINUITY_INPUT_STALE', 'TERMINAL_STATE_REVIEW_REQUIRED'].includes(String(payload.failureCode))
      && !source.taskRootId && source.runtimeProtocolVersion === 0 && item.compilationId && patch.success
      && args.terminalState === undefined && chapter.revision === item.revision
      && !await hasLegacyTerminalCallEvidence(tx, { runId: call.runId, callId: item.callId })) {
      const compiler = await tx.storyCompilation.findFirst({ where: { id: item.compilationId, userId: subject.userId,
        novelId: subject.novelId, runId: { in: ids }, chapterId: chapter.id }, select: { validation: true } })
      const validation = object(compiler?.validation), candidate = readTerminalCandidate(validation)
      if (candidate && typeof validation.checkedAt === 'string' && Date.parse(validation.checkedAt) <= call.createdAt.getTime()
        && chapter.updatedAt <= call.createdAt) {
        try {
          const proposed = applyTerminalCandidatePatch(candidate, patch.data)
          localPatchRefusal = payload.failureCode === 'TERMINAL_STATE_REVIEW_REQUIRED'
            && !!terminalCandidateReplacementIssue(validation, proposed, chapter.content)
        }
        catch (error) { localPatchRefusal = payload.failureCode === 'CONTINUITY_INPUT_STALE'
          && error instanceof DataAccessError && error.code === 'CONTINUITY_INPUT_STALE' }
      }
    }
    // The same journaled producer can reject a bare or explicit full review while
    // rebuilding a known failed proposal audit, before its first reservation.
    // Rebuild all owned inputs; neither the error code nor absent usage alone
    // proves no dispatch. Older unknown/reserved calls remain fenced below.
    const explicit = explicitStateArgs.safeParse(args)
    if (!typed && !localPatchRefusal && item.toolName === 'continuity_validate'
      && payload.failureCode === 'TERMINAL_STATE_REVIEW_REQUIRED' && !source.taskRootId && source.runtimeProtocolVersion === 0
      && item.compilationId && (Object.keys(args).length === 1 || explicit.success) && args.compilationId === item.compilationId
      && chapter.revision === item.revision && chapter.updatedAt <= call.createdAt
      && !await hasLegacyTerminalCallEvidence(tx, { runId: call.runId, callId: item.callId })) {
      const compiler = await tx.storyCompilation.findFirst({ where: { id: item.compilationId, userId: subject.userId,
        novelId: subject.novelId, runId: { in: ids }, chapterId: chapter.id }, include: { bridge: true } })
      const validation = object(compiler?.validation), audit = object(validation.continuityCriticResponse)
      const candidate = readTerminalCandidate(validation)
      if (compiler?.bridge && candidate && object(audit.assessmentRequest).version === 1
        && typeof validation.checkedAt === 'string' && Date.parse(validation.checkedAt) <= call.createdAt.getTime()
        && terminalEvidenceVersion(original.spec) === 2) {
        try {
          const previous = await readCompilerContinuitySource(tx, subject, chapter, compiler.bridge.fromChapterId, 11)
          if (compiler.bridge.fromChapterId && previous?.revision !== compiler.bridge.sourceRevision) continue
          const proposed = explicit.success ? explicit.data.terminalState : candidate
          const nextContext = terminalEvidenceContext(chapter, previous, 2, terminalQuoteAddressVersion(original.spec),
            terminalCoverageInput(original.spec, compiler.preparedContext, chapter, proposed, 2, terminalCoverageProofs(previous, 2)), 5, 2)
          localPatchRefusal = !!prepareCompilerTerminalProposals({ spec: original.spec, preparedContext: compiler.preparedContext,
            validation, chapter, source: previous, candidate: proposed, nextContext })?.changes
        } catch { /* An unauthenticated or changed report is still unresolved. */ }
      }
    }
    // Typed review producers reserve before any provider send. This old local
    // refusal preceded that reservation; authenticate the complete body-only
    // lifecycle and its unchanged input, rather than treating it as unknown.
    if (!typed && !localPatchRefusal && item.toolName === 'continuity_validate'
      && payload.failureCode === 'CONTINUITY_PHASE_AUTHORITY_REQUIRED' && !source.taskRootId && source.runtimeProtocolVersion === 0
      && item.compilationId && explicit.success && chapter.revision === item.revision && chapter.updatedAt <= call.createdAt
      && !await hasLegacyTerminalCallEvidence(tx, { runId: call.runId, callId: item.callId })) {
      const compiler = await tx.storyCompilation.findFirst({ where: { id: item.compilationId, userId: subject.userId,
        novelId: subject.novelId, runId: { in: ids }, chapterId: chapter.id }, select: { validation: true } })
      const validation = object(compiler?.validation)
      if (validation.independentCheck === 'complete'
        && typeof validation.checkedAt === 'string' && Date.parse(validation.checkedAt) <= call.createdAt.getTime()
        && !readTerminalCandidate(validation)) {
        try {
          const initial = await import('./continuity-coordinator.js')
          const reservations = await tx.agentArtifact.findMany({ where: { runId: { in: ids }, artifactType: 'continuityReview',
            metadata: { path: ['assessmentChapterId'], equals: chapter.id } }, take: 1001 })
          const inputs = reservations.map(row => object(object(row.metadata).input))
          const current = inputs.find(input => input.revision === chapter.revision && object(input.bodies).current === chapter.content)
          if (current) localPatchRefusal = await initial.authenticateInitialContinuityHistory(tx, subject, {
            compilationId: item.compilationId, chapterId: chapter.id, input: {
              revision: chapter.revision, bodies: current.bodies as import('./assessment-response-lifecycle.js').LegacyAssessmentInput['bodies'],
              terminalCandidate: explicit.data.terminalState,
            } })
        } catch { /* Missing/unknown/terminal-bearing histories stay unresolved. */ }
      }
    }
    // The old body-only producer rejected this phase before reserve/send.
    // Authenticate the closed owned call and unchanged source, exact absence
    // of its reservation, and (below) every related actual billing receipt.
    if (!typed && !localPatchRefusal && item.toolName === 'continuity_validate'
      && payload.failureCode === 'CONTINUITY_PHASE_AUTHORITY_REQUIRED' && scope.continuityReportProtocol === 5
      && !source.taskRootId && source.runtimeProtocolVersion === 0 && item.compilationId
      && Object.keys(args).length === 1 && args.compilationId === item.compilationId
      && chapter.revision === item.revision && chapter.updatedAt <= call.createdAt
      && !await hasLegacyTerminalCallEvidence(tx, { runId: call.runId, callId: item.callId })) localPatchRefusal = true
    // Frozen contract5 reserves a compiler assessment before any provider
    // request. A closed, unchanged initial call with no reservation or usage
    // has not spent that phase; an error label or absent fee alone proves none.
    let initialAssessmentUnspent = false
    if (!typed && !localPatchRefusal && item.toolName === 'continuity_validate'
      && scope.continuityReportProtocol === 5 && payload.failureCode === 'UNEXPECTED_TOOL_ERROR'
      && !source.taskRootId && source.runtimeProtocolVersion === 0 && item.compilationId
      && Object.keys(args).length === 1 && args.compilationId === item.compilationId
      && chapter.revision === item.revision && chapter.updatedAt <= call.createdAt
      && !await hasLegacyTerminalCallEvidence(tx, { runId: call.runId, callId: item.callId })) {
      const compiler = await tx.storyCompilation.findFirst({ where: { id: item.compilationId, userId: subject.userId,
        novelId: subject.novelId, runId: { in: ids }, chapterId: chapter.id }, include: { bridge: true } })
      const reserved = await tx.agentArtifact.findFirst({ where: { runId: { in: ids }, artifactType: 'continuityReview',
        metadata: { path: ['assessmentChapterId'], equals: chapter.id } }, select: { id: true } })
      const previous = compiler?.bridge?.fromChapterId ? await tx.chapter.findFirst({ where: {
        id: compiler.bridge.fromChapterId, authorId: subject.userId, ...activeChapterScope(subject.novelId) },
        select: { revision: true, updatedAt: true } }) : null
      initialAssessmentUnspent = !!compiler?.bridge && compiler.status === 'active' && compiler.stage === 'check'
        && compiler.validation === null && compiler.updatedAt <= call.createdAt && !reserved
        && (!compiler.bridge.fromChapterId || previous?.revision === compiler.bridge.sourceRevision && previous.updatedAt <= call.createdAt)
      localPatchRefusal = initialAssessmentUnspent
    }
    if (payload.reviewRequestFinished !== undefined && !typed && !(localPatchRefusal && proof.version === 1
      && proof.chapterId === chapter.id && proof.revision === chapter.revision && proof.contentHash === contentHash
      && Array.isArray(proof.usageIds) && proof.usageIds.length === 0)) continue
    if (!typed && !localPatchRefusal && (source.taskRootId || source.runtimeProtocolVersion !== 0 || !String(payload.failureCode).startsWith('AI_PROVIDER_'))) continue
    if (history.some(event => {
      if (event.type !== 'tool.call' || event.id === call.id || !sensitive.includes(String(object(event.payload).toolName)) || event.createdAt > result.createdAt) return false
      const ends = history.filter(end => end.type === 'tool.result' && end.runId === event.runId && object(end.payload).callId === object(event.payload).callId && end.seq > event.seq)
      return event.createdAt >= call.createdAt || ends.length !== 1 || ends[0].createdAt >= call.createdAt
    })) continue
    const reports = await tx.chapterQualityReport.findMany({ where: { userId: subject.userId, novelId: subject.novelId,
      chapterId: item.chapterId, runId: { in: ids } }, select: { id: true, runId: true, chapterRevision: true, createdAt: true, status: true, deterministicMetrics: true } })
    const targets = [item.chapterId, ...reports.map(row => row.id), ...(item.compilationId ? [item.compilationId] : [])]
    const family = item.toolName === 'quality_analyze' ? 'agent3Humanity' : 'agent3Continuity'
    const related = await tx.aiUsageLog.findMany({ where: { userId: subject.userId, novelId: subject.novelId,
      OR: [{ agentRunId: { in: ids } }, { action: { startsWith: family }, createdAt: { gte: first.createdAt },
        OR: [{ chapterId: item.chapterId }, { targetId: { in: targets } }] }] } })
    const known = (row: typeof related[number]) => isKnownTextRequestBilling(row)
      && (row.usageSource === 'reported' || typed && (proof.usageIds as string[]).includes(row.id)
        && row.action.startsWith(family) && row.createdAt >= call.createdAt && row.createdAt <= result.createdAt
        && (row.chapterId === item.chapterId || row.targetId !== null && targets.includes(row.targetId)))
    const payments = related.filter(row => row.action.startsWith(family) && row.createdAt >= call.createdAt && row.createdAt <= result.createdAt)
    if (localPatchRefusal) {
      if (payments.length || related.some(row => row.createdAt >= call.createdAt && row.createdAt <= result.createdAt)) continue
      relatedByCall.set(item.callId, related)
      recovered.push({ ...item, notDispatched: true, ...(initialAssessmentUnspent ? { initialAssessmentUnspent: true as const } : {}), resultAt: result.createdAt, receipt: { status: 'terminal_failed_billing_known',
        sourceRunId: call.runId, sourceResultId: result.id, sourceReportId: null, usageIds: [],
        currentRevision: chapter.revision, currentContentHash: contentHash } })
      continue
    }
    if (!payments.length || payments.some(row => !known(row) || row.durationMs < 0 || row.createdAt.getTime() + row.durationMs > result.createdAt.getTime())) continue
    if (typed && (proof.usageIds as string[]).some(id => !payments.some(row => row.id === id))) continue
    if (typed && payments.some(row => !(proof.usageIds as string[]).includes(row.id))) continue
    // Validate each zero terminal against its own complete, owned call/result
    // proof before considering the task's other observations. Two authentic
    // non-overlapping refusals must not turn each other into unknown charges.
    payments.filter(row => row.usageSource !== 'reported').forEach(row => authenticatedZeroUsage.add(row.id))
    relatedByCall.set(item.callId, related)
    const sourceReports = reports.filter(row => row.runId === call.runId && row.chapterRevision === item.revision && row.status === 'failed'
      && row.createdAt >= call.createdAt && row.createdAt <= result.createdAt && object(object(row.deterministicMetrics).criticResponse).callId === item.callId)
    // Only a complete, exactly billed old request can narrow a legacy target ban.
    // A newer revision alone is insufficient: its actual body must differ too.
    const changedReviewInput = typed && item.toolName === 'quality_analyze' && chapter.revision > item.revision
      && proof.contentHash !== contentHash
      && !pending.some(other => other.callId !== item.callId && other.toolName === item.toolName && other.chapterId === item.chapterId)
      && !history.some(event => event.type === 'tool.call' && event.createdAt > call.createdAt
        && object(event.payload).toolName === item.toolName
        && (object(object(event.payload).args).chapterId === item.chapterId
          || item.compilationId && object(object(event.payload).args).compilationId === item.compilationId))
      ? { chapterId: item.chapterId, revision: item.revision } : undefined
    recovered.push({ ...item, ...(changedReviewInput ? { changedReviewInput } : {}), resultAt: result.createdAt, receipt: { status: 'terminal_failed_billing_known', sourceRunId: call.runId,
      sourceResultId: result.id, sourceReportId: sourceReports.length === 1 ? sourceReports[0].id : null, usageIds: payments.map(row => row.id),
      currentRevision: chapter.revision, currentContentHash: contentHash } })
  }
  return recovered.filter(item => !pending.some(other => (other.compilationId ?? other.chapterId) === (item.compilationId ?? item.chapterId)
      && other.toolName === item.toolName && other.callId !== item.callId)
    && relatedByCall.get(item.callId)?.every(row => retiredUsageIds.has(row.id)
      || isKnownTextRequestBilling(row) && (row.usageSource === 'reported' || authenticatedZeroUsage.has(row.id))))
    .sort((left, right) => left.resultAt.getTime() - right.resultAt.getTime() || left.callId.localeCompare(right.callId))
}

/** Only a genuine fresh human admission can turn evidence into a one-time
 * recovery proof. Old attempts, reservations and failed claims remain intact. */
export async function readReviewRequestRecovery(tx: Prisma.TransactionClient,
  subject: { userId: string; novelId: string; runId: string }, pending: readonly PendingReviewCall[]) {
  const run = await tx.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId } })
  if (!run) return []
  const admission = await readQualityReviewAdmission(tx, run)
  if (!admission) return []
  return (await readReviewRequestRecoveryEvidence(tx, subject, pending)).filter(item => admission.at > item.resultAt)
    .map(({ receipt, resultAt: _resultAt, ...item }) => ({ ...item, reconciliation: { ...receipt, admissionId: admission.id } }))
}

/** Retire a received successful request, never grant another paid attempt. */
export async function readCompletedReviewRequestRecovery(tx: Prisma.TransactionClient,
  subject: { userId: string; novelId: string; runId: string }, pending: readonly PendingReviewCall[], liveUsageIds?: readonly string[]) {
  if (!pending.length) return []
  // A live tool can contain nested model calls. The report's own receipts must
  // cover every observed call before it can release the running task.
  const matchesLiveUsage = (rows: readonly { id: string }[]) => !liveUsageIds || pending.length === 1
    && liveUsageIds.length === rows.length && rows.every(row => liveUsageIds.includes(row.id))
  const original = await readOriginalTaskRequest(tx, subject), ids = await originalTaskRunIds(tx, subject, original)
  if (!await tx.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId, status: 'running' } })
    || await tx.agentProviderAttempt.count({ where: { runId: { in: ids }, status: { in: ['prepared', 'dispatching', 'unknown'] } } })) return []
  const history = await tx.agentRunEvent.findMany({ where: { runId: { in: ids }, type: { in: ['tool.call', 'tool.result'] },
    OR: [...new Set(pending.map(item => item.callId))].map(callId => ({ payload: { path: ['callId'], equals: callId } })) },
    orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }] })
  const guard = await import('./chapter-review-guard.js'), lifecycle = await import('./assessment-response-lifecycle.js')
  const states = new Map<string, Awaited<ReturnType<typeof guard.readChapterReviewReadiness>>>()
  const completed: PendingReviewCall[] = []
  for (const item of pending) {
    const calls = history.filter(row => row.type === 'tool.call' && object(row.payload).callId === item.callId)
    const results = history.filter(row => row.type === 'tool.result' && object(row.payload).callId === item.callId)
    if (calls.length !== 1) continue
    const call = calls[0], args = object(object(call.payload).args)
    if (item.compilationId === null && item.toolName === 'continuity_validate') {
      // This review can refer to the preceding chapter, outside the write target.
      // Its owned original request and persisted revision bind the outcome.
      if (object(call.payload).toolName !== item.toolName || args.chapterId !== item.chapterId || args.compilationId != null) continue
      const chapter = await tx.chapter.findFirst({ where: { id: item.chapterId, authorId: subject.userId, ...activeChapterScope(subject.novelId) } })
      if (!chapter || chapter.revision !== item.revision) continue
      const rows = await tx.agentArtifact.findMany({ where: { runId: call.runId, artifactType: 'continuityReview',
        metadata: { path: ['callId'], equals: item.callId }, createdAt: { gte: call.createdAt } }, take: 2 })
      if (rows.length !== 1) continue
      const row = rows[0], metadata = object(row.metadata)
      if (metadata.requestClosed !== true || typeof metadata.contextHash !== 'string') continue
      const { readContinuityReport, readContinuityRequestBilling } = await import('./continuity-review.js')
      const report = readContinuityReport(metadata, chapter, metadata.contextHash)
      if (!report?.complete || report.id !== row.id || report.taskId !== original.taskId) continue
      const billing = await readContinuityRequestBilling(tx, subject, { runIds: ids, chapter })
      const { reviewReceiptsKnown } = await import('./review-baseline.js')
      if (reviewReceiptsKnown(report, billing) && matchesLiveUsage(report.usageIds.map(id => ({ id })))) completed.push(item)
      continue
    }
    if (results.length !== 1) continue
    const result = results[0], payload = object(result.payload)
    if (call.runId !== result.runId || result.seq <= call.seq || result.createdAt < call.createdAt || payload.ok !== true
      || payload.toolName !== item.toolName || object(call.payload).toolName !== item.toolName
      || args.compilationId !== undefined && args.compilationId !== item.compilationId
      || args.chapterId !== undefined && args.chapterId !== item.chapterId
      || args.compilationId !== item.compilationId && args.chapterId !== item.chapterId) continue
    const chapter = await tx.chapter.findFirst({ where: { id: item.chapterId, authorId: subject.userId, ...activeChapterScope(subject.novelId) } })
    const compiler = item.compilationId ? await tx.storyCompilation.findFirst({ where: { id: item.compilationId, userId: subject.userId, novelId: subject.novelId,
      runId: { in: ids }, chapterId: item.chapterId }, select: { validation: true } }) : null
    const repair = item.toolName === 'quality_analyze' ? (await import('../../../shared/agent-applied-body-change.js')).qualityAppliedBodyChange(payload.display) : null
    const repaired = repair?.sourceRevision === item.revision && repair.targetRevision === chapter?.revision && repair.after === chapter.content && repair.chapterId === chapter.id
    if (!chapter || item.compilationId && !compiler || chapter.revision !== item.revision && !repaired) continue
    const scope = object(object(original.spec).scope), writing = object(scope.writing)
    if (scope.novelId !== subject.novelId || !(writing.kind === 'bounded' ? Array.isArray(writing.targets) && writing.targets.some(value => {
      const target = object(value)
      return target.orderIndex === chapter.orderIndex && (target.chapterId == null || target.chapterId === chapter.id)
    }) : writing.kind === 'unbounded' || Array.isArray(scope.chapterIds) && scope.chapterIds.includes(chapter.id))) continue
    const key = JSON.stringify([item.compilationId, chapter.id, chapter.revision])
    if (item.compilationId && !states.has(key)) states.set(key, await guard.readChapterReviewReadiness(tx, subject, item.compilationId, { readScope: guard.createChapterReviewReadScope() }))
    const state = states.get(key)
    if (item.compilationId && (!state || state.chapterId !== chapter.id || state.revision !== chapter.revision
      || state.decisionBinding?.contentHash !== runtimeJson({ content: chapter.content }).hash
      || (item.toolName === 'continuity_validate' ? state.continuity : state.quality) !== 'complete' && !repaired)) continue
    const proof = object(payload.reviewRequestFinished)
    if (item.toolName === 'quality_analyze') {
      if (payload.reviewRequestFinished !== undefined && (proof.version !== 1 || proof.chapterId !== chapter.id || proof.revision !== item.revision
        || proof.contentHash !== createHash('sha256').update(repaired && repair ? repair.before : chapter.content).digest('hex')
        || !Array.isArray(proof.usageIds) || !proof.usageIds.length || new Set(proof.usageIds).size !== proof.usageIds.length
        || proof.usageIds.some(id => typeof id !== 'string'))) continue
      const display = object(payload.display)
      const reportId = !item.compilationId || repaired ? display.reportId : state?.qualityReportId
      if (typeof reportId !== 'string' || !reportId || !item.compilationId
        && (display.kind !== 'qualityReport' || display.chapterId !== chapter.id || display.chapterRevision !== chapter.revision || payload.reviewRequestFinished === undefined)) continue
      const report = await tx.chapterQualityReport.findFirst({ where: { id: reportId, userId: subject.userId, novelId: subject.novelId,
        runId: { in: ids }, chapterId: chapter.id, chapterRevision: chapter.revision, compilationId: item.compilationId },
        include: { findings: true, chapter: { select: { title: true } } } })
      const sourceCallId = object(object(report?.deterministicMetrics).criticResponse).callId
      if (!report || typeof sourceCallId !== 'string' || typeof report.runId !== 'string' || !ids.includes(report.runId)) continue
      if (!item.compilationId && !repaired && !qualityReportCheckedCurrentContent(report, chapter.revision, chapter.content)) continue
      const cached = sourceCallId !== item.callId || report.runId !== call.runId
      if (cached && repaired) continue
      const sourceHistory = cached ? await tx.agentRunEvent.findMany({ where: { runId: report.runId, type: { in: ['tool.call', 'tool.result'] },
        payload: { path: ['callId'], equals: sourceCallId } }, orderBy: { seq: 'asc' } }) : [call, result]
      const sourceCalls = sourceHistory.filter(row => row.type === 'tool.call' && object(row.payload).callId === sourceCallId)
      const sourceResults = sourceHistory.filter(row => row.type === 'tool.result' && object(row.payload).callId === sourceCallId)
      if (sourceCalls.length !== 1 || sourceResults.length !== 1) continue
      const sourceCall = sourceCalls[0], sourceResult = sourceResults[0], sourceArgs = object(object(sourceCall.payload).args)
      if (sourceCall.runId !== report.runId || sourceResult.runId !== report.runId || sourceResult.seq <= sourceCall.seq
        || sourceResult.createdAt < sourceCall.createdAt || object(sourceCall.payload).toolName !== 'quality_analyze'
        || object(sourceResult.payload).toolName !== 'quality_analyze' || object(sourceResult.payload).ok !== true
        || sourceArgs.compilationId !== item.compilationId && sourceArgs.chapterId !== chapter.id) continue
      if (repaired && repair) {
        const artifacts = await tx.agentArtifact.findMany({ where: { runId: call.runId, run: { userId: subject.userId, novelId: subject.novelId }, artifactType: 'rewriteSelection',
          metadata: { path: ['reportId'], equals: report.id } }, take: 2 })
        const display = object(payload.display)
        const part = { type: 'tool-call' as const, callId: item.callId, toolName: 'quality_analyze', title: '', args,
          status: 'success' as const, display: { ...display, appliedBodyChange: undefined },
          snapshot: { target: 'chapter' as const, targetId: chapter.id, field: 'content', previousValue: repair.before } }
        const rebuilt = (await import('./quality-body-change-history.js')).recoverQualityBodyChange(call.runId,
          part as import('../../../shared/contracts/index.js').AgentMessagePart & { type: 'tool-call' }, report, artifacts)
        const change = (await import('../../../shared/agent-applied-body-change.js')).qualityAppliedBodyChange(rebuilt.display)
        if (!change || runtimeJson(change).hash !== runtimeJson(repair).hash) continue
      }
      const usage = await tx.aiUsageLog.findMany({ where: { userId: subject.userId, novelId: subject.novelId, action: { startsWith: 'agent3Humanity' },
        agentRunId: sourceCall.runId, targetId: { in: [chapter.id, report.id] }, createdAt: { gte: sourceCall.createdAt, lte: sourceResult.createdAt } } })
      if (!usage.length || new Set(usage.map(row => row.id)).size !== usage.length || usage.some(row => row.usageSource !== 'reported'
        || !isKnownTextRequestBilling(row) || row.durationMs < 0 || row.createdAt.getTime() + row.durationMs > sourceResult.createdAt.getTime())) continue
      if (payload.reviewRequestFinished !== undefined && (proof.usageIds as string[]).some(id => !usage.some(row => row.id === id))
        || payload.reviewRequestFinished !== undefined && (proof.usageIds as string[]).length !== usage.length) continue
      if (!matchesLiveUsage(cached ? [] : usage)) continue
      if (cached && (await tx.aiUsageLog.findMany({ where: { userId: subject.userId, novelId: subject.novelId,
        action: { startsWith: 'agent3Humanity' }, agentRunId: call.runId, targetId: { in: [chapter.id, report.id] },
        createdAt: { gte: call.createdAt, lte: result.createdAt } } })).length) continue
    } else {
      if (!compiler) continue
      const audit = (await import('./continuity-coordinator.js')).effectiveContinuityAudit(compiler.validation), request = object(object(audit).assessmentRequest)
      if (request.version !== 1 || typeof request.key !== 'string' || typeof request.inputHash !== 'string') continue
      const rows = await tx.agentArtifact.findMany({ where: { runId: { in: ids }, run: { userId: subject.userId, novelId: subject.novelId }, artifactType: 'continuityReview',
        metadata: { path: ['continuityAssessmentRequestKey'], equals: request.key } }, take: 2 })
      const meta = object(rows[0]?.metadata), input = lifecycle.legacyAssessmentInputSchema.safeParse(meta.input)
      const proposed = args.terminalState === undefined ? null : terminalCandidateSchema.safeParse(args.terminalState)
      if (rows.length !== 1 || !input.success || typeof meta.callId !== 'string' || input.data.chapterId !== chapter.id
        || input.data.targetType !== 'story_compilation' || input.data.targetId !== item.compilationId || input.data.revision !== chapter.revision
        || input.data.bodies.current !== chapter.content || runtimeJson(input.data).hash !== request.inputHash
        || proposed && (!proposed.success || runtimeJson(proposed.data).hash !== runtimeJson(input.data.terminalCandidate ?? null).hash)
        || (args.focus ?? '') !== (object(compiler.validation).reviewFocus ?? '')) continue
      const cached = rows[0].runId !== call.runId || meta.callId !== item.callId
      const currentUsage = await tx.aiUsageLog.findMany({ where: { userId: subject.userId, novelId: subject.novelId,
        action: { startsWith: 'agent3ContinuityCritic' }, agentRunId: call.runId, targetType: input.data.targetType, targetId: input.data.targetId,
        createdAt: { gte: call.createdAt, lte: result.createdAt } } })
      if (!matchesLiveUsage(currentUsage)) continue
      if (cached && (currentUsage.length || (await tx.agentArtifact.findMany({ where: { runId: call.runId, artifactType: 'continuityReview',
        metadata: { path: ['callId'], equals: item.callId } }, take: 1 })).length)) continue
      const source = { ...subject, runId: rows[0].runId, callId: meta.callId } as import('./tools/types.js').ToolContext
      if (lifecycle.legacyContinuityAssessmentKey(source, input.data) !== request.key) continue
      let observed: Awaited<ReturnType<typeof lifecycle.readLegacyContinuityAssessment>>
      try { observed = await lifecycle.readLegacyContinuityAssessment(tx, source, input.data) }
      catch (error) {
        if (!(error instanceof DataAccessError) || !['RUNTIME_RECEIPT_INVALID', 'RUNTIME_RECONCILIATION_REQUIRED', 'CONTINUITY_REPORT_INCOMPLETE', 'CONTINUITY_INPUT_STALE'].includes(error.code)) throw error
        continue
      }
      const bound = lifecycle.bindLegacyContinuityAssessment(observed.inspected, source, input.data,
        object(object(object(audit).continuityV4).projectionNormalization).version === 2 ? 2 : object(object(object(audit).continuityV4).projectionNormalization).version === 1)
      if (!observed.billingKnown || !observed.providerComplete || !observed.recoveryReady || !bound.complete
        || runtimeJson(bound.audit).hash !== runtimeJson(audit).hash) continue
      if (!cached && (currentUsage.length !== observed.usageIds.length || currentUsage.some(row => !observed.usageIds.includes(row.id)
        || row.usageSource !== 'reported' || !isKnownTextRequestBilling(row)))) continue
      if (payload.reviewRequestFinished !== undefined && (proof.version !== 1 || proof.chapterId !== chapter.id || proof.revision !== chapter.revision
        || ![createHash('sha256').update(chapter.content).digest('hex'), runtimeJson({ content: chapter.content }).hash].includes(String(proof.contentHash))
        || !Array.isArray(proof.usageIds) || !proof.usageIds.length || new Set(proof.usageIds).size !== proof.usageIds.length
        || proof.usageIds.length !== observed.usageIds.length || proof.usageIds.some(id => !observed.usageIds.includes(String(id))))) continue
    }
    completed.push(item)
  }
  return completed
}
