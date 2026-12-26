import type { PlanId } from '../../../shared/membership.js'
import { readCurrentModelPlan } from '../model-plan.js'
import { readModelActivities } from '../../../shared/model-activity.js'
import type { CreditModelTier } from '../../../shared/contracts/credits.js'
import type { RunLeaseToken } from '../agent/runtime-lease.js'
import { withRunLease } from '../agent/runtime-lease.js'
import { runtimeError, runtimeJson } from '../agent/runtime-common.js'
import { tokenPriceSchema, type TokenPrice } from './token-price.js'
import { getActiveTokenPrice } from './rate-cards.js'
import { prisma } from '../prisma.js'
import { admitModelPrice } from './model-activity-price.js'
import { effectiveModelMultiplier, readModelPromotion } from '../../../shared/model-promotion.js'

/** Recover an operation's exact price before consulting today's active rate card.
 * No fee changes on replay, even after the old card is retired. */
export async function resolveDurableTokenPrice(lease: RunLeaseToken, key: string, modelTier: CreditModelTier, multiplierBps: number, admittedPrice?: TokenPrice): Promise<TokenPrice> {
  const saved = await withRunLease(lease, async tx => {
    const operation = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: key } } })
    if (!operation) return null
    if (!operation.inputSnapshot || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型计费快照损坏。')
    const envelope = operation.inputSnapshot as { input?: { billing?: unknown } }
    const price = tokenPriceSchema.safeParse(envelope.input?.billing)
    if (!price.success || price.data.modelTier !== modelTier) return runtimeError('RUNTIME_PRICE_INVALID', '原计费快照缺失或档位不匹配。')
    return price.data
  })
  if (saved) return saved
  if (admittedPrice) {
    if (admittedPrice.modelTier !== modelTier) return runtimeError('RUNTIME_PRICE_INVALID', '原任务价目身份不匹配。')
    return admittedPrice
  }
  return resolveTokenPrice(modelTier, multiplierBps, { freshOperation: true, userId: lease.userId })
}

/** Used before default/non-streaming requests as well as durable operations. */
export async function resolveTokenPrice(modelTier: CreditModelTier, multiplierBps: number, admission?: { model: { multiplierBps: number; metadata?: unknown }; now: number; plan?: PlanId } | { freshOperation: true; userId?: string }): Promise<TokenPrice> {
  if (modelTier === 'custom') return tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier, multiplierBps: 0 })
  if (admission && 'freshOperation' in admission) {
    const now = Date.now()
    const model = await prisma.aiModelConfig.findFirst({ where: { ownerUserId: null, tier: modelTier }, select: { multiplierBps: true, metadata: true } })
    const plan = model ? await readCurrentModelPlan(model.metadata, admission.userId, now) : 'free'
    admission = model ? { model, now, plan } : undefined
    if (model) multiplierBps = effectiveModelMultiplier(model, now, plan)
  }
  // 0 倍率档由产品公示为真免费：恒定按 v1-exact 零费结算，历史遗留费率卡不得再对免费档收费。
  // 与准入 assertCreditAccess、预留豁免 reserveTokenCredits 保持同一判定源（倍率为 0）。
  if (multiplierBps === 0) return admission ? admitModelPrice(admission.model, modelTier, null, admission.now, admission.plan) : tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier, multiplierBps: 0 })
  const configured = admission?.model ?? await prisma.aiModelConfig.findFirst({ where: { ownerUserId: null, tier: modelTier }, select: { multiplierBps: true, metadata: true } })
  const model = configured ? { metadata: configured.metadata, multiplierBps: readModelActivities(configured.metadata) ? configured.multiplierBps : multiplierBps } : null
  // A timed-free offer explicitly declares its post-offer multiplier. Historical
  // rate cards must not silently replace that advertised price. Existing
  // operations return their frozen receipt before reaching this resolver.
  if (readModelPromotion(model?.metadata)) return model ? admitModelPrice(model, modelTier, null, admission?.now, admission?.plan) : tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier, multiplierBps })
  const selectedBps = admission?.model.multiplierBps
  const readCard = () => selectedBps === undefined ? getActiveTokenPrice(modelTier) : getActiveTokenPrice(modelTier, selectedBps)
  let active = await readCard()
  if (!active) {
    const migrated = await prisma.creditRateCardEvent.findFirst({ where: { status: 'active', card: { modelTier } }, select: { id: true } })
    // First activation can commit between the two reads. Only a real gap
    // after migration must retain the no-V1-fallback guard.
    if (migrated) {
      active = await readCard()
      if (!active) return runtimeError('RUNTIME_PRICE_REQUIRED', '此档位的新费率暂未生效，不能退回旧公式收费。')
    }
  }
  if (active) return model ? admitModelPrice(model, modelTier, active, admission?.now, admission?.plan) : active
  return model ? admitModelPrice(model, modelTier, null, admission?.now, admission?.plan) : tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier, multiplierBps })
}
