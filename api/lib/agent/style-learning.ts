import { createMergeProfile, finishMerge, mergeCatalog, mergeFingerprint, mergeIndexes, mergePlan, missingMerge, readMerge } from './style-merge.js'
import { MERGE_PROMPT, mergeInput, readComparisons, type Comparison } from './style-merge-analysis.js'
import { startStyleMergeSchema, type StartStyleMerge } from '../../../shared/contracts/style-learning.js'
import { runtimeTransaction } from './runtime-common.js'
import { resolveWeightedModelRuntime, selectWeightedModelRuntime } from '../model-weighted-routing.js'
import { weightedRouteSelectionSchema } from '../../../shared/contracts/model-weighted-routes.js'
import { resolveDurablePhysicalRoute } from './runtime-model-failover.js'
import { styleStatsSchema, type StyleSampleRequest } from '../../../shared/contracts/craft-library-contracts.js'
import { splitStyleArticle } from './style-article.js'
import { extractAuthorStyleProfile, revokeCorpusSource } from './craft-library.js'
import {recordCreationFailure} from '../creation-failure.js'
import { tokenPriceSchema, tokenPriceConfiguration } from '../billing/token-price.js'
import type { Prisma, StyleLearningJob } from '@prisma/client'
import { isDeepStrictEqual } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { changeStyleLearningSchema, startStyleLearningSchema, styleModelSelectionSchema, styleRuleSchema, type ChangeStyleLearning, type StartStyleLearning, type StyleLearningView, type StyleModelSelection, type StyleLearningWorkspace } from '../../../shared/contracts/style-learning.js'
import { prisma, DataAccessError } from '../prisma.js'
import { getModelTierRuntime } from '../credits.js'
import { generateTextCompletion } from '../ai-service.js'
import { isAgent2FeatureEnabled } from '../agent2-feature-flags.js'
import { FOCUSED_STYLE_PROMPT } from './style-focus.js'
import { type StyleChunk, chunkStyleSamples, mergeStyleRules, parseStyleAnalysis, privateSamplesSchema, renderLearnedStyle, styleAnalysisInput, STYLE_ANALYSIS_PROMPT } from './style-learning-analysis.js'
import { assertAccess, lockNovel, owned } from './style-access.js'
import { myPublications, getAppliedStyle, clearAppliedStyle } from './style-publication.js'
import { appliedPersonalStyle, listOtherStyles, useFirstLearnedStyle as applyFirstLearnedStyle } from './personal-styles.js'
import { activeChapterScope } from '../data/internal.js'
import { assignedTaskModel } from './model-assignment-context.js'
import { resolveAssignedModel } from './model-assignments.js'

const reportsSchema = z.array(z.object({ chunk: z.number().int(), rules: z.array(styleRuleSchema) }))
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
const conflict = () => new DataAccessError(409, 'STYLE_LEARNING_CONFLICT', '状态已变化，请刷新后再操作。')
const sourceArchived = () => new DataAccessError(409, 'IMPORT_SCOPE_CHANGED', '来源稿件已导入或恢复，请重新选择当前样章并创建学习任务。')
const retained = { status: { not: 'discarded' } }
const savedRoute = z.object({
  customModelRevision: z.number().optional(),
  modelConfigId: z.string().optional(),
  modelConfigRevision: z.number().optional(),
  weightedRoute: weightedRouteSelectionSchema.optional(),
  physicalRouteId: z.string().optional(),
})
function identity(runtime: Awaited<ReturnType<typeof getModelTierRuntime>>) {
  return { ...savedRoute.parse(runtime), provider: runtime.provider, model: runtime.modelName, endpointHash: createHash('sha256').update(runtime.baseUrl ?? '').digest('hex'), reasoning: runtime.reasoningEffort, multiplier: runtime.multiplierBps, price: runtime.tokenPrice ?? null }
}
function view(job: StyleLearningJob, catalog: Awaited<ReturnType<typeof mergeCatalog>> = new Map()): StyleLearningView {
  const blend = mergePlan(job) && readMerge(job,catalog)
  const model = job.modelIdentity as { provider: string; model: string }
  const chunks = job.chunks as unknown as StyleChunk[]
  return {
    id: job.id, profileId: job.profileId, status: job.status, revision: job.revision, enabled: job.enabled && !blend?.merge.unavailable, merge:blend?.merge,
    processed: job.processed, total: chunks.length, currentArticle: chunks[job.processed]?.name, currentFocus: chunks[job.processed]?.focus, pauseRequested: job.pauseRequested,
    ...((job.selection as Prisma.JsonObject).type === 'author-rules.v1'
      ? { modelLabel: '作者文字规则（未发起样章学习）' }
      : { billing: (job.selection as Prisma.JsonObject).modelTier === 'custom' ? 'provider' as const : 'credits' as const,
        modelLabel: `${model.provider} / ${model.model}` }), rules: blend?.rules ?? z.array(styleRuleSchema).parse(job.rules),
    reports: blend ? [] : reportsSchema.parse(job.reports).map(report => ({ ...report, article: chunks[report.chunk-1]?.name })), error: job.error, updatedAt: job.updatedAt.toISOString(),
  }
}

// A sample set is immutable once handed to a learning job. Save the changed
// set and revoke only the superseded private source in the same transaction.
const pendingSamples = new Map<string, ReturnType<typeof persistStyleSamples>>()

export async function saveStyleSamples(userId: string, novelId: string, input: StyleSampleRequest) {
  if (!input.requestId) return persistStyleSamples(userId, novelId, input)
  const id = createHash('sha256').update(JSON.stringify([userId,novelId,input])).digest('hex')
  const existing = pendingSamples.get(id)
  if (existing) return existing
  const work = persistStyleSamples(userId, novelId, input, id)
  pendingSamples.set(id, work)
  try { return await work }
  finally { pendingSamples.delete(id) }
}

async function persistStyleSamples(userId: string, novelId: string, input: StyleSampleRequest, profileId?: string) {
  await assertAccess(userId, novelId, true)
  const { edit, uploadedFile } = input
  const readSaved = async (db: Prisma.TransactionClient) => {
    if (!profileId) return
    const saved = await db.styleProfile.findFirst({ where: { id: profileId, ...owned(userId, novelId) } })
    if (saved?.sourceId && saved.documentId) return { title:saved.name, profileId, sourceId:saved.sourceId, documentId:saved.documentId, stats:styleStatsSchema.parse(saved.stats) }
  }
  const existing = await readSaved(prisma)
  if (existing) return existing
  const previous = edit && await prisma.styleProfile.findFirst({
    where: { id: edit.profileId, ...owned(userId, novelId) },
    include: { document: true, learningJobs: { where: retained, select: { status: true, revision: true, id: true } } },
  })
  if (edit && !previous?.sourceId) throw new DataAccessError(409, 'STYLE_SAMPLE_CHANGED', '这份文笔已更新，请重新打开。')
  if (previous && edit && (previous.learningJobs.length !== edit.jobs.length ||
    previous.learningJobs.some(job => !edit.jobs.some(old => old.id === job.id && old.revision === job.revision)))) throw conflict()
  if (previous?.learningJobs.some(job => job.status !== 'ready')) throw new DataAccessError(409, 'STYLE_LEARNING_BUSY', '请等学习结束后再修改原文。')
  const meta = previous?.document?.metadata as { privateSamples?: unknown; chapters?: { id: string; revision: number; title: string }[] } | undefined
  const stored = privateSamplesSchema.safeParse(meta?.privateSamples)
  if (previous && !stored.success) throw sourceArchived()
  const oldFiles = stored.success ? stored.data : []
  const chapters = meta?.chapters ?? []
  const keep = new Set(edit?.keep)
  if (edit?.keep.some(i => !oldFiles[i]) || chapters.some((c,i) => c.title !== oldFiles[i]?.name)) throw sourceArchived()
  const retainedChapters = chapters.filter((_,i) => keep.has(i))
  const files = oldFiles.filter((_,i) => i >= chapters.length && keep.has(i))
  const ids = [...new Set([...retainedChapters.map(c => c.id), ...input.chapterIds])]
  if (uploadedFile) files.push(...splitStyleArticle(uploadedFile))
  return runtimeTransaction(async tx => {
    await lockNovel(tx, userId, novelId)
    const concurrent = await readSaved(tx)
    if (concurrent) return concurrent
    if (previous?.sourceId) {
      const current = await tx.styleProfile.findFirst({ where: { id: previous.id, ...owned(userId, novelId) },
        include: { learningJobs: { where: retained, select: { status: true, revision: true, id: true } } } })
      if (!current || current.learningJobs.length !== previous.learningJobs.length
        || current.learningJobs.some(job => !previous.learningJobs.some(old => job.id === old.id && job.revision === old.revision))) throw conflict()
      if (retainedChapters.length && await tx.chapter.count({ where: { ...activeChapterScope(novelId), authorId: userId,
        OR: retainedChapters.map(({id, revision}) => ({id, revision})) } }) !== retainedChapters.length) throw sourceArchived()
    }
    const profile = await extractAuthorStyleProfile({ userId, novelId, profileId, replacesId:previous?.id, title: !edit && input.useDefaultName ? '' : input.title, chapterIds: ids, uploadedFile, uploadedParts: files }, tx)
    if (previous?.sourceId) await revokeCorpusSource({ actorUserId: userId, novelId, sourceId: previous.sourceId, admin: false, reason: '更新文笔原文' }, tx)
    return profile
  })
}

export async function getStyleLearningWorkspace(userId: string, novelId: string): Promise<StyleLearningWorkspace> {
  const privateStyleEnabled = await assertAccess(userId, novelId)
  const [profiles, published, applied, otherStyles] = await Promise.all([
    prisma.styleProfile.findMany({ where: owned(userId, novelId), orderBy: { createdAt: 'desc' },
      include: { document: true, learningJobs: { where: retained, orderBy: { createdAt: 'desc' } } } }),
    myPublications(userId, novelId), getAppliedStyle(userId, novelId), listOtherStyles(prisma, userId, novelId),
  ])
  const catalog = await mergeCatalog(prisma,userId,profiles.flatMap(p=>p.learningJobs))
  return { privateStyleEnabled, published, applied, otherStyles, samples: profiles.map(profile => {
    const metadata = profile.document?.metadata as { privateSamples?: unknown; uploadedFile?: { name: string }; chapters?: { id: string; title: string }[] } | null
    const samples = privateSamplesSchema.safeParse(metadata?.privateSamples)
    return { id: profile.id, sourceId: profile.sourceId!, name: profile.name, createdAt: profile.createdAt.toISOString(), chars: profile.sampleChars, canLearn: samples.success, files: samples.success ? samples.data.map((s, i) => ({ name: s.name, focus: s.focus, chars: s.content.length, chapterId: metadata?.chapters?.[i]?.id })) : [...(metadata?.uploadedFile ? [{ name: metadata.uploadedFile.name, chars: 0 }] : []), ...(metadata?.chapters ?? []).map(c => ({ name: c.title, chars: 0 }))] }
  }), jobs: profiles.flatMap(profile => profile.learningJobs.map(job=>view(job,catalog))) }
}
export async function previewStyleSamples(userId: string, novelId: string, profileId: string) {
  await assertAccess(userId, novelId)
  const profile = await prisma.styleProfile.findFirst({ where: { id: profileId, ...owned(userId, novelId) }, include: { document: { include: { passages: { orderBy: { ordinal: 'asc' } } } } } })
  if (!profile) throw new DataAccessError(404, 'STYLE_NOT_FOUND', '样章不存在或已撤回。')
  const metadata = profile.document?.metadata as { privateSamples?: unknown } | null
  const samples = privateSamplesSchema.safeParse(metadata?.privateSamples)
  return samples.success ? { exact: true, files: samples.data } : { exact: false, files: [{ name: '历史保存片段（非完整原文件）', content: profile.document?.passages.map(p => p.content).join('\n\n') ?? '' }] }
}
export async function startStyleMerge(userId:string,novelId:string,raw:StartStyleMerge) {
  const input=startStyleMergeSchema.parse(raw)
  await assertAccess(userId,novelId,true)
  const selected=await resolveAssignedModel(userId,{modelTier:input.model.modelTier,
    ...(input.model.modelTier==='custom'?{customModelId:input.model.customModelId!}:{}),
    reasoningEffort:input.model.reasoningEffort},false,true)
  const runtime=selectWeightedModelRuntime(selected.runtime)
  const selection=styleModelSelectionSchema.parse({...selected.selection,customModelId:selected.selection.customModelId??null})
  return runtimeTransaction(async tx=>{
    await lockNovel(tx,userId,novelId)
    await assertAccess(userId,novelId,true,tx)
    const prior=await tx.styleLearningJob.findUnique({where:{requestId:input.requestId},include:{profile:true}})
    if (prior) {
      if (prior.status==='discarded'||!mergePlan(prior)||prior.profile.userId!==userId||prior.profile.novelId!==novelId||
        prior.profile.contentHash!==mergeFingerprint(input)||!isDeepStrictEqual(prior.selection,json(selection))) throw conflict()
      return { profileId:prior.profileId }
    }
    if (!runtime.apiKey||!runtime.modelName||!runtime.baseUrl) throw new DataAccessError(409,'MODEL_UNAVAILABLE','请先配置当前模型。')
    if (runtime.contextWindowTokens && runtime.contextWindowTokens<16000) throw new DataAccessError(409,'STYLE_CONTEXT_TOO_SMALL','请使用支持至少 16K 上下文的模型。')
    if (await tx.styleLearningJob.count({where:{profile:owned(userId,novelId),status:{in:['queued','processing','analyzing']}}})) {
      throw new DataAccessError(409,'STYLE_LEARNING_BUSY','请等待本作品正在进行的学习或整合完成。')
    }
    const {profileId,chunks}=await createMergeProfile(tx,userId,novelId,input)
    await tx.styleLearningJob.create({data:{requestId:input.requestId,profileId,selection:json(selection),
      modelIdentity:json(identity(runtime)),chunks:json(chunks)}})
    return {profileId}
  })
}

export async function startStyleLearning(userId: string, novelId: string, raw: StartStyleLearning) {
  const input = startStyleLearningSchema.parse(raw)
  await assertAccess(userId, novelId, true)
  const old = await prisma.styleLearningJob.findUnique({ where: { requestId: input.requestId }, include: { profile: true } })
  if (old && !input.model) {
    if (old.status === 'discarded' || old.profile.userId !== userId || old.profile.novelId !== novelId || old.profileId !== input.profileId) throw conflict()
    return view(old)
  }
  const selected = input.model ? await resolveAssignedModel(userId, { modelTier: input.model.modelTier,
    ...(input.model.modelTier === 'custom' ? { customModelId: input.model.customModelId! } : {}), reasoningEffort: input.model.reasoningEffort }, false, true)
    : await assignedTaskModel(userId, novelId, 'style_learning', undefined, false, true)
  if (!selected) throw new DataAccessError(400, 'STYLE_MODEL_REQUIRED', '请选择分析模型。')
  const selection = styleModelSelectionSchema.parse({ ...selected.selection, customModelId: selected.selection.customModelId ?? null })
  return prisma.$transaction(async tx => {
    await lockNovel(tx, userId, novelId)
    return enqueueStyleLearning(tx, userId, novelId, input, selection, selectWeightedModelRuntime(selected.runtime))
  })
}

// Both entry points hold the novel lock. The private profile and the Agent
// job must commit together, or neither may survive an interrupted tool call.
export async function enqueueStyleLearning(tx: Prisma.TransactionClient, userId: string, novelId: string,
  input: Pick<StartStyleLearning,'requestId'|'profileId'>, selection: StyleModelSelection,
  runtime: Awaited<ReturnType<typeof getModelTierRuntime>>) {
  if (!runtime.apiKey || !runtime.modelName || !runtime.baseUrl) throw new DataAccessError(409, 'MODEL_UNAVAILABLE', '所选模型尚未配置完成。')
  const prior = await tx.styleLearningJob.findUnique({ where: { requestId: input.requestId }, include: { profile: true } })
  if (prior) {
    if (prior.status === 'discarded' || prior.profile.userId !== userId || prior.profile.novelId !== novelId || prior.profileId !== input.profileId || !isDeepStrictEqual(prior.selection, json(selection))) throw conflict()
    return view(prior)
  }
  const profile = await tx.styleProfile.findFirst({ where: { id: input.profileId, ...owned(userId, novelId) }, include: { document: true } })
  if (!profile) throw new DataAccessError(404, 'STYLE_NOT_FOUND', '样章不存在或已撤回。')
  // A new request ID must not revive the retained samples of an invalidated job.
  if (await tx.styleLearningJob.count({ where: { profileId: profile.id, error: 'IMPORT_SOURCE_ARCHIVED' } })) throw sourceArchived()
  if (await tx.styleLearningJob.count({ where: { profileId: profile.id, status: { in: ['paused', 'interrupted'] } } })) {
    throw new DataAccessError(409, 'STYLE_LEARNING_BUSY', '请继续或退出原来的学习任务。')
  }
  const evidence = z.array(z.object({ id: z.string().min(1), revision: z.number().int().nonnegative() })).safeParse((profile.document?.metadata as { chapters?: unknown } | null)?.chapters ?? [])
  if (!evidence.success) throw sourceArchived()
  if (evidence.data.length && await tx.chapter.count({ where: { ...activeChapterScope(novelId), authorId: userId, OR: evidence.data.map(({ id, revision }) => ({ id, revision })) } }) !== new Set(evidence.data.map(chapter => chapter.id)).size) throw sourceArchived()
  if (await tx.styleLearningJob.count({ where: { profile: owned(userId, novelId), status: { in: ['queued', 'processing', 'analyzing'] } } })) throw new DataAccessError(409, 'STYLE_LEARNING_BUSY', '本作品已有学习任务，请等待或暂停后再开始。')
  const samples = privateSamplesSchema.safeParse((profile.document?.metadata as { privateSamples?: unknown })?.privateSamples)
  if (!samples.success) throw new DataAccessError(409, 'STYLE_LEGACY_SAMPLE', '历史画像未保存完整样章，请重新上传；旧文件不会自动发送给模型。')
  const chars = samples.data.reduce((total, sample) => total + sample.content.length, 0)
  if (chars > 120_000) throw new DataAccessError(400, 'STYLE_SAMPLE_TOO_LARGE', '样章合计不能超过12万字符。')
  if (runtime.contextWindowTokens && runtime.contextWindowTokens < 16_000) throw new DataAccessError(409, 'STYLE_CONTEXT_TOO_SMALL', '学习需要至少16K上下文，请选择合适模型。')
  return view(await tx.styleLearningJob.create({ data: { requestId: input.requestId, profileId: profile.id, selection: json(selection), modelIdentity: json(identity(runtime)), chunks: json(chunkStyleSamples(samples.data)) } }))
}
const learningRequests = new Map<string, AbortController>()

export function changeStyleLearning(userId: string, novelId: string, id: string, raw: ChangeStyleLearning): Promise<StyleLearningView>
// Only selection can join the companion journal. In particular discard must
// still abort the in-flight request after its own transaction commits.
export function changeStyleLearning(userId: string, novelId: string, id: string,
  raw: ChangeStyleLearning & { action: 'enable' | 'disable' }, transaction: Prisma.TransactionClient): Promise<StyleLearningView>
export async function changeStyleLearning(userId: string, novelId: string, id: string, raw: ChangeStyleLearning, transaction?: Prisma.TransactionClient) {
  const input = changeStyleLearningSchema.parse(raw)
  await assertAccess(userId, novelId, !['disable', 'pause', 'discard'].includes(input.action), transaction)
  const change = async (tx: Prisma.TransactionClient) => {
    await lockNovel(tx, userId, novelId)
    const job = await tx.styleLearningJob.findFirst({ where: { id, profile: owned(userId, novelId) } })
    if (!job || job.revision !== input.revision) throw conflict()
    if (job.error === 'IMPORT_SOURCE_ARCHIVED' && ['resume', 'retry', 'enable'].includes(input.action)) throw sourceArchived()
    const blend=mergePlan(job)
    if (input.action === 'finishMerge') {
      if (!blend || job.status!=='choosing') throw conflict()
      await assertAccess(userId,novelId,true,tx)
      const catalog=await mergeCatalog(tx,userId,[job],[],true)
      const rules=finishMerge(job,catalog,input.answers??[])
      return view(await tx.styleLearningJob.update({where:{id},data:{rules:json(rules),status:'ready',revision:{increment:1}}}),catalog)
    }
    if (input.action === 'discard') {
      if (!blend && job.error === 'IMPORT_SOURCE_ARCHIVED') throw sourceArchived()
      if (!['processing', 'queued', 'analyzing', 'paused', 'interrupted','choosing'].includes(job.status)) throw conflict()
      // Keep the request id and cost identity as a tombstone. A delayed retry of
      // start cannot recreate a paid task or apply the discarded response.
      const discarded = await tx.styleLearningJob.updateMany({
        where: { id, revision: job.revision, status: job.status },
        data: { status: 'discarded', claimToken: null, leaseUntil: null, response: null, pauseRequested: false,
          processed: 0, chunks: [], rules: [], reports: [], enabled: false, error: null, revision: { increment: 1 } },
      })
      if (!discarded.count) throw conflict()
      if (blend) {
        await tx.corpusSource.updateMany({where:{userId,novelId,styleProfiles:{some:{id:job.profileId}}},data:{rightsStatus:'revoked'}})
      }
      return view(await tx.styleLearningJob.findUniqueOrThrow({ where: { id } }))
    }
    const catalog=blend ? await mergeCatalog(tx,userId,[job],[],input.action==='enable') : undefined
    if (blend && catalog && !['disable','pause'].includes(input.action) && !readMerge(job,catalog).rows) throw missingMerge()
    const data: Prisma.StyleLearningJobUpdateManyMutationInput = { revision: { increment: 1 } }
    if (input.action === 'enable' || input.action === 'disable') {
      if (job.status !== 'ready') throw conflict()
      if (input.action === 'enable') {
        if (blend) {
          if (input.rules) throw conflict()
        } else {
          if (!input.rules) throw conflict()
          const chunks = job.chunks as unknown as { content: string }[]
          if (input.rules.some(rule => !chunks.some(chunk => chunk.content.includes(rule.evidence)))) throw new DataAccessError(400, 'STYLE_EVIDENCE_INVALID', '规则依据必须来自本次学习样章；可修改建议，但不能伪造原文。')
          data.rules = json(input.rules)
        }
        await tx.styleLearningJob.updateMany({ where: { id: { not: id }, enabled: true, profile: owned(userId, novelId) }, data: { enabled: false, revision: { increment: 1 } } })
        await clearAppliedStyle(tx, userId, novelId)
      }
      data.enabled = input.action === 'enable'
      return view(await tx.styleLearningJob.update({ where: { id }, data }),catalog)
    }
    if (input.action === 'pause') {
      if (!['queued', 'processing', 'analyzing'].includes(job.status)) throw conflict()
      // In-flight requests finish and save evidence; pause is applied at the chunk boundary.
      data.pauseRequested = true
      if (job.status === 'queued') data.status = 'paused'
    } else {
      if (input.action === 'resume' ? job.status !== 'paused' : job.status !== 'interrupted') throw conflict()
      if (await tx.styleLearningJob.count({ where: { id: { not: id }, profile: owned(userId, novelId), status: { in: ['queued', 'processing', 'analyzing'] } } })) throw new DataAccessError(409, 'STYLE_LEARNING_BUSY', '本作品已有学习任务。')
      data.status = job.processed === (job.chunks as unknown[]).length
        ? blend && !(job.rules as unknown[]).length ? 'choosing' : 'ready' : 'queued'
      data.pauseRequested = false
      data.error = null
      data.response = null
    }
    const changed = await tx.styleLearningJob.updateMany({ where: { id, revision: input.revision }, data })
    if (!changed.count) throw conflict()
    if (!blend && data.status === 'ready' && (job.rules as unknown[]).length) {
      await applyFirstLearnedStyle(tx, userId, novelId, id)
    }
    return view(await tx.styleLearningJob.findUniqueOrThrow({ where: { id } }),catalog)
  }
  const changedJob = transaction ? await change(transaction) : await prisma.$transaction(change)
  if (input.action === 'discard') learningRequests.get(id)?.abort()
  return changedJob
}

let dispatching = false
const active = new Set<string>()
/** Persist before every paid call. Never automatically retry an uncertain provider outcome. */
export async function dispatchStyleLearning() {
  if (dispatching) return
  dispatching = true
  try {
    await prisma.styleLearningJob.updateMany({ where: { status: 'processing', leaseUntil: { lt: new Date() } }, data: { status: 'interrupted', error: '请求中断，供应商可能已计费。已完成分段保留；确认后才会重新分析当前段。', revision: { increment: 1 } } })
    const jobs = await prisma.styleLearningJob.findMany({ where: { status: { in: ['queued', 'analyzing'] }, id: { notIn: [...active] } }, orderBy: { createdAt: 'asc' }, take: Math.max(0, 2 - active.size) })
    for (const job of jobs) {
      active.add(job.id)
      void processStyleChunk(job).catch(() => { console.error('[style-learning] 分段保存失败，保留持久状态等待核对') }).finally(() => active.delete(job.id))
    }
  } finally { dispatching = false }
}
export async function processStyleChunk(initial: StyleLearningJob) {
  let job = initial
  if (job.status === 'queued') {
    const claimToken = randomUUID()
    const claimed = await prisma.styleLearningJob.updateMany({ where: { id: job.id, status: 'queued', revision: job.revision }, data: { status: 'processing', claimToken, leaseUntil: new Date(Date.now() + 12 * 60_000), revision: { increment: 1 } } })
    if (!claimed.count) return
    job = await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: job.id } })
    if (job.status !== 'processing' || job.claimToken !== claimToken) return
    if (job.pauseRequested) {
      await prisma.styleLearningJob.updateMany({ where: { id: job.id, status: 'processing', claimToken: job.claimToken }, data: { status: 'paused', leaseUntil: null, revision: { increment: 1 } } })
      return
    }
    let providerStarted = false
    try {
      const profile = await prisma.styleProfile.findUniqueOrThrow({ where: { id: job.profileId } })
      await assertAccess(profile.userId!, profile.novelId!, true)
      const selection = styleModelSelectionSchema.parse(job.selection)
      const storedIdentity = job.modelIdentity as Record<string, Prisma.JsonValue>
      const frozenPrice = tokenPriceSchema.safeParse(storedIdentity.price)
      const route = savedRoute.parse(storedIdentity)
      const base = await getModelTierRuntime(selection.modelTier, profile.userId!, selection.customModelId, selection.reasoningEffort)
      const runtime = await resolveDurablePhysicalRoute(resolveWeightedModelRuntime(base, route.weightedRoute), { ...route, tier: selection.modelTier })
      const currentIdentity = identity(runtime)
      // Old jobs only stored endpoint, model, price and reasoning.
      for (const key of Object.keys(savedRoute.shape) as (keyof typeof route)[]) {
        if (!(key in storedIdentity)) delete currentIdentity[key]
      }
      const currentComparable = { ...currentIdentity, price: runtime.tokenPrice ? tokenPriceConfiguration(runtime.tokenPrice) : null }
      const storedComparable = { ...storedIdentity, price: frozenPrice.success ? tokenPriceConfiguration(frozenPrice.data) : storedIdentity.price }
      if (!isDeepStrictEqual(json(currentComparable), json(storedComparable))) throw new DataAccessError(409, 'STYLE_MODEL_CHANGED', '模型配置或价格已变化，请重新创建学习任务并确认。')
      const sample = (job.chunks as unknown as StyleChunk[])[job.processed]
      const blend = mergePlan(job) && readMerge(job,await mergeCatalog(prisma,profile.userId!,[job]))
      if (blend && !blend.rows) throw missingMerge()
      const stillActive = await prisma.styleLearningJob.findFirst({ where: { id: job.id, status: 'processing', claimToken: job.claimToken, profile: owned(profile.userId!, profile.novelId!) }, select: { pauseRequested: true } })
      if (!stillActive) return
      if (stillActive.pauseRequested) {
        await prisma.styleLearningJob.updateMany({ where: { id: job.id, status: 'processing', claimToken: job.claimToken },
          data: { status: 'paused', leaseUntil: null, revision: { increment: 1 } } })
        return
      }
      providerStarted = true
      const controller = new AbortController()
      learningRequests.set(job.id, controller)
      const response = await generateTextCompletion(blend ? MERGE_PROMPT : sample.focus ? FOCUSED_STYLE_PROMPT : STYLE_ANALYSIS_PROMPT,
        blend ? mergeInput(blend.rows!,mergeIndexes(job)) : styleAnalysisInput(sample.content,sample.focus), {
        userId: profile.userId!, novelId: profile.novelId!, action: 'style_learning', targetType: 'style_learning',
        targetId: `${job.id}:${job.processed}`, modelRuntime: runtime, operationPrice: frozenPrice.success ? frozenPrice.data : undefined,
        explicitModelSelection: true, singlePhysicalRequest: true, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]), temperature: 0.2,
        // Stop or withdrawal can race the last await before dispatch.
        beforeProviderDispatch: async () => {
          const live = await prisma.styleLearningJob.findFirst({
            where: { id: job.id, status: 'processing', claimToken: job.claimToken, profile: owned(profile.userId!, profile.novelId!) },
            select: { pauseRequested: true },
          })
          if (!live || live.pauseRequested) throw new DataAccessError(409, 'STYLE_STOPPED', '学习已停止。')
          await assertAccess(profile.userId!, profile.novelId!, true)
          if (blend && !readMerge(job,await mergeCatalog(prisma,profile.userId!,[job])).rows) throw missingMerge()
        },
      })
      // Pause may change revision, but never admits another processing attempt. Status fences stale results.
      const saved = await prisma.styleLearningJob.updateMany({ where: { id: job.id, status: 'processing', claimToken: job.claimToken }, data: { response, status: 'analyzing', leaseUntil: null, revision: { increment: 1 } } })
      if (!saved.count) return
      job = await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: job.id } })
    } catch (error) {
      if (error instanceof DataAccessError && error.code === 'STYLE_STOPPED') {
        await prisma.styleLearningJob.updateMany({ where: { id:job.id, status:'processing', claimToken:job.claimToken, pauseRequested:true },
          data: { status:'paused', leaseUntil:null, revision:{increment:1} } })
        return
      }
      const message = !providerStarted && error instanceof DataAccessError ? error.message : '当前段未完成：请检查模型配置、额度或连接。供应商可能已计费，系统不会自动重发；已完成分段保留。'
      const failed=await prisma.styleLearningJob.updateMany({ where: { id: job.id, status: 'processing', claimToken: job.claimToken }, data: { status: providerStarted ? 'interrupted' : 'paused', error: message, leaseUntil: null, revision: { increment: 1 } } })
      if(failed.count&&providerStarted)await noteInterrupted(job,error instanceof DataAccessError?error.code:'STYLE_FAILED')
      return
    } finally {
      learningRequests.delete(job.id)
    }
  }
  if (job.status !== 'analyzing' || job.response===null) return
  const response=job.response
  const invalidResponse=async()=>{
    const failed=await prisma.styleLearningJob.updateMany({ where: { id: job.id, status: 'analyzing', revision: job.revision }, data: { status: 'interrupted', error: '模型分析格式或原文依据未通过校验，未启用。当前段响应已保存；重试可能再次计费。', revision: { increment: 1 } } })
    if(failed.count)await noteInterrupted(job,'STYLE_RESPONSE_INVALID')
  }
  // An acknowledged response is reused after a storage failure. Only a
  // rejected model response should prompt a new paid attempt.

    if (mergePlan(job)) {
      let comparisons:Comparison[]
      try { comparisons=readComparisons(response,mergeIndexes(job)) }
      catch { return invalidResponse() }
      const reports=[...job.reports as unknown as Comparison[],...comparisons]
      const processed=job.processed+1
      const complete=processed===(job.chunks as unknown[]).length
      let rules:number[]=[]
      let status=complete?'choosing':'queued'
      if (complete) {
        const profile=await prisma.styleProfile.findUniqueOrThrow({where:{id:job.profileId}})
        const catalog=await mergeCatalog(prisma,profile.userId!,[job])
        const {rows,merge}=readMerge({...job,status,reports:json(reports) as Prisma.JsonValue},catalog)
        if (!rows) {
          await prisma.styleLearningJob.updateMany({where:{id:job.id,status:'analyzing',revision:job.revision},
            data:{status:'interrupted',error:missingMerge().message,response:null,revision:{increment:1}}})
          return
        }
        if (!merge.questions.length) { status='ready';rules=rows.map((_,id)=>id) }
      }
      await prisma.styleLearningJob.updateMany({where:{id:job.id,status:'analyzing',revision:job.revision},
        data:{processed,reports:json(reports),rules:json(rules),response:null,
          status:job.pauseRequested?'paused':status,revision:{increment:1}}})
      return
    }
  const chunks = job.chunks as unknown as StyleChunk[]
  const focus = chunks[job.processed].focus
  let rules:ReturnType<typeof parseStyleAnalysis>
  try { rules = parseStyleAnalysis(response, chunks[job.processed].content, focus) }
  catch { return invalidResponse() }
  const reports = [...reportsSchema.parse(job.reports), { chunk: job.processed + 1, rules }]
  const processed = job.processed + 1
  if (focus && chunks[processed]?.focus !== focus && !reports.some(r=>r.rules.some(rule=>rule.dimension===focus))) return invalidResponse()
  const learned = mergeStyleRules(reports)
  const status = job.pauseRequested ? 'paused' : processed === chunks.length ? 'ready' : 'queued'
  const save = (db: Prisma.TransactionClient) => db.styleLearningJob.updateMany({
    where: { id: job.id, status: 'analyzing', revision: job.revision },
    data: { reports: json(reports), processed, rules: json(learned), response: null, status, revision: { increment: 1 } },
  })
  if (status !== 'ready' || !learned.length) { await save(prisma); return }
  await prisma.$transaction(async tx => {
    const profile = await tx.styleProfile.findUnique({ where: { id: job.profileId }, select: { userId: true, novelId: true } })
    if (!profile?.userId || !profile.novelId) return
    await lockNovel(tx, profile.userId, profile.novelId)
    if ((await save(tx)).count) await applyFirstLearnedStyle(tx, profile.userId, profile.novelId, job.id)
  })
}
async function noteInterrupted(job:{id:string;revision:number;profileId:string;selection:unknown},code:string){
 const profile=await prisma.styleProfile.findUnique({where:{id:job.profileId},select:{userId:true}})
 const selection=styleModelSelectionSchema.safeParse(job.selection)
 if(profile?.userId)await recordCreationFailure({source:'style',operationId:job.id+':'+job.revision,userId:profile.userId,stage:'样章学习',code,personalProvider:!!selection.data?.customModelId})
}
export async function getLearnedStyleDigest(userId: string, novelId: string, db: Prisma.TransactionClient = prisma) {
  if (!isAgent2FeatureEnabled('craftLibrary', userId)) return ''
  const control = await db.agentDataControl.findUnique({ where: { userId_novelId: { userId, novelId } } })
  if (control?.privateStyleEnabled === false) return ''
  const job = await db.styleLearningJob.findFirst({ where: { enabled: true, status: 'ready', profile: owned(userId, novelId) }, include: { profile: true }, orderBy: { updatedAt: 'desc' } })
  if (job) {
    const rules=mergePlan(job) ? readMerge(job,await mergeCatalog(db,userId,[job])).rules : z.array(styleRuleSchema).parse(job.rules)
    return rules.length ? renderLearnedStyle(job.profile.name,job.id,job.revision,rules) : ''
  }
  const personal = await appliedPersonalStyle(db, userId, novelId)
  if (personal) return renderLearnedStyle(personal.name, personal.jobId, personal.revision, personal.rules)
  const shared = await getAppliedStyle(userId, novelId, db)
  return shared ? renderLearnedStyle(shared.title, shared.id, 1, shared.rules) : ''
}
