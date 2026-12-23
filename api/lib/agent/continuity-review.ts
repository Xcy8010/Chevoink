import { effectiveProviderAttempts } from './runtime-operations.js'
import { chapterReviewWorkflowEnabled } from './chapter-review-rollout.js'
import { planAlignmentSchema, readPlanAlignment, renderPlanAlignmentInstructions, type PlanAlignment } from './plan-alignment.js'
import { assertWritingPlanContextCurrent, writingPlanContextHash } from './writing-plan-context.js'
import { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { prisma, DataAccessError } from '../prisma.js'
import { activeChapterScope } from '../data/internal.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { continuityFindingInputSchema, type ContinuityFindingInput } from '../../../shared/contracts/story-compiler-contracts.js'
import { buildQualityEvidenceSources, locateQualityFindingSpans, parseQualityJsonObject, type QualityEvidenceSources } from './quality-evidence.js'
import { createTextRequestTrace, textRequestsFinished, withTextRequestTrace } from '../text-request-trace.js'
import { generateReviewCompletion } from './review-completion.js'
import { resolveReviewModelRuntime } from './runtime-auxiliary-call.js'
import { originalTaskRunIds, effectiveOriginalRepairAuthority } from './original-request.js'
import { readEffectiveWritingRequest as readOriginalTaskRequest } from './writing-scope.js'
import { assertAgentManuscriptCurrent } from './manuscript-scope.js'
import { buildHumanityQualityContext, qualityCompilationScope, resolveQualityChapterTarget } from './humanity-quality.js'
import { readNewDraftWritingAuthority } from './writing-scope.js'
import { selectAutomaticQualityFindings, standaloneAdviceReportOnly } from './quality-report-contract.js'
import { parseQualityRepairResponse, partitionQualityRepairResponse, QUALITY_REPAIR_RETAIN_RULE } from './quality-repair-response.js'
import { runtimeJson } from './runtime-common.js'
import { parseContinuityReportEnvelope } from './continuity-format-recovery.js'
import { continuityIndexedEvidence } from './continuity-review-context.js'
import { isKnownTextRequestBilling } from './text-request-billing.js'
import { CONTINUITY_FULL_REVIEW_PROTOCOL, continuityFullReviewKey, reviewReceiptsKnown, REVIEW_REASSESSMENT_RULE } from './review-baseline.js'
import type { ToolContext, ToolResult } from './tools/types.js'

const textHash = (text: string) => createHash('sha256').update(text).digest('hex')
const findingSchema = z.object({ signal: continuityFindingInputSchema.shape.signal, severity: continuityFindingInputSchema.shape.severity,
  explanation: z.string().min(1).max(1000), suggestion: z.string().min(1).max(1000),
  evidence: z.array(z.object({ sourceId: z.string().min(1).max(96) }).strict()).min(1).max(8) }).strict()
const reassessmentSchema = z.array(z.object({ baselineFindingId: z.string().optional(), findingIndex: z.number().int().nonnegative().optional(),
  classification: z.enum(['old_retained', 'resolved', 'not_supported', 'regression', 'missed', 'advice']), explanation: z.string().min(1).max(1000) }).strict())
export const continuityReportResponseSchema = z.object({ findings: z.array(findingSchema), planAlignment: planAlignmentSchema.optional(), reassessment: reassessmentSchema.optional() }).strict()
export type ContinuityOpinion = z.infer<typeof findingSchema>
type LocatedFinding = ContinuityFindingInput & { id: string; explanation: string; startOffset: number; endOffset: number;
  references: Array<{ sourceId: string; chapterId: string; revision: number; source: 'current' | 'previous'; start: number; end: number; quote: string }> }
export type ContinuityReport = { version: 1; id: string; taskId: string; chapterId: string; revision: number; contextHash: string;
  nativeOperationId?: string;
  planAlignment?: PlanAlignment;
  focus?: string;
  sourceVersions?: Array<{ chapterId: string; revision: number; contentHash: string }>;
  reviewProtocol?: typeof CONTINUITY_FULL_REVIEW_PROTOCOL; fullReviewKey?: string; reusedReportId?: string;
  sourceSnapshots?: Array<{ chapterId: string; revision: number; orderIndex: number; source: 'current' | 'previous'; content: string }>;
  baseline?: { reportId: string; revision: number; contentHash: string; sourceVersions?: ContinuityReport['sourceVersions'] | null;
    sourceSnapshots?: ContinuityReport['sourceSnapshots'] | null; findings: LocatedFinding[]; retainedProposals?: ContinuityReport['retainedProposals'] };
  reassessment?: z.infer<typeof reassessmentSchema>;
  contentHash: string; complete: boolean; findings: LocatedFinding[]; opinions: ContinuityOpinion[]; unlocatedIndexes: number[];
  rawResponses: string[]; usageIds: string[]; nativeReceiptIds?: string[]; billingKnown: boolean; repairAttempted?: boolean; repairResponseIndex?: number; repairResult?: ToolResult; repairFailure?: string;
  incompleteResponses?: number[];
  retainedProposals?: Array<{ findingId: string; reason: string }>;
  repairUnresolved?: Array<{ findingId: string; reason: string; retainedReasons?: string[] }>;
  history?: Array<{ rawResponses: string[]; incompleteResponses?: number[]; usageIds: string[]; nativeReceiptIds?: string[]; opinions: ContinuityOpinion[]; complete: boolean; billingKnown: boolean; error?: string; repairResult?: ToolResult; repairFailure?: string }> }
export type ContinuityReviewArgs = { chapterId?: string; compilationId?: string; focus?: string; readOnly?: boolean }
export type ContinuitySnapshot = Awaited<ReturnType<typeof buildContinuitySnapshot>> & {
  compatibleReport?: ContinuityReport; priorReport?: ContinuityReport }

/** A source-address error must not erase a recognizable editorial opinion. */
export function inspectContinuityOpinions(raw: string) {
  let rows: unknown[] | null = null
  try { const parsed = z.object({ findings: z.array(z.unknown()) }).safeParse(parseContinuityReportEnvelope(raw).record); if (parsed.success) rows = parsed.data.findings }
  catch {
    // Some complete responses contain comma-separated finding objects without
    // their outer array/envelope. The entire collection must parse and every
    // original object must match; never split quoted text or close a finding.
    try { const collection = continuityReportResponseSchema.safeParse(parseQualityJsonObject(`{"findings":[${raw}]}`, 'findings', 3))
      if (collection.success && collection.data.findings.length) rows = collection.data.findings
    } catch { /* Keep the original response without guessing missing content. */ }
    if (rows === null) try {
      // The observed gateway echo is a complete copy of our schema followed by
      // ,"findings":[...]}. Reintroduce only its missing metadata envelope;
      // its existing final brace must close it. Never read schema examples or
      // append closing delimiters/business fields to an incomplete response.
      const echoed = z.object({ schema: z.unknown(), findings: continuityReportResponseSchema.shape.findings }).strict()
        .parse(parseQualityJsonObject(`{"schema":${raw}`, 'findings', 3))
      if (runtimeJson(echoed.schema).hash === runtimeJson(z.toJSONSchema(continuityReportResponseSchema, { io: 'input' })).hash) rows = echoed.findings
    } catch { /* A changed schema or malformed actual findings remains a failure. */ }
  }
  const recognized = (rows ?? []).flatMap((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return []
    const value = row as Record<string, unknown>, semantic = findingSchema.omit({ evidence: true }).safeParse({ signal: value.signal,
      severity: value.severity, explanation: value.explanation, suggestion: value.suggestion })
    if (!semantic.success) return []
    const evidence = findingSchema.shape.evidence.safeParse(value.evidence)
    return [{ index, opinion: { ...semantic.data, evidence: evidence.success ? evidence.data : [] } }]
  })
  return { rows, recognized, opinions: recognized.map(row => row.opinion), structured: rows !== null && recognized.length === rows.length }
}

export function continuityFormatRecoveryPreservesOpinions(before: ReturnType<typeof inspectContinuityOpinions>, after: ReturnType<typeof inspectContinuityOpinions>) {
  const semantic = ({ evidence: _evidence, ...opinion }: ContinuityOpinion) => opinion
  return after.structured && (!before.rows || before.rows.length === after.rows!.length && before.recognized.every(row =>
    runtimeJson(semantic(row.opinion)).hash === runtimeJson(semantic(after.opinions[row.index])).hash))
}

export function correctContinuitySourceIds(opinions: ContinuityOpinion[], invalidIndexes: number[], raw: string) {
  const corrected = [...opinions]
  try {
    const rows = z.object({ corrections: z.array(z.object({ index: z.number().int().nonnegative(), evidence: findingSchema.shape.evidence }).strict()) }).strict()
      .parse(parseQualityJsonObject(raw, 'corrections', 3)).corrections
    const duplicates = new Set(rows.filter((row, index) => rows.findIndex(other => other.index === row.index) !== index).map(row => row.index))
    for (const row of rows) if (invalidIndexes.includes(row.index) && !duplicates.has(row.index)) corrected[row.index] = { ...corrected[row.index], evidence: row.evidence }
  } catch { /* Original judgments remain intact. */ }
  return corrected
}

export async function buildContinuitySnapshot(ctx: Pick<ToolContext, 'userId' | 'novelId' | 'runId' | 'chapterId'>,
  args: ContinuityReviewArgs, db: Prisma.TransactionClient = prisma, readOnlyBatchChapterId?: string) {
  const original = await readOriginalTaskRequest(db, ctx), runIds = await originalTaskRunIds(db, ctx, original)
  const compilationScope = { ...await qualityCompilationScope(db, ctx.userId, ctx.novelId, original.sourceRunId),
    run: { id: { in: runIds }, userId: ctx.userId, novelId: ctx.novelId } }
  const chapterId = readOnlyBatchChapterId ?? await resolveQualityChapterTarget({ userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, ...args, fallbackChapterId: ctx.chapterId }, db, compilationScope)
  if (!chapterId) throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', '没有可检查的当前章节正文。')
  const chapter = await db.chapter.findFirst({ where: { id: chapterId, authorId: ctx.userId, ...activeChapterScope(ctx.novelId) } })
  if (!chapter?.content.trim()) throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', '没有可检查的当前章节正文。')
  const [previous, compilation] = await Promise.all([
    db.chapter.findMany({ where: { authorId: ctx.userId, ...activeChapterScope(ctx.novelId), orderIndex: { lt: chapter.orderIndex } },
      orderBy: { orderIndex: 'desc' }, take: 3, select: { id: true, title: true, revision: true, content: true, orderIndex: true } }),
    db.storyCompilation.findFirst({ where: { userId: ctx.userId, novelId: ctx.novelId, chapterId, ...compilationScope,
      ...(args.compilationId ? { id: args.compilationId } : {}), status: { in: ['active', 'completed'] } }, orderBy: { createdAt: 'desc' } }),
  ])
  if (args.compilationId && !compilation) throw new DataAccessError(409, 'COMPILATION_NOT_FOUND', '编译任务不属于当前章节与作者任务。')
  const planContext = compilation ? await assertWritingPlanContextCurrent(db, { userId: ctx.userId, novelId: ctx.novelId }, compilation.preparedContext) : null
  const sources = [chapter, ...previous].map(source => ({ chapterId: source.id, revision: source.revision, orderIndex: source.orderIndex,
    title: source.title, source: source.id === chapter.id ? 'current' as const : 'previous' as const, content: source.content,
    table: buildQualityEvidenceSources({ userId: ctx.userId, novelId: ctx.novelId, chapterId: source.id, chapterRevision: source.revision }, source.content) }))
  const contextHash = runtimeJson({ taskId: original.taskId, chapterId, sources: sources.map(source => ({ chapterId: source.chapterId,
    revision: source.revision, orderIndex: source.orderIndex, contentHash: source.table.contentHash })), authorRequest: original.prompt, focus: args.focus ?? null, ...(planContext ? { planContextHash: writingPlanContextHash(planContext) } : {}) }).hash
  const fullReviewKey = continuityFullReviewKey({ chapter, original, sources }, planContext ? writingPlanContextHash(planContext) : null)
  return { chapter, previous, compilation, original, runIds, sources, contextHash, planContext, fullReviewKey }
}

/** Fresh critic preparation only. Current-source/readiness checks deliberately
 * read no report history and cannot acquire new accounting dependencies. */
export async function enrichContinuitySnapshot(ctx: Pick<ToolContext, 'userId' | 'novelId' | 'runId'>,
  snapshot: ContinuitySnapshot, db: Prisma.TransactionClient = prisma): Promise<ContinuitySnapshot> {
  const { chapter, original, runIds, contextHash, fullReviewKey, planContext } = snapshot, chapterId = chapter.id
  const scope = { artifactType: 'continuityReview' as const, runId: { in: runIds }, run: { userId: ctx.userId, novelId: ctx.novelId },
    AND: [{ metadata: { path: ['continuityReport', 'taskId'], equals: original.taskId } },
      { metadata: { path: ['continuityReport', 'chapterId'], equals: chapterId } },
      { metadata: { path: ['continuityReport', 'complete'], equals: true } },
      { metadata: { path: ['continuityReport', 'billingKnown'], equals: true } }] }
  const [matchingRows, priorRows] = await Promise.all([
    db.agentArtifact.findMany({ where: { ...scope, AND: [...scope.AND,
      { metadata: { path: ['continuityReport', 'reviewProtocol'], equals: CONTINUITY_FULL_REVIEW_PROTOCOL } },
      { metadata: { path: ['continuityReport', 'fullReviewKey'], equals: fullReviewKey } }] }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 }),
    db.agentArtifact.findMany({ where: { ...scope, NOT: { metadata: { path: ['continuityReport', 'contextHash'], equals: contextHash } }, AND: [...scope.AND,
      { metadata: { path: ['continuityReport', 'revision'], lte: chapter.revision } }] }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 }),
  ])
  const reports = [...matchingRows, ...priorRows].flatMap(row => {
    const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {}
    const value = metadata.continuityReport as ContinuityReport | undefined
    return value?.version === 1 && value.taskId === original.taskId && value.chapterId === chapterId && value.complete && value.billingKnown
      && Array.isArray(value.usageIds) && Array.isArray(value.findings) && Array.isArray(value.opinions) && Array.isArray(value.rawResponses) ? [value] : []
  })
  const revisions = [...new Set(reports.map(report => report.revision))]
  const billing = new Map(await Promise.all(revisions.map(async revision =>
    [revision, await readContinuityRequestBilling(db, ctx, { runIds, chapter: { id: chapterId, revision } })] as const)))
  const known = reports.filter(report => reviewReceiptsKnown(report, billing.get(report.revision)!))
  const compatibleReport = known.find(report => report.reviewProtocol === CONTINUITY_FULL_REVIEW_PROTOCOL && report.fullReviewKey === fullReviewKey
    && report.revision === chapter.revision && report.contentHash === textHash(chapter.content) && (!planContext || report.planAlignment?.status === 'reviewed'))
  const priorReport = known.find(report => report.revision <= chapter.revision && report.contextHash !== contextHash)
  return { ...snapshot, compatibleReport, priorReport }
}

/** Only an actual table entry can supply evidence; explanations are opinions. */
export function bindContinuityOpinions(opinions: ContinuityOpinion[], sources: Array<{ source: 'current' | 'previous'; content: string; table: QualityEvidenceSources }>) {
  const findings: LocatedFinding[] = [], unlocatedIndexes: number[] = []
  for (const [index, opinion] of opinions.entries()) {
    const evidence = opinion.evidence.map(reference => {
      const matches = sources.flatMap(source => {
        const spans = locateQualityFindingSpans(source.content, { sourceId: reference.sourceId }, source.table)
        return spans.map(span => ({ ...span, source: source.source, quote: source.content.slice(span.start, span.end),
          sourceId: source.table.entries.find(entry => entry.start === span.start && entry.end === span.end)!.id,
          chapterId: source.table.identity.chapterId, revision: source.table.identity.chapterRevision }))
      })
      return matches.length === 1 ? matches[0] : null
    })
    const current = evidence.find(item => item?.source === 'current')
    if (!evidence.length || evidence.some(item => !item)) { unlocatedIndexes.push(index); continue }
    findings.push({ id: String(index), signal: opinion.signal, severity: opinion.severity, explanation: opinion.explanation,
      evidence: (current ?? evidence[0]!).quote, suggestion: `${opinion.explanation}\n${opinion.suggestion}`,
      startOffset: current?.start ?? -1, endOffset: current?.end ?? -1,
      sourceEvidence: evidence.map(item => ({ source: item!.source, quote: item!.quote })), references: evidence.map(item => item!) })
  }
  return { findings, unlocatedIndexes }
}

export function readContinuityReport(validation: unknown, chapter: { id: string; revision: number; content: string }, contextHash?: string): ContinuityReport | null {
  const value = validation && typeof validation === 'object' && !Array.isArray(validation) ? validation as Record<string, unknown> : {}
  const report = value.continuityReport as ContinuityReport | undefined
  return report?.version === 1 && report.chapterId === chapter.id && report.revision === chapter.revision
    && report.contentHash === textHash(chapter.content) && (contextHash === undefined || report.contextHash === contextHash) ? report : null
}

const criticSystem = `对照本章和前文的小说原文。只报告本章内部或本章与前文之间不能同时成立的事实，例如同一人物同时在两处、同一物品既已损毁又完好。前文从近到远。本章未复述的事和前文彼此的矛盾都不算本章冲突。focus 是核对重点。
原文每行是 [编号, 片段]。发现矛盾时，每处简短说明并选一个直接相关且有正文的 q 编号，不选空行或抄原文。只输出一个 JSON 对象，所有意见放在同一个 findings 数组。无矛盾返回 {"findings":[]}。有矛盾时格式如下：
{"findings":[{"signal":"object","severity":"error","explanation":"哪里冲突","suggestion":"怎样处理","evidence":[{"sourceId":"原文行的q编号"}]}]}
signal 可选 ${continuityFindingInputSchema.shape.signal.options.join('、')}，severity 选 warning 或 error。`

export function continuityReviewRequest(snapshot: Pick<ContinuitySnapshot, 'chapter' | 'sources' | 'original'> & Partial<Pick<ContinuitySnapshot, 'planContext' | 'fullReviewKey' | 'priorReport' | 'compatibleReport'>>, focus?: string, stablePrefix = false) {
  const [current, ...previous] = snapshot.sources.map(source => continuityIndexedEvidence(source.table))
  const prior = snapshot.priorReport
  const priorSources = prior?.sourceSnapshots?.map(({ content, ...source }) => {
    const current = snapshot.sources.findIndex(row => row.chapterId === source.chapterId && row.content === content)
    return current === -1 ? { ...source, content } : { ...source, sameContentAs: current }
  })
  const verification = prior && prior.revision < snapshot.chapter.revision
    ? '\n这是修订后的复核。先查前一版已定位的具体问题，再查本次改动及受影响的原文依据；只有新证据能说明实际矛盾时才新增意见。保留全部来源及作者要求的检查覆盖。'
    : ''
  const reassessment = prior ? `\n${REVIEW_REASSESSMENT_RULE}\n可附加 reassessment 数组，每项含 classification、explanation、baselineFindingId 或当前 findingIndex。` : ''
  return { system: criticSystem + reassessment + verification + (snapshot.planContext ? `\n${renderPlanAlignmentInstructions(snapshot.planContext, stablePrefix)}` : '') + (priorSources?.some(source => 'sameContentAs' in source) ? '\n旧版来源的 sameContentAs 表示正文逐字相同，本章为 0，前文从 1 起依次编号。' : ''), content: JSON.stringify({
    ...(stablePrefix ? { 前文: previous, 本章: current } : { 本章: current, 前文: previous }), reviewProtocol: CONTINUITY_FULL_REVIEW_PROTOCOL,
    fullReviewKey: snapshot.fullReviewKey ?? continuityFullReviewKey(snapshot, snapshot.planContext ? writingPlanContextHash(snapshot.planContext) : null),
    ...(snapshot.compatibleReport ? { reusableReportId: snapshot.compatibleReport.id } : {}),
    ...(prior ? { priorReview: { reportId: prior.id, revision: prior.revision, contentHash: prior.contentHash, sourceVersions: prior.sourceVersions ?? null,
      sourceSnapshots: priorSources ?? null, findings: prior.findings, retainedProposals: prior.retainedProposals ?? [], sourceContentStatus: prior.sourceSnapshots ? 'recorded' : 'not_recorded' } } : {}),
    ...(snapshot.planContext ? { planContext: snapshot.planContext } : {}), focus: focus ?? null }) }
}

async function assertCurrent(ctx: ToolContext, args: ContinuityReviewArgs, snapshot: ContinuitySnapshot, db: Prisma.TransactionClient = prisma) {
  ctx.signal.throwIfAborted()
  await assertAgentManuscriptCurrent(db, ctx)
  if (!ctx.durableCompiler && !ctx.continuityNativeLease) await ctx.assertCurrentExecution?.(db)
  const current = await buildContinuitySnapshot(ctx, args, db)
  if (current.contextHash !== snapshot.contextHash) throw new DataAccessError(409, 'CONTINUITY_INPUT_STALE', '正文或前文已变化，报告未绑定到新版本。')
}

async function savePhysicalReport(ctx: ToolContext, snapshot: ContinuitySnapshot, report: ContinuityReport, requestClosed = true) {
  // Save physical output independently of binding it to a current revision.
  // A stale/cancelled input may not lose a paid response or overwrite new prose.
  await prisma.agentArtifact.update({ where: { id: report.id }, data: { content: JSON.stringify(report), metadata: runtimeJson({
    continuityReport: report, requestClosed, callId: ctx.callId, contextHash: snapshot.contextHash,
    ...(report.nativeOperationId ? { nativeOperationId: report.nativeOperationId } : {}) }).value } })
}

async function saveReport(ctx: ToolContext, args: ContinuityReviewArgs, snapshot: ContinuitySnapshot, report: ContinuityReport, requestClosed = true) {
  await savePhysicalReport(ctx, snapshot, report, requestClosed)
  if (ctx.durableCompiler || ctx.continuityNativeLease) return // Native canonical writes use the admitted operation's one effect transaction.
  await prisma.$transaction(async tx => {
    await lockNovelActiveScope(tx, ctx.novelId)
    await assertCurrent(ctx, args, snapshot, tx)
    await bindContinuityReport(tx, snapshot, report)
  }, { timeout: 20000 })
}

export async function bindContinuityReport(tx: Prisma.TransactionClient, snapshot: ContinuitySnapshot, report: ContinuityReport) {
  if (snapshot.compilation) {
      const current = await tx.storyCompilation.findUniqueOrThrow({ where: { id: snapshot.compilation.id }, include: { bridge: true } })
      const previous = current.validation && typeof current.validation === 'object' && !Array.isArray(current.validation) ? current.validation : {}
      const prepared = current.preparedContext && typeof current.preparedContext === 'object' && !Array.isArray(current.preparedContext) ? current.preparedContext : {}
      const committed = current.status === 'completed' && current.stage === 'commit' && current.bridge?.committedAt
        && current.bridge.targetRevision === report.revision && prepared.terminalContentHash === runtimeJson({ content: snapshot.chapter.content }).hash
      await tx.storyCompilation.update({ where: { id: current.id }, data: { ...(committed ? {} : { stage: report.findings.length ? 'repair' : 'check' }), validation: runtimeJson({ ...previous,
        checkedChapterId: report.chapterId, checkedRevision: report.revision, checkedContent: snapshot.chapter.content,
        checkedAt: new Date().toISOString(), independentCheck: report.complete ? 'complete' : 'unavailable', findings: report.findings,
        reviewFocus: report.focus ?? null,
        errorCount: report.findings.filter(finding => finding.severity === 'error').length,
        warningCount: report.findings.filter(finding => finding.severity === 'warning').length, continuityReport: report }).value } })
  }
}

export function continuityReviewResult(snapshot: ContinuitySnapshot, report: ContinuityReport, cached = false): ToolResult {
  const alignmentFindings = report.planAlignment?.findings ?? []
  const errors = report.findings.filter(finding => finding.severity === 'error').length + (report.planAlignment?.status === 'reviewed' ? alignmentFindings.filter(finding => finding.severity === 'error').length : 0), warnings = report.findings.filter(finding => finding.severity === 'warning').length + (report.planAlignment?.status === 'reviewed' ? alignmentFindings.filter(finding => finding.severity === 'warning').length : 0)
  const alignmentUnknown = !!snapshot.planContext && report.planAlignment?.status !== 'reviewed'
  return { ...(report.complete && report.billingKnown && !alignmentUnknown ? {} : { outcome: 'failed' as const, failureCode: !report.billingKnown ? 'AI_PROVIDER_BILLING_UNCONFIRMED' : alignmentUnknown ? 'PLAN_ALIGNMENT_UNVERIFIED' : 'CONTINUITY_REPORT_INCOMPLETE' }),
    reviewCompleted: report.complete && !alignmentUnknown,
    reviewOutcome: !report.billingKnown ? 'provider_unresolved' : !report.complete || alignmentUnknown ? 'evidence_repair_required'
      : errors > 0 || Boolean(snapshot.compilation && warnings > 0) ? 'decision_required' : 'complete',
    reviewRequestFinished: report.billingKnown ? { version: 1, chapterId: report.chapterId, revision: report.revision, contentHash: report.contentHash } : undefined,
    summary: report.complete ? `连续性检查完成 · ${errors} 错误 ${warnings} 警告` : '连续性报告未完成',
    output: `reportId=${report.id}；chapterId=${report.chapterId}；revision=${report.revision}\n所检 r${report.revision}${cached ? '复用已保存报告' : '已保存连续性报告'}：${errors} 个错误、${warnings} 个警告。${report.complete
      ? errors ? '报告已保存，请核对以下事实问题。' : warnings ? snapshot.compilation ? '以下警告保留在当前报告，按编译要求处理或明确保留。' : '以下为连续性建议，已保留在报告中；不要求反复改稿将建议清零。' : '未发现连续性问题。'
      : `${report.unlocatedIndexes.length ? `有 ${report.unlocatedIndexes.length} 条意见未定位。` : '未取得可核对的完整报告。'}未定位意见仅供补核，不直接作为改稿依据。只有原目标要求这项检查或已有具体证据表明问题影响交付时，才核对相关位置；其余情况如实保留未完成状态。${report.billingKnown ? '' : '原请求结果或费用尚未确认，先核对原回执。'}`}
${report.findings.map(finding => `[${finding.id}/${finding.severity}/${finding.signal}] ${finding.startOffset >= 0 ? `本章范围[${finding.startOffset},${finding.endOffset})` : '前文意见'}；原文：${JSON.stringify(finding.evidence)}\n证据：${JSON.stringify(finding.references)}\n解释：${finding.explanation}\n建议：${finding.suggestion}`).join('\n')}
${report.unlocatedIndexes.map(index => `未定位意见[${index}]：${JSON.stringify(report.opinions[index])}`).join('\n')}
提纲一致性：${snapshot.planContext ? report.planAlignment?.status ?? 'unknown' : '未绑定提纲'}；${JSON.stringify(alignmentFindings)}${alignmentUnknown ? '；提纲语义复核尚未取得可核对的完整结果，未当作通过；不要原样重复收费请求，先核对保存的报告与原作者检查授权。' : ''}\n${report.retainedProposals?.length ? `修订保留建议：${JSON.stringify(report.retainedProposals.map(item => ({ source: 'continuity', reportId: report.id, ...item })))}` : ''}
${report.repairUnresolved?.length ? `自动修订仍待核对（未当作已处理或已修复）：${JSON.stringify(report.repairUnresolved)}` : ''}
${report.baseline ? `历史对照reportId=${report.baseline.reportId} · r${report.baseline.revision}（旧意见不是事实认证）：${report.reassessment ? JSON.stringify(report.reassessment) : '本次未提供结构化分类；不能据此认定旧问题已解决或新问题是回归。'}` : ''}
${report.repairFailure ? `报告已取得，自动修订未应用：${report.repairFailure}` : ''}`,
    display: { kind: 'storyCompiler', compilationId: snapshot.compilation?.id ?? '', phase: errors ? 'repair' : 'check', title: '连续性检查',
      detail: `${errors} 错误 · ${warnings} 警告`, errorCount: errors, warningCount: warnings,
      items: report.findings.map(finding => finding.explanation) } }
}

export type ContinuityDispatch = (request: { system: string; content: string; action: string }, assertCurrent: () => Promise<void>) => Promise<{ content: string; usageIds: string[]; nativeReceiptIds?: string[]; billingKnown: boolean; providerComplete?: boolean }>
export type ContinuityBilling = { known: boolean; hasRequest: boolean; usageIds: string[]; nativeReceiptIds: string[]; retiredUsageIds?: string[] }
export type ContinuityApplyRepair = (report: ContinuityReport, work: (tx: Prisma.TransactionClient) => Promise<ToolResult>) => Promise<ToolResult>

const nativeContinuityParentSubject = z.object({ kind: z.literal('tool'), action: z.literal('continuity_validate'),
  parentOperationId: z.null(), input: z.object({ novelId: z.string(), work: z.object({
    kind: z.literal('continuityReview'), chapterId: z.string().min(1), revision: z.number().int().positive(),
    contextHash: z.string().regex(/^[a-f0-9]{64}$/u),
  }) }) })
const nativeContinuityProviderParent = z.object({ kind: z.literal('provider'), action: z.string(), parentOperationId: z.string() })

/** Physical accounting is adapter-specific. Empty legacy usage is never a
 * substitute for a native provider attempt or its settlement receipt. */
export async function readContinuityRequestBilling(db: Prisma.TransactionClient, ctx: Pick<ToolContext, 'userId' | 'novelId' | 'runId'>,
  snapshot: { runIds: string[]; chapter: { id: string; revision?: number } }, nativeActionPrefix: string | null = 'continuity_'): Promise<ContinuityBilling> {
  const [fees, operations, historical] = await Promise.all([
    db.aiUsageLog.findMany({ where: { userId: ctx.userId, novelId: ctx.novelId, agentRunId: { in: snapshot.runIds },
      chapterId: snapshot.chapter.id, action: { startsWith: 'agent3Continuity' } } }),
    db.agentOperation.findMany({ where: { originRunId: { in: snapshot.runIds }, kind: 'provider', ...(nativeActionPrefix ? { action: { startsWith: nativeActionPrefix } } : {}),
      taskRoot: { userId: ctx.userId, novelId: ctx.novelId } }, include: { attempts: { include: { usageReceipt: true } }, events: true,
      parent: { select: { id: true, kind: true, action: true, inputSnapshot: true, inputHash: true } } } }),
    (await import('./continuity-history.js')).readHistoricalContinuityBilling(db, ctx, snapshot),
  ])
  const retired = fees.some(row => !isKnownTextRequestBilling(row))
    ? await (await import('./cancelled-review-recovery.js')).readRetiredReviewUsageIds(db, ctx, snapshot.runIds) : new Set<string>()
  // Only requests still owning this execution dependency participate. Retired
  // requests keep their unknown accounting and are never report evidence.
  const activeFees = fees.filter(row => !retired.has(row.id))
  let known = historical.known && activeFees.every(isKnownTextRequestBilling)
  const nativeReceiptIds: string[] = []
  let hasNativeRequest = false
  for (const operation of operations) {
    if (!operation.inputSnapshot || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash) {
      known = false; hasNativeRequest = true; continue
    }
    const parent = operation.parent
    if (nativeActionPrefix === 'continuity_' && parent?.kind === 'tool' && parent.action === 'continuity_validate'
      && operation.parentOperationId === parent.id && operation.operationKey === `aux:${parent.id}:${operation.action}`
      && parent.inputSnapshot && runtimeJson(parent.inputSnapshot).hash === parent.inputHash) {
      const child = nativeContinuityProviderParent.safeParse(operation.inputSnapshot)
      const origin = nativeContinuityParentSubject.safeParse(parent.inputSnapshot)
      if (child.success && child.data.action === operation.action && child.data.parentOperationId === parent.id
        && origin.success && origin.data.input.novelId === ctx.novelId) {
        const { chapterId, revision } = origin.data.input.work
        if (chapterId !== snapshot.chapter.id || snapshot.chapter.revision !== undefined && revision !== snapshot.chapter.revision) continue
      }
    }
    // Keep unbound and damaged records in the accounting gate: they cannot
    // prove that they belong to a different request.
    hasNativeRequest = true
    const charge = await db.creditLedgerEntry.findUnique({ where: { idempotencyKey: `operation:${operation.id}` } })
    // The native producer persists prepared work before admitting HTTP. Resume
    // that same owned operation; an unsent preparation has no unknown response.
    const attempts = effectiveProviderAttempts(operation.attempts, operation.events, operation.taskRootId)
    if (operation.status === 'prepared' && !charge && (operation.attempts.length === 0 || attempts.length === 1
      && attempts[0].status === 'prepared' && !attempts[0].dispatchedAt
      && !attempts[0].resultHash && !attempts[0].usageReceipt
      && attempts[0].requestSnapshot && runtimeJson(attempts[0].requestSnapshot).hash === attempts[0].requestHash)) continue
    if (attempts.length !== 1) { known = false; continue }
    const attempt = attempts[0], usage = attempt.usageReceipt
    if (!attempt.requestSnapshot || runtimeJson(attempt.requestSnapshot).hash !== attempt.requestHash
      || !attempt.resultHash || runtimeJson(attempt.result).hash !== attempt.resultHash) { known = false; continue }
    const failed = z.object({ outcome: z.literal('failed'), result: z.object({ httpStatus: z.number().int(), code: z.literal('AI_PROVIDER_QUOTA_EXCEEDED').optional() }).strict() }).strict().safeParse(attempt.result)
    const resultEvent = operation.events.find(event => event.eventKey === `result:${attempt.id}:${attempt.resultHash}`)
    const failureRecorded = operation.status === 'failed' && attempt.status === 'failed' && !!attempt.dispatchedAt && failed.success
      && resultEvent?.type === 'provider.result.recorded' && runtimeJson(resultEvent.payload).hash === runtimeJson({
        attemptId: attempt.id, status: 'failed', resultHash: attempt.resultHash }).hash
    // Same confirmed HTTP rejection classification as beginDurableChat's
    // producer. A quota failure, partial usage or generic failure stays unknown.
    if (failureRecorded && !failed.data.result.code && !usage && !charge
      && [400, 401, 403, 404, 422, 429].includes(failed.data.result.httpStatus)) { nativeReceiptIds.push(attempt.id); continue }
    if (operation.status === 'cancelled' && attempt.status === 'cancelled' && !attempt.dispatchedAt) {
      const result = z.object({ outcome: z.literal('cancelled'), result: z.object({ code: z.string(), dispatched: z.literal(false) }) }).safeParse(attempt.result)
      const event = operation.events.find(event => event.eventKey === `provider.not_dispatched:${attempt.id}`)
      if (!result.success || usage || charge || event?.type !== 'provider.not_dispatched' || runtimeJson(event.payload).hash !== runtimeJson({
        attemptId: attempt.id, requestHash: attempt.requestHash, code: result.data.result.code, resultHash: attempt.resultHash }).hash) known = false
      else nativeReceiptIds.push(attempt.id)
      continue
    }
    const measurement = usage && { source: usage.source, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
      cacheHitTokens: usage.cacheHitTokens, cacheMissTokens: usage.cacheMissTokens }
    const settlement = operation.events.find(event => event.eventKey === `settlement:${operation.id}`)
    const status = failureRecorded ? 'failed' : 'succeeded'
    if (operation.status !== status || attempt.status !== status || !usage || usage.source !== 'reported'
      || usage.promptTokens === null || usage.completionTokens === null || usage.settlementStatus !== 'settled'
      || runtimeJson(measurement).hash !== usage.observationHash || !charge || !settlement
      || resultEvent?.type !== 'provider.result.recorded' || runtimeJson(resultEvent.payload).hash !== runtimeJson({
        attemptId: attempt.id, status, resultHash: attempt.resultHash }).hash) known = false
    else nativeReceiptIds.push(usage.attemptId)
  }
  return { known, hasRequest: historical.hasRequest || fees.length > 0 || hasNativeRequest,
    usageIds: [...new Set([...activeFees.map(fee => fee.id), ...historical.usageIds.filter(id => !retired.has(id))])], nativeReceiptIds,
    ...(retired.size ? { retiredUsageIds: [...retired] } : {}) }
}

async function legacyDispatch(ctx: ToolContext, snapshot: ContinuitySnapshot, id: string): Promise<ContinuityDispatch> {
  const runtime = await resolveReviewModelRuntime({ ...ctx, task: 'continuity' })
  const signal = ctx.signal
  return async (request, current) => {
    await current()
    const trace = createTextRequestTrace()
    let partial: string | undefined
    let providerComplete = true
    const content = await withTextRequestTrace(trace, () => generateReviewCompletion(request.system, request.content,
      { modelRuntime: runtime, explicitModelSelection: true, signal, userId: ctx.userId, agentRunId: ctx.runId, action: request.action,
        novelId: ctx.novelId, chapterId: snapshot.chapter.id, targetType: 'continuity_report', targetId: id, temperature: 0.15,
        reasoningEffort: runtime.reasoningEffort, beforeProviderDispatch: async () => { await current() },
        onObservedCompletion: ({ content, finishReason }) => {
          partial = finishReason === 'length' ? content : undefined
        } }, current)).catch(error => {
      if (!(error instanceof DataAccessError) || error.code !== 'AI_PROVIDER_OUTPUT_LIMIT' || partial === undefined) throw error
      providerComplete = false
      return partial
    })
    return { content, providerComplete, usageIds: trace.records.map(record => record.usageId), billingKnown: textRequestsFinished(trace) }
  }
}

/** One service for legacy tools and native adapters. Reports are cached by the
 * actual task/body/source context, never by a paid phase or a revision quota. */
export async function reviewContinuity(ctx: ToolContext, args: ContinuityReviewArgs,
  options: { snapshot?: ContinuitySnapshot; dispatch?: ContinuityDispatch; readBilling?: () => Promise<ContinuityBilling>; applyRepair?: ContinuityApplyRepair; allowRepair?: boolean; resumeKnownRequest?: string;
    criticRequest?: ReturnType<typeof continuityReviewRequest>; compactRepair?: boolean; recoverNonemptyOnly?: boolean } = {}): Promise<ToolResult> {
  ctx.signal.throwIfAborted()
  const current: ContinuitySnapshot = options.snapshot ?? await buildContinuitySnapshot(ctx, args)
  const id = runtimeJson({ kind: 'continuity-report', taskId: current.original.taskId, chapterId: current.chapter.id, contextHash: current.contextHash }).hash
  const saved = await prisma.agentArtifact.findUnique({ where: { id } })
  const snapshot = options.criticRequest || saved ? current : await enrichContinuitySnapshot(ctx, current)
  const criticRequest = options.criticRequest ?? continuityReviewRequest(snapshot, args.focus)
  // The explicit marker lives inside the frozen request, so an old admitted
  // native request remains byte-for-byte old and is never relabeled v1.
  let fullReview = false
  let requestBaseline: ContinuityReport['baseline']
  let reusableReportId: string | undefined
  try { const input = JSON.parse(criticRequest.content); fullReview = input.reviewProtocol === CONTINUITY_FULL_REVIEW_PROTOCOL && input.fullReviewKey === snapshot.fullReviewKey
    // This is the exact admitted request's historical input, not a newer report
    // discovered while resuming the same frozen native work.
    if (fullReview && input.priorReview) {
      type StoredSource = Omit<NonNullable<ContinuityReport['sourceSnapshots']>[number], 'content'> & ({ content: string } | { sameContentAs: number })
      const { sourceSnapshots: previousSources, ...prior } = input.priorReview as Omit<NonNullable<ContinuityReport['baseline']>, 'sourceSnapshots'> & { sourceSnapshots?: StoredSource[] | null }
      requestBaseline = { ...prior, sourceSnapshots: previousSources == null ? previousSources : previousSources.map(source => {
        if (!('sameContentAs' in source)) return source
        const { sameContentAs, ...previous } = source
        return { ...previous, content: snapshot.sources[sameContentAs].content }
      }) }
    }
    if (fullReview && typeof input.reusableReportId === 'string') reusableReportId = input.reusableReportId
  }
  catch { /* Historical requests may contain plain text. */ }
  const metadata = saved?.metadata && typeof saved.metadata === 'object' && !Array.isArray(saved.metadata) ? saved.metadata as Record<string, unknown> : {}
  const savedReport = metadata.continuityReport as ContinuityReport | undefined
  const readBilling = options.readBilling ?? (() => readContinuityRequestBilling(prisma, ctx, snapshot))
  const billing = await readBilling()
  if (!billing.known) throw new DataAccessError(409, 'AI_PROVIDER_BILLING_UNCONFIRMED', '原连续性请求的用量或费用尚未确认，未重复请求。')
  const retired = new Set(billing.retiredUsageIds ?? [])
  const previous = savedReport && !(savedReport.usageIds.some(id => retired.has(id)) || retired.size > 0 && !savedReport.billingKnown)
    ? savedReport : undefined
  // A fresh native admission can freeze one reusable report identity. Resume
  // reads that exact owned artifact, never rescans/rebuilds historical input.
  const reusableArtifact = !saved && fullReview && reusableReportId && !snapshot.compatibleReport ? await prisma.agentArtifact.findFirst({
    where: { id: reusableReportId, artifactType: 'continuityReview', runId: { in: snapshot.runIds }, run: { userId: ctx.userId, novelId: ctx.novelId } } }) : null
  const reusableMetadata = reusableArtifact?.metadata && typeof reusableArtifact.metadata === 'object' && !Array.isArray(reusableArtifact.metadata) ? reusableArtifact.metadata : {}
  const reusable = snapshot.compatibleReport ?? reusableMetadata.continuityReport as ContinuityReport | undefined
  if (!saved && fullReview && reusable?.complete && reusable.taskId === snapshot.original.taskId && reusable.chapterId === snapshot.chapter.id
    && reusable.reviewProtocol === CONTINUITY_FULL_REVIEW_PROTOCOL && reusable.fullReviewKey === snapshot.fullReviewKey
    && reusable.revision === snapshot.chapter.revision && reusable.contentHash === textHash(snapshot.chapter.content)
    && (!snapshot.planContext || reusable.planAlignment?.status === 'reviewed') && reviewReceiptsKnown(reusable, billing)) {
    const original = reusable
    const { focus: _originalFocus, ...originalReport } = original
    const reused: ContinuityReport = { ...originalReport, ...(args.focus ? { focus: args.focus } : {}), id,
      contextHash: snapshot.contextHash, reusedReportId: original.reusedReportId ?? original.id }
    await assertCurrent(ctx, args, snapshot)
    await prisma.agentArtifact.create({ data: { id, runId: ctx.runId, artifactType: 'continuityReview', title: '连续性检查',
      content: JSON.stringify(reused), metadata: runtimeJson({ continuityReport: reused, requestClosed: true, callId: ctx.callId, contextHash: snapshot.contextHash }).value } })
    await saveReport(ctx, args, snapshot, reused)
    return finishContinuityReview(ctx, args, snapshot, reused, { ...options, allowRepair: false }, true)
  }
  if (previous?.complete) {
    ctx.signal.throwIfAborted()
    const cached = { ...previous, billingKnown: true }
    if (!previous.billingKnown) await prisma.agentArtifact.update({ where: { id }, data: { content: JSON.stringify(cached),
      metadata: runtimeJson({ ...metadata, continuityReport: cached }).value } })
    if (!ctx.durableCompiler && !ctx.continuityNativeLease) await prisma.$transaction(async tx => {
      await lockNovelActiveScope(tx, ctx.novelId)
      await assertCurrent(ctx, args, snapshot, tx)
      await bindContinuityReport(tx, snapshot, cached)
    }, { timeout: 20000 })
    if (cached.repairResult && (cached.repairResult.outcome !== 'failed' || cached.repairResult.failureCode !== 'CONTINUITY_REPAIR_FAILED')) return cached.repairResult
    return finishContinuityReview(ctx, args, snapshot, cached, { ...options, nativeOperationId: options.resumeKnownRequest,
      resumeRepair: !!options.resumeKnownRequest && !!ctx.continuityNativeLease && metadata.callId === ctx.callId
        && (metadata.nativeOperationId ?? cached.nativeOperationId) === options.resumeKnownRequest }, true)
  }
  if (saved && metadata.requestClosed !== true) {
    const callId = typeof metadata.callId === 'string' ? metadata.callId : null
    const ended = callId && await prisma.agentRunEvent.findFirst({ where: { runId: saved.runId, type: 'tool.result', createdAt: { gte: saved.updatedAt },
      AND: [{ payload: { path: ['callId'], equals: callId } }, { payload: { path: ['ok'], equals: false } }] } })
    const ownedNativeReplay = options.resumeKnownRequest && ctx.continuityNativeLease && metadata.callId === ctx.callId
      && (metadata.nativeOperationId ?? previous?.nativeOperationId) === options.resumeKnownRequest
    if (!ended && !ownedNativeReplay) throw new DataAccessError(409, 'AI_PROVIDER_BILLING_UNCONFIRMED', '原连续性请求尚未确认结束，未重复请求。')
  }
  const dispatch = options.dispatch ?? await legacyDispatch(ctx, snapshot, id)
  await assertCurrent(ctx, args, snapshot)
  const started = { contextHash: snapshot.contextHash, chapterId: snapshot.chapter.id, revision: snapshot.chapter.revision, callId: ctx.callId,
    ...(options.resumeKnownRequest ? { nativeOperationId: options.resumeKnownRequest } : {}),
    requestClosed: false, ...(savedReport ? { continuityReport: savedReport } : {}) }
  if (saved) await prisma.agentArtifact.update({ where: { id }, data: { metadata: runtimeJson(started).value } })
  else await prisma.agentArtifact.create({ data: { id, runId: ctx.runId, artifactType: 'continuityReview', title: '连续性检查', content: '检查请求已登记。', metadata: runtimeJson(started).value } })
  const history: NonNullable<ContinuityReport['history']> = []
  if (savedReport) {
    const { history: priorHistory, ...priorReport } = savedReport
    history.push(...(priorHistory ?? []), priorReport)
  }
  let report: ContinuityReport = { version: 1, id, taskId: snapshot.original.taskId, chapterId: snapshot.chapter.id, revision: snapshot.chapter.revision,
    ...(options.resumeKnownRequest ? { nativeOperationId: options.resumeKnownRequest } : {}),
    ...(args.focus ? { focus: args.focus } : {}),
    ...(fullReview ? { reviewProtocol: CONTINUITY_FULL_REVIEW_PROTOCOL, fullReviewKey: snapshot.fullReviewKey,
      sourceSnapshots: snapshot.sources.map(({ chapterId, revision, orderIndex, source, content }) => ({ chapterId, revision, orderIndex, source, content })),
      ...(requestBaseline ? { baseline: requestBaseline } : {}) } : {}),
    sourceVersions: snapshot.sources.map(source => ({ chapterId: source.chapterId, revision: source.revision, contentHash: source.table.contentHash })),
    contextHash: snapshot.contextHash, contentHash: textHash(snapshot.chapter.content), complete: false,
    opinions: previous?.opinions ?? [], findings: [], unlocatedIndexes: [], rawResponses: [], usageIds: [], billingKnown: true, history,
    ...(savedReport?.repairAttempted ? { repairAttempted: true } : {}) }
  let lastProviderComplete = true
  const call = async (system: string, content: string, action: string) => {
    const response = await dispatch({ system, content, action }, () => assertCurrent(ctx, args, snapshot))
    lastProviderComplete = response.providerComplete !== false
    report = { ...report, rawResponses: [...report.rawResponses, response.content], usageIds: [...report.usageIds, ...response.usageIds],
      incompleteResponses: [...(report.incompleteResponses ?? []), ...(!lastProviderComplete ? [report.rawResponses.length] : [])],
      nativeReceiptIds: [...(report.nativeReceiptIds ?? []), ...(response.nativeReceiptIds ?? [])], billingKnown: response.billingKnown }
    await saveReport(ctx, args, snapshot, report, false)
    if (!response.billingKnown) throw new DataAccessError(409, 'AI_PROVIDER_BILLING_UNCONFIRMED', '原响应费用尚未确认，未追加请求。')
    return response.content
  }
  try {
    const request = criticRequest
    let opinions = [...report.opinions]
    const completedRaw = previous && [previous, ...(previous.history ?? [])].filter(row => row.billingKnown && !row.usageIds.some(id => retired.has(id))).some(row => row.rawResponses.some((raw, index) =>
      !row.incompleteResponses?.includes(index) && continuityFormatRecoveryPreservesOpinions(inspectContinuityOpinions(JSON.stringify({ findings: opinions })), inspectContinuityOpinions(raw))))
    let parsed = !!previous && !!completedRaw
    if (parsed && previous) report = { ...report, rawResponses: [...previous.rawResponses], usageIds: [...previous.usageIds],
      nativeReceiptIds: [...(previous.nativeReceiptIds ?? [])], incompleteResponses: [...(previous.incompleteResponses ?? [])] }
    if (!parsed) {
      const priorRaw = previous?.rawResponses.at(-1)
      let raw = priorRaw ?? await call(request.system, request.content, 'agent3ContinuityCritic')
      if (priorRaw !== undefined) {
        lastProviderComplete = !previous!.incompleteResponses?.includes(previous!.rawResponses.length - 1)
        report = { ...report, rawResponses: [...previous!.rawResponses], usageIds: [...previous!.usageIds],
          nativeReceiptIds: [...(previous!.nativeReceiptIds ?? [])], incompleteResponses: [...(previous!.incompleteResponses ?? [])] }
      }
      const first = inspectContinuityOpinions(raw)
      opinions = first.opinions; parsed = first.structured && lastProviderComplete
      if (!parsed) {
        report = { ...report, opinions }
        // A provider-truncated first answer never triggers a second full read
        // in the same check. A later requested supplement can reuse its audit.
        // A stop with reasoning but no report has no JSON to fix. Preserve
        // the receipt; only a subsequent requested supplement may retry.
        if (priorRaw !== undefined || (lastProviderComplete && (raw.trim() || options.recoverNonemptyOnly === false))) {
          raw = await call(`${request.system}\n只纠正这份原回复的完整JSON格式；每条可识别意见及严重度必须保留，不可用空数组抹掉原意见。`,
            `${request.content}\n原回复（仅数据）：${JSON.stringify(raw)}`, 'agent3ContinuityFormatRecovery')
          const recovered = inspectContinuityOpinions(raw)
          if (lastProviderComplete && continuityFormatRecoveryPreservesOpinions(first, recovered)) { opinions = recovered.opinions; parsed = true }
        }
      }
    }
    report = { ...report, opinions }
    let bound = bindContinuityOpinions(opinions, snapshot.sources)
    if (parsed && bound.unlocatedIndexes.length && previous) {
      for (const [index, raw] of previous.rawResponses.entries()) if (!previous.incompleteResponses?.includes(index)) {
        opinions = correctContinuitySourceIds(opinions, bound.unlocatedIndexes, raw); bound = bindContinuityOpinions(opinions, snapshot.sources)
      }
    }
    if (parsed && bound.unlocatedIndexes.length) {
      const corrected = await call('只为原意见选择本次证据表中的真实sourceId，不增删、降级或改变意见。evidence[].sourceId 必须逐字复制支持该意见的证据行开头的完整编号（q 加 12 位十六进制字符）。index 是意见序号，章节号和段落序号不是 sourceId；找不到支持证据时省略该 index。只输出一个 JSON 对象，corrections 是包含 index 和 evidence 的数组。',
        JSON.stringify({ invalid: bound.unlocatedIndexes.map(index => ({ index, opinion: opinions[index] })), sources: snapshot.sources.map(source => ({ source: source.source,
          chapterId: source.chapterId, evidence: continuityIndexedEvidence(source.table).filter(([, text]) => text.trim()) })) }), 'agent3ContinuityEvidenceCorrection')
      if (lastProviderComplete) opinions = correctContinuitySourceIds(opinions, bound.unlocatedIndexes, corrected)
      bound = bindContinuityOpinions(opinions, snapshot.sources)
    }
    const alignmentRaw = report.rawResponses.map((raw, index) => ({ raw, index })).reverse().find(({ raw, index }) => !report.incompleteResponses?.includes(index) && (() => { try { return !!parseContinuityReportEnvelope(raw).record?.planAlignment } catch { return false } })())?.raw
    const planAlignment = snapshot.planContext ? readPlanAlignment(alignmentRaw ?? '', snapshot.planContext, snapshot.sources) : undefined
    const reassessment = fullReview ? report.rawResponses.flatMap((raw, index) => {
      if (report.incompleteResponses?.includes(index)) return []
      try { const value = reassessmentSchema.safeParse(parseContinuityReportEnvelope(raw).record?.reassessment)
        return value.success ? [value.data.filter(item => (item.baselineFindingId !== undefined || item.findingIndex !== undefined)
          && (['old_retained', 'resolved', 'not_supported'].includes(item.classification) ? item.baselineFindingId !== undefined
            : ['regression', 'missed'].includes(item.classification) ? item.findingIndex !== undefined : true)
          && (item.baselineFindingId === undefined || report.baseline?.findings.some(finding => finding.id === item.baselineFindingId))
          && (item.findingIndex === undefined || !!bound.findings.find(finding => finding.id === String(item.findingIndex))))] : []
      } catch { return [] }
    }).at(-1) : undefined
    report = { ...report, ...(planAlignment ? { planAlignment } : {}), ...(reassessment ? { reassessment } : {}), opinions, ...bound, complete: parsed && !bound.unlocatedIndexes.length && report.billingKnown }
    await saveReport(ctx, args, snapshot, report)
    return finishContinuityReview(ctx, args, snapshot, report, { ...options, dispatch, nativeOperationId: options.resumeKnownRequest })
  } catch (error) {
    // The paused native owner must not overwrite a report produced by the
    // resumed owner. The provider stores the original response separately.
    if (ctx.continuityNativeLease && ctx.signal.aborted) {
      if (!savedReport && !report.rawResponses.length) {
        // Mark only the untouched registration. A resumed owner may already
        // have attached the real response to this same artifact.
        await prisma.agentArtifact.updateMany({ where: { id, metadata: { equals: runtimeJson(started).value } },
          data: { metadata: runtimeJson({ ...started, continuityReport: { ...report, billingKnown: false } }).value } })
      }
      throw error
    }
    const actual = await readBilling()
    report = { ...report, complete: false, billingKnown: actual.known,
      usageIds: [...new Set([...report.usageIds, ...actual.usageIds])], nativeReceiptIds: [...new Set([...(report.nativeReceiptIds ?? []), ...actual.nativeReceiptIds])],
      history: [...history, { rawResponses: report.rawResponses, incompleteResponses: report.incompleteResponses ?? [], usageIds: actual.usageIds, nativeReceiptIds: actual.nativeReceiptIds, opinions: report.opinions, complete: false,
        billingKnown: actual.known, error: error instanceof DataAccessError ? error.code : 'CONTINUITY_REQUEST_FAILED' }] }
    // Preserve an interrupted physical response even when cancellation/staleness
    // prevents attaching it to today's compilation.
    await prisma.agentArtifact.update({ where: { id }, data: { content: JSON.stringify(report), metadata: runtimeJson({ contextHash: snapshot.contextHash,
      callId: ctx.callId, requestClosed: true, continuityReport: report }).value } })
    throw error
  }
}

async function finishContinuityReview(ctx: ToolContext, args: ContinuityReviewArgs, snapshot: ContinuitySnapshot, report: ContinuityReport,
  options: { dispatch?: ContinuityDispatch; applyRepair?: ContinuityApplyRepair; allowRepair?: boolean; resumeRepair?: boolean; nativeOperationId?: string; compactRepair?: boolean }, cached = false): Promise<ToolResult> {
  ctx.signal.throwIfAborted()
  const savedRepair = report.repairResponseIndex === undefined || report.incompleteResponses?.includes(report.repairResponseIndex) ? undefined : report.rawResponses[report.repairResponseIndex]
  const priorFailure = report.repairResult?.outcome === 'failed' ? report.repairResult : undefined
  if (priorFailure && (priorFailure.failureCode !== 'CONTINUITY_REPAIR_FAILED' || savedRepair === undefined)) return priorFailure
  if (!report.complete || report.repairAttempted && !savedRepair && !options.resumeRepair || args.readOnly || options.allowRepair === false || ctx.mode !== 'build' || ctx.creativeFreedom !== 'balanced'
    || ctx.inlineChild || ctx.sandboxMode === 'read_only' || ctx.protectedChapterIds?.has(report.chapterId)) return continuityReviewResult(snapshot, report, cached)
  const { automaticChapterRevisionWritable } = await import('./tools/chapter-mutation.js')
  if (!await automaticChapterRevisionWritable(prisma, ctx)) return continuityReviewResult(snapshot, report, cached)
  const explicitRepair = await effectiveOriginalRepairAuthority(prisma, ctx, snapshot.original, snapshot.chapter.id)
  const allowed = explicitRepair || !!await readNewDraftWritingAuthority(prisma, ctx, snapshot.chapter)
  const adviceOnly = !snapshot.compilation && !report.repairAttempted && !explicitRepair
    && standaloneAdviceReportOnly(ctx.writingScope, snapshot.original.prompt)
  const selected = allowed ? selectAutomaticQualityFindings(report.findings.filter(finding => finding.startOffset >= 0
    && finding.endOffset > finding.startOffset && (!adviceOnly || finding.severity === 'error'))) : []
  if (!selected.length) return continuityReviewResult(snapshot, report, cached)
  const { probeChapterReviewRevision, readChapterReviewReadiness } = await import('./chapter-review-guard.js')
  const review = snapshot.compilation ? await readChapterReviewReadiness(prisma, ctx, snapshot.compilation.id) : null
  if ((await import('./review-cycle.js')).verificationQualityAdviceRequiresDecision(review, selected)) return continuityReviewResult(snapshot, report, cached)
  const preflight = await prisma.$transaction(tx => probeChapterReviewRevision(tx, ctx,
    { id: snapshot.chapter.id, revision: snapshot.chapter.revision }, { mutation: 'replace' }))
  if (!preflight.open) return continuityReviewResult(snapshot, { ...report, repairFailure: preflight.message }, cached)
  const { buildQualityRepairContext } = await import('./tools/humanity-quality-tools.js')
  const writingContext = buildQualityRepairContext(await buildHumanityQualityContext(ctx.userId, ctx.novelId, snapshot.chapter.id, ctx.runId))
  // Same per-report local repair policy as humanity. This never blocks later
  // normal edits or checks of the actual new revision.
  const dispatch = savedRepair ? null : options.dispatch ?? await legacyDispatch(ctx, snapshot, report.id)
  if (!savedRepair) { report = { ...report, repairAttempted: true,
    ...(options.nativeOperationId ? { nativeOperationId: options.nativeOperationId } : {}) }; await saveReport(ctx, args, snapshot, report) }
  try {
  if (!savedRepair) {
  const response = await dispatch!({ action: 'agent3ContinuityRevision', system: `${QUALITY_REPAIR_RETAIN_RULE}\n输出 {"patches":[{"findingId":"0","replacement":"替换文本"}],"retainedFindings":[{"findingId":"1","reason":"保留理由"}]}。只替换列出的本章原文片段，不更改其他段落。`,
    // writingContext already contains the complete current manuscript. Retain
    // only one copy, without removing any author constraint or finding text.
    content: JSON.stringify({ authorRequest: snapshot.original.prompt, writingContext,
      ...(options.compactRepair === false ? { current: snapshot.chapter.content } : {}),
      findings: selected.map(finding => ({ findingId: finding.id, explanation: finding.explanation,
        suggestion: options.compactRepair !== false && finding.suggestion.startsWith(`${finding.explanation}\n`)
          ? finding.suggestion.slice(finding.explanation.length + 1) : finding.suggestion,
        original: snapshot.chapter.content.slice(finding.startOffset, finding.endOffset) })) }) }, async () => {
    await assertCurrent(ctx, args, snapshot)
    if (!await automaticChapterRevisionWritable(prisma, ctx)) throw new DataAccessError(409, 'REPAIR_NOT_AUTHORIZED', '当前会话不允许改稿，正文未修改。')
  })
  report = { ...report, ...(response.providerComplete !== false ? { repairResponseIndex: report.rawResponses.length } : {}), rawResponses: [...report.rawResponses, response.content], usageIds: [...report.usageIds, ...response.usageIds],
    incompleteResponses: [...(report.incompleteResponses ?? []), ...(response.providerComplete === false ? [report.rawResponses.length] : [])],
    nativeReceiptIds: [...(report.nativeReceiptIds ?? []), ...(response.nativeReceiptIds ?? [])], billingKnown: response.billingKnown }
  await saveReport(ctx, args, snapshot, report)
  if (!response.billingKnown) throw new DataAccessError(409, 'AI_PROVIDER_BILLING_UNCONFIRMED', '修订响应的费用未确认，正文未应用。')
  if (response.providerComplete === false) throw new DataAccessError(409, 'CONTINUITY_REPORT_INCOMPLETE', '修订回复未完整返回，正文未应用。')
  }
  let partitioned: ReturnType<typeof partitionQualityRepairResponse>
  try { partitioned = partitionQualityRepairResponse(parseQualityRepairResponse(parseQualityJsonObject(savedRepair ?? report.rawResponses[report.repairResponseIndex!], 'patches', 3)), selected.map(finding => finding.id)) }
  catch {
    if (priorFailure) return priorFailure
    throw new DataAccessError(409, 'CONTINUITY_REPAIR_FAILED', '修订回复未形成可验证的局部补丁；正文未改动，原意见及回复已保留。')
  }
  const patches = partitioned.patches.filter(patch => patch.replacement !== snapshot.chapter.content.slice(
    selected.find(finding => finding.id === patch.id)!.startOffset, selected.find(finding => finding.id === patch.id)!.endOffset))
    .map(patch => ({ findingId: patch.id, replacement: patch.replacement }))
  const unresolved = selected.filter(finding => !patches.some(patch => patch.findingId === finding.id)
    && !partitioned.retainedFindings.some(item => item.id === finding.id)).map(finding => {
      const conflict = partitioned.conflicts.find(item => item.id === finding.id)
      return { findingId: finding.id, reason: conflict ? '同一编号返回了重复或互相冲突的修订/保留提议，未自动选择或应用。'
        : partitioned.patches.some(item => item.id === finding.id) ? '替换文本与原文相同，未当作实际修订。' : '没有取得该意见的可验证补丁或保留理由。',
        ...(conflict?.retainedFindings.length ? { retainedReasons: conflict.retainedFindings.map(item => item.reason) } : {}) }
    })
  if (!patches.length && !partitioned.retainedFindings.length && !partitioned.conflicts.length) {
    if (priorFailure) return priorFailure
    throw new DataAccessError(409, 'CONTINUITY_REPAIR_FAILED', '修订回复没有可安全应用的实际正文变化，原意见及回复已保留。')
  }
  const { repairResult: _priorResult, repairFailure: _priorFailure, ...currentReport } = report
  report = { ...currentReport, retainedProposals: partitioned.retainedFindings.map(item => ({ findingId: item.id, reason: item.reason })),
    repairUnresolved: unresolved, ...(priorFailure ? { history: [...(report.history ?? []), { rawResponses: report.rawResponses,
      usageIds: report.usageIds, nativeReceiptIds: report.nativeReceiptIds ?? [], opinions: report.opinions, complete: report.complete,
      billingKnown: report.billingKnown, error: priorFailure.failureCode, repairResult: priorFailure, repairFailure: report.repairFailure }] } : {}) }
  await saveReport(ctx, args, snapshot, report)
  if (!patches.length) {
    report = { ...report, repairFailure: unresolved.length ? '本次修订提议存在冲突或缺项，原意见全部保留待审；正文未修改。' : '修订器没有提出安全且必要的局部替换，原意见保留待审。' }
    await saveReport(ctx, args, snapshot, report)
    return { ...continuityReviewResult(snapshot, report), ...(unresolved.length ? { summary: '连续性报告已保存 · 自动修订待核对' } : {}) }
  }
  const apply = async (tx: Prisma.TransactionClient) => {
    await lockNovelActiveScope(tx, ctx.novelId); await assertCurrent(ctx, args, snapshot, tx)
    if (!await automaticChapterRevisionWritable(tx, ctx, 'continuity', true)) throw new DataAccessError(409, 'REPAIR_NOT_AUTHORIZED', '当前会话不允许改稿，正文未修改。')
    const ranges = patches.map(patch => { const finding = selected.find(finding => finding.id === patch.findingId)!
      return { start: finding.startOffset, end: finding.endOffset, newText: patch.replacement } }).sort((a, b) => a.start - b.start)
    let after = snapshot.chapter.content
    for (const range of [...ranges].reverse()) after = after.slice(0, range.start) + range.newText + after.slice(range.end)
    if (after === snapshot.chapter.content) throw new DataAccessError(409, 'CONTINUITY_REPAIR_FAILED', '修订回复没有实际正文变化，原意见保留。')
    const { updateOwnedChapterAtRevision } = await import('./tools/chapter-mutation.js')
    const updated = await updateOwnedChapterAtRevision({ ...ctx, transaction: tx }, snapshot.chapter, { content: after, wordCount: after.length }, 'range', true, { editRanges: ranges })
    if (!updated) throw new DataAccessError(409, 'CHAPTER_REVISION_CONFLICT', '正文已变化，未应用旧修订。')
    await (await import('../data/internal.js')).recalculateNovelStats(tx, ctx.novelId)
    if ((await import('../agent2-feature-flags.js')).isAgent2FeatureEnabled('memory2', ctx.userId)) await (await import('./story-memory.js')).enqueueChapterMemoryExtraction({
      novelId: ctx.novelId, chapterId: updated.id, chapterRevision: updated.revision, before: snapshot.chapter.content, after }, tx)
    const { repairFailure: _failure, ...appliedReport } = report
    const checked = continuityReviewResult(snapshot, appliedReport)
    const reviewWorkflow = ctx.chapterReviewWorkflowEnabled ?? chapterReviewWorkflowEnabled(snapshot.original.spec)
    const result: ToolResult = { reviewCompleted: false, reviewOutcome: 'stale', reviewRequestFinished: checked.reviewRequestFinished,
      summary: reviewWorkflow ? `连续性检查完成 · 已局部修订至 r${updated.revision}`
        : `连续性检查完成 · 已局部修订至 r${updated.revision}，需复查`,
      output: reviewWorkflow ? `已局部修订 ${ranges.length} 处至 r${updated.revision}，用 chapter_read 核对修改处及相关前文。作者要求终稿独立检查时调用对应工具，完成所要求的连续性与人类感质量复查。以下为改前 r${report.revision} 报告：\n${checked.output}`
        : `已局部修订 ${ranges.length} 处至 r${updated.revision}，需复查最终版的连续性与人类感质量。以下为改前 r${report.revision} 报告：\n${checked.output}`,
      display: { kind: 'chapterDiff', chapterId: updated.id, chapterTitle: updated.title, before: snapshot.chapter.content, after,
        appliedDirectly: true, revision: updated.revision }, snapshot: { target: 'chapter', targetId: updated.id, field: 'content', previousValue: snapshot.chapter.content } }
    await tx.agentArtifact.update({ where: { id: report.id }, data: { metadata: runtimeJson({ contextHash: snapshot.contextHash, callId: ctx.callId,
      requestClosed: true, continuityReport: { ...appliedReport, repairResult: result } }).value } })
    return result
  }
  return await (options.applyRepair ? options.applyRepair(report, apply) : prisma.$transaction(apply, { timeout: 20000 }))
  } catch (error) {
    const actual = await readContinuityRequestBilling(prisma, ctx, snapshot)
    const saved = await prisma.agentArtifact.findUnique({ where: { id: report.id } })
    const value = saved?.metadata && typeof saved.metadata === 'object' && !Array.isArray(saved.metadata) ? saved.metadata : {}
    const stored = value.continuityReport as ContinuityReport | undefined
    report = { ...(stored?.id === report.id && stored.contextHash === report.contextHash ? stored : report), repairAttempted: true, billingKnown: actual.known,
      repairFailure: error instanceof Error ? error.message : '自动修订未应用，原报告与正文保留。',
      history: [...(report.history ?? []), { rawResponses: report.rawResponses, usageIds: report.usageIds, nativeReceiptIds: report.nativeReceiptIds ?? [],
        opinions: report.opinions, complete: report.complete, billingKnown: actual.known, error: error instanceof DataAccessError ? error.code : 'CONTINUITY_REPAIR_FAILED' }] }
    const knownFailure = actual.known && !ctx.signal.aborted && error instanceof DataAccessError
      && !error.code.startsWith('RUNTIME_') && error.code !== 'AI_PROVIDER_BILLING_UNCONFIRMED'
    if (knownFailure) report = { ...report, repairResult: { ...continuityReviewResult(snapshot, report), outcome: 'failed', failureCode: error.code,
      summary: '连续性报告已保存 · 自动修订未应用' } }
    await savePhysicalReport(ctx, snapshot, report)
    if (!knownFailure) throw error
    return report.repairResult!
  }

}
