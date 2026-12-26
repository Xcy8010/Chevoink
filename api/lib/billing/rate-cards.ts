import type { AiModelConfig } from '@prisma/client'
import { isBuiltInModelTier } from '../../../shared/contracts/model-tier.js'
import { readModelPromotion } from '../../../shared/model-promotion.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prisma, DataAccessError } from '../prisma.js'
import { runtimeJson, runtimeTransaction, type RuntimeTx } from '../agent/runtime-common.js'
import { itemizedTokenPriceSchema } from './token-price.js'

const statusSchema = z.enum(['draft', 'shadow', 'approved', 'active', 'retired'])
export const rateCardEvidenceSchema = z.object({ note: z.string().trim().min(1).max(2000),
  reportHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  shadowDays: z.number().min(7).max(365).optional(),
  totalFeeDeviationPercent: z.number().min(-3).max(3).optional(),
  userTaskP95AbsoluteDeviationPercent: z.number().min(0).max(5).optional(),
  cashCostIncreasePercent: z.number().max(3).optional(),
  allGroupsReviewed: z.literal(true).optional(),
  qualityPassed: z.literal(true).optional(),
  publicNoticeRef: z.string().trim().min(1).max(512).optional(),
  /** Explicit owner-approved discount release, not a simulated seven-day shadow. */
  discountApproval: z.object({ approvalRef: z.string().trim().min(1).max(512),
    waiveShadowPeriod: z.literal(true), replaySamples: z.number().int().positive(),
    maximumIncreaseMilli: z.literal(0) }).strict().optional(),
}).strict()

async function assertAdmin(tx: RuntimeTx, actorId: string, mutation = true) {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true, bannedAt: true, isSuperAdmin: true } })
  if (!actor || actor.role !== 'admin' || actor.bannedAt || (mutation && !actor.isSuperAdmin)) throw new DataAccessError(403, 'FORBIDDEN', '费率修改需要有效超级管理员身份。')
}

function checkedPrice(card: { id: string; modelTier: string; price: unknown; priceHash: string }) {
  const price = itemizedTokenPriceSchema.parse(card.price)
  if (price.activity) throw new DataAccessError(409, 'CREDIT_RATE_CARD_CORRUPT', '基础费率卡不能包含调用活动快照。')
  if (price.rateCardId !== card.id || price.modelTier !== card.modelTier || runtimeJson(price).hash !== card.priceHash) throw new DataAccessError(409, 'CREDIT_RATE_CARD_CORRUPT', '原费率卡不可核对。')
  return price
}

/** Rates are immutable even in draft. Revise by creating another version. */
export async function createRateCard(actorId: string, input: unknown) {
  const price = itemizedTokenPriceSchema.parse(input)
  if (price.activity) throw new DataAccessError(400, 'CREDIT_RATE_CARD_INVALID', '活动须在模型时段中配置，不能写入基础费率卡。')
  z.string().min(1).max(64).parse(price.rateCardId)
  return runtimeTransaction(async tx => {
    await assertAdmin(tx, actorId)
    return createInTransaction(tx, actorId, price)
  })
}

type ItemizedPrice = z.infer<typeof itemizedTokenPriceSchema>
type Transition = { id: string; expectedRevision: number; status: string; evidence: unknown }

async function createInTransaction(tx: RuntimeTx, actorId: string, price: ItemizedPrice) {
  const frozen = runtimeJson(price)
  const existing = await tx.creditRateCard.findUnique({ where: { id: price.rateCardId } })
  if (existing) {
    if (existing.createdBy !== actorId || existing.priceHash !== frozen.hash) throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '费率版本已绑定其他内容。')
    checkedPrice(existing)
    return existing
  }
  const card = await tx.creditRateCard.create({ data: { id: price.rateCardId, modelTier: price.modelTier, price: frozen.value, priceHash: frozen.hash, createdBy: actorId } })
  await tx.creditRateCardEvent.create({ data: { id: randomUUID(), rateCardId: card.id, revision: 0, status: 'draft', actorId, evidence: { note: '创建不可变费率版本' } } })
  return card
}

/** Approval records a review attestation + report hash, not a fabricated benchmark.
 * This service never generates the report or auto-approves unmeasured prices. */
export async function transitionRateCard(actorId: string, input: Transition) {
  return runtimeTransaction(async tx => {
    await assertAdmin(tx, actorId)
    await lockRates(tx)
    return transitionInTransaction(tx, actorId, input)
  })
}

async function lockRates(tx: RuntimeTx) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('credit-rate-card-lifecycle'))`
}

async function transitionInTransaction(tx: RuntimeTx, actorId: string, input: Transition, catalog = false) {
  const id = z.string().min(1).max(64).parse(input.id)
  const expected = z.number().int().nonnegative().parse(input.expectedRevision)
  const next = statusSchema.parse(input.status)
  const evidence = rateCardEvidenceSchema.parse(input.evidence)
  if (next === 'approved' && !evidence.discountApproval && (!evidence.reportHash || evidence.shadowDays === undefined || evidence.totalFeeDeviationPercent === undefined
    || evidence.userTaskP95AbsoluteDeviationPercent === undefined || evidence.cashCostIncreasePercent === undefined || !evidence.allGroupsReviewed || !evidence.qualityPassed)) throw new DataAccessError(409, 'CREDIT_RATE_REVIEW_REQUIRED', '批准前必须记录影子、分组费用、质量与现金成本评审证据。')
  if (next === 'active' && !evidence.publicNoticeRef) throw new DataAccessError(409, 'CREDIT_RATE_NOTICE_REQUIRED', '生效前必须记录对外费率说明。')
  const card = await tx.creditRateCard.findUniqueOrThrow({ where: { id } })
  const price = checkedPrice(card)
  if (next === 'approved' && evidence.discountApproval) {
    const config = await tx.aiModelConfig.findFirst({ where: { ownerUserId: null, tier: card.modelTier, archivedAt: null }, select: { multiplierBps: true } })
    const bps = config?.multiplierBps
    if (!evidence.reportHash || !evidence.qualityPassed || bps === undefined || bps <= 0
      || !matchesStandard(price, bps)) {
      throw new DataAccessError(409, 'CREDIT_RATE_DISCOUNT_INVALID', '快速折扣发布仅允许已核对当前倍率的25%缓存价格、V1封顶、回放报告与明确批准。')
    }
  }
  if (card.revision === expected + 1 && card.status === next) {
    const event = await tx.creditRateCardEvent.findUnique({ where: { rateCardId_revision: { rateCardId: id, revision: card.revision } } })
    if (event?.actorId === actorId && runtimeJson(event.evidence).hash === runtimeJson(evidence).hash) return card
    throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '状态重放与原审批记录不同。')
  }
  const allowed: Record<string, string[]> = { draft: ['shadow', 'retired'], shadow: ['approved', 'retired'], approved: ['active', 'retired'], active: ['retired'], retired: [] }
  if (card.revision !== expected || !allowed[card.status]?.includes(next)) throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '费率状态已变化或跳过必需评审。')
  if (next === 'active') {
    const config = await tx.aiModelConfig.findFirst({ where: { ownerUserId: null, tier: card.modelTier, archivedAt: null, enabled: true, ...(catalog || card.modelTier === 'basic' ? {} : { selectable: true }) } })
    if (!config || config.modelName === 'unconfigured' || (card.modelTier !== 'speed' && (!config.baseUrl || !config.apiKeyCiphertext))) throw new DataAccessError(409, 'MODEL_TIER_UNAVAILABLE', '该模型档位尚未开放。')
    const previous = await tx.creditRateCard.findFirst({ where: { modelTier: card.modelTier, status: 'active' } })
    const policy = !catalog && isBuiltInModelTier(card.modelTier) ? await readCatalogReview(tx) : null
    if (price.multiplierBps !== config.multiplierBps || price.rates.inputNano !== config.multiplierBps * 10
      || price.rates.outputNano !== config.multiplierBps * 100
      || (price.v1CeilingBps !== undefined && price.v1CeilingBps !== config.multiplierBps)
      || ((catalog || policy) && !matchesStandard(price, config.multiplierBps))) {
      throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '基础倍率已变化，请按当前倍率核对新版本。')
    }
    if (previous) {
      await tx.creditRateCard.update({ where: { id: previous.id }, data: { status: 'retired', revision: { increment: 1 } } })
      await tx.creditRateCardEvent.create({ data: { id: randomUUID(), rateCardId: previous.id, revision: previous.revision + 1, status: 'retired', actorId, evidence: { note: `由费率版本 ${id} 替代` } } })
    }
  }
  if (next === 'retired' && card.status === 'active' && isBuiltInModelTier(card.modelTier) && await readCatalogReview(tx)) {
    const live = await tx.aiModelConfig.findFirst({ where: { tier: card.modelTier, ownerUserId: null, enabled: true, archivedAt: null } })
    if (live && live.multiplierBps > 0) throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '在用的付费模型请直接启用替代版本，以免中断结算。')
  }
  const updated = await tx.creditRateCard.update({ where: { id }, data: { status: next, revision: { increment: 1 } } })
  await tx.creditRateCardEvent.create({ data: { id: randomUUID(), rateCardId: id, revision: updated.revision, status: next, actorId, evidence } })
  return updated
}


// Approval applies to this fixed formula only. Keep it independent of individual card lifetimes.
const catalogPolicy = 'catalog-quarter-cache-v1-ceiling-1'
const reviewSchema = rateCardEvidenceSchema.required({ discountApproval: true, reportHash: true, qualityPassed: true, publicNoticeRef: true })
type CatalogReview = z.infer<typeof reviewSchema>

function matchesStandard(price: ItemizedPrice, bps: number) {
  return price.multiplierBps === bps && price.v1CeilingBps === bps && price.rates.inputNano === bps * 10
    && price.rates.outputNano === bps * 100 && price.rates.cacheNano * 4 === price.rates.inputNano
}

async function readCatalogReview(tx: RuntimeTx) {
  const approval = await tx.adminAuditLog.findUnique({ where: { id: catalogPolicy } })
  if (!approval) return null
  const { manifestHash, result, ...manifest } = rolloutSchema.extend({
    manifestHash: z.string(), result: z.array(z.object({ tier: z.string(), id: z.string() })),
  }).parse(approval.detail)
  if (approval.action !== 'models.approveStandardPricing' || approval.targetId !== catalogPolicy
    || approval.targetType !== 'creditRateCard' || runtimeJson(manifest).hash !== manifestHash) {
    throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '标准费率审批与发布清单不一致。')
  }
  return { review: manifest.review, manifestHash, result, actorId: approval.adminId }
}

function eligible(model: AiModelConfig) {
  return model.ownerUserId === null && model.archivedAt === null && model.enabled && model.modelName !== 'unconfigured'
    && (model.tier === 'speed' || Boolean(model.baseUrl && model.apiKeyCiphertext))
    && model.multiplierBps > 0 && !readModelPromotion(model.metadata)
}

async function materializeStandard(tx: RuntimeTx, actorId: string, model: AiModelConfig, review: CatalogReview) {
  const tier = model.tier, bps = model.multiplierBps
  if (!isBuiltInModelTier(tier) || !eligible(model)) throw new DataAccessError(409, 'MODEL_TIER_UNAVAILABLE', '模型已变化。')
  const current = await tx.creditRateCard.findFirst({ where: { modelTier: tier, status: 'active' } })
  if (current && matchesStandard(checkedPrice(current), bps)) return current.id
  const id = randomUUID()
  const price = itemizedTokenPriceSchema.parse({ version: 'credits-v2-itemized', modelTier: tier, multiplierBps: bps,
    rateCardId: id, rates: { inputNano: bps * 10, cacheNano: bps * 2.5, outputNano: bps * 100 }, v1CeilingBps: bps })
  const note = `标准折扣公式 ${catalogPolicy} · ${tier} r${model.revision} · ${bps} bps`
  await createInTransaction(tx, actorId, price)
  await transitionInTransaction(tx, actorId, { id, expectedRevision: 0, status: 'shadow', evidence: { note, reportHash: review.reportHash } })
  await transitionInTransaction(tx, actorId, { id, expectedRevision: 1, status: 'approved', evidence: { ...review, note } }, true)
  await transitionInTransaction(tx, actorId, { id, expectedRevision: 2, status: 'active', evidence: { note, publicNoticeRef: review.publicNoticeRef } }, true)
  return id
}

/** Called with the catalog lock and super-administrator check in the model save transaction. */
export async function syncCatalogRate(tx: RuntimeTx, actorId: string, model: AiModelConfig, before?: AiModelConfig) {
  if (before && eligible(before) && before.multiplierBps === model.multiplierBps && before.modelName === model.modelName
    && before.provider === model.provider && before.selectable === model.selectable) return
  if (!isBuiltInModelTier(model.tier) || !eligible(model)) return
  await lockRates(tx)
  const approval = await readCatalogReview(tx)
  if (approval) await materializeStandard(tx, actorId, model, approval.review)
}

const rolloutSchema = z.object({
  review: reviewSchema,
  models: z.array(z.object({ tier: z.string(), revision: z.number().int().positive(), multiplierBps: z.number().int().positive(),
    activeId: z.string().nullable() }).strict()).nonempty(),
}).strict()

/** Operator only. Compare the reviewed manifest again under both locks and
 * publish every replacement or none. Never change model rows or old receipts. */
export async function publishStandardCatalog(actorId: string, input: unknown) {
  const manifest = rolloutSchema.parse(input)
  return runtimeTransaction(async tx => {
    await assertAdmin(tx, actorId)
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('platform-model-catalog'))`
    await lockRates(tx)
    const prior = await readCatalogReview(tx)
    const manifestHash = runtimeJson(manifest).hash
    const targets = (await tx.aiModelConfig.findMany({ where: { ownerUserId: null, archivedAt: null, enabled: true, tier: { not: null } } }))
      .filter(model => isBuiltInModelTier(model.tier) && eligible(model))
    if ((prior && (prior.actorId !== actorId || prior.manifestHash !== manifestHash)) || targets.length !== manifest.models.length
      || targets.some(model => !manifest.models.some(row => row.tier === model.tier))) {
      throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '请核对完整的在用收费模型与原始发布清单。')
    }
    const result = []
    for (const expected of manifest.models) {
      const model = targets.find(item => item.tier === expected.tier)!
      const current = await tx.creditRateCard.findFirst({ where: { modelTier: expected.tier, status: 'active' } })
      const price = current && checkedPrice(current)
      if (model.revision !== expected.revision || model.multiplierBps !== expected.multiplierBps
        || (price && (!matchesStandard(price, price.multiplierBps) || price.multiplierBps < expected.multiplierBps))
        || (prior ? !price || !matchesStandard(price, expected.multiplierBps)
          || prior.result.find(row => row.tier === expected.tier)?.id !== current?.id : (current?.id ?? null) !== expected.activeId)) {
        throw new DataAccessError(409, 'CREDIT_RATE_CARD_CONFLICT', '发布清单与当前模型或费率不符。')
      }
      result.push({ tier: model.tier, id: await materializeStandard(tx, actorId, model, manifest.review) })
    }
    if (!prior) await tx.adminAuditLog.create({ data: { id: catalogPolicy, adminId: actorId, action: 'models.approveStandardPricing',
      targetType: 'creditRateCard', targetId: catalogPolicy, detail: runtimeJson({ ...manifest, manifestHash, result }).value } })
    return result
  })
}

export async function getActiveTokenPrice(modelTier: string, selectedBps?: number) {
  const models = selectedBps === undefined ? [] : [{ tier: modelTier, multiplierBps: selectedBps }]
  return (await getActiveTokenPrices([modelTier], models)).get(modelTier) ?? null
}

const withEvents = { events: { orderBy: { revision: 'asc' as const } } }

function activatedPrice(card: { id: string; modelTier: string; price: unknown; priceHash: string; status: string; revision: number; events: { revision: number; status: string }[] }) {
  // Prisma can load the relation after an atomic replacement. Retirement
  // appends a fifth event without invalidating the four observed at admission.
  const sequence = ['draft', 'shadow', 'approved', 'active', 'retired']
  if (card.revision !== (card.status === 'active' ? 3 : 4) || card.events.length < card.revision + 1
    || card.events.some((event, index) => event.revision !== index || event.status !== sequence[index])) {
    throw new DataAccessError(409, 'CREDIT_RATE_CARD_CORRUPT', '生效费率缺少完整生命周期记录。')
  }
  return checkedPrice(card)
}

export async function getActiveTokenPrices(modelTiers: string[], selected: { tier: string | null; multiplierBps: number }[] = []) {
  const cards = await prisma.creditRateCard.findMany({ where: { modelTier: { in: modelTiers }, status: 'active' }, include: withEvents })
  const result = new Map<string, ItemizedPrice>()
  for (const card of cards) {
    let price = activatedPrice(card)
    const bps = selected.find(model => model.tier === card.modelTier)?.multiplierBps
    if (bps && price.multiplierBps !== bps) {
      // The model was selected just before a concurrent catalog save. Bind
      // that selection to its own immutable card, never mix two base rates.
      const previous = await prisma.creditRateCard.findFirst({
        where: { modelTier: card.modelTier, status: 'retired', revision: 4, price: { path: ['multiplierBps'], equals: bps } },
        orderBy: { createdAt: 'desc' }, include: withEvents,
      })
      if (previous) price = activatedPrice(previous)
    }
    result.set(card.modelTier, price)
  }
  return result
}

export async function listRateCards(actorId: string) {
  return runtimeTransaction(async tx => {
    await assertAdmin(tx, actorId, false)
    return tx.creditRateCard.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100, include: { events: { orderBy: { revision: 'desc' } } } })
  })
}
