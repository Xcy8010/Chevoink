import { z } from 'zod'
import { planOrder, type PlanId } from '../membership.js'
import { querySelection } from './admin-filter.js'
import { adminUserTimeFilterQuery, orderedAdminRegistrationDates } from './admin-user-time-filters.js'
import type { InkAction, InkProfile } from './ink-assistant.js'
import type { Pagination } from './models.js'

// Private journal metadata. No client-supplied free text, tool arguments,
// payloads or exception messages are part of a trace.
export const inkTraceErrors = ['timeout', 'no_receipt', 'denied', 'invalid', 'unavailable', 'conflict',
  'interrupted', 'commit_failed', 'client_failed', 'unknown'] as const
export type InkTraceError = typeof inkTraceErrors[number]
export const inkReplySources = ['model', 'tool_receipt', 'mixed', 'system'] as const
export const inkTaskStatuses = ['pending', 'uncreated', 'queued', 'running', 'held', 'done', 'withdrawn',
  'attention', 'approval', 'question', 'changed', 'paused', 'failed'] as const
type InkDecision = {
  originId: string
  offerId: string
  index: number
  state: 'confirmed' | 'cancelled' | 'denied'
  commit?: 'ok' | 'failed' | 'unchanged'
}
export const inkTraceSubjects = ['chapter', 'assistantName', 'assistantLook', 'accountName',
  'accountProfile', 'userAddress', 'memory', 'studio'] as const
export type InkTraceStep = {
  source?: 'model' | 'confirmation'
  readOnly?: boolean
  durationMs?: number
  error?: InkTraceError
  commit?: 'ok' | 'failed'
  subject?: typeof inkTraceSubjects[number]
}
export type InkRunTrace = {
  v: 1
  kind: InkAction['kind'] | 'notice' | 'result' | 'proactive'
  startedAt: number
  finishedAt?: number
  firstResponseMs?: number
  /** Internal only. Every charge in this chat must have settled normally. */
  timingsRetirable?: boolean
  /** The first gap survives reconciliation. No receipt payload or private target is copied here. */
  missingReceiptAt?: number
  effect?: 'card-used' | 'pause-requested' | 'withdrawn' | 'drawn' | 'cover-applied'
  error?: InkTraceError
  duplicates?: number
  receivedAt?: number
  appliedAt?: number
  applyFailedAt?: number
  replySource?: typeof inkReplySources[number]
  taskStatus?: typeof inkTaskStatuses[number]
  resultPublishedAt?: number
  decision?: InkDecision
  /** Internal confirmation outcome. A completed reply alone proves no business effect. */
  choice?: 'committed' | 'read' | 'unchanged' | 'cancelled' | 'preview' | 'unknown'
  memoryReadMs?: number
  memoryWrite?: 'ok' | 'failed'
  memorySync?: 'ok' | 'pending' | 'failed'
}

export const adminInkTabs = ['runs', 'users', 'tools', 'costs', 'tasks', 'memory', 'errors', 'stats'] as const
export const adminInkKinds = ['adopt', 'profile', 'chat', 'remember', 'assistantMemory', 'forget', 'delegate',
  'search', 'draw', 'choose-book', 'apply-cover', 'cover', 'profileAvatarConfirm', 'profileAvatarCancel',
  'draftBook', 'revokePictureGrant', 'actionConfirm', 'actionCancel', 'studioConfirm', 'studioCancel', 'craftConfirm',
  'communitySendConfirm', 'communitySendCancel', 'authorModelConfirm', 'authorModelCancel', 'global-memory',
  'redeem', 'withdraw', 'remind', 'watch', 'reschedule', 'cancel', 'silence', 'reset', 'notice', 'result',
  'proactive', 'unknown'] as const satisfies readonly (InkRunTrace['kind'] | 'unknown')[]
export const adminInkStatuses = ['done', 'pending', 'queued', 'running', 'cancel-pending', 'attention', 'awaiting', 'unknown', 'failed', 'cancelled'] as const
export const adminInkQuotaStates = ['normal', 'exhausted', 'trialEnded', 'unadopted', 'disputed', 'pending', 'unknown'] as const
export const adminInkRetentionDays = 30
export const adminInkOwner = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/u)
const page = {
  page: z.string().regex(/^[1-9]\d{0,5}$/u).transform(Number).default(1),
  pageSize: z.string().regex(/^[1-9]\d?$/u).transform(Number).pipe(z.number().max(50)).default(20),
}
const instant = z.iso.datetime({ offset: true }).max(35).refine(value => Number.isFinite(Date.parse(value)))
export const adminInkRunsQuery = z.strictObject({
  ...page, tab: z.enum(adminInkTabs).default('runs'), userId: adminInkOwner.optional(),
  kind: z.enum(adminInkKinds).optional(), status: z.enum(adminInkStatuses).optional(),
  from: instant.optional(), to: instant.optional(),
}).refine(q => !q.from && !q.to || !!q.from && !!q.to && Date.parse(q.to) > Date.parse(q.from) &&
  Date.parse(q.to) - Date.parse(q.from) <= adminInkRetentionDays * 86400000, '请提供不超过 30 天的完整时间范围。')
export const adminInkQuotasQuery = z.strictObject({
  ...page, ...adminUserTimeFilterQuery.shape, userId: adminInkOwner.optional(),
  userIds: z.string().max(20 * 65 - 1).transform(csv => csv.split(','))
    .pipe(z.array(adminInkOwner).min(1).max(20).refine(ids => new Set(ids).size === ids.length)).optional(),
  search: z.string().trim().min(1).max(100).refine(s => !s.includes('\0')).optional(),
  plan: querySelection(planOrder).optional(), state: z.enum(adminInkQuotaStates).optional(),
}).refine(orderedAdminRegistrationDates, '注册日期范围无效。')
  .refine(q => !q.userIds || (!q.userId && q.page === 1 && q.pageSize >= q.userIds.length),
    '指定用户列表须在同一页读取。')
export type AdminInkRunsQuery = z.output<typeof adminInkRunsQuery>
export type AdminInkQuotasQuery = z.output<typeof adminInkQuotasQuery>
export type AdminInkTab = AdminInkRunsQuery['tab']
type Owner = { id: string; nickname: string }
export type AdminInkQuota = {
  user: Owner
  plan: PlanId
  planLabel: string
  suspended: boolean
  studioRemainingPercent: number | null
  inkRemainingPercent: number | null
  inkUsedPercent: number | null
  inkHeldPercent: number | null
  recoversAt: string | null
  state: typeof adminInkQuotaStates[number]
  pendingCount: number
  disputedCount: number
}
export type AdminInkQuotas = { snapshotAt: string; items: AdminInkQuota[]; pagination: Pagination }
export type AdminInkUser = AdminInkQuota & {
  snapshotAt: string
  adopted: boolean
  adoptedAt: string | null
  profile: InkProfile | null
  lastActiveAt: string | null
  memoryCount: number | null
  memoryEnabled: boolean | null
  // Counts cover retained originals only. After reset, deleted history
  // cannot be reconstructed from the billing ledger.
  coverage: { retainedRuns: number; tracedRuns: number; oldestAt: string | null; reset: boolean }
  chatCount: number | null
  toolCount: number | null
  taskCount: number | null
  errorCount: number | null
}
export type AdminInkStep = InkTraceStep & {
  name: string | null
  state: 'ok' | 'failed' | 'pending' | 'unknown'
  at: string | null
}
/** Cross-run evidence only. The offer identifier and command fingerprint are private. */
export type AdminInkDecision = {
  originId: string
  runId: string | null
  index: number
  state: InkDecision['state'] | 'awaiting' | 'expired' | 'invalidated' | 'unknown'
  commit: InkDecision['commit'] | null
  receivedAt: string | null
  appliedAt: string | null
  applyFailedAt: string | null
  error: InkTraceError | null
}
export type AdminInkCost = {
  receipts: number
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  costCny: number | null
  platformCny: number | null
  coverage: 'linked' | 'legacy' | 'missing' | 'partial'
  /** Only issued when the settled receipts cannot establish the total. */
  subtotal?: { costCny: number | null; platformCny: number | null }
}
export type AdminInkRun = {
  user: Owner
  id: string
  at: string
  kind: typeof adminInkKinds[number]
  status: typeof adminInkStatuses[number]
  traced: boolean
  durationMs: number | null
  firstResponseMs: number | null
  receivedAt: string | null
  appliedAt: string | null
  applyFailedAt: string | null
  duplicates: number | null
  replySource: InkRunTrace['replySource'] | null
  decisions: AdminInkDecision[]
  error: InkTraceError | null
  settlement: 'pending' | 'disputed' | 'settled' | null
  /** A prior disputed receipt can have a subsequent, definitive settlement. */
  hadDispute?: true
  steps: AdminInkStep[] | null
  task: { mode: 'delegate' | 'search' | 'cover' | null
    status: InkRunTrace['taskStatus'] | null
    returned: true | null; notified: true | null; resultPublishedAt: string | null } | null
  memory: { count: number | null; readMs: number | null; write: InkRunTrace['memoryWrite'] | null
    sync: InkRunTrace['memorySync'] | null } | null
  /** Only on the capability-gated costs tab. */
  cost?: AdminInkCost
  quota?: AdminInkQuota
}
export type AdminInkMetrics = {
  runs: number
  tracedRuns: number
  activeUsers: number
  successRate: number | null
  outcomeSamples: number
  averageDurationMs: number | null
  durationSamples: number
  averageFirstResponseMs: number | null
  firstResponseSamples: number
}
export type AdminInkStats = AdminInkMetrics & {
  adoptedUsers: number
  averageRunsPerActiveUser: number | null
  plans: { plan: PlanId; adopted: number; active: number }[]
  trend: (AdminInkMetrics & { date: string })[]
}
export type AdminInkRuns = {
  snapshotAt: string
  tab: AdminInkTab
  from: string
  to: string
  items: AdminInkRun[]
  pagination: Pagination
  summary: AdminInkStats | null
}
export const adminInkAdoptersQuery = z.strictObject({
  ...page, userId: adminInkOwner.optional(), plan: z.enum(planOrder).optional(),
  search: z.string().trim().min(1).max(100).refine(s => !s.includes('\0')).optional(),
  filter: z.enum(['all', 'low', 'empty', 'unadopted']).default('all'),
  sort: z.enum(['recent', 'balance']).default('recent'),
})
export type InkAllowance = {
  version: string; cap: number; remaining: number; bonus: number; bonusPercent: number
  bonusExpiresAt: string | null; pending: boolean
}
export type AdminInkAdopter = AdminInkQuota & {
  adopted: boolean; adoptedAt: string | null; profile: InkProfile | null; lastChatAt: string | null
  identifier: string; allowance: InkAllowance | null
}
export type AdminInkAdopters = {
  items: AdminInkAdopter[]; adoptedCount: number; exhaustedCount: number; pagination: Pagination; canManage: boolean
}
export type AdminInkConversation = {
  items: { role: 'user' | 'assistant'; id: string; at: string; text: string; attachments: string[] }[]
  before: string | null
}
export type AdminInkAdjustment = {
  userId: string; requestKey: string; mode: 'add' | 'reset'; percent: number | null
  before: InkAllowance; after: InkAllowance
}
export const adminInkAdjustmentInput = z.strictObject({
  requestKey: z.string().uuid(), expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(['add', 'reset']), percent: z.number().int().min(1).max(100).optional(),
  reason: z.string().trim().min(1).max(500),
}).refine(input => (input.mode === 'add') === (input.percent !== undefined))
export type AdminInkAdjustmentInput = z.output<typeof adminInkAdjustmentInput>
