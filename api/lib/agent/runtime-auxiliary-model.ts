
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { runtimeError, runtimeJson } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { argumentNormalizationSchema } from './runtime-tool-cursor.js'
import { assertToolApproval } from './runtime-approval.js'
import { durableChatResultSchema } from './runtime-common.js'
import { preparePricedProviderOperationInTransaction, type DurableTokenPrice } from './runtime-settlement.js'
import { compilerStateHash, compilerObservationSchema } from './runtime-compiler-observation.js'
import { qualityAutoRepairPending, qualityReportMatchesContent } from './quality-report-contract.js'
import { qualityEvidenceSourcesSchema, validateQualityEvidenceSources, inspectCriticResponse } from './quality-evidence.js'
import { qualityFormatRecoverySchema, hasQualityFormatRecoveryClaim } from './quality-format-recovery.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { readOriginalTaskRequest, originalTaskRunIds } from './original-request.js'
import { readQualityUnavailableProof } from './quality-unavailable-proof.js'

const steps = {
  publish_advice: { parent: 'novel_export', previous: null },
  research_dossier_synthesis: { parent: 'research_dossier_build', previous: null },
  creative_critique: { parent: 'creative_critique', previous: null },
  creative_revision: { parent: 'creative_revision_draft', previous: null },
  chapter_review_batch: { parent: 'chapter_review_batch', previous: null },
  continuity_critic: { parent: 'continuity_validate', previous: null },
  continuity_evidence_correction: { parent: 'continuity_validate', previous: null },
  continuity_format_recovery: { parent: 'continuity_validate', previous: null },
  continuity_repair: { parent: 'continuity_validate', previous: null },
  quality_critic: { parent: 'quality_analyze', previous: null },
  quality_format_recovery: { parent: 'quality_analyze', previous: 'quality_critic' },
  quality_evidence_correction: { parent: 'quality_analyze', previous: 'quality_critic' },
  quality_repair: { parent: 'quality_analyze', previous: 'quality_critic' },
  quality_repair_retry: { parent: 'quality_analyze', previous: 'quality_repair' },
} as const
export type AuxiliaryModelStep = keyof typeof steps
const stepSchema = z.enum(['publish_advice', 'research_dossier_synthesis', 'creative_critique', 'creative_revision', 'chapter_review_batch', 'continuity_critic', 'continuity_evidence_correction', 'continuity_format_recovery', 'continuity_repair', 'quality_critic', 'quality_format_recovery', 'quality_evidence_correction', 'quality_repair', 'quality_repair_retry'])
const parentInput = z.object({ input: z.object({ callId: z.string(), args: z.record(z.string(), z.unknown()), normalization: argumentNormalizationSchema }) })
const isolatedRequest = z.object({ body: z.object({
  messages: z.array(z.object({ role: z.enum(['system', 'user']), content: z.string() })).min(1),
  tools: z.array(z.never()).optional(),
}) })

/** 缓存报告只能替代首个修订步骤的 Critic 前置；仍核验原任务、报告哈希和正文版本。 */
export async function hasFrozenRepairReport(tx: Prisma.TransactionClient, lease: RunLeaseToken, snapshot: unknown, step: AuxiliaryModelStep) {
  if (step !== 'quality_repair') return false
  const parsed = z.object({ input: z.object({ work: z.object({ kind: z.literal('check'), version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14)]), repair: z.literal(true),
    compiler: compilerObservationSchema.nullable(), chapter: z.object({ id: z.string(), revision: z.number(), content: z.string() }),
    cached: z.unknown(), coverage: z.unknown().optional(), sources: qualityEvidenceSourcesSchema.optional() }) }) }).safeParse(snapshot)
  if (!parsed.success) return false
  const work = parsed.data.input.work
  const run = await tx.agentRun.findFirst({ where: { id: lease.runId, userId: lease.userId, taskRootId: lease.taskRootId }, select: { novelId: true } })
  if (!run) return false
  const novelId = run.novelId
  if (work.version >= 4 && (step !== 'quality_repair' || !validateQualityEvidenceSources(work.sources,
    { userId: lease.userId, novelId, chapterId: work.chapter.id, chapterRevision: work.chapter.revision }, work.chapter.content))) return false
  if (work.compiler && await compilerStateHash(tx, lease.userId, novelId, lease.taskRootId, work.compiler.id) !== work.compiler.hash) return false
  if (step === 'quality_repair') {
    const cached = z.object({ id: z.string(), hash: z.string() }).safeParse(work.cached)
    if (!cached.success) return false
    const report = await tx.chapterQualityReport.findFirst({ where: { id: cached.data.id, userId: lease.userId, novelId: novelId },
      include: { chapter: true, findings: { orderBy: { startOffset: 'asc' } } } })
    return !!report && report.compilationId === (work.compiler?.id ?? null) && (!!work.compiler || report.runId === lease.runId)
      && report.chapterId === work.chapter.id && report.chapter.revision === work.chapter.revision && report.chapter.content === work.chapter.content
      && runtimeJson(JSON.parse(JSON.stringify(report))).hash === cached.data.hash && qualityAutoRepairPending(report)
      && qualityReportMatchesContent(report, work.chapter.revision, work.chapter.content)
  }
  return false
}

/** Only server-defined steps of an admitted pending tool can call a critic.
 * Child requests have independent immutable inputs/prices/usage; they do not
 * advance the main chat cursor or turn into a new user task. */
export async function prepareAuxiliaryModelOperation(token: RunLeaseToken, input: {
  parentOperationId: string; step: AuxiliaryModelStep; key: string; action: string; request: Prisma.InputJsonValue; price: DurableTokenPrice
}) {
  const lease = { ...token }, captured = { ...input, request: runtimeJson(input.request).value, price: { ...input.price } }
  const retry = captured.key !== `aux:${captured.parentOperationId}:${captured.step}`
  if (!stepSchema.safeParse(captured.step).success || retry && !['creative_critique', 'chapter_review_batch'].includes(captured.step)
    || captured.action !== captured.step) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '独立模型必须使用原工具的固定步骤身份和冻结价目。')
  if (!isolatedRequest.safeParse(captured.request).success) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '独立复核只能接收隔离的文本输入，不携带主对话工具历史或执行工具权限。')
  return withRunLease(lease, async tx => {
    const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
    if (retry) await (await import('./skill-review-recovery.js')).assertReviewRetry(tx, lease, captured)
    const contract = steps[captured.step]
    const parent = await tx.agentOperation.findFirst({ where: { id: captured.parentOperationId, taskRootId: lease.taskRootId, kind: { in: ['tool', 'internal'] }, status: 'prepared' } })
    if (!parent) return runtimeError('RUNTIME_STATE_CONFLICT', '独立模型不属于当前待执行工具。')
    const service = parent.kind === 'internal' ? await (await import('./runtime-writing-service.js')).readAdmittedWritingServiceStep(lease,
      { operationId: parent.id, action: parent.action, novelId: (await tx.agentRun.findUniqueOrThrow({ where: { id: lease.runId } })).novelId,
        callId: z.object({ input: z.object({ callId: z.string() }) }).parse(parent.inputSnapshot).input.callId }, tx) : null
    if (service) await (await import('./runtime-operations.js')).assertCurrentToolPolicy(tx, lease, parent)
    if (state.frame.state.phase !== 'awaiting_operation' || state.frame.state.pendingOperationId !== (service?.parent.id ?? parent.id)) return runtimeError('RUNTIME_STATE_CONFLICT', '独立模型不属于当前待执行工具。')
    if (parent.action !== contract.parent) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '独立模型步骤不能借用另一类工具的执行权限。')
    const parsed = parentInput.safeParse(service ? { input: { ...service.input, normalization: service.original.normalization } } : parent.inputSnapshot)
    if (!parsed.success || runtimeJson(parent.inputSnapshot).hash !== parent.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具准入快照损坏。')
    const original = parsed.data.input, source = await readExecutionFrame(tx, lease.taskRootId, original.normalization.sourceRevision)
    let index = source.state.messages.length - 1
    while (index >= 0 && source.state.messages[index].role === 'tool') index--
    const assistant = source.state.messages[index]
    const call = assistant?.role === 'assistant' ? assistant.toolCalls?.find(item => item.id === original.callId) : undefined
    if (source.state.phase !== 'idle' || source.snapshotHash !== original.normalization.sourceSnapshotHash
      || source.revision + 1 !== state.frame.revision || (service?.parent.operationKey ?? parent.operationKey) !== `exec:${source.state.nextOperationSequence}`
      || !call || call.name !== (service?.parent.action ?? parent.action) || call.incomplete || call.arguments !== original.normalization.rawArguments
      || runtimeJson(service?.original.args ?? original.args).hash !== original.normalization.normalizedArgsHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '独立模型缺少原工具调用关联。')
    const admitted = (await import('./native-tool-policy.js')).readNativeToolAdmission(parent)
    const grant = admitted?.grant ?? state.configuration.toolAuthority.find(item => item.name === parent.action)
    const modeAllowed = parent.action === 'continuity_validate' ? ['plan', 'build', 'review'].includes(state.configuration.mode) : parent.action === 'novel_export' ? ['plan', 'build', 'review'].includes(state.configuration.mode)
      : parent.action === 'research_dossier_build' ? ['plan', 'build'].includes(state.configuration.mode)
      : parent.action === 'creative_critique' || parent.action === 'chapter_review_batch' ? ['build', 'review'].includes(state.configuration.mode) : state.configuration.mode === 'build'
    if (!modeAllowed || !grant || grant.permission === 'deny'
      || !(admitted || state.configuration.tools.some(tool => tool.function.name === parent.action))) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '原任务不允许独立检查或修订。')
    if (!service && (grant.permission === 'ask' || grant.alwaysConfirm)) await assertToolApproval(tx, lease, source.snapshotHash, original.callId, parent.action, call.arguments, original.normalization.normalizedArgsHash)
    if (captured.step === 'publish_advice') {
      const { exportWorkSchema } = await import('./runtime-export-contract.js')
      const { buildPublishAdviceRequest } = await import('../ai-service.js')
      const frozen = exportWorkSchema.parse(z.object({ input: z.object({ work: z.unknown() }) }).parse(parent.inputSnapshot).input.work)
      const originalNovelId = z.object({ input: z.object({ novelId: z.string() }) }).parse(parent.inputSnapshot).input.novelId
      const advice = frozen.advice
      if (advice.kind !== 'generate' || original.args.includeInfo === false || frozen.novelId !== originalNovelId
        || frozen.identity.userId !== lease.userId || frozen.identity.taskRootId !== lease.taskRootId || frozen.identity.operationKey !== parent.operationKey
        || frozen.identity.sourceHash !== source.snapshotHash || frozen.identity.argsHash !== original.normalization.normalizedArgsHash
        || runtimeJson(advice.price).hash !== runtimeJson(captured.price).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '发布建议必须绑定原导出、样章与价目。')
      const prompt = buildPublishAdviceRequest(advice.input)
      const request = z.object({ endpoint: z.string(), body: z.record(z.string(), z.unknown()) }).parse(captured.request)
      if (advice.input.novelId !== originalNovelId || advice.system !== prompt.systemPrompt || advice.content !== prompt.userPrompt
        || request.endpoint !== `${advice.route.baseUrl.replace(/\/$/, '')}/chat/completions` || request.body.model !== advice.route.model
        || request.body.temperature !== undefined && request.body.temperature !== 0.3 || request.body.stream !== true
        || (request.body.max_tokens ?? request.body.max_completion_tokens) !== advice.route.maxOutputTokens || request.body.response_format !== undefined
        || runtimeJson(request.body.messages).hash !== runtimeJson([{ role: 'system', content: advice.system }, { role: 'user', content: advice.content }]).hash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '发布建议不能改用其它样章、模型路由或上下文。')
      }
    }
    if (captured.step === 'research_dossier_synthesis') {
      const { dossierWorkSchema, dossierSynthesisInput } = await import('./runtime-dossier-contract.js')
      const frozen = dossierWorkSchema.parse(z.object({ input: z.object({ work: z.unknown() }) }).parse(parent.inputSnapshot).input.work)
      if (frozen.kind !== 'build' || runtimeJson(frozen.args).hash !== original.normalization.normalizedArgsHash
        || runtimeJson(frozen.price).hash !== runtimeJson(captured.price).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '研究综合必须使用原档案查询和冻结价目。')
      const prepared = await dossierSynthesisInput(tx, parent, lease.userId, frozen)
      const request = z.object({ endpoint: z.string(), body: z.record(z.string(), z.unknown()) }).parse(captured.request)
      if (request.endpoint !== `${frozen.route.baseUrl.replace(/\/$/, '')}/chat/completions`
        || request.body.model !== frozen.route.model || request.body.temperature !== undefined && request.body.temperature !== 0.25
        || request.body.stream !== true
        || (request.body.max_tokens ?? request.body.max_completion_tokens) !== frozen.route.maxOutputTokens
        || request.body.response_format !== undefined
        || runtimeJson(request.body.messages).hash !== runtimeJson([{ role: 'system', content: prepared.system }, { role: 'user', content: prepared.content }]).hash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '研究综合不能改用其他来源、上下文或模型路由。')
      }
    }
    if (captured.step === 'creative_critique' || captured.step === 'creative_revision') {
      const { creativeReviewWorkSchema } = await import('./tools/creative-review.js')
      const frozen = z.object({ input: z.object({ work: z.object({ kind: z.literal('creative'), version: z.literal(1), review: creativeReviewWorkSchema, price: z.unknown() }) }) }).safeParse(parent.inputSnapshot)
      const request = isolatedRequest.parse(captured.request)
      if (!frozen.success || frozen.data.input.work.review.phase !== (captured.step === 'creative_critique' ? 'critique' : 'revision')
        || runtimeJson(frozen.data.input.work.price).hash !== runtimeJson(captured.price).hash
        || runtimeJson(request.body.messages).hash !== runtimeJson([{ role: 'system', content: frozen.data.input.work.review.system }, { role: 'user', content: frozen.data.input.work.review.content }]).hash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '创作辅助请求必须使用原操作冻结的正文、技能和价目，不能借用其他上下文。')
      }
    }
    if (captured.step === 'chapter_review_batch') {
      const { batchReviewAdmissionSchema } = await import('./tools/durable-batch-review.js')
      const { batchReviewArgsSchema } = await import('./tools/batch-review.js')
      const input = z.object({ input: z.object({ novelId: z.string(), work: batchReviewAdmissionSchema }) }).parse(parent.inputSnapshot).input
      const frozen = input.work
      const args = batchReviewArgsSchema.parse(original.args)
      if (retry && args.reviewType !== 'custom') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '该步骤不属于技能审查。')
      const request = z.object({ endpoint: z.string(), body: z.record(z.string(), z.unknown()) }).parse(captured.request)
      if (frozen.kind !== 'review' || !frozen.route || !frozen.price || args.reviewType !== frozen.review.reviewType
        || runtimeJson(captured.price).hash !== runtimeJson(frozen.price).hash
        || request.endpoint !== frozen.route.baseUrl.replace(/\/$/u, '') + '/chat/completions'
        || request.body.model !== frozen.route.model || (request.body.max_tokens ?? request.body.max_completion_tokens) !== frozen.route.maxOutputTokens
        || runtimeJson(request.body.messages).hash !== runtimeJson([
          { role: 'system', content: frozen.review.system }, { role: 'user', content: frozen.review.content }]).hash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '批量章节审阅必须使用原批次、模型与价格。')
      }

    }
    let frozenFormatClaim = false
    if (captured.step === 'quality_format_recovery') {
      const work = z.object({ input: z.object({ work: z.object({ kind: z.literal('check'), version: z.union([z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14)]), parserVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        formatRecovery: qualityFormatRecoverySchema.nullable(), sources: qualityEvidenceSourcesSchema,
        chapter: z.object({ id: z.string(), revision: z.number(), content: z.string() }) }) }) }).safeParse(parent.inputSnapshot)
      if (!work.success || work.data.input.work.parserVersion !== (work.data.input.work.version >= 8 ? 3 : work.data.input.work.version >= 6 ? 2 : 1)) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '原冻结质量协议不允许追加格式恢复。')
      const frozen = work.data.input.work
      const owner = await tx.agentRun.findUniqueOrThrow({ where: { id: lease.runId } })
      const ownerSubject = { userId: lease.userId, novelId: owner.novelId, runId: lease.runId }
      await lockNovelActiveScope(tx, owner.novelId)
      if (await hasQualityFormatRecoveryClaim(tx, ownerSubject, frozen.chapter.id, frozen.chapter.revision, parent.id)) {
        return runtimeError('QUALITY_REPORT_INCOMPLETE', '本次请求已有格式恢复记录，或此前请求的结果尚未确认，不能重复发起。作者明确继续且此前结果已确认后可重新检查。')
      }
      if (frozen.formatRecovery) {
        const expected = frozen.formatRecovery
        const run = await tx.agentRun.findUniqueOrThrow({ where: { id: lease.runId } })
        const subject = { userId: lease.userId, novelId: run.novelId, runId: lease.runId }
        const originalTask = await readOriginalTaskRequest(tx, subject)
        const report = await tx.chapterQualityReport.findFirst({ where: { id: expected.reportId, userId: lease.userId, novelId: run.novelId }, include: { findings: true } })
        const marker = z.object({ formatRecovery: z.object({ key: z.string(), operationId: z.literal(parent.id), evidenceHash: z.string() }) }).safeParse(report?.deterministicMetrics)
        const proof = report && await readQualityUnavailableProof(tx, subject, await originalTaskRunIds(tx, subject, originalTask), report,
          frozen.chapter, run.taskRootId, { allowFormatRecovery: frozen.version >= 6 })
        frozenFormatClaim = originalTask.taskId === expected.taskId && !!proof && marker.success && marker.data.formatRecovery.key === expected.key
          && marker.data.formatRecovery.evidenceHash === expected.evidenceHash && proof.evidenceHash === expected.evidenceHash
        if (!frozenFormatClaim) return runtimeError('RUNTIME_RECEIPT_INVALID', '格式恢复缺少原失败报告的持久一次预约和已结算响应证明。')
      }
    }
    if (contract.previous && !frozenFormatClaim && !await hasFrozenRepairReport(tx, lease, parent.inputSnapshot, captured.step)) {
      const restored = z.object({ input: z.object({ work: z.object({ kind: z.literal('check'), version: z.union([z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14)]),
        parserVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]), formatRecovery: qualityFormatRecoverySchema }) }) }).safeParse(parent.inputSnapshot)
      // A restored old failed report has no new quality_critic child. Its
      // subsequent evidence/repair stages bind this same parent's confirmed
      // format recovery, never another operation or an unverified report.
      const prerequisite = contract.previous === 'quality_critic' && captured.step !== 'quality_format_recovery' && restored.success
        ? 'quality_format_recovery' : contract.previous
      const previous = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: `aux:${parent.id}:${prerequisite}` } } })
      if (!previous || previous.parentOperationId !== parent.id || previous.status !== 'succeeded') return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '前一个独立模型步骤尚无确认结果，不能跳过或以新步骤重试。')
      const result = await tx.agentProviderAttempt.findUnique({ where: { operationId_attemptKey: { operationId: previous.id, attemptKey: '1' } }, include: { usageReceipt: true } })
      const parsedResult = z.object({ outcome: z.literal('succeeded'), result: durableChatResultSchema }).strict().safeParse(result?.result)
      if (previous.kind !== 'provider' || previous.action !== prerequisite || runtimeJson(previous.inputSnapshot).hash !== previous.inputHash
        || !result || result.status !== 'succeeded' || !result.resultHash || runtimeJson(result.result).hash !== result.resultHash || !parsedResult.success) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '前一独立模型步骤回执损坏，不能继续收费调用。')
      }
      const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${result.id}:${result.resultHash}` } })
      if (!result.dispatchedAt || !event || event.taskRootId !== lease.taskRootId || event.operationId !== previous.id || event.type !== 'provider.result.recorded'
        || runtimeJson(event.payload).hash !== runtimeJson({ attemptId: result.id, status: 'succeeded', resultHash: result.resultHash }).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '前一个独立模型步骤缺少原结果事件，不能继续。')
      if (prerequisite === 'quality_format_recovery' && (result.usageReceipt?.source !== 'reported' || result.usageReceipt.settlementStatus !== 'settled')) {
        return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原格式恢复尚未确认结算，不能派发后续质量步骤。')
      }
      if (captured.step === 'quality_format_recovery') {
        const response = parsedResult.data.result
        const inspected = inspectCriticResponse(response.content, undefined, response.finishReason === 'stop' && !response.toolCalls.length,
          z.object({ input: z.object({ work: z.object({ parserVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() }) }) }).parse(parent.inputSnapshot).input.work.parserVersion)
        if (result.usageReceipt?.source !== 'reported' || result.usageReceipt.settlementStatus !== 'settled'
          || !['json_invalid', 'incomplete_json', 'envelope_invalid', 'ambiguous_envelope', 'duplicate_keys', 'findings_invalid'].includes(inspected.diagnostic.classification)) {
          return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '首个质量回复不是已确认结算的格式失败，不允许新计费恢复。')
        }
      }
    }
    if (parent.action === 'continuity_validate') {
      const { nativeContinuityWorkSchema } = await import('./tools/durable-continuity.js')
      const frozenInput = z.object({ input: z.object({ novelId: z.string(), work: nativeContinuityWorkSchema }) }).parse(parent.inputSnapshot).input
      const work = frozenInput.work, request = z.object({ endpoint: z.string(), body: z.record(z.string(), z.unknown()) }).parse(captured.request)
      if (runtimeJson(captured.price).hash !== runtimeJson(work.price).hash || request.endpoint !== work.route.baseUrl.replace(/\/$/u, '') + '/chat/completions'
        || request.body.model !== work.route.model || (request.body.max_tokens ?? request.body.max_completion_tokens) !== work.route.maxOutputTokens
        || captured.step === 'continuity_critic' && runtimeJson(request.body.messages).hash !== runtimeJson([
          { role: 'system', content: work.critic.system }, { role: 'user', content: work.critic.content }]).hash)
        return runtimeError('RUNTIME_RECEIPT_INVALID', '连续性检查不能替换原任务模型、价格或冻结正文。')
      const review = await import('./continuity-review.js'), subject = { userId: lease.userId, novelId: frozenInput.novelId, runId: lease.runId, chapterId: work.chapterId }
      const snapshot = await review.buildContinuitySnapshot(subject, original.args, tx)
      if (snapshot.contextHash !== work.contextHash || snapshot.chapter.id !== work.chapterId || snapshot.chapter.revision !== work.revision)
        return runtimeError('CONTINUITY_INPUT_STALE', '正文或前文已变化，未发送旧检查。')
      const current = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: captured.key } } })
      if (!current && !(await review.readContinuityRequestBilling(tx, subject, snapshot)).known)
        return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原连续性请求的用量或费用尚未确认，未追加请求。')
    }
    return preparePricedProviderOperationInTransaction(tx, lease, captured)
  }, captured.step.startsWith('continuity_') || captured.step === 'chapter_review_batch' ? { timeoutMs: 20_000 } : undefined)
}
