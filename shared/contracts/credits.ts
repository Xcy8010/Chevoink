import type { PlanId } from '../membership.js'
import type { CreditModelTier } from './model-tier.js'
import type { ProductId } from './order.js'
import type { RefundApplication } from './refunds.js'
export * from './model-tier.js'

/** OpenAI-compatible providers expose different subsets; the server validates per model. */
export type ModelReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ToolCallingProtocol = 'chat' | 'responses'

export type CreditModelOption = {
  publicDescription?: string
  publicFeatures?: string[]
  baseMultiplier?: number
  discountRatio?: number | null
  basePricing?: { inputPerMillion: number; cachePerMillion: number; outputPerMillion: number } | null
  activity?: { name: string | null; revision: number; timezone: import('../model-activity.js').ModelActivities['timezone']; asOf: string; nextSwitchAt: string | null;
    rules: Array<Omit<import('../model-activity.js').ModelActivityRule, 'id'>> } | null
  freePromotion?: import('../model-promotion.js').ModelPromotion | null
  pricing?: CreditLedgerItem['pricing']
  tier: Exclude<CreditModelTier, 'custom'>
  label: string
  multiplier: number
  available: boolean
  membershipOnly?: boolean
  planRestricted?: boolean
  selectedByDefault: boolean
  reasoningEfforts: ModelReasoningEffort[]
  defaultReasoningEffort: ModelReasoningEffort
  visionEnabled: boolean
}

export type CreditResetCardInventory = {
  availableCards: Array<{ id: string; expiresAt: string }>
  availableCount: number
  nextCardId: string | null
  nextExpiresAt: string | null
  expiryGroups: Array<{ expiresAt: string; count: number }>
  agentEnabled: boolean
}

export type CreditResetCardHistory = {
  items: Array<{ cardId: string; grantedAt: string; expiresAt: string; usedAt: string | null; status: 'available' | 'expired' | 'used' }>
  nextCursor: string | null
}

export type CreditResetCardUse = {
  cardId: string
  usedAt: string
  expiresAt: string
  plan: PlanId
  periodStartedAt: string
  resetsAt: string
}

export type CreditAccountSummary = {
  resetCards?: CreditResetCardInventory
  tester?: { eligible: boolean; pauseExempt: boolean; threshold?: number; target?: number; balanceBasis: 'ledger' }
  plan: 'public_beta' | PlanId
  publicBetaEnabled: boolean
  publicBetaRevision: number
  planLabel: string
  dailyAllowance?: number
  dailyUsed?: number
  dailyRemaining?: number
  bonusRemaining: number
  totalRemaining?: number
  /** Available balance excludes temporary reservations; reservations are not charges. */
  reserved?: number
  balance?: number
  usedPercent: number
  periodStartedAt?: string
  resetsAt?: string
  resetTimeZone: 'UTC+8'
  globallyPaused: boolean
  suspended: boolean
  modelPricesAsOf?: string
  archivedModelTiers?: string[]
  formalMembership?: {
    extraRemaining?: number
    /** End of the next term if it starts when the active subscription expires. */
    renewalEndsAt?: string | null
    scheduledPlanChange?: boolean
    newTermEstimate?: { startsAt: string; endsAt: string }
    subscriptionEndsAt: string | null
    periodStartedAt: string | null
    resetsAt: string | null
    awaitingFirstUse: boolean
    remainingPercent: number
    bonusRemaining: number
    walletExhausted: boolean
    spendable: boolean
  }
  models: CreditModelOption[]
}

export type CreditLedgerItem = {
  baseMultiplier?: number
  activity?: { id: string | null; name: string | null; revision: number; timezone: string; admittedAt: string }

  estimatedUsage?: boolean
  /** Original settled price; never today's model configuration. */
  pricing?: { version: 'credits-v2-itemized'; rateCardId: string; inputPerMillion: number; cachePerMillion: number; outputPerMillion: number; v1CeilingMultiplier?: number } | null
  id: string
  delta?: number
  kind: string
  sourceType: string
  referenceId: string | null
  /** Verified task linkage; null/absent for non-task or unlinked legacy charges. */
  taskRunId?: string | null
  modelTier: CreditModelTier | null
  /** Product display name only; never provider/model IDs. */
  modelLabel?: string
  multiplier: number
  requestTokens: number | null
  responseTokens: number | null
  /** 缓存命中输入 token（供应商未返回或旧记录为 null） */
  promptCacheHitTokens: number | null
  promptCacheMissTokens: number | null
  createdAt: string
}

export type CreditUsagePayload = {
  account: CreditAccountSummary
  ledger: CreditLedgerItem[]
}

export type TaskCreditUsagePayload = {
  runId: string
  asOf: string
  /** Recorded wallet movements only; not a claim that unknown provider cost is zero. */
  charged?: number
  refunded?: number
  netCharged?: number
  pendingRefund?: number
  /** New default-path calls with a frozen price but no completed wallet settlement. */
  pendingModelSettlements?: number
  unresolvedProviderAttempts: number | null
  ledger: CreditLedgerItem[]
  nextCursor: string | null
}

export type CreditActivityCount = { label: string; calls: number; tokens: number }
export type CreditActivityDay = {
  tokens?: number
  models?: CreditActivityCount[]
  functions?: CreditActivityCount[]
  date: string
  creditsSpent?: number
  eventCount: number
}

export type CreditModelActivity = {
  /** 仅返回产品档位名称，禁止透出供应商或底层模型 ID。 */
  label: string
  calls: number
  creditsSpent?: number
  tokens: number
}

/** 个人资料页的全量真实使用画像；统计起点受 Credits 账本上线时间约束。 */
export type CreditActivityPayload = {
  account: CreditAccountSummary
  stats: {
    generatedAt: string
    ledgerStartedAt: string | null
    activityStartedAt: string
    activityEndsAt: string
    cumulativeSpent?: number
    cumulativeEarned?: number
    peakDailySpent?: number
    totalTokens: number
    totalModelCalls: number
    agentRuns: number
    activeDays: number
    currentStreakDays: number
    longestStreakDays: number
    cacheHitRate: number | null
    activity: CreditActivityDay[]
    modelUsage: CreditModelActivity[]
    longestTaskSeconds?: number | null
    peakDailyTokens?: number
    peakDailyRequests?: number
    functionUsage?: CreditActivityCount[]
    dailyCounts?: Array<{date:string; kind:'tool'|'message'; label:string; calls:number}>
    toolActivity?: CreditActivityCount[]
    periodHistory?: Array<{ startedAt: string; endsAt: string; tokens: number; calls: number; remainingPercent: number }>
  }
}

export type ReferralPayload = {
  code: string
  inviteUrl: string
  inviterReward: 300
  inviteeReward: 120
  successfulInvites: number
  totalEarned: number
}

export type CustomModelView = {
  id: string
  revision?: number
  provider: string
  displayName: string
  modelName: string
  baseUrl: string | null
  apiKeyConfigured: boolean
  localConnector?: { online: boolean; verified: boolean }
  enabled: boolean
  reasoningEfforts: ModelReasoningEffort[]
  defaultReasoningEffort: ModelReasoningEffort
  visionEnabled: boolean
  /** Agent 可用上下文窗口；为空时沿用服务端安全默认值。 */
  contextWindowTokens: number | null
  createdAt: string
  updatedAt: string
}

export type CustomModelsPayload = { models: CustomModelView[] }

export type SaveCustomModelRequest = {
  provider: string
  displayName: string
  modelName: string
  baseUrl: string
  apiKey?: string
  enabled?: boolean
  reasoningEfforts?: ModelReasoningEffort[]
  defaultReasoningEffort?: ModelReasoningEffort
  visionEnabled?: boolean
}

/** Public policy only: no account, catalog or administrator information. */
export type PublicCreditPolicy = Pick<CreditAccountSummary, 'publicBetaEnabled' | 'publicBetaRevision' | 'plan' | 'planLabel'> & { formalMembershipEnabled?: boolean }

export type BillingPayment = {
  id: string
  orderId?: string
  productId?: ProductId
  createdAt?: string
  product: string
  amountFen: number
  paidAt: string
  channel: 'wechat' | 'alipay'
  status: 'paid' | 'refunded'
  refundEligible?: boolean
  refund?: RefundApplication
}
