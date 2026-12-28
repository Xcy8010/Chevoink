import type { Prisma } from '@prisma/client'
import type { AgentModelSelection } from '../../../shared/contracts/agent-model-assignments.js'
import { isBuiltInModelTier } from '../../../shared/contracts/model-tier.js'
import { modelPlanFlags } from '../../../shared/model-plan-scope.js'
import { formatModelPrice } from '../../../shared/model-price-format.js'
import { publicModelPrice } from '../billing/public-model-price.js'
import { parseModelCapabilities } from '../credits.js'
import { adminModelKind } from '../model-lifecycle.js'
import { readCurrentPlan } from '../model-plan.js'
import { isEffectiveTester } from '../tester-entitlement.js'
import { efforts, type Effort } from './author-model-request.js'

export type Choice = {
  selection: Omit<AgentModelSelection, 'reasoningEffort'>
  label: string; enabledByDefault: boolean; supported: Effort[]; preferred: Effort
  configId: string; revision: number; cost: string; priceHash?: string
}

// Follow the composer and model_list eligibility rules. Configuration
// credentials and private route names are never selected, even for previews.
export async function authorChoices(tx: Prisma.TransactionClient, owner: string, now: number): Promise<Choice[]> {
  const tester = await isEffectiveTester(tx, owner, new Date(now))
  const plan = await readCurrentPlan(owner, new Date(now), tx)
  const records = await tx.aiModelConfig.findMany({
    where: { enabled: true, archivedAt: null, modelName: { notIn: ['', 'unconfigured'] }, AND: [
      { OR: [{ ownerUserId: owner }, { ownerUserId: null, tier: { not: null }, displayName: { not: '小墨' },
        OR: [{ selectable: true }, ...(tester ? [{ metadata: { path: ['testerSelectable'], equals: true } }] : [])] }] },
      { OR: [{ ownerUserId: null, tier: 'speed' }, { baseUrl: { notIn: [''] }, apiKeyCiphertext: { notIn: [''] } }] },
    ] },
    select: { id: true, revision: true, tier: true, displayName: true, metadata: true, provider: true,
      ownerUserId: true, isDefault: true, multiplierBps: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  })
  const tiers = records.flatMap(row => !row.ownerUserId && isBuiltInModelTier(row.tier) ? [row.tier] : [])
  const prices = await tx.creditRateCard.findMany({
    where: { status: 'active', modelTier: { in: tiers } }, select: { modelTier: true, priceHash: true },
  })
  const result: Choice[] = []
  for (const record of records) {
    if (adminModelKind(record.metadata) !== 'text') continue
    const label = record.displayName.trim()
    if (!label || /[\p{C}<>]|https?:\/\/|(?:sk-|Bearer\s+)[a-z0-9_-]{10,}/iu.test(label)) continue
    const caps = parseModelCapabilities(record.metadata, record.provider)
    const common = { label, configId: record.id, revision: record.revision,
      supported: caps.reasoningEfforts, preferred: caps.defaultReasoningEffort }
    if (record.ownerUserId === owner) {
      result.push({ ...common, selection: { modelTier: 'custom', customModelId: record.id },
        enabledByDefault: false, cost: '自定义模型，费用由服务商收取' })
      continue
    }
    const tier = record.tier
    if (!isBuiltInModelTier(tier) || modelPlanFlags(record.metadata, plan).planRestricted) continue
    const { multiplier } = publicModelPrice(record, tier, null, now, plan)
    result.push({ ...common, selection: { modelTier: tier }, enabledByDefault: record.isDefault,
      cost: multiplier === 0 ? '当前免费' : '公开倍率 ' + formatModelPrice(multiplier) + 'x',
      priceHash: prices.find(item => item.modelTier === tier)?.priceHash })
  }
  return result
}

export function option(choices: Choice[], selection?: AgentModelSelection | null) {
  if (!selection) return
  const rows = choices.filter(row => row.selection.modelTier === selection.modelTier && row.selection.customModelId === selection.customModelId)
  if (rows.length === 1) return rows[0]
}

export function describeChoice(row: Choice, effort?: Effort) {
  const detail = effort ? '思考强度' + efforts[effort] : '思考可选' + row.supported.map(key => efforts[key]).join('、')
  return '「' + row.label + '」 · ' + detail + ' · ' + row.cost
}
